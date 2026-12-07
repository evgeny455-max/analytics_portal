import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  diffStock,
  getJobState,
  maxOkIngestFinishedAt,
  rollupDay,
  rollupPeriod,
  setJobState,
  type SqlExecutor,
  type SqlParam,
  type SqlStatement,
} from "@analytics/db";

/**
 * Интеграционная проверка аудита (запускается на временной SQLite с теми же
 * миграциями, что и D1): pnpm verify:audit
 *
 * Покрывает:
 *  1. diffStock: представитель карточки — MIN(id) среди SKU С ОСТАТКОМ
 *     (регрессия МИФа: SCD-2 переиздание бумажной книги не должно
 *     переключать представителя на ebook со stock = NULL).
 *  2. rollupDay: однопроходные пулы + carry-forward («тихие» дни без
 *     снимков не выкалывают товар из метрик), порог брендов >= 3 SKU,
 *     отзывы по уникальным карточкам, средневзвешенная цена за кг.
 *  3. rollupPeriod: SQL-агрегация месяца (взвешенные средние,
 *     price_start/end, reviews_total по первому/последнему дню, суммы).
 *  4. Делистинг по отсутствию свежих снимков (NOT EXISTS, 14 дней).
 *  5. Watermark guard: ingest_runs.payload_date + job_state.
 *  6. SQL дельта-снимков: JOIN к последнему снимку (MAX(date)).
 */

const D1 = "2026-12-01";
const D2 = "2026-12-02";
const D3 = "2026-12-03";
const D8 = "2026-12-08";
const D15 = "2026-12-15";

const failures: string[] = [];

function check(name: string, actual: unknown, expected: unknown): void {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) {
    failures.push(
      `${name}: ожидалось ${JSON.stringify(expected)}, получено ${JSON.stringify(actual)}`,
    );
  }
  console.log(`${ok ? "  ✓" : "  ✗"} ${name} = ${JSON.stringify(actual)}`);
}

class NodeSqliteExecutor implements SqlExecutor {
  constructor(private readonly db: DatabaseSync) {}

  async all<T = Record<string, unknown>>(sql: string, params: SqlParam[] = []): Promise<T[]> {
    return this.db.prepare(sql).all(...params) as T[];
  }

  async run(sql: string, params: SqlParam[] = []): Promise<{ changes?: number }> {
    const result = this.db.prepare(sql).run(...params);
    return { changes: Number(result.changes ?? 0) };
  }

  async batch(statements: SqlStatement[]): Promise<number[]> {
    if (statements.length === 0) return [];
    const changes: number[] = [];
    this.db.exec("BEGIN");
    try {
      for (const statement of statements) {
        const result = this.db.prepare(statement.sql).run(...(statement.params ?? []));
        changes.push(Number(result.changes ?? 0));
      }
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
    return changes;
  }
}

function applyMigrations(db: DatabaseSync): void {
  const dir = path.resolve("packages/db/migrations");
  const files = fs
    .readdirSync(dir)
    .filter((name) => name.endsWith(".sql"))
    .sort();
  for (const file of files) {
    db.exec(fs.readFileSync(path.join(dir, file), "utf8"));
  }
  console.log(`Миграции применены: ${files.length}`);
}

function seed(db: DatabaseSync): void {
  // Свои id/slug (91+): миграции уже засеивают tastycoffee/moychay/mif/geltek,
  // фикстура не должна с ними конфликтовать.
  db.exec(`
    INSERT INTO shops (id, slug, name, base_url, parser, has_stock_data) VALUES
      (91, 'mifx', 'Издательство МИФ (фикстура)', 'https://example.test', 'mif', 1),
      (92, 'tastyx', 'Tasty (фикстура)', 'https://example.test', 'tastycoffee', 0);

    INSERT INTO categories (id, shop_id, slug, name, sort_order) VALUES
      (91, 91, 'books', 'Книги', 10),
      (92, 92, 'coffee', 'Кофе', 10);
  `);

  const insertProduct = db.prepare(`
    INSERT INTO products (id, shop_id, category_id, sku, external_id, name, brand, url,
                           weight_g, valid_from, valid_to, is_current, first_seen_at,
                           last_seen_at, is_active)
    VALUES (?, ?, ?, ?, ?, ?, ?, 'https://example.test/x', ?, ?, ?, ?, ?, ?, 1)
  `);

  // Два формата одной книги МИФа. SCD-2-переиздание бумажной книги (D2):
  // старая версия id=1 закрыта (is_current=0, valid_to=D2), новая — id=7
  // с БОЛЬШИМ id, чем у ebook (id=2). До фикса diffStock представитель
  // карточки выбирался голым MIN(id) — после переиздания им становился
  // ebook со stock=NULL, и продажи бумажной книги терялись.
  insertProduct.run(91, 91, 91, "mif:book-a:paperbook", "mif:book-a",
    "Книга A (бумага, изд.1)", "МИФ", null, D1, D2, 0, D1, D1);
  insertProduct.run(92, 91, 91, "mif:book-a:ebook", "mif:book-a",
    "Книга A (электронная)", "МИФ", null, D1, null, 1, D1, D1);
  insertProduct.run(93, 91, 91, "mif:book-b:paperbook", "mif:book-b",
    "Книга B", "МИФ", null, D1, null, 1, D1, D1);
  insertProduct.run(94, 91, 91, "mif:book-c", "mif:book-c",
    "Книга C", "Соло", null, D1, null, 1, D1, D1);
  insertProduct.run(97, 91, 91, "mif:book-a:paperbook", "mif:book-a",
    "Книга A (бумага, изд.2)", "МИФ", null, D2, null, 1, D1, D2);

  // Весовой кофе второго магазина: 250 г и 1 кг одной карточки (цена за кг).
  insertProduct.run(95, 92, 92, "t:beans:250", "t:beans",
    "Кофе 250 г", "Торрефакто", 250, D1, null, 1, D1, D1);
  insertProduct.run(96, 92, 92, "t:beans:1000", "t:beans",
    "Кофе 1 кг", "Торрефакто", 1000, D1, null, 1, D1, D1);

  const insertSnapshot = db.prepare(`
    INSERT INTO daily_snapshots (product_id, date, price, old_price, stock, stock_level,
                                in_stock, rating, reviews_count)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  // D1 — полный день (старая версия paperbook id=91 видна только истории).
  insertSnapshot.run(91, D1, 500, null, 10, null, 1, null, 100);
  insertSnapshot.run(92, D1, 300, null, null, null, 1, null, 40);
  insertSnapshot.run(93, D1, 200, null, 0, "закончился", 0, null, 20);
  insertSnapshot.run(94, D1, 100, null, null, null, 1, null, 0);
  insertSnapshot.run(95, D1, 1250, 1500, null, null, 1, null, null);
  insertSnapshot.run(96, D1, 4000, null, null, null, 1, null, null);
  // D2 — SCD-2: новая версия бумажной книги (износ остатка 7).
  insertSnapshot.run(97, D2, 505, null, 7, null, 1, null, 100);
  // D3 — остаток изменился 7 -> 5 (движение -2), цена прежняя (дельта-снимок).
  insertSnapshot.run(97, D3, 505, null, 5, null, 1, null, 100);
  // D8 — heartbeat: значения не изменились, но снимок обязан обновиться.
  insertSnapshot.run(93, D8, 200, null, 0, "закончился", 0, null, 20);

  db.prepare(
    `INSERT INTO ingest_runs (shop_id, source, status, started_at, finished_at,
                              products_seen, payload_date)
     VALUES (91, 'github-actions', 'ok', '2026-12-03T00:10:00.000Z',
             '2026-12-03T01:15:00.000Z', 3, ?)`,
  ).run(D3);

  console.log("Фикстура: 2 магазина, 7 товаров, снимки D1/D2/D3/D8, SCD-2 переиздание");
}

function metricRow(
  db: DatabaseSync,
  scopeType: string,
  scopeRef: string,
  stockFilter: string,
  periodType: string,
  periodKey: string,
): Record<string, unknown> | null {
  return (
    db
      .prepare(
        `SELECT * FROM aggregated_metrics
          WHERE scope_type = ? AND scope_ref = ? AND stock_filter = ?
            AND period_type = ? AND period_key = ?`,
      )
      .get(scopeType, scopeRef, stockFilter, periodType, periodKey) ?? null
  );
}

async function main(): Promise<void> {
  const dbPath = path.join(os.tmpdir(), `analytics-audit-verify-${Date.now()}.sqlite`);
  const db = new DatabaseSync(dbPath);
  const executor = new NodeSqliteExecutor(db);

  try {
    applyMigrations(db);
    seed(db);

    console.log("\n1) diffStock: представитель среди SKU с остатком (регрессия МИФа)");
    const d2Movements = await diffStock(executor, D2);
    check("diffStock(D2) движений (у новой версии нет прошлого снимка)", d2Movements, 0);
    const d3Movements = await diffStock(executor, D3);
    check("diffStock(D3) движений", d3Movements, 1);
    const movement = db
      .prepare("SELECT product_id, quantity FROM stock_movements WHERE date = ?")
      .get(D3) as Record<string, unknown> | undefined;
    check("движение привязано к paperbook (id 97), не к ebook (id 92)", movement ?? null, {
      product_id: 97,
      quantity: -2,
    });

    console.log("\n2) rollupDay: однопроходные пулы + carry-forward + порог брендов");
    const dayRowsD3 = await rollupDay(executor, D3);
    // скоупы: shop×2 + category×2 + бренд «МИФ» (3 SKU) = 5 × 3 пула = 15.
    // «Соло» (1 SKU) под порогом, кофейные разрезы пусты.
    check("rollupDay(D3): скоуп-строк", dayRowsD3, 15);
    const mifShopD3 = metricRow(db, "shop", "91", "all", "day", D3);
    check("shop 1, D3, pool all: product_count", mifShopD3?.["product_count"] ?? null, 4);
    check(
      "shop 1, D3, pool all: avg_price (505+300+200+100)/4",
      mifShopD3?.["avg_price"] ?? null,
      276.25,
    );
    const mifShopD3In = metricRow(db, "shop", "91", "in_stock", "day", D3);
    check("shop 1, D3, pool in_stock: product_count", mifShopD3In?.["product_count"] ?? null, 3);
    const mifShopD3Out = metricRow(db, "shop", "91", "out_of_stock", "day", D3);
    check("shop 1, D3, pool out_of_stock: product_count", mifShopD3Out?.["product_count"] ?? null, 1);
    check(
      "shop 1, D3, pool all: in_stock_pct 75",
      mifShopD3?.["in_stock_pct"] ?? null,
      75,
    );
    check(
      "shop 1, D3, pool all: отзывы по карточкам, не фасовкам (100+20+0)",
      mifShopD3?.["reviews_total"] ?? null,
      120,
    );
    check("shop 1, D3, pool all: sales_estimate", mifShopD3?.["sales_estimate"] ?? null, 2);
    check("shop 1, D3, pool all: sales_gmv (2×505)", mifShopD3?.["sales_gmv_estimate"] ?? null, 1010);
    const soloBrand = metricRow(db, "brand", "Соло", "all", "day", D3);
    check("бренд «Соло» (1 SKU) не попал в rollup (HAVING >= 3)", soloBrand, null);
    const mifBrand = metricRow(db, "brand", "МИФ", "all", "day", D3);
    check("бренд «МИФ» (3 SKU) в rollup: product_count", mifBrand?.["product_count"] ?? null, 3);
    const tastyShopD3 = metricRow(db, "shop", "92", "all", "day", D3);
    check(
      "shop 2, D3: carry-forward снапшотов D1 (обе фасовки в метрике)",
      tastyShopD3?.["product_count"] ?? null,
      2,
    );
    check(
      "shop 2, D3: средневзвешенная цена за 1 кг (5250×1000/1250)",
      tastyShopD3?.["avg_price_per_kg"] ?? null,
      4200,
    );

    await rollupDay(executor, D1);
    await rollupDay(executor, D8);
    const mifShopD8 = metricRow(db, "shop", "91", "all", "day", D8);
    check(
      "shop 1, D8: carry-окно 7 дней — «тихие» ebook/C (D1) выпали, A(D3)+B(D8) живы",
      mifShopD8?.["product_count"] ?? null,
      2,
    );

    console.log("\n3) rollupPeriod: SQL-агрегация месяца из дневных строк");
    const monthRows = await rollupPeriod(executor, "month", "2026-12");
    check("месяц: скоуп-строк (5 скоупов × 3 пула)", monthRows, 15);
    const month = metricRow(db, "shop", "91", "all", "month", "2026-12");
    check("месяц: product_count = MAX по дням", month?.["product_count"] ?? null, 4);
    check("месяц: price_start = avg D1", month?.["price_start"] ?? null, 200);
    check("месяц: price_end = avg D8", month?.["price_end"] ?? null, 352.5);
    check(
      "месяц: avg_price взвешенный, без округления — паритет со старым JS",
      month?.["avg_price"] ?? null,
      (200 * 3 + 276.25 * 4 + 352.5 * 2) / 9,
    );
    check("месяц: price_change_pct (352.5-200)/200", month?.["price_change_pct"] ?? null, 76.25);
    check("месяц: min_price", month?.["min_price"] ?? null, 100);
    check("месяц: max_price", month?.["max_price"] ?? null, 505);
    check("месяц: sales_estimate суммарный", month?.["sales_estimate"] ?? null, 2);
    check("месяц: sales_gmv суммарный", month?.["sales_gmv_estimate"] ?? null, 1010);
    check("месяц: reviews_total последнего дня", month?.["reviews_total"] ?? null, 120);
    check("месяц: reviews_delta (последний − первый день)", month?.["reviews_delta"] ?? null, 60);

    console.log("\n4) Делистинг по отсутствию свежих снимков (14 дней)");
    db.prepare(
      `UPDATE products
          SET is_active = 0, updated_at = datetime('now')
        WHERE shop_id = ?
          AND is_current = 1
          AND is_active = 1
          AND NOT EXISTS (
            SELECT 1 FROM daily_snapshots ds
             WHERE ds.product_id = products.id
               AND ds.date >= date(?, '-13 day')
          )`,
    ).run(91, D15);
    const activity = db
      .prepare("SELECT id, is_active FROM products WHERE shop_id = 91 ORDER BY id")
      .all() as Array<{ id: number; is_active: number }>;
    const byId = new Map(activity.map((row) => [row.id, row.is_active]));
    check("Книга C (снимок только D1) делистнута", byId.get(94), 0);
    check("Книга B (heartbeat D8) жива", byId.get(93), 1);
    check("Книга A изд.2 (снимок D3) жива", byId.get(97), 1);
    check("закрытая версия SCD-2 не тронута делистингом", byId.get(91), 1);

    console.log("\n5) Watermark guard: payload_date + job_state");
    check("maxOkIngestFinishedAt(D3)", await maxOkIngestFinishedAt(executor, D3), "2026-12-03T01:15:00.000Z");
    check("maxOkIngestFinishedAt(пустая дата) = ''", await maxOkIngestFinishedAt(executor, D15), "");
    check("getJobState до записи = null", await getJobState(executor, "day:2026-12-03"), null);
    await setJobState(executor, "day:2026-12-03", "2026-12-03T01:15:00.000Z");
    check("getJobState после записи", await getJobState(executor, "day:2026-12-03"), "2026-12-03T01:15:00.000Z");
    await setJobState(executor, "day:2026-12-03", "2026-12-03T02:00:00.000Z");
    check("setJobState идемпотентен по ключу", await getJobState(executor, "day:2026-12-03"), "2026-12-03T02:00:00.000Z");

    console.log("\n6) SQL дельта-снимков: JOIN к последнему снимку (как в ingest)");
    const latest = db
      .prepare(
        `SELECT p.id, ds.date AS snap_date, ds.price AS snap_price
           FROM products p
           LEFT JOIN daily_snapshots ds
             ON ds.product_id = p.id
            AND ds.date = (SELECT MAX(s2.date) FROM daily_snapshots s2
                            WHERE s2.product_id = p.id)
          WHERE p.shop_id = 91 AND p.is_current = 1 AND p.id IN (92, 97)
          ORDER BY p.id`,
      )
      .all() as Array<{ id: number; snap_date: string | null; snap_price: number | null }>;
    check(
      "последний снимок ebook (D1, 300) и paperbook изд.2 (D3, 505)",
      latest,
      [
        { id: 92, snap_date: D1, snap_price: 300 },
        { id: 97, snap_date: D3, snap_price: 505 },
      ],
    );
  } finally {
    db.close();
    try {
      fs.rmSync(dbPath, { force: true });
    } catch {
      // временный файл — не критично
    }
  }

  console.log("");
  if (failures.length > 0) {
    console.error(`ПРОВЕРКА ПРОВАЛЕНА: ${failures.length} расхождений`);
    for (const failure of failures) console.error(`  ✗ ${failure}`);
    process.exitCode = 1;
  } else {
    console.log("ПРОВЕРКА ПРОЙДЕНА: все инварианты аудита выполняются");
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
