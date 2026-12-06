import { getDb, type D1Database } from "@/lib/d1";
import {
  orderedAttributes,
  parseAttributes,
  processingOf,
  qGradeOf,
  regionOf,
  roastOf,
  tagsWithLabels,
} from "@/lib/product-attrs";
import { getShop, listCategories, listTags, loadProductSlices } from "./shared";
import { PROCESSING_SQL, REGION_SQL, ROAST_SQL } from "./scope-sql";
import type {
  ProductDetail,
  ProductFilterOptions,
  ProductHistoryPoint,
  ProductListItem,
  ProductListParams,
  ProductListResult,
  ProductSort,
  SortDirection,
  StockFilter,
} from "./types";

interface ProductRow {
  id: number;
  sku: string;
  external_id: string;
  name: string;
  brand: string | null;
  url: string;
  weight_g: number | null;
  image_url: string | null;
  description_short: string | null;
  rating_q: number | null;
  sourness: number | null;
  saturation: number | null;
  attributes: string | null;
  category_slug: string;
  category_name: string;
  price: number | null;
  old_price: number | null;
  in_stock: number | null;
  stock_level: string | null;
  rating: number | null;
  reviews_count: number | null;
  snapshot_date: string | null;
  tag_list: string | null;
}

const PRODUCT_SELECT = `SELECT
  p.id, p.sku, p.external_id, p.name, p.brand, p.url, p.weight_g,
  p.image_url, p.description_short, p.rating_q, p.sourness, p.saturation,
  p.attributes,
  c.slug AS category_slug, c.name AS category_name,
  ds.price, ds.old_price, ds.in_stock, ds.stock_level, ds.rating,
  ds.reviews_count, ds.date AS snapshot_date,
  (
    SELECT GROUP_CONCAT(t.tag, char(31))
      FROM product_tags t
     WHERE t.product_id = p.id
  ) AS tag_list
FROM products p
JOIN categories c ON c.id = p.category_id
LEFT JOIN daily_snapshots ds
  ON ds.product_id = p.id
 AND ds.date = (
   SELECT MAX(s2.date) FROM daily_snapshots s2 WHERE s2.product_id = p.id
 )`;

function parseSort(value: string | undefined): ProductSort {
  const allowed: ProductSort[] = ["name", "price", "reviews", "rating", "discount"];
  return allowed.includes(value as ProductSort) ? (value as ProductSort) : "reviews";
}

function parseDirection(value: string | undefined): SortDirection {
  return value === "asc" ? "asc" : "desc";
}

function parseStock(value: string | undefined): StockFilter {
  return value === "in" || value === "out" ? value : "all";
}

function toNumber(value: string | null, fallback: number): number {
  if (value == null || value === "") return fallback;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

const PAGE_SIZES = [10, 20, 50, 100] as const;

function parsePageSize(value: string | undefined): number {
  const parsed = Math.trunc(toNumber(value ?? null, 10));
  return (PAGE_SIZES as readonly number[]).includes(parsed) ? parsed : 10;
}

export function parseProductListParams(
  searchParams: Record<string, string | string[] | undefined>,
): Omit<ProductListParams, "shopSlug"> {
  const single = (value: string | string[] | undefined): string =>
    Array.isArray(value) ? (value[0] ?? "") : (value ?? "");
  const page = Math.max(1, Math.min(10_000, Math.trunc(toNumber(single(searchParams.page), 1))));
  const minQ = single(searchParams.min_q);
  return {
    q: single(searchParams.q).slice(0, 100),
    category: single(searchParams.category).slice(0, 80),
    stock: parseStock(single(searchParams.stock)),
    tag: single(searchParams.tag).slice(0, 80),
    minQ: minQ ? Math.max(0, Math.min(100, Math.trunc(toNumber(minQ, 0)))) : null,
    roast: single(searchParams.roast).slice(0, 120),
    processing: single(searchParams.processing).slice(0, 120),
    region: single(searchParams.region).slice(0, 120),
    sort: parseSort(single(searchParams.sort)),
    dir: parseDirection(single(searchParams.dir)),
    page,
    pageSize: parsePageSize(single(searchParams.page_size)),
  };
}

function searchVariants(query: string): string[] {
  const trimmed = query.trim();
  if (!trimmed) return [];
  const variants = new Set<string>([trimmed]);
  variants.add(trimmed.toLocaleUpperCase("ru"));
  variants.add(trimmed[0]!.toLocaleUpperCase("ru") + trimmed.slice(1));
  return [...variants];
}

function buildWhere(params: ProductListParams, shopId: number): { sql: string; values: Array<string | number> } {
  const clauses: string[] = [
    "p.shop_id = ?",
    "p.is_current = 1",
    "p.is_active = 1",
  ];
  const values: Array<string | number> = [shopId];

  const variants = searchVariants(params.q);
  if (variants.length > 0) {
    const searchClause = variants
      .map(() => "(p.name LIKE ? OR p.sku LIKE ? OR COALESCE(p.brand, '') LIKE ?)")
      .join(" OR ");
    clauses.push(`(${searchClause})`);
    for (const variant of variants) {
      const like = `%${variant}%`;
      values.push(like, like, like);
    }
  }

  if (params.category) {
    clauses.push("c.slug = ?");
    values.push(params.category);
  }
  if (params.stock === "in") clauses.push("ds.in_stock = 1");
  if (params.stock === "out") clauses.push("ds.in_stock = 0");
  if (params.tag) {
    clauses.push(
      "EXISTS (SELECT 1 FROM product_tags ft WHERE ft.product_id = p.id AND ft.tag = ?)",
    );
    values.push(params.tag);
  }
  if (params.minQ != null) {
    clauses.push(
      `COALESCE(p.rating_q, CAST(json_extract(p.attributes, '$."Оценка Q-грейдера"') AS INTEGER), 0) >= ?`,
    );
    values.push(params.minQ);
  }
  if (params.roast) {
    clauses.push(`${ROAST_SQL} = ?`);
    values.push(params.roast);
  }
  if (params.processing) {
    clauses.push(`${PROCESSING_SQL} = ?`);
    values.push(params.processing);
  }
  if (params.region) {
    clauses.push(`${REGION_SQL} = ?`);
    values.push(params.region);
  }

  return { sql: clauses.join(" AND "), values };
}

function orderBy(sort: ProductSort, dir: SortDirection): string {
  const direction = dir === "asc" ? "ASC" : "DESC";
  switch (sort) {
    case "name":
      return `p.name ${direction}, p.sku ASC`;
    case "price":
      return `COALESCE(ds.price, 0) ${direction}, p.name ASC`;
    case "rating":
      return `COALESCE(ds.rating, 0) ${direction}, p.name ASC`;
    case "discount":
      return `CASE
                WHEN ds.old_price IS NOT NULL AND ds.old_price > ds.price
                THEN (ds.old_price - ds.price) * 1.0 / ds.old_price
                ELSE 0
              END ${direction}, p.name ASC`;
    case "reviews":
    default:
      return `COALESCE(ds.reviews_count, 0) ${direction}, p.name ASC`;
  }
}

function mapProductRow(row: ProductRow): ProductListItem {
  const attributes = parseAttributes(row.attributes);
  const tags = (row.tag_list ?? "")
    .split(String.fromCharCode(31))
    .map((tag) => tag.trim())
    .filter(Boolean);
  const price = row.price;
  const oldPrice = row.old_price;
  return {
    id: row.id,
    sku: row.sku,
    externalId: row.external_id,
    name: row.name,
    brand: row.brand,
    url: row.url,
    weightG: row.weight_g,
    categorySlug: row.category_slug,
    categoryName: row.category_name,
    price,
    oldPrice,
    inStock: Number(row.in_stock ?? 0) === 1,
    stockLevel: row.stock_level,
    rating: row.rating,
    reviewsCount: row.reviews_count,
    snapshotDate: row.snapshot_date,
    imageUrl: row.image_url,
    descriptionShort: row.description_short,
    qGrade: qGradeOf(attributes, row.rating_q),
    sourness: row.sourness,
    saturation: row.saturation,
    region: regionOf(attributes),
    roast: roastOf(attributes),
    processing: processingOf(attributes),
    caffeine: attributes["Содержание кофеина"] ?? null,
    roaster: attributes["Ростер для обжарки"] ?? null,
    altitude: attributes["Высота произрастания"] ?? null,
    variety: attributes["Разновидность"] ?? null,
    tags: tagsWithLabels(tags),
    discountPct:
      price != null && oldPrice != null && oldPrice > price
        ? ((oldPrice - price) / oldPrice) * 100
        : null,
  };
}

async function loadFilterOptions(shopId: number, db: D1Database): Promise<ProductFilterOptions> {
  const [categories, tags, slices] = await Promise.all([
    listCategories(shopId, db),
    listTags(shopId, db),
    loadProductSlices(shopId, db),
  ]);
  return { categories, tags, slices };
}

export async function getProductList(
  params: ProductListParams,
  db: D1Database = getDb(),
): Promise<ProductListResult | null> {
  const shop = await getShop(params.shopSlug, db);
  if (!shop) return null;

  const where = buildWhere(params, shop.id);
  const [countResult, rowsResult, filters] = await Promise.all([
    db
      .prepare(
        `SELECT COUNT(*) AS total
           FROM products p
           JOIN categories c ON c.id = p.category_id
           LEFT JOIN daily_snapshots ds
             ON ds.product_id = p.id
            AND ds.date = (
              SELECT MAX(s2.date) FROM daily_snapshots s2 WHERE s2.product_id = p.id
            )
          WHERE ${where.sql}`,
      )
      .bind(...where.values)
      .first<{ total: number }>(),
    db
      .prepare(
        `${PRODUCT_SELECT}
          WHERE ${where.sql}
          ORDER BY ${orderBy(params.sort, params.dir)}
          LIMIT ? OFFSET ?`,
      )
      .bind(...where.values, params.pageSize, (params.page - 1) * params.pageSize)
      .all<ProductRow>(),
    loadFilterOptions(shop.id, db),
  ]);

  const total = Number(countResult?.total ?? 0);
  return {
    rows: (rowsResult.results ?? []).map(mapProductRow),
    total,
    page: params.page,
    pageSize: params.pageSize,
    pageCount: Math.max(1, Math.ceil(total / params.pageSize)),
    filters,
  };
}

export async function getProductDetail(
  shopSlug: string,
  sku: string,
  db: D1Database = getDb(),
): Promise<ProductDetail | null> {
  const shop = await getShop(shopSlug, db);
  if (!shop) return null;

  const row = await db
    .prepare(
      `${PRODUCT_SELECT}
        WHERE p.shop_id = ? AND p.is_current = 1 AND p.sku = ?
        LIMIT 1`,
    )
    .bind(shop.id, sku)
    .first<ProductRow>();
  if (!row) return null;

  const historyResult = await db
    .prepare(
      `SELECT date, price, old_price, in_stock, rating, reviews_count
         FROM daily_snapshots
        WHERE product_id = ?
        ORDER BY date ASC`,
    )
    .bind(row.id)
    .all<{
      date: string;
      price: number;
      old_price: number | null;
      in_stock: number;
      rating: number | null;
      reviews_count: number | null;
    }>();

  const history: ProductHistoryPoint[] = (historyResult.results ?? []).map((point) => ({
    date: point.date,
    price: point.price,
    oldPrice: point.old_price,
    inStock: Number(point.in_stock) === 1,
    rating: point.rating,
    reviewsCount: point.reviews_count,
  }));

  return {
    product: mapProductRow(row),
    attributes: orderedAttributes(parseAttributes(row.attributes)),
    history,
  };
}
