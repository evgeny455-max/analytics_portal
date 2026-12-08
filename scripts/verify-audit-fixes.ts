import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  diffStock,
  getJobState,
  maxOkIngestFinishedAt,
  rollupDay,
  setJobState,
  type SqlExecutor,
  type SqlParam,
  type SqlStatement,
} from "@analytics/db";
import {
  TtlCache,
  resolveRange,
  summarizeDailyRange,
  type DailyMetricLike,
  type IngestPayload,
  type ProductRecord,
} from "@analytics/shared";
import { ingestBatch } from "../apps/web/lib/ingest";
import type { D1Database, D1Result, D1Statement } from "../apps/web/lib/d1";
import {
  emptyState,
  filterByState,
  pruneState,
  readState,
  recordHash,
  updateStateForChunk,
  writeState,
} from "./ingest-state";

/**
 * Интеграционная проверка сверхлёгкой архитектуры (запускается на временной
 * SQLite с теми же миграциями, что и D1): pnpm verify:audit
 *
 * Покрывает:
 *  1. diffStock: представитель карточки — MIN(id) среди SKU С ОСТАТКОМ
 *     (регрессия МИФа: SCD-2 переиздание бумажной книги не должно
 *     переключать представителя на ebook со stock = NULL).
 *  2. rollupDay: однопроходные пулы + carry-forward («тихие» дни без
 *     снимков не выкалывают товар из метрик), порог брендов >= 3 SKU,
 *     отзывы по уникальным карточкам, средневзвешенная цена за кг.
 *  3. Суммирование дневных метрик за 7/30-дневный интервал (KPI дашборда).
 *  4. SQL дельта-снимков: JOIN к последнему снимку (MAX(date)).
 *  5. Watermark guard: ingest_runs.payload_date + job_state.
 *  6. Отсечение новинок in_stock=false и фиксация перехода существующего
 *     SKU в out_of_stock.
 *  7. Делистинг по отсутствию свежих снимков (NOT EXISTS, 14 дней).
 *  8. TTL-кэш справочников (1 час).
 *  9. Клиентский state-файл .json.gz для GitHub Actions.
 */

const D1 = "2026-12-01";
const D2 = "2026-12-02";
const D3 = "2026-12-03";
const D4 = "2026-12-04";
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

/** Минимальный D1-совместимый адаптер поверх node:sqlite для ingestBatch. */
type SqliteParam = string | number | null | bigint | Uint8Array;

class NodeD1Statement implements D1Statement {
  private params: SqliteParam[] = [];

  constructor(
    private readonly db: DatabaseSync,
    private readonly sql: string,
  ) {}

  bind(...values: unknown[]): D1Statement {
    this.params = values as SqliteParam[];
    return this;
  }

  async first<T = Record<string, unknown>>(column?: string): Promise<T | null> {
    const row = this.db.prepare(this.sql).get(...this.params) as
      | Record<string, unknown>
      | undefined;
    if (!row) return null;
    return (column ? row[column] : row) as T;
  }

  async run<T = Record<string, unknown>>(): Promise<D1Result<T>> {
    const result = this.db.prepare(this.sql).run(...this.params);
    return {
      success: true,
      results: [],
      meta: {
        changes: Number(result.changes ?? 0),
        last_row_id: Number(result.lastInsertRowid ?? 0),
      },
    };
  }

  async all<T = Record<string, unknown>>(): Promise<D1Result<T>> {
    const rows = this.db.prepare(this.sql).all(...this.params) as T[];
    return { success: true, results: rows, meta: {} };
  }
}

class NodeD1Database implements D1Database {
  constructor(private readonly db: DatabaseSync) {}

  prepare(sql: string): D1Statement {
    return new NodeD1Statement(this.db, sql);
  }

  async batch<T = Record<string, unknown>>(
    statements: D1Statement[],
  ): Promise<Array<D1Result<T>>> {
    this.db.exec("BEGIN");
    try {
      const results: Array<D1Result<T>> = [];
      for (const statement of statements) results.push(await statement.run<T>());
      this.db.exec("COMMIT");
      return results;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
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

function productRecord(overrides: Partial<ProductRecord> & Pick<ProductRecord, "sku" | "external_id" | "name">): ProductRecord {
  return {
    sku: overrides.sku,
    external_id: overrides.external_id,
    name: overrides.name,
    brand: overrides.brand ?? "МИФ",
    category: overrides.category ?? "books",
    url: overrides.url ?? "https://example.test/x",
    weight_g: overrides.weight_g ?? null,
    price: overrides.price ?? 300,
    old_price: overrides.old_price ?? null,
    in_stock: overrides.in_stock ?? false,
    stock: overrides.stock ?? null,
    rating: overrides.rating ?? null,
    reviews_count: overrides.reviews_count ?? null,
    tags: overrides.tags ?? [],
    merchant_sku: overrides.merchant_sku ?? null,
    rating_q: overrides.rating_q ?? null,
    sourness: overrides.sourness ?? null,
    saturation: overrides.saturation ?? null,
    description_short: overrides.description_short ?? null,
    image_url: overrides.image_url ?? null,
    attributes: overrides.attributes ?? null,
    stock_level: overrides.stock_level ?? null,
  };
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

function asDailyRow(db: DatabaseSync, date: string): DailyMetricLike {
  const row = metricRow(db, "shop", "91", "all", "day", date);
  if (!row) throw new Error(`Нет day-метрик за ${date}`);
  return row as unknown as DailyMetricLike;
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
      "shop 1, D8: carry-окно 13 дней — «тихие» ebook/C (D1) ещё видны",
      mifShopD8?.["product_count"] ?? null,
      4,
    );
    await rollupDay(executor, D15);
    const mifShopD15 = metricRow(db, "shop", "91", "all", "day", D15);
    check(
      "shop 1, D15: граница carry 13 дней — снимки D1 выпали, A(D3)+B(D8) живы",
      mifShopD15?.["product_count"] ?? null,
      2,
    );

    console.log("\n3) Дневные метрики за 7/30-дневный интервал (KPI дашборда)");
    const d1 = asDailyRow(db, D1);
    const d3 = asDailyRow(db, D3);
    const d8 = asDailyRow(db, D8);
    const d15 = asDailyRow(db, D15);
    const week = summarizeDailyRange([d1, d3]);
    check("7 дней: product_count последнего дня", week.productCount, 4);
    check("7 дней: price_start первого дня", week.priceStart, 200);
    check("7 дней: price_end последнего дня", week.priceEnd, 276.25);
    check("7 дней: price_change_pct (276.25-200)/200", week.priceChangePct, 38.13);
    check("7 дней: reviews_delta сумма (120-60)", week.reviewsDelta, 60);
    check("7 дней: sales_estimate сумма", week.salesEstimate, 2);
    check("7 дней: sales_gmv_estimate сумма", week.salesGmvEstimate, 1010);
    check(
      "7 дней: avg_price взвешен по product_count",
      week.avgPrice,
      (200 * 3 + 276.25 * 4) / 7,
    );

    const month = summarizeDailyRange([d1, d3, d8, d15]);
    check("30 дней: product_count последнего дня", month.productCount, 2);
    check("30 дней: price_end последнего дня", month.priceEnd, 352.5);
    check("30 дней: price_change_pct (352.5-200)/200", month.priceChangePct, 76.25);
    check("30 дней: reviews_delta сумма (60+0+0)", month.reviewsDelta, 60);
    check("30 дней: sales_estimate сумма", month.salesEstimate, 2);
    check(
      "30 дней: avg_price взвешен по product_count",
      month.avgPrice,
      (200 * 3 + 276.25 * 4 + 276.25 * 4 + 352.5 * 2) / 13,
    );

    // Пул без товаров пишет product_count=0/reviews_total=0 — такая базовая
    // строка не должна завышать дельту первого дня.
    const emptyBaseline: DailyMetricLike = {
      ...d1,
      period_key: "2026-11-30",
      product_count: 0,
      reviews_total: 0,
      reviews_delta: 0,
    };
    const withEmptyBaseline = summarizeDailyRange([d1, d3], emptyBaseline);
    check(
      "usableBaseline: пустая база игнорируется, дельта = 120-60",
      withEmptyBaseline.reviewsDelta,
      60,
    );

    // Fallback «1 день»: до ночного cron сегодняшний день пуст, интервал
    // сдвигается на MAX(period_key); проверяем сам расчёт диапазона.
    const latestDay = db
      .prepare(
        `SELECT MAX(period_key) AS latest FROM aggregated_metrics
          WHERE scope_type = 'shop' AND scope_ref = '91' AND stock_filter = 'all'
            AND period_type = 'day'`,
      )
      .get() as { latest: string | null };
    check("fallback 1d: последний доступный день", latestDay.latest, D15);
    const oneDay = resolveRange({ to: latestDay.latest ?? D15, preset: "1d" });
    check("fallback 1d: интервал схлопывается в последний день", {
      from: oneDay.from,
      to: oneDay.to,
      rangeDays: oneDay.rangeDays,
    }, { from: D15, to: D15, rangeDays: 1 });

    // Ровно 30 строк: суммы и «последний день» не зависят от количества строк.
    const syntheticRows: DailyMetricLike[] = Array.from({ length: 30 }, (_, index) => ({
      period_key: `2026-01-${String(index + 1).padStart(2, "0")}`,
      product_count: 10,
      avg_price: 100 + index,
      avg_price_per_kg: 1000 + index,
      discount_depth_pct: 5,
      min_price: 100 + index,
      max_price: 100 + index,
      in_stock_pct: 80,
      discount_sku_pct: 10,
      avg_rating: 4.5,
      reviews_total: 100 + index * 2,
      reviews_delta: 0,
      sales_estimate: 1,
      sales_gmv_estimate: 10,
    }));
    const synthetic = summarizeDailyRange(syntheticRows);
    check("30 строк: product_count последнего дня", synthetic.productCount, 10);
    check("30 строк: reviews_delta (158-100)", synthetic.reviewsDelta, 58);
    check("30 строк: sales_estimate сумма", synthetic.salesEstimate, 30);
    check("30 строк: sales_gmv_estimate сумма", synthetic.salesGmvEstimate, 300);
    check("30 строк: price_change_pct (129-100)/100", synthetic.priceChangePct, 29);
    check(
      "30 строк: avg_price взвешен по product_count",
      synthetic.avgPrice,
      (Array.from({ length: 30 }, (_, index) => (100 + index) * 10).reduce((a, b) => a + b, 0)) /
        (30 * 10),
    );

    console.log("\n4) SQL дельта-снимков: JOIN к последнему снимку (как в ingest)");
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

    console.log("\n5) Watermark guard: payload_date + job_state");
    check("maxOkIngestFinishedAt(D3)", await maxOkIngestFinishedAt(executor, D3), "2026-12-03T01:15:00.000Z");
    check("maxOkIngestFinishedAt(пустая дата) = ''", await maxOkIngestFinishedAt(executor, D15), "");
    check("getJobState до записи = null", await getJobState(executor, "day:2026-12-03"), null);
    await setJobState(executor, "day:2026-12-03", "2026-12-03T01:15:00.000Z");
    check("getJobState после записи", await getJobState(executor, "day:2026-12-03"), "2026-12-03T01:15:00.000Z");
    await setJobState(executor, "day:2026-12-03", "2026-12-03T02:00:00.000Z");
    check("setJobState идемпотентен по ключу", await getJobState(executor, "day:2026-12-03"), "2026-12-03T02:00:00.000Z");

    console.log("\n6) Отсечение in_stock=false: новинка пропущена, существующий SKU зафиксирован");
    const d1Gateway = new NodeD1Database(db);
    const beforeProducts = Number(
      (db.prepare("SELECT COUNT(*) AS n FROM products WHERE shop_id = 91").get() as { n: number }).n,
    );
    const newOutOfStock = productRecord({
      sku: "mif:new-oos",
      external_id: "mif:new-oos",
      name: "Новая мертвая книга",
      in_stock: false,
      stock: 0,
      price: 450,
    });
    const existingOutOfStock = productRecord({
      sku: "mif:book-a:ebook",
      external_id: "mif:book-a",
      name: "Книга A (электронная)",
      in_stock: false,
      stock: null,
      price: 300,
      reviews_count: 40,
    });
    const ingestPayload: IngestPayload = {
      shop: "mifx",
      collected_at: `${D4}T10:00:00.000Z`,
      source: "cli",
      full: false,
      is_final: true,
      products: [newOutOfStock, existingOutOfStock],
    };
    const ingestResult = await ingestBatch(d1Gateway, ingestPayload);
    check("ingest: skipped_out_of_stock", ingestResult.skipped_out_of_stock, 1);
    check("ingest: created (новинка не создана)", ingestResult.created, 0);
    check("ingest: snapshots_upserted (переход существующего SKU)", ingestResult.snapshots_upserted, 1);
    const afterProducts = Number(
      (db.prepare("SELECT COUNT(*) AS n FROM products WHERE shop_id = 91").get() as { n: number }).n,
    );
    check("ingest: products не выросло", afterProducts, beforeProducts);
    const newProductRows = Number(
      (
        db
          .prepare("SELECT COUNT(*) AS n FROM products WHERE shop_id = 91 AND sku = 'mif:new-oos'")
          .get() as { n: number }
      ).n,
    );
    check("ingest: product для новинки отсутствует", newProductRows, 0);
    const newSnapshotRows = Number(
      (
        db
          .prepare(
            `SELECT COUNT(*) AS n
               FROM daily_snapshots ds
               JOIN products p ON p.id = ds.product_id
              WHERE p.shop_id = 91 AND p.sku = 'mif:new-oos'`,
          )
          .get() as { n: number }
      ).n,
    );
    check("ingest: снимок новинки отсутствует", newSnapshotRows, 0);
    const transition = db
      .prepare("SELECT in_stock FROM daily_snapshots WHERE product_id = 92 AND date = ?")
      .get(D4) as { in_stock: number } | undefined;
    check("ingest: существующий SKU зафиксировал переход в out_of_stock", transition?.in_stock ?? null, 0);

    console.log("\n7) Делистинг по отсутствию свежих снимков (14 дней)");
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

    console.log("\n8) TTL-кэш справочников (1 час)");
    let now = 0;
    let loads = 0;
    const cache = new TtlCache<string>({ ttlSeconds: 3600, now: () => now });
    const loader = async (): Promise<string> => {
      loads += 1;
      return `value-${loads}`;
    };
    check("TTL: первый вызов грузит", await cache.get("categories:1", loader), "value-1");
    check("TTL: повторный вызов из кэша", await cache.get("categories:1", loader), "value-1");
    check("TTL: loader вызван один раз", loads, 1);
    now = 3_600_000 - 1;
    check("TTL: за миллисекунду до истечения — кэш", await cache.get("categories:1", loader), "value-1");
    now = 3_600_000;
    check("TTL: ровно через час — перезагрузка", await cache.get("categories:1", loader), "value-2");
    check("TTL: loader вызван дважды", loads, 2);

    console.log("\n9) Клиентский state-файл .json.gz (GitHub Actions)");
    const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "ingest-state-"));
    try {
      const stateFile = path.join(stateDir, ".cache", "state-mif.json.gz");
      const base = productRecord({
        sku: "mif:book-a:ebook",
        external_id: "mif:book-a",
        name: "Книга A (электронная)",
        price: 300,
        in_stock: true,
      });
      const state = emptyState();
      updateStateForChunk(state, [base], D1);
      writeState(stateFile, state);

      const gzipMagic = fs.readFileSync(stateFile);
      check("state: файл gzip (1f 8b)", [gzipMagic[0], gzipMagic[1]], [0x1f, 0x8b]);
      const restored = readState(stateFile);
      check("state: round-trip sku/hash", restored.skus[base.sku]?.h, recordHash(base));
      check("state: round-trip дата heartbeat", restored.skus[base.sku]?.d, D1);

      check(
        "state: неизменный SKU пропущен через 6 дней",
        filterByState([base], restored, "2026-12-07", false),
        { toSend: [], skipped: [base] },
      );
      check(
        "state: heartbeat через 7 дней — отправляем",
        filterByState([base], restored, "2026-12-08", false).toSend.length,
        1,
      );
      const changed = { ...base, price: 999 };
      check(
        "state: изменённый хэш — отправляем",
        filterByState([changed], restored, "2026-12-02", false).toSend.length,
        1,
      );
      check(
        "state: --force-full отправляет всё",
        filterByState([base], restored, "2026-12-02", true).toSend.length,
        1,
      );

      const oos = productRecord({
        sku: "mif:book-new",
        external_id: "mif:book-new",
        name: "Новинка",
        in_stock: false,
      });
      const inStock = { ...oos, in_stock: true };
      const oosState = emptyState();
      updateStateForChunk(oosState, [oos], D1);
      check(
        "state: появление in_stock=true меняет хэш и товар уходит",
        filterByState([inStock], oosState, D2, false).toSend.length,
        1,
      );
      check(
        "state: мёртвый SKU пропущен через 26 дней",
        filterByState([oos], oosState, "2026-12-27", false).toSend.length,
        0,
      );
      check(
        "state: мёртвый heartbeat через 27 дней — отправляем",
        filterByState([oos], oosState, "2026-12-28", false).toSend.length,
        1,
      );

      pruneState(restored, [base.sku]);
      check("state: prune оставляет только текущий каталог", Object.keys(restored.skus), [base.sku]);
    } finally {
      fs.rmSync(stateDir, { recursive: true, force: true });
    }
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
    console.log("ПРОВЕРКА ПРОЙДЕНА: все инварианты сверхлёгкой архитектуры выполняются");
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
