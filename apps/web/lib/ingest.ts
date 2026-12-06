import {
  CATEGORY_LABELS,
  TAG_LABELS,
  type CategorySlug,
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

/** Лимит bound-параметров D1 — 100, поэтому SKU в SELECT пачками по 90. */
const SELECT_SKU_CHUNK = 90;
/** Размер группы товаров: ограничивает размер одного db.batch(). */
const GROUP_SIZE = 100;

/**
 * Аудит H5: все записи группы (продукты + теги + снимки) — в ОДНОМ
 * атомарном db.batch(). Идентификаторы новых версий не нужны в JS:
 * теги и снимки ссылаются на текущую версию через скалярный подзапрос
 * по (shop_id, sku) — индекс idx_products_current_sku.
 */
const CURRENT_ID_SQL = `(SELECT id FROM products WHERE shop_id = ? AND is_current = 1 AND sku = ?)`;

const PRODUCT_INSERT_SQL = `INSERT INTO products (
  shop_id, category_id, sku, external_id, name, brand, url, weight_g,
  image_url, merchant_sku, rating_q, sourness, saturation, description_short, attributes,
  valid_from, is_current, first_seen_at, last_seen_at, is_active
) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, 1)`;

const PRODUCT_UPDATE_INPLACE_SQL = `UPDATE products
    SET category_id = ?, external_id = ?, name = ?, brand = ?, url = ?, weight_g = ?,
        image_url = ?, merchant_sku = ?, rating_q = ?, sourness = ?, saturation = ?,
        description_short = ?, attributes = ?, last_seen_at = MAX(last_seen_at, ?), is_active = 1,
        updated_at = datetime('now')
  WHERE id = ?`;

interface ProductRow {
  id: number;
  sku: string;
  external_id: string;
  name: string;
  brand: string | null;
  url: string;
  weight_g: number | null;
  image_url: string | null;
  merchant_sku: string | null;
  rating_q: number | null;
  sourness: number | null;
  saturation: number | null;
  description_short: string | null;
  attributes: string | null;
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
    // Аудит M10: дубликаты пишутся в warnings, но НЕ понижают статус прогона.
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
            SET status = 'ok', finished_at = ?, pages_fetched = ?,
                products_created = ?, products_updated = ?,
                snapshots_upserted = ?, errors = ?
          WHERE id = ?`,
      )
      .bind(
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
        // Аудит M2: названия — единый источник @analytics/shared
        .bind(
          shopId,
          slug,
          CATEGORY_LABELS[slug as CategorySlug] ?? slug,
          (index + 1) * 10,
        ),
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
        `SELECT id, sku, external_id, name, brand, url, weight_g, image_url,
                merchant_sku, rating_q, sourness, saturation, description_short, attributes,
                category_id, valid_from, first_seen_at
           FROM products
          WHERE shop_id = ? AND is_current = 1 AND sku IN (${placeholders(skuChunk.length)})`,
      )
      .bind(shopId, ...skuChunk)
      .all<ProductRow>();
    for (const row of result.results ?? []) existing.set(row.sku, row);
  }

  // 2. Один атомарный batch: справочник (SCD-2) + теги + снимки
  const statements: D1Statement[] = [];

  for (const record of group) {
    const categoryId = categoryIds.get(record.category);
    if (categoryId == null) {
      throw new IngestError("category_missing", `Категория ${record.category} не найдена`, 500);
    }

    const current = existing.get(record.sku);
    const attributesJson = record.attributes ? JSON.stringify(record.attributes) : null;

    if (!current) {
      statements.push(
        db
          .prepare(PRODUCT_INSERT_SQL)
          .bind(
            shopId,
            categoryId,
            record.sku,
            record.external_id,
            record.name,
            record.brand,
            record.url,
            record.weight_g,
            record.image_url,
            record.merchant_sku,
            record.rating_q,
            record.sourness,
            record.saturation,
            record.description_short,
            attributesJson,
            dateKey,
            dateKey,
            dateKey,
          ),
      );
      counters.created += 1;
    } else {
      // Аудит H1: новые справочные поля участвуют в SCD-2 проверке медленных атрибутов
      const changed =
        current.category_id !== categoryId ||
        current.external_id !== record.external_id ||
        current.name !== record.name ||
        (current.brand ?? null) !== (record.brand ?? null) ||
        current.url !== record.url ||
        (current.weight_g ?? null) !== (record.weight_g ?? null) ||
        (current.image_url ?? null) !== (record.image_url ?? null) ||
        (current.merchant_sku ?? null) !== (record.merchant_sku ?? null) ||
        (current.rating_q ?? null) !== (record.rating_q ?? null) ||
        (current.sourness ?? null) !== (record.sourness ?? null) ||
        (current.saturation ?? null) !== (record.saturation ?? null) ||
        (current.description_short ?? null) !== (record.description_short ?? null) ||
        (current.attributes ?? null) !== attributesJson;

      if (!changed) {
        statements.push(
          db
            .prepare(
              `UPDATE products SET last_seen_at = MAX(last_seen_at, ?), is_active = 1
                WHERE id = ?`,
            )
            .bind(dateKey, current.id),
        );
      } else {
        counters.updated += 1;

        // Корректировка в тот же день (или бэкдейт): обновляем версию на месте,
        // чтобы не создавать дубликат снимка для того же (sku, date).
        if (dateKey <= current.valid_from) {
          statements.push(
            db
              .prepare(PRODUCT_UPDATE_INPLACE_SQL)
              .bind(
                categoryId,
                record.external_id,
                record.name,
                record.brand,
                record.url,
                record.weight_g,
                record.image_url,
                record.merchant_sku,
                record.rating_q,
                record.sourness,
                record.saturation,
                record.description_short,
                attributesJson,
                dateKey,
                current.id,
              ),
          );
        } else {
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
              .prepare(PRODUCT_INSERT_SQL)
              .bind(
                shopId,
                categoryId,
                record.sku,
                record.external_id,
                record.name,
                record.brand,
                record.url,
                record.weight_g,
                record.image_url,
                record.merchant_sku,
                record.rating_q,
                record.sourness,
                record.saturation,
                record.description_short,
                attributesJson,
                dateKey,
                current.first_seen_at,
                dateKey,
              ),
          );
        }
      }
    }

    // Теги и снимки — в тот же batch; product_id через скалярный подзапрос.
    statements.push(
      db
        .prepare(`DELETE FROM product_tags WHERE product_id = ${CURRENT_ID_SQL}`)
        .bind(shopId, record.sku),
    );
    for (const tag of new Set(record.tags)) {
      statements.push(
        db
          .prepare(
            `INSERT OR IGNORE INTO product_tags (product_id, tag, tag_label)
             VALUES (${CURRENT_ID_SQL}, ?, ?)`,
          )
          .bind(shopId, record.sku, tag, TAG_LABELS[tag] ?? tag),
      );
    }
    statements.push(
      db
        .prepare(
          `INSERT INTO daily_snapshots
             (product_id, date, price, old_price, stock, stock_level, in_stock,
              rating, reviews_count)
           VALUES (${CURRENT_ID_SQL}, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT (product_id, date) DO UPDATE SET
             price = excluded.price,
             old_price = excluded.old_price,
             stock = excluded.stock,
             stock_level = excluded.stock_level,
             in_stock = excluded.in_stock,
             rating = excluded.rating,
             reviews_count = excluded.reviews_count`,
        )
        .bind(
          shopId,
          record.sku,
          dateKey,
          record.price,
          record.old_price,
          record.stock,
          record.stock_level,
          record.in_stock ? 1 : 0,
          record.rating,
          record.reviews_count,
        ),
    );
    counters.snapshots += 1;
  }

  // Аудит H5: одна атомарная транзакция на группу
  await db.batch(statements);
}
