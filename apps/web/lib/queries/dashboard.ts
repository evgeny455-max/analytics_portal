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
  STOCK_SCOPE_FILTERS,
  STOCK_SCOPE_LABELS,
  type CategoryOption,
  type DashboardData,
  type Dimension,
  type KpiSummary,
  type MetricRow,
  type MultiSeriesData,
  type MultiSeriesLine,
  type MultiSeriesPoint,
  type SeriesPoint,
  type ShopRow,
  type StockScopeFilter,
} from "./types";

export interface DashboardParams {
  shop?: string;
  dimension?: string;
  value?: string;
  stock?: string;
  period?: string;
  key?: string;
}

const SERIES_LIMIT: Record<PeriodType, number> = {
  day: 30,
  month: 18,
  quarter: 10,
  year: 8,
};

const MULTI_SERIES_LIMIT = 8;

function parseDimension(value: string | undefined): Dimension {
  return DIMENSIONS.includes(value as Dimension) ? (value as Dimension) : "shop";
}

function parsePeriodType(value: string | undefined): PeriodType {
  return PERIOD_TYPES.includes(value as PeriodType) ? (value as PeriodType) : "day";
}

function parseStockFilter(value: string | undefined): StockScopeFilter {
  return STOCK_SCOPE_FILTERS.includes(value as StockScopeFilter)
    ? (value as StockScopeFilter)
    : "all";
}

function num(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function stockConditionForSnapshots(stockFilter: StockScopeFilter): string {
  if (stockFilter === "in_stock") return " AND ds.in_stock = 1";
  if (stockFilter === "out_of_stock") return " AND ds.in_stock = 0";
  return "";
}

async function fetchPeriodKeys(
  db: D1Database,
  scopeType: string,
  scopeRef: string,
  stockFilter: StockScopeFilter,
  periodType: PeriodType,
): Promise<string[]> {
  const result = await db
    .prepare(
      `SELECT DISTINCT period_key
         FROM aggregated_metrics
        WHERE scope_type = ? AND scope_ref = ? AND stock_filter = ? AND period_type = ?
        ORDER BY period_key DESC
        LIMIT 60`,
    )
    .bind(scopeType, scopeRef, stockFilter, periodType)
    .all<{ period_key: string }>();
  return (result.results ?? []).map((row) => row.period_key);
}

async function fetchMetricRow(
  db: D1Database,
  scopeType: string,
  scopeRef: string,
  stockFilter: StockScopeFilter,
  periodType: PeriodType,
  periodKeyValue: string,
): Promise<MetricRow | null> {
  return (
    (await db
      .prepare(
        `SELECT *
           FROM aggregated_metrics
          WHERE scope_type = ? AND scope_ref = ? AND stock_filter = ?
            AND period_type = ? AND period_key = ?
          LIMIT 1`,
      )
      .bind(scopeType, scopeRef, stockFilter, periodType, periodKeyValue)
      .first<MetricRow>()) ?? null
  );
}

async function fetchPreviousMetricRow(
  db: D1Database,
  scopeType: string,
  scopeRef: string,
  stockFilter: StockScopeFilter,
  periodType: PeriodType,
  beforeKey: string,
): Promise<MetricRow | null> {
  return (
    (await db
      .prepare(
        `SELECT *
           FROM aggregated_metrics
          WHERE scope_type = ? AND scope_ref = ? AND stock_filter = ?
            AND period_type = ? AND period_key < ?
          ORDER BY period_key DESC
          LIMIT 1`,
      )
      .bind(scopeType, scopeRef, stockFilter, periodType, beforeKey)
      .first<MetricRow>()) ?? null
  );
}

async function fetchDiscountDepth(
  db: D1Database,
  shopId: number,
  dimension: Dimension,
  value: string,
  stockFilter: StockScopeFilter,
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
          AND ${scope.sql}${stockConditionForSnapshots(stockFilter)}`,
    )
    .bind(bounds.start, bounds.end, shopId, ...scope.params)
    .first<{ avg_depth: number | null }>();
  return num(row?.avg_depth);
}

function periodKeyExpression(periodType: PeriodType): string {
  switch (periodType) {
    case "day":
      return "ds.date";
    case "month":
      return "substr(ds.date, 1, 7)";
    case "quarter":
      return `(substr(ds.date, 1, 4) || '-Q' || CAST((CAST(substr(ds.date, 6, 2) AS INTEGER) + 2) / 3 AS TEXT))`;
    case "year":
      return "substr(ds.date, 1, 4)";
  }
}

async function fetchDiscountDepthSeries(
  db: D1Database,
  shopId: number,
  dimension: Dimension,
  value: string,
  stockFilter: StockScopeFilter,
  periodType: PeriodType,
  fromKey: string | undefined,
  toKey: string,
): Promise<Map<string, number | null>> {
  if (!fromKey) return new Map();
  const fromBounds = periodBounds(periodType, fromKey);
  const toBounds = periodBounds(periodType, toKey);
  const scope = scopeClause(dimension, value);
  const result = await db
    .prepare(
      `SELECT ${periodKeyExpression(periodType)} AS period_key,
              AVG(
                CASE
                  WHEN ds.old_price IS NOT NULL AND ds.old_price > ds.price
                  THEN (ds.old_price - ds.price) * 100.0 / ds.old_price
                END
              ) AS depth
         FROM daily_snapshots ds
         JOIN products p ON p.id = ds.product_id
         JOIN categories c ON c.id = p.category_id
        WHERE ds.date BETWEEN ? AND ?
          AND p.shop_id = ?
          AND p.is_current = 1
          AND ${scope.sql}${stockConditionForSnapshots(stockFilter)}
        GROUP BY period_key
        ORDER BY period_key`,
    )
    .bind(fromBounds.start, toBounds.end, shopId, ...scope.params)
    .all<{ period_key: string; depth: number | null }>();
  return new Map((result.results ?? []).map((row) => [row.period_key, num(row.depth)]));
}

async function fetchSeries(
  db: D1Database,
  scopeType: string,
  scopeRef: string,
  stockFilter: StockScopeFilter,
  periodType: PeriodType,
  upToKey: string,
): Promise<SeriesPoint[]> {
  const result = await db
    .prepare(
      `SELECT period_key, avg_price, avg_price_per_kg, discount_sku_pct, in_stock_pct,
              reviews_total, reviews_delta, product_count, avg_rating,
              sales_estimate, sales_gmv_estimate
         FROM aggregated_metrics
        WHERE scope_type = ? AND scope_ref = ? AND stock_filter = ?
          AND period_type = ? AND period_key <= ?
        ORDER BY period_key DESC
        LIMIT ?`,
    )
    .bind(scopeType, scopeRef, stockFilter, periodType, upToKey, SERIES_LIMIT[periodType])
    .all<{
      period_key: string;
      avg_price: number | null;
      avg_price_per_kg: number | null;
      discount_sku_pct: number | null;
      in_stock_pct: number | null;
      reviews_total: number | null;
      reviews_delta: number | null;
      product_count: number;
      avg_rating: number | null;
      sales_estimate: number | null;
      sales_gmv_estimate: number | null;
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
    const salesEstimate = num(row.sales_estimate);
    const salesGmv = num(row.sales_gmv_estimate);
    const avgPricePerKg = num(row.avg_price_per_kg);
    points.push({
      periodKey: row.period_key,
      avgPrice: num(row.avg_price),
      avgPricePerKg,
      discountSkuPct: num(row.discount_sku_pct),
      discountDepthPct: null,
      inStockPct: num(row.in_stock_pct),
      reviewsTotal: num(row.reviews_total),
      reviewsDelta: rawDelta != null && rawDelta !== 0 ? rawDelta : derivedDelta,
      productCount: Number(row.product_count ?? 0),
      avgRating: num(row.avg_rating),
      salesEstimate,
      salesGmv: salesGmv != null && salesGmv > 0 ? salesGmv : null,
    });
  }
  return points;
}

interface MultiSeriesRow {
  scope_ref: string;
  period_key: string;
  avg_price: number | null;
  avg_price_per_kg: number | null;
  in_stock_pct: number | null;
  discount_sku_pct: number | null;
  avg_rating: number | null;
  reviews_delta: number | null;
  reviews_total: number | null;
  product_count: number;
  sales_estimate: number | null;
  sales_gmv_estimate: number | null;
}

async function fetchMultiSeries(
  db: D1Database,
  dimension: Dimension,
  periodType: PeriodType,
  upToKey: string,
  stockFilter: StockScopeFilter,
  categories: CategoryOption[],
): Promise<MultiSeriesData> {
  const scopeType = dimension === "shop" ? "category" : dimension;
  // Регионы — топ-8, остальные разрезы показываем целиком (обжарка,
  // обработка, кофеин обычно дают < 10 значений).
  const limit = scopeType === "region" ? MULTI_SERIES_LIMIT : 20;

  const topResult = await db
    .prepare(
      `SELECT scope_ref, product_count
         FROM aggregated_metrics
        WHERE scope_type = ? AND period_type = ? AND period_key = ? AND stock_filter = ?
        ORDER BY product_count DESC
        LIMIT ?`,
    )
    .bind(scopeType, periodType, upToKey, stockFilter, limit)
    .all<{ scope_ref: string; product_count: number }>();

  const topRefs = (topResult.results ?? []).map((row) => row.scope_ref);
  if (topRefs.length === 0) return { periods: [], lines: [] };

  const topSet = new Set(topRefs);
  const refs =
    scopeType === "category"
      ? categories
          .filter((category) => topSet.has(String(category.id)))
          .map((category) => String(category.id))
      : topRefs.slice(0, limit);
  if (refs.length === 0) return { periods: [], lines: [] };

  const placeholders = refs.map(() => "?").join(", ");
  const seriesResult = await db
    .prepare(
      `SELECT scope_ref, period_key, avg_price, avg_price_per_kg, in_stock_pct, discount_sku_pct,
              avg_rating, reviews_delta, reviews_total, product_count,
              sales_estimate, sales_gmv_estimate
         FROM aggregated_metrics
        WHERE scope_type = ? AND stock_filter = ? AND period_type = ?
          AND period_key <= ?
          AND scope_ref IN (${placeholders})
        ORDER BY period_key ASC`,
    )
    .bind(scopeType, stockFilter, periodType, upToKey, ...refs)
    .all<MultiSeriesRow>();

  const rows = seriesResult.results ?? [];
  const allPeriods = [...new Set(rows.map((row) => row.period_key))].sort();
  const periods = allPeriods.slice(-SERIES_LIMIT[periodType]);
  const periodSet = new Set(periods);

  const categoryLabels = new Map(
    categories.map((category) => [String(category.id), category.label]),
  );
  const byRef = new Map<string, Map<string, MultiSeriesRow>>();
  for (const row of rows) {
    if (!periodSet.has(row.period_key)) continue;
    const bucket = byRef.get(row.scope_ref) ?? new Map<string, MultiSeriesRow>();
    bucket.set(row.period_key, row);
    byRef.set(row.scope_ref, bucket);
  }

  const lines: MultiSeriesLine[] = refs.map((ref) => {
    const bucket = byRef.get(ref) ?? new Map<string, MultiSeriesRow>();
    const points: MultiSeriesPoint[] = periods.map((key, index) => {
      const row = bucket.get(key);
      if (!row) {
        return {
          periodKey: key,
          avgPrice: null,
          avgPricePerKg: null,
          inStockPct: null,
          discountSkuPct: null,
          avgRating: null,
          reviewsDelta: null,
          reviewsTotal: null,
          productCount: 0,
          salesEstimate: null,
          salesGmv: null,
        };
      }
      const previousKey = index > 0 ? periods[index - 1] : null;
      const previous = previousKey ? bucket.get(previousKey) : null;
      const rawDelta = num(row.reviews_delta);
      const derivedDelta =
        previous && num(row.reviews_total) != null && num(previous.reviews_total) != null
          ? (num(row.reviews_total) as number) - (num(previous.reviews_total) as number)
          : null;
      return {
        periodKey: key,
        avgPrice: num(row.avg_price),
        avgPricePerKg: num(row.avg_price_per_kg),
        inStockPct: num(row.in_stock_pct),
        discountSkuPct: num(row.discount_sku_pct),
        avgRating: num(row.avg_rating),
        reviewsDelta: rawDelta != null && rawDelta !== 0 ? rawDelta : derivedDelta,
        reviewsTotal: num(row.reviews_total),
        productCount: Number(row.product_count ?? 0),
        salesEstimate: num(row.sales_estimate),
        salesGmv: num(row.sales_gmv_estimate),
      };
    });
    return {
      key: ref,
      label: scopeType === "category" ? (categoryLabels.get(ref) ?? ref) : ref,
      points,
    };
  });

  return { periods, lines };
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

  const avgPrice = num(row?.avg_price);
  const avgPricePerKg = num(row?.avg_price_per_kg);
  const salesEstimate = num(row?.sales_estimate);
  const salesGmvEstimate = num(row?.sales_gmv_estimate);
  const delta = reviewsDelta != null && reviewsDelta > 0 ? reviewsDelta : null;
  return {
    scopeType: row?.scope_type ?? "shop",
    scopeRef: row?.scope_ref ?? "",
    periodKey: row?.period_key ?? periodKeyValue,
    previousPeriodKey: previous?.period_key ?? null,
    productCount: Number(row?.product_count ?? 0),
    inStockPct: num(row?.in_stock_pct),
    avgPrice,
    avgPricePerKg,
    priceChangePct: num(row?.price_change_pct),
    discountSkuPct: num(row?.discount_sku_pct),
    discountDepthPct,
    avgRating: num(row?.avg_rating),
    ratingDelta: num(row?.rating_delta),
    reviewsTotal,
    reviewsDelta,
    gmvLow: delta != null && avgPrice != null ? delta * 50 * avgPrice : null,
    gmvHigh: delta != null && avgPrice != null ? delta * 85 * avgPrice : null,
    salesEstimate,
    salesGmv: salesGmvEstimate != null && salesGmvEstimate > 0 ? salesGmvEstimate : null,
  };
}

function resolveDimension(
  dimension: Dimension,
  value: string,
  categories: CategoryOption[],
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
      scopeRef: selected ? String(selected.id) : "",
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
 * Полный срез данных для BI-дашборда: KPI, временные ряды, мультилинии
 * по разрезу и досье юрлица. Все запросы идут в D1 на каждый запрос страницы.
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
  const scopeLabel = resolved.label;

  const stockFilter = parseStockFilter(params.stock);
  const periodType = parsePeriodType(params.period);
  let periodKeys = await fetchPeriodKeys(db, scopeType, scopeRef, stockFilter, periodType);

  // Если для выбранного среза/пула ещё нет rollup-строк — показываем магазин
  // целиком, но оставляем подпись выбранного среза.
  if (periodKeys.length === 0 && scopeType !== "shop") {
    scopeType = "shop";
    scopeRef = String(shop.id);
    periodKeys = await fetchPeriodKeys(db, scopeType, scopeRef, stockFilter, periodType);
  }

  const periodKeyValue =
    params.key && periodKeys.includes(params.key)
      ? params.key
      : (periodKeys[0] ?? periodKey(periodType, new Date().toISOString().slice(0, 10)));

  const [row, previous, discountDepthPct, series, multiSeries] = await Promise.all([
    fetchMetricRow(db, scopeType, scopeRef, stockFilter, periodType, periodKeyValue),
    fetchPreviousMetricRow(db, scopeType, scopeRef, stockFilter, periodType, periodKeyValue),
    fetchDiscountDepth(
      db,
      shop.id,
      dimension,
      resolved.value,
      stockFilter,
      periodType,
      periodKeyValue,
    ),
    fetchSeries(db, scopeType, scopeRef, stockFilter, periodType, periodKeyValue),
    fetchMultiSeries(db, dimension, periodType, periodKeyValue, stockFilter, categories),
  ]);

  const depthSeries = await fetchDiscountDepthSeries(
    db,
    shop.id,
    dimension,
    resolved.value,
    stockFilter,
    periodType,
    series[0]?.periodKey,
    periodKeyValue,
  );
  const seriesWithDepth = series.map((point) => ({
    ...point,
    discountDepthPct: depthSeries.get(point.periodKey) ?? null,
  }));

  return {
    shop,
    shops,
    categories,
    slices,
    dimension,
    value: resolved.value,
    stockFilter,
    stockLabel: STOCK_SCOPE_LABELS[stockFilter],
    periodType,
    periodKey: periodKeyValue,
    periodKeys,
    scopeLabel,
    kpi: buildKpi(row, previous, discountDepthPct, periodKeyValue),
    series: seriesWithDepth,
    multiSeries,
    legal: parseLegalInfo(shop.legal_info),
    generatedAt: new Date().toISOString(),
  };
}

export async function getDashboardShops(db: D1Database = getDb()): Promise<ShopRow[]> {
  return listShops(db);
}
