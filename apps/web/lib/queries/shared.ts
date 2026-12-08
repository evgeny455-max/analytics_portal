import { REFERENCE_CACHE_TTL_SECONDS, TtlCache } from "@analytics/shared";
import { getDb, type D1Database } from "@/lib/d1";
import { caffeineBucket, normalizeProcessing, normalizeRoast } from "@/lib/product-attrs";
import type { CategoryOption, ProductSlices, ShopRow, SliceOption } from "./types";

/**
 * Справочники фильтров кэшируются в памяти изолята Worker на 1 час:
 * переключение дат в календаре и пресетов интервала не должно повторно
 * читать categories/product_tags/products. TTL-кэш общий на изолят.
 */
const referenceCache = new TtlCache<unknown>({
  ttlSeconds: REFERENCE_CACHE_TTL_SECONDS,
});

function cacheReference<T>(key: string, loader: () => Promise<T>): Promise<T> {
  return referenceCache.get(key, loader) as Promise<T>;
}

/** Для тестов/диагностики: сбросить справочный кэш. */
export function clearReferenceCache(): void {
  referenceCache.clear();
}

function capitalize(value: string): string {
  return value.length > 0 ? value[0]!.toLocaleUpperCase("ru") + value.slice(1) : value;
}

function bump(map: Map<string, { label: string; count: number }>, value: string | null, label?: string): void {
  if (!value) return;
  const current = map.get(value);
  if (current) current.count += 1;
  else map.set(value, { label: label ?? value, count: 1 });
}

function toOptions(map: Map<string, { label: string; count: number }>): SliceOption[] {
  return [...map.entries()]
    .map(([value, { label, count }]) => ({ value, label, count }))
    .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label, "ru"));
}

export async function listShops(db: D1Database = getDb()): Promise<ShopRow[]> {
  const result = await db
    .prepare(
      `SELECT id, slug, name, base_url, legal_info, has_stock_data
         FROM shops
        WHERE is_active = 1
        ORDER BY name`,
    )
    .all<ShopRow>();
  return result.results ?? [];
}

export async function getShop(slug: string, db: D1Database = getDb()): Promise<ShopRow | null> {
  const row = await db
    .prepare(
      `SELECT id, slug, name, base_url, legal_info, has_stock_data
         FROM shops
        WHERE slug = ? AND is_active = 1
        LIMIT 1`,
    )
    .bind(slug)
    .first<ShopRow>();
  return row ?? null;
}

export async function listCategories(shopId: number, db: D1Database = getDb()): Promise<CategoryOption[]> {
  return cacheReference(`categories:${shopId}`, async () => {
    const result = await db
      .prepare(
        `SELECT c.id, c.slug AS value, c.name AS label, COUNT(p.id) AS count
           FROM categories c
           LEFT JOIN products p
             ON p.category_id = c.id AND p.is_current = 1 AND p.is_active = 1
          WHERE c.shop_id = ?
          GROUP BY c.id, c.slug, c.name, c.sort_order
          ORDER BY c.sort_order, c.name`,
      )
      .bind(shopId)
      .all<{ id: number; value: string; label: string; count: number }>();
    return (result.results ?? []).map((row) => ({
      id: Number(row.id),
      value: row.value,
      label: row.label,
      count: Number(row.count ?? 0),
    }));
  });
}

interface SliceRow {
  region_norm: string | null;
  region_raw: string | null;
  country: string | null;
  roast_norm: string | null;
  roast_raw: string | null;
  processing_norm: string | null;
  processing_raw: string | null;
  caffeine_raw: string | null;
  is_decaf: number;
}

/**
 * Справочники значений для срезов — по текущим кофейным SKU.
 * Нормализация выполняется в JS, чтобы не дублировать CASE в SQL
 * и корректно работать с кириллическим регистром.
 */
export async function loadProductSlices(
  shopId: number,
  db: D1Database = getDb(),
): Promise<ProductSlices> {
  return cacheReference(`slices:${shopId}`, async () => {
    const result = await db
      .prepare(
        `SELECT
         json_extract(p.attributes, '$."Регион (норм.)"') AS region_norm,
         json_extract(p.attributes, '$."Регион"') AS region_raw,
         json_extract(p.attributes, '$."Страна"') AS country,
         json_extract(p.attributes, '$."Обжарка (норм.)"') AS roast_norm,
         json_extract(p.attributes, '$."Степень обжарки"') AS roast_raw,
         json_extract(p.attributes, '$."Обработка (норм.)"') AS processing_norm,
         json_extract(p.attributes, '$."Способ обработки"') AS processing_raw,
         json_extract(p.attributes, '$."Содержание кофеина"') AS caffeine_raw,
         EXISTS (
           SELECT 1 FROM product_tags dt
            WHERE dt.product_id = p.id AND dt.tag = 'decaf'
         ) AS is_decaf
       FROM products p
       JOIN categories c ON c.id = p.category_id
      WHERE p.shop_id = ? AND p.is_current = 1 AND p.is_active = 1 AND c.slug = 'coffee'`,
    )
    .bind(shopId)
    .all<SliceRow>();

  const regions = new Map<string, { label: string; count: number }>();
  const roasts = new Map<string, { label: string; count: number }>();
  const processings = new Map<string, { label: string; count: number }>();
  const caffeine = new Map<string, { label: string; count: number }>();

  for (const row of result.results ?? []) {
    const regionRaw = (row.region_norm ?? row.region_raw ?? row.country ?? "")
      .replace(/\s+/g, " ")
      .trim()
      .toLocaleLowerCase("ru");
    bump(regions, regionRaw, capitalize(regionRaw));

    const roast = normalizeRoast(row.roast_norm ?? row.roast_raw);
    bump(roasts, roast, roast ?? undefined);

    const processing = normalizeProcessing(row.processing_norm ?? row.processing_raw);
    bump(processings, processing, processing ?? undefined);

    const caffeineValue = caffeineBucket(
      row.caffeine_raw ? { "Содержание кофеина": row.caffeine_raw } : {},
      Number(row.is_decaf) === 1,
    );
    bump(caffeine, caffeineValue, caffeineValue ?? undefined);
  }

    return {
      regions: toOptions(regions),
      roasts: toOptions(roasts),
      processings: toOptions(processings),
      caffeine: toOptions(caffeine),
    };
  });
}

export async function listTags(shopId: number, db: D1Database = getDb()): Promise<SliceOption[]> {
  return cacheReference(`tags:${shopId}`, async () => {
    const result = await db
      .prepare(
        `SELECT t.tag AS value, t.tag_label AS label, COUNT(*) AS count
           FROM product_tags t
           JOIN products p ON p.id = t.product_id
          WHERE p.shop_id = ? AND p.is_current = 1 AND p.is_active = 1
          GROUP BY t.tag, t.tag_label
          ORDER BY count DESC, t.tag`,
      )
      .bind(shopId)
      .all<{ value: string; label: string; count: number }>();
    return (result.results ?? []).map((row) => ({
      value: row.value,
      label: row.label || row.value,
      count: Number(row.count ?? 0),
    }));
  });
}

/**
 * Магазины с кофейным ассортиментом (один запрос на все): UI прячет
 * разрезы «Регион/Кофеин/Обжарка/Обработка» для магазинов без кофе —
 * раньше у МИФа, Гельтека и Мойчая висели пустые селекторы «(0)»
 * (аудит 3.1). Заодно понимает, стоит ли сбрасывать срез при
 * переключении магазина.
 */
export async function listCoffeeShopIds(db: D1Database = getDb()): Promise<number[]> {
  return cacheReference("coffee-shop-ids", async () => {
    const result = await db
      .prepare(
        `SELECT DISTINCT p.shop_id AS shop_id
           FROM products p
           JOIN categories c ON c.id = p.category_id
          WHERE p.is_current = 1 AND p.is_active = 1 AND c.slug = 'coffee'`,
      )
      .all<{ shop_id: number }>();
    return (result.results ?? []).map((row) => Number(row.shop_id));
  });
}
