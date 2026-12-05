import {
  TAG_LABELS,
  type IngestPayload,
  type IngestResponse,
  type ProductRecord,
} from "@analytics/shared";
import type { D1Database, D1Statement } from "./d1";

export class IngestError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status = 400,
  ) {
    super(message);
    this.name = "IngestError";
  }
}

const CATEGORY_NAMES: Record<string, string> = {
  coffee: "Кофе",
  tea: "Чай",
  accessories: "Аксессуары",
};

/** Лимит bound-параметров D1 — 100, поэтому SKU в SELECT пачками по 90. */
const SELECT_SKU_CHUNK = 90;
/** Размер группы товаров: ограничивает размер одного db.batch(). */
const GROUP_SIZE = 100;

interface ProductRow {
  id: number;
  sku: string;
  external_id: string;
  name: string;
  brand: string;
  url: string;
  weight_g: number | null;
  category_id: number;
  valid_from: string;
  first_seen_at: string;
}

interface Counters {
  created: number;
  updated: number;
  snapshots: number;
  deactivated: number;
}

function chunk<T>(items: T[], size: number): T[][] {
  const result: T[][] = [];
  for (let index = 0; index < items.length; index += size) {
    result.push(items.slice(index, index + size));
  }
  return result;
}

function placeholders(count: number): string {
  return new Array(count).fill("?").join(", ");
}

export async function ingestBatch(
  db: D1Database,
  payload: IngestPayload,
): Promise<IngestResponse> {
  const dateKey = payload.collected_at.slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateKey)) {
    throw new IngestError("invalid_date", "Некорректный collected_at", 422);
  }

  const shop = await db
    .prepare("SELECT id FROM shops WHERE slug = ?")
    .bind(payload.shop)
    .first<{ id: number }>();
  if (!shop) {
    throw new IngestError("unknown_shop", `Магазин "${payload.shop}" не найден`, 404);
  }

  const startedAt = new Date().toISOString();
  const runInsert = await db
    .prepare(
      `INSERT INTO ingest_runs (shop_id, source, status, started_at, products_seen)
       VALUES (?, ?, 'running', ?, ?)`,
    )
    .bind(shop.id, payload.source, startedAt, payload.products.length)
    .run();
  const runId = Number(runInsert.meta.last_row_id ?? 0);

  const counters: Counters = { created: 0, updated: 0, snapshots: 0, deactivated: 0 };
  const warnings: string[] = [];

  try {
    // Дедупликация SKU внутри чанка: последняя запись побеждает.
    const unique = new Map<string, ProductRecord>();
    for (const record of payload.products) {
      if (unique.has(record.sku)) {
        warnings.push(`Дубликат SKU ${record.sku}: использована последняя запись`);
      }
      unique.set(record.sku, record);
    }
    const records = [...unique.values()];

    const categoryIds = await ensureCategories(db, shop.id, records);

    for (const group of chunk(records, GROUP_SIZE)) {
      await ingestGroup(db, shop.id, categoryIds, dateKey, group, counters);
    }

    // Делистинг — только на последнем чанке полного прогона.
    // last_seen_at защищает товары, отправленные в предыдущих чанках.
    if (payload.full && payload.is_final) {
      const delisted = await db
        .prepare(
          `UPDATE products
             SET is_active = 0, updated_at = datetime('now')
           WHERE shop_id = ?
             AND is_current = 1
             AND is_active = 1
             AND last_seen_at < ?`,
        )
        .bind(shop.id, dateKey)
        .run();
      counters.deactivated = Number(delisted.meta.changes ?? 0);
    }

    await db
      .prepare(
        `UPDATE ingest_runs
            SET status = ?, finished_at = ?, pages_fetched = ?,
                products_created = ?, products_updated = ?,
                snapshots_upserted = ?, errors = ?
          WHERE id = ?`,
      )
      .bind(
        warnings.length > 0 ? "partial" : "ok",
        new Date().toISOString(),
        payload.pages_fetched ?? null,
        counters.created,
        counters.updated,
        counters.snapshots,
        warnings.length > 0 ? JSON.stringify(warnings) : null,
        runId,
      )
      .run();

    return {
      run_id: runId,
      created: counters.created,
      updated: counters.updated,
      snapshots_upserted: counters.snapshots,
      deactivated: counters.deactivated,
      warnings,
    };
  } catch (error) {
    try {
      await db
        .prepare(
          `UPDATE ingest_runs SET status = 'failed', finished_at = ?, errors = ? WHERE id = ?`,
        )
        .bind(
          new Date().toISOString(),
          JSON.stringify([{ message: error instanceof Error ? error.message : String(error) }]),
          runId,
        )
        .run();
    } catch {
      // логирование не должно скрывать исходную ошибку
    }
    throw error;
  }
}

async function ensureCategories(
  db: D1Database,
  shopId: number,
  records: ProductRecord[],
): Promise<Map<string, number>> {
  const slugs = [...new Set(records.map((record) => record.category))];

  if (slugs.length > 0) {
    const inserts = slugs.map((slug, index) =>
      db
        .prepare(
          `INSERT OR IGNORE INTO categories (shop_id, slug, name, sort_order)
           VALUES (?, ?, ?, ?)`,
        )
        .bind(shopId, slug, CATEGORY_NAMES[slug] ?? slug, (index + 1) * 10),
    );
    await db.batch(inserts);
  }

  const result = await db
    .prepare("SELECT id, slug FROM categories WHERE shop_id = ?")
    .bind(shopId)
    .all<{ id: number; slug: string }>();
  const map = new Map<string, number>();
  for (const row of result.results ?? []) map.set(row.slug, row.id);

  for (const slug of slugs) {
    if (!map.has(slug)) {
      throw new IngestError("category_failed", `Не удалось создать категорию ${slug}`, 500);
    }
  }
  return map;
}

async function ingestGroup(
  db: D1Database,
  shopId: number,
  categoryIds: Map<string, number>,
  dateKey: string,
  group: ProductRecord[],
  counters: Counters,
): Promise<void> {
  // 1. Текущие версии товаров из этой группы
  const existing = new Map<string, ProductRow>();
  for (const skuChunk of chunk(group.map((record) => record.sku), SELECT_SKU_CHUNK)) {
    const result = await db
      .prepare(
        `SELECT id, sku, external_id, name, brand, url, weight_g, category_id,
                valid_from, first_seen_at
           FROM products
          WHERE shop_id = ? AND is_current = 1 AND sku IN (${placeholders(skuChunk.length)})`,
      )
      .bind(shopId, ...skuChunk)
      .all<ProductRow>();
    for (const row of result.results ?? []) existing.set(row.sku, row);
  }

  // 2. Справочник: вставка новых SKU, обновление версий (SCD-2)
  const statements: D1Statement[] = [];
  for (const record of group) {
    const categoryId = categoryIds.get(record.category);
    if (categoryId == null) {
      throw new IngestError("category_missing", `Категория ${record.category} не найдена`, 500);
    }

    const current = existing.get(record.sku);
    if (!current) {
      statements.push(
        db
          .prepare(
            `INSERT INTO products
               (shop_id, category_id, sku, external_id, name, brand, url, weight_g,
                valid_from, is_current, first_seen_at, last_seen_at, is_active)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, 1)`,
          )
          .bind(
            shopId,
            categoryId,
            record.sku,
            record.external_id,
            record.name,
            record.brand,
            record.url,
            record.weight_g,
            dateKey,
            dateKey,
            dateKey,
          ),
      );
      counters.created += 1;
      continue;
    }

    const changed =
      current.category_id !== categoryId ||
      current.external_id !== record.external_id ||
      current.name !== record.name ||
      current.brand !== record.brand ||
      current.url !== record.url ||
      (current.weight_g ?? null) !== (record.weight_g ?? null);

    if (!changed) {
      statements.push(
        db
          .prepare(
            `UPDATE products SET last_seen_at = MAX(last_seen_at, ?), is_active = 1
              WHERE id = ?`,
          )
          .bind(dateKey, current.id),
      );
      continue;
    }

    counters.updated += 1;

    // Корректировка в тот же день (или бэкдейт): обновляем версию на месте,
    // чтобы не создавать дубликат снимка для того же (sku, date).
    if (dateKey <= current.valid_from) {
      statements.push(
        db
          .prepare(
            `UPDATE products
                SET category_id = ?, external_id = ?, name = ?, brand = ?, url = ?,
                    weight_g = ?, last_seen_at = MAX(last_seen_at, ?), is_active = 1,
                    updated_at = datetime('now')
              WHERE id = ?`,
          )
          .bind(
            categoryId,
            record.external_id,
            record.name,
            record.brand,
            record.url,
            record.weight_g,
            dateKey,
            current.id,
          ),
      );
      continue;
    }

    // SCD-2: закрываем старую версию и открываем новую.
    statements.push(
      db
        .prepare(
          `UPDATE products SET valid_to = ?, is_current = 0, updated_at = datetime('now')
            WHERE id = ?`,
        )
        .bind(dateKey, current.id),
    );
    // Снимок того же дня должен остаться один на логический SKU.
    statements.push(
      db
        .prepare("DELETE FROM daily_snapshots WHERE product_id = ? AND date = ?")
        .bind(current.id, dateKey),
    );
    statements.push(
      db
        .prepare(
          `INSERT INTO products
             (shop_id, category_id, sku, external_id, name, brand, url, weight_g,
              valid_from, is_current, first_seen_at, last_seen_at, is_active)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, 1)`,
        )
        .bind(
          shopId,
          categoryId,
          record.sku,
          record.external_id,
          record.name,
          record.brand,
          record.url,
          record.weight_g,
          dateKey,
          current.first_seen_at,
          dateKey,
        ),
    );
  }

  if (statements.length > 0) await db.batch(statements);

  // 3. Актуальные id после вставок/версионирования
  const idBySku = new Map<string, number>();
  for (const skuChunk of chunk(group.map((record) => record.sku), SELECT_SKU_CHUNK)) {
    const result = await db
      .prepare(
        `SELECT id, sku FROM products
          WHERE shop_id = ? AND is_current = 1 AND sku IN (${placeholders(skuChunk.length)})`,
      )
      .bind(shopId, ...skuChunk)
      .all<{ id: number; sku: string }>();
    for (const row of result.results ?? []) idBySku.set(row.sku, row.id);
  }

  // 4. Теги и ежедневные снимки (идемпотентный upsert по product_id + date)
  const finalStatements: D1Statement[] = [];
  for (const record of group) {
    const productId = idBySku.get(record.sku);
    if (productId == null) {
      throw new IngestError("product_missing", `Не найден product_id для ${record.sku}`, 500);
    }

    finalStatements.push(
      db.prepare("DELETE FROM product_tags WHERE product_id = ?").bind(productId),
    );
    for (const tag of new Set(record.tags)) {
      finalStatements.push(
        db
          .prepare(
            "INSERT OR IGNORE INTO product_tags (product_id, tag, tag_label) VALUES (?, ?, ?)",
          )
          .bind(productId, tag, TAG_LABELS[tag] ?? tag),
      );
    }
    finalStatements.push(
      db
        .prepare(
          `INSERT INTO daily_snapshots
             (product_id, date, price, old_price, stock, in_stock, rating, reviews_count)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT (product_id, date) DO UPDATE SET
             price = excluded.price,
             old_price = excluded.old_price,
             stock = excluded.stock,
             in_stock = excluded.in_stock,
             rating = excluded.rating,
             reviews_count = excluded.reviews_count`,
        )
        .bind(
          productId,
          dateKey,
          record.price,
          record.old_price,
          record.stock,
          record.in_stock ? 1 : 0,
          record.rating,
          record.reviews_count,
        ),
    );
    counters.snapshots += 1;
  }

  if (finalStatements.length > 0) await db.batch(finalStatements);
}
