import {
  addDays,
  deriveReviewsDeltas,
  resolveRange,
  summarizeDailyRange,
  type RangePreset,
  type ResolvedRange,
} from "@analytics/shared";
import { getDb, type D1Database } from "@/lib/d1";
import { parseLegalInfo } from "@/lib/legal";
import {
  listCategories,
  listCoffeeShopIds,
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
  from?: string;
  to?: string;
  preset?: string;
}

/**
 * Мультилинии по разрезу: до 8 значений (регионы — топ-8, остальные
 * разрезы обычно не длиннее). Даже на годовом интервале это ~8×366 строк.
 */
const MULTI_SERIES_LIMIT = 8;

function parseDimension(value: string | undefined): Dimension {
  return DIMENSIONS.includes(value as Dimension) ? (value as Dimension) : "shop";
}

function parseStockFilter(value: string | undefined): StockScopeFilter {
  return STOCK_SCOPE_FILTERS.includes(value as StockScopeFilter)
    ? (value as StockScopeFilter)
    : "all";
}

function num(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/**
 * Дневные строки выбранного среза за интервал. Один запрос, не более 366
 * строк (365 дней интервала + базовый день для дельты отзывов).
 */
async function fetchDayRows(
  db: D1Database,
  scopeType: string,
  scopeRef: string,
  stockFilter: StockScopeFilter,
  from: string,
  to: string,
): Promise<MetricRow[]> {
  const result = await db
    .prepare(
      `SELECT *
         FROM aggregated_metrics
        WHERE scope_type = ? AND scope_ref = ? AND stock_filter = ?
          AND period_type = 'day' AND period_key BETWEEN ? AND ?
        ORDER BY period_key ASC`,
    )
    .bind(scopeType, scopeRef, stockFilter, from, to)
    .all<MetricRow>();
  return result.results ?? [];
}

function buildSeries(rows: MetricRow[], baseline: MetricRow | null): SeriesPoint[] {
  const deltas = deriveReviewsDeltas(rows, baseline);
  return rows.map((row, index) => ({
    periodKey: row.period_key,
    avgPrice: num(row.avg_price),
    avgPricePerKg: num(row.avg_price_per_kg),
    discountSkuPct: num(row.discount_sku_pct),
    discountDepthPct: num(row.discount_depth_pct),
    inStockPct: num(row.in_stock_pct),
    reviewsTotal: num(row.reviews_total),
    reviewsDelta: deltas[index] ?? null,
    productCount: Number(row.product_count ?? 0),
    avgRating: num(row.avg_rating),
    salesEstimate: num(row.sales_estimate),
    salesGmv: num(row.sales_gmv_estimate),
  }));
}

function buildKpi(
  scopeType: string,
  scopeRef: string,
  range: ResolvedRange,
  summary: ReturnType<typeof summarizeDailyRange>,
): KpiSummary {
  const delta = summary.reviewsDelta != null && summary.reviewsDelta > 0 ? summary.reviewsDelta : null;
  const avgPrice = summary.avgPrice;
  return {
    scopeType,
    scopeRef,
    from: range.from,
    to: range.to,
    rangeDays: range.rangeDays,
    productCount: summary.productCount,
    inStockPct: summary.inStockPct,
    avgPrice,
    avgPricePerKg: summary.avgPricePerKg,
    priceChangePct: summary.priceChangePct,
    discountSkuPct: summary.discountSkuPct,
    discountDepthPct: summary.discountDepthPct,
    avgRating: summary.avgRating,
    ratingDelta: summary.ratingDelta,
    reviewsTotal: summary.reviewsTotal,
    reviewsDelta: summary.reviewsDelta,
    gmvLow: delta != null && avgPrice != null ? delta * 50 * avgPrice : null,
    gmvHigh: delta != null && avgPrice != null ? delta * 85 * avgPrice : null,
    salesEstimate: summary.salesEstimate,
    salesGmv:
      summary.salesGmvEstimate != null && summary.salesGmvEstimate > 0
        ? summary.salesGmvEstimate
        : null,
  };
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
  from: string,
  to: string,
  stockFilter: StockScopeFilter,
  categories: CategoryOption[],
): Promise<MultiSeriesData> {
  const scopeType = dimension === "shop" ? "category" : dimension;

  const topResult = await db
    .prepare(
      `SELECT scope_ref, product_count
         FROM aggregated_metrics
        WHERE scope_type = ? AND stock_filter = ? AND period_type = 'day'
          AND period_key = (
            SELECT MAX(period_key)
              FROM aggregated_metrics
             WHERE scope_type = ? AND stock_filter = ? AND period_type = 'day'
               AND period_key BETWEEN ? AND ?
          )
        ORDER BY product_count DESC
        LIMIT ?`,
    )
    .bind(scopeType, stockFilter, scopeType, stockFilter, from, to, MULTI_SERIES_LIMIT)
    .all<{ scope_ref: string; product_count: number }>();

  const topRefs = (topResult.results ?? []).map((row) => row.scope_ref);
  if (topRefs.length === 0) return { periods: [], lines: [] };

  const topSet = new Set(topRefs);
  const refs =
    scopeType === "category"
      ? categories
          .filter((category) => topSet.has(String(category.id)))
          .map((category) => String(category.id))
      : topRefs.slice(0, MULTI_SERIES_LIMIT);
  if (refs.length === 0) return { periods: [], lines: [] };

  const placeholders = refs.map(() => "?").join(", ");
  const seriesResult = await db
    .prepare(
      `SELECT scope_ref, period_key, avg_price, avg_price_per_kg, in_stock_pct, discount_sku_pct,
              avg_rating, reviews_delta, reviews_total, product_count,
              sales_estimate, sales_gmv_estimate
         FROM aggregated_metrics
        WHERE scope_type = ? AND stock_filter = ? AND period_type = 'day'
          AND period_key BETWEEN ? AND ?
          AND scope_ref IN (${placeholders})
        ORDER BY period_key ASC`,
    )
    .bind(scopeType, stockFilter, from, to, ...refs)
    .all<MultiSeriesRow>();

  const rows = seriesResult.results ?? [];
  const periods = [...new Set(rows.map((row) => row.period_key))].sort();

  const categoryLabels = new Map(
    categories.map((category) => [String(category.id), category.label]),
  );
  const byRef = new Map<string, Map<string, MultiSeriesRow>>();
  for (const row of rows) {
    const bucket = byRef.get(row.scope_ref) ?? new Map<string, MultiSeriesRow>();
    bucket.set(row.period_key, row);
    byRef.set(row.scope_ref, bucket);
  }

  const lines: MultiSeriesLine[] = refs.map((ref) => {
    const bucket = byRef.get(ref) ?? new Map<string, MultiSeriesRow>();
    let previousReviews: number | null = null;
    const points: MultiSeriesPoint[] = periods.map((key) => {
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
      const total = num(row.reviews_total);
      const explicit = num(row.reviews_delta);
      const delta =
        previousReviews != null && total != null
          ? total - previousReviews
          : explicit != null && explicit !== 0
            ? explicit
            : null;
      if (total != null) previousReviews = total;
      return {
        periodKey: key,
        avgPrice: num(row.avg_price),
        avgPricePerKg: num(row.avg_price_per_kg),
        inStockPct: num(row.in_stock_pct),
        discountSkuPct: num(row.discount_sku_pct),
        avgRating: num(row.avg_rating),
        reviewsDelta: delta,
        reviewsTotal: total,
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
 * по разрезу и досье юрлица.
 *
 * Сверхлёгкая архитектура: из D1 читаются только day-строки выбранного
 * интервала (≤366 на срез); KPI и серии считаются на лету
 * (packages/shared/src/range.ts). Месяц/квартал/год больше не существуют
 * в aggregated_metrics.
 */
export async function getDashboardData(
  params: DashboardParams,
  db: D1Database = getDb(),
): Promise<DashboardData | null> {
  const shops = await listShops(db);
  if (shops.length === 0) return null;
  // Магазин по умолчанию — первый активный (раньше был захардкожен
  // tastycoffee, что ломало витрину при добавлении новых магазинов).
  const shop = (params.shop ? shops.find((item) => item.slug === params.shop) : null) ?? shops[0]!;

  const [categories, slices, coffeeShopIds] = await Promise.all([
    listCategories(shop.id, db),
    loadProductSlices(shop.id, db),
    listCoffeeShopIds(db),
  ]);

  const dimension = parseDimension(params.dimension);
  const resolved = resolveDimension(dimension, params.value ?? "", categories, slices);
  let scopeType = resolved.scopeType;
  let scopeRef = scopeType === "shop" ? String(shop.id) : resolved.scopeRef;
  const scopeLabel = resolved.label;

  const stockFilter = parseStockFilter(params.stock);
  let range = resolveRange({ from: params.from, to: params.to, preset: params.preset });

  // Базовая строка (день до интервала) нужна только для дельты отзывов
  // первого дня; в KPI/серии она не попадает.
  let baselineKey = addDays(range.from, -1);
  let raw = await fetchDayRows(db, scopeType, scopeRef, stockFilter, baselineKey, range.to);
  let rows = raw.filter((row) => row.period_key >= range.from);

  // Если для выбранного среза/пула ещё нет day-строк — показываем магазин
  // целиком, но оставляем подпись выбранного среза.
  if (rows.length === 0 && scopeType !== "shop") {
    scopeType = "shop";
    scopeRef = String(shop.id);
    raw = await fetchDayRows(db, scopeType, scopeRef, stockFilter, baselineKey, range.to);
    rows = raw.filter((row) => row.period_key >= range.from);
  }

  // Сегодняшний день материализуется только ночным cron'ом, поэтому пресет
  // «1 день» до 06:30 MSK указывает в пустоту. Если пользователь не задал
  // даты явно — сдвигаем интервал на последний доступный день среза.
  if (rows.length === 0 && params.from == null && params.to == null) {
    const latest = await db
      .prepare(
        `SELECT MAX(period_key) AS latest
           FROM aggregated_metrics
          WHERE scope_type = ? AND scope_ref = ? AND stock_filter = ?
            AND period_type = 'day'`,
      )
      .bind(scopeType, scopeRef, stockFilter)
      .first<{ latest: string | null }>();
    if (latest?.latest) {
      range = resolveRange({ to: latest.latest, preset: params.preset });
      baselineKey = addDays(range.from, -1);
      raw = await fetchDayRows(db, scopeType, scopeRef, stockFilter, baselineKey, range.to);
      rows = raw.filter((row) => row.period_key >= range.from);
    }
  }

  const baseline = raw.find((row) => row.period_key === baselineKey) ?? null;
  const summary = summarizeDailyRange(rows, baseline);

  const multiSeries = await fetchMultiSeries(
    db,
    dimension,
    range.from,
    range.to,
    stockFilter,
    categories,
  );

  return {
    shop,
    shops,
    categories,
    slices,
    coffeeShopIds,
    dimension,
    value: resolved.value,
    stockFilter,
    stockLabel: STOCK_SCOPE_LABELS[stockFilter],
    from: range.from,
    to: range.to,
    preset: range.preset as RangePreset,
    rangeDays: range.rangeDays,
    scopeLabel,
    kpi: buildKpi(scopeType, scopeRef, range, summary),
    series: buildSeries(rows, baseline),
    multiSeries,
    legal: parseLegalInfo(shop.legal_info),
    generatedAt: new Date().toISOString(),
  };
}

export async function getDashboardShops(db: D1Database = getDb()): Promise<ShopRow[]> {
  return listShops(db);
}
