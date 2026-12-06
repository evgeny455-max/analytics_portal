import { periodBounds, periodKey, PERIOD_TYPES, type PeriodType } from "@analytics/shared";
import { getDb, type D1Database } from "@/lib/d1";
import { parseLegalInfo } from "@/lib/legal";
import { scopeClause } from "./scope-sql";
import {
  getShop,
  listCategories,
  listShops,
  loadProductSlices,
} from "./shared";
import {
  DIMENSIONS,
  DIMENSION_LABELS,
  type ComparisonRow,
  type DashboardData,
  type Dimension,
  type KpiSummary,
  type MetricRow,
  type SeriesPoint,
  type ShopRow,
} from "./types";

export interface DashboardParams {
  shop?: string;
  dimension?: string;
  value?: string;
  period?: string;
  key?: string;
}

const SERIES_LIMIT: Record<PeriodType, number> = {
  day: 30,
  month: 18,
  quarter: 10,
  year: 8,
};

function parseDimension(value: string | undefined): Dimension {
  return DIMENSIONS.includes(value as Dimension) ? (value as Dimension) : "shop";
}

function parsePeriodType(value: string | undefined): PeriodType {
  return PERIOD_TYPES.includes(value as PeriodType) ? (value as PeriodType) : "day";
}

function num(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

async function fetchPeriodKeys(
  db: D1Database,
  scopeType: string,
  scopeRef: string,
  periodType: PeriodType,
): Promise<string[]> {
  const result = await db
    .prepare(
      `SELECT DISTINCT period_key
         FROM aggregated_metrics
        WHERE scope_type = ? AND scope_ref = ? AND period_type = ?
        ORDER BY period_key DESC
        LIMIT 60`,
    )
    .bind(scopeType, scopeRef, periodType)
    .all<{ period_key: string }>();
  return (result.results ?? []).map((row) => row.period_key);
}

async function fetchMetricRow(
  db: D1Database,
  scopeType: string,
  scopeRef: string,
  periodType: PeriodType,
  periodKeyValue: string,
): Promise<MetricRow | null> {
  return (
    (await db
      .prepare(
        `SELECT *
           FROM aggregated_metrics
          WHERE scope_type = ? AND scope_ref = ? AND period_type = ? AND period_key = ?
          LIMIT 1`,
      )
      .bind(scopeType, scopeRef, periodType, periodKeyValue)
      .first<MetricRow>()) ?? null
  );
}

async function fetchPreviousMetricRow(
  db: D1Database,
  scopeType: string,
  scopeRef: string,
  periodType: PeriodType,
  beforeKey: string,
): Promise<MetricRow | null> {
  return (
    (await db
      .prepare(
        `SELECT *
           FROM aggregated_metrics
          WHERE scope_type = ? AND scope_ref = ? AND period_type = ? AND period_key < ?
          ORDER BY period_key DESC
          LIMIT 1`,
      )
      .bind(scopeType, scopeRef, periodType, beforeKey)
      .first<MetricRow>()) ?? null
  );
}

async function fetchDiscountDepth(
  db: D1Database,
  shopId: number,
  dimension: Dimension,
  value: string,
  periodType: PeriodType,
  key: string,
): Promise<number | null> {
  const bounds = periodBounds(periodType, key);
  const scope = scopeClause(dimension, value);
  const row = await db
    .prepare(
      `SELECT AVG(
         CASE
           WHEN ds.old_price IS NOT NULL AND ds.old_price > ds.price
           THEN (ds.old_price - ds.price) * 100.0 / ds.old_price
         END
       ) AS avg_depth
         FROM daily_snapshots ds
         JOIN products p ON p.id = ds.product_id
         JOIN categories c ON c.id = p.category_id
        WHERE ds.date BETWEEN ? AND ?
          AND p.shop_id = ?
          AND p.is_current = 1
          AND ${scope.sql}`,
    )
    .bind(bounds.start, bounds.end, shopId, ...scope.params)
    .first<{ avg_depth: number | null }>();
  return num(row?.avg_depth);
}

async function fetchSeries(
  db: D1Database,
  scopeType: string,
  scopeRef: string,
  periodType: PeriodType,
  upToKey: string,
): Promise<SeriesPoint[]> {
  const result = await db
    .prepare(
      `SELECT period_key, avg_price, discount_sku_pct, in_stock_pct,
              reviews_total, reviews_delta, product_count, avg_rating
         FROM aggregated_metrics
        WHERE scope_type = ? AND scope_ref = ? AND period_type = ? AND period_key <= ?
        ORDER BY period_key DESC
        LIMIT ?`,
    )
    .bind(scopeType, scopeRef, periodType, upToKey, SERIES_LIMIT[periodType])
    .all<{
      period_key: string;
      avg_price: number | null;
      discount_sku_pct: number | null;
      in_stock_pct: number | null;
      reviews_total: number | null;
      reviews_delta: number | null;
      product_count: number;
      avg_rating: number | null;
    }>();

  const rows = (result.results ?? []).reverse();
  const points: SeriesPoint[] = [];
  for (let index = 0; index < rows.length; index += 1) {
    const row = rows[index]!;
    const previous = index > 0 ? rows[index - 1]! : null;
    const rawDelta = num(row.reviews_delta);
    const derivedDelta =
      previous && num(row.reviews_total) != null && num(previous.reviews_total) != null
        ? (num(row.reviews_total) as number) - (num(previous.reviews_total) as number)
        : null;
    points.push({
      periodKey: row.period_key,
      avgPrice: num(row.avg_price),
      discountSkuPct: num(row.discount_sku_pct),
      inStockPct: num(row.in_stock_pct),
      reviewsTotal: num(row.reviews_total),
      reviewsDelta: rawDelta != null && rawDelta !== 0 ? rawDelta : derivedDelta,
      productCount: Number(row.product_count ?? 0),
      avgRating: num(row.avg_rating),
    });
  }
  return points;
}

async function fetchComparison(
  db: D1Database,
  comparisonDimension: Dimension,
  periodType: PeriodType,
  key: string,
  categories: Array<{ value: string; label: string }>,
): Promise<ComparisonRow[]> {
  const scopeType = comparisonDimension === "shop" ? "category" : comparisonDimension;
  const result = await db
    .prepare(
      `SELECT scope_ref, product_count, avg_price, in_stock_pct,
              discount_sku_pct, avg_rating, reviews_delta
         FROM aggregated_metrics
        WHERE scope_type = ? AND period_type = ? AND period_key = ?
        ORDER BY product_count DESC
        LIMIT 12`,
    )
    .bind(scopeType, periodType, key)
    .all<{
      scope_ref: string;
      product_count: number;
      avg_price: number | null;
      in_stock_pct: number | null;
      discount_sku_pct: number | null;
      avg_rating: number | null;
      reviews_delta: number | null;
    }>();

  const labels = new Map(categories.map((category) => [category.value, category.label]));
  return (result.results ?? []).map((row) => ({
    scopeRef: row.scope_ref,
    label: labels.get(row.scope_ref) ?? row.scope_ref,
    productCount: Number(row.product_count ?? 0),
    avgPrice: num(row.avg_price),
    inStockPct: num(row.in_stock_pct),
    discountSkuPct: num(row.discount_sku_pct),
    avgRating: num(row.avg_rating),
    reviewsDelta: num(row.reviews_delta),
  }));
}

function buildKpi(
  row: MetricRow | null,
  previous: MetricRow | null,
  discountDepthPct: number | null,
  periodKeyValue: string,
): KpiSummary {
  const reviewsTotal = num(row?.reviews_total);
  const previousReviews = num(previous?.reviews_total);
  const reportedDelta = num(row?.reviews_delta);
  const reviewsDelta =
    reportedDelta != null && reportedDelta !== 0
      ? reportedDelta
      : reviewsTotal != null && previousReviews != null
        ? reviewsTotal - previousReviews
        : reportedDelta;

  const delta = reviewsDelta != null && reviewsDelta > 0 ? reviewsDelta : null;
  return {
    scopeType: row?.scope_type ?? "shop",
    scopeRef: row?.scope_ref ?? "",
    periodKey: row?.period_key ?? periodKeyValue,
    previousPeriodKey: previous?.period_key ?? null,
    productCount: Number(row?.product_count ?? 0),
    inStockPct: num(row?.in_stock_pct),
    avgPrice: num(row?.avg_price),
    priceChangePct: num(row?.price_change_pct),
    discountSkuPct: num(row?.discount_sku_pct),
    discountDepthPct,
    avgRating: num(row?.avg_rating),
    ratingDelta: num(row?.rating_delta),
    reviewsTotal,
    reviewsDelta,
    gmvLow: delta != null ? delta * 50 : null,
    gmvHigh: delta != null ? delta * 85 : null,
  };
}

function resolveDimension(
  dimension: Dimension,
  value: string,
  categories: Array<{ value: string; label: string; count: number }>,
  slices: {
    regions: Array<{ value: string; label: string; count: number }>;
    roasts: Array<{ value: string; label: string; count: number }>;
    processings: Array<{ value: string; label: string; count: number }>;
    caffeine: Array<{ value: string; label: string; count: number }>;
  },
): { value: string; label: string; scopeRef: string; scopeType: Dimension } {
  if (dimension === "shop") {
    return { value: "", label: "Все категории", scopeRef: "", scopeType: "shop" };
  }
  if (dimension === "category") {
    const selected = categories.find((item) => item.value === value) ?? categories[0];
    return {
      value: selected?.value ?? "",
      label: selected?.label ?? "Категория",
      scopeRef: selected?.value ?? "",
      scopeType: "category",
    };
  }
  const options =
    dimension === "region"
      ? slices.regions
      : dimension === "roast"
        ? slices.roasts
        : dimension === "processing"
          ? slices.processings
          : slices.caffeine;
  const selected = options.find((item) => item.value === value) ?? options[0];
  return {
    value: selected?.value ?? "",
    label: selected?.label ?? DIMENSION_LABELS[dimension],
    scopeRef: selected?.value ?? "",
    scopeType: dimension,
  };
}

/**
 * Полный срез данных для BI-дашборда: KPI, временные ряды, сравнение
 * и досье юрлица. Все запросы идут в D1 на каждый запрос страницы.
 */
export async function getDashboardData(
  params: DashboardParams,
  db: D1Database = getDb(),
): Promise<DashboardData | null> {
  const shops = await listShops(db);
  if (shops.length === 0) return null;
  const shop =
    (params.shop ? shops.find((item) => item.slug === params.shop) : null) ??
    (await getShop("tastycoffee", db)) ??
    shops[0]!;

  const [categories, slices] = await Promise.all([
    listCategories(shop.id, db),
    loadProductSlices(shop.id, db),
  ]);

  const dimension = parseDimension(params.dimension);
  const resolved = resolveDimension(dimension, params.value ?? "", categories, slices);
  let scopeType = resolved.scopeType;
  let scopeRef = scopeType === "shop" ? String(shop.id) : resolved.scopeRef;
  let scopeLabel = resolved.label;

  const periodType = parsePeriodType(params.period);
  let periodKeys = await fetchPeriodKeys(db, scopeType, scopeRef, periodType);

  // Если для выбранного среза ещё нет rollup-строк — показываем магазин целиком,
  // но оставляем подпись выбранного среза.
  if (periodKeys.length === 0 && scopeType !== "shop") {
    scopeType = "shop";
    scopeRef = String(shop.id);
    periodKeys = await fetchPeriodKeys(db, scopeType, scopeRef, periodType);
  }

  const periodKeyValue =
    params.key && periodKeys.includes(params.key)
      ? params.key
      : (periodKeys[0] ?? periodKey(periodType, new Date().toISOString().slice(0, 10)));

  const [row, previous, discountDepthPct, series, comparison] = await Promise.all([
    fetchMetricRow(db, scopeType, scopeRef, periodType, periodKeyValue),
    fetchPreviousMetricRow(db, scopeType, scopeRef, periodType, periodKeyValue),
    fetchDiscountDepth(db, shop.id, dimension, resolved.value, periodType, periodKeyValue),
    fetchSeries(db, scopeType, scopeRef, periodType, periodKeyValue),
    fetchComparison(
      db,
      dimension === "shop" ? "category" : dimension,
      periodType,
      periodKeyValue,
      categories,
    ),
  ]);

  return {
    shop,
    shops,
    categories,
    slices,
    dimension,
    value: resolved.value,
    periodType,
    periodKey: periodKeyValue,
    periodKeys,
    scopeLabel,
    kpi: buildKpi(row, previous, discountDepthPct, periodKeyValue),
    series,
    comparison,
    comparisonDimension: dimension === "shop" ? "category" : dimension,
    legal: parseLegalInfo(shop.legal_info),
    generatedAt: new Date().toISOString(),
  };
}

export async function getDashboardShops(db: D1Database = getDb()): Promise<ShopRow[]> {
  return listShops(db);
}
