import { periodBounds, periodKey, type PeriodType } from "@analytics/shared";
import type { SqlExecutor, SqlParam, SqlStatement } from "./executor";

export type ScopeType =
  | "shop"
  | "category"
  | "brand"
  | "region"
  | "caffeine"
  | "roast"
  | "processing";
export type AggregatedPeriodType = PeriodType;

export type StockFilter = "all" | "in_stock" | "out_of_stock";
export const STOCK_FILTERS: readonly StockFilter[] = ["all", "in_stock", "out_of_stock"];

/**
 * Минимальная фасовка для средневзвешенной цены за 1 кг: пробники (8–25 г)
 * с высокой удельной ценой искажали невзвешенное среднее (аудит 2.3).
 * Штучные товары (weight_g IS NULL) в метрике не участвуют.
 */
const AVG_PER_KG_MIN_WEIGHT_G = 50;

/**
 * На сколько дней назад допустим последний снимок при расчёте движения
 * остатков. Сравнение строго «со вчера» теряло расход, если парсер
 * пропускал карточку на день; дальше N дней атрибуция сомнительна —
 * там могли быть циклы пополнения (аудит 1.6).
 */
export const DIFF_STOCK_MAX_GAP_DAYS = 3;

interface MetricRow {
  scopeType: ScopeType;
  scopeRef: string;
  stockFilter: StockFilter;
  productCount: number;
  avgPrice: number | null;
  avgPricePerKg: number | null;
  discountDepthPct: number | null;
  minPrice: number | null;
  maxPrice: number | null;
  priceStart: number | null;
  priceEnd: number | null;
  priceChangePct: number | null;
  inStockPct: number | null;
  discountSkuPct: number | null;
  avgRating: number | null;
  ratingStart: number | null;
  ratingEnd: number | null;
  ratingDelta: number | null;
  reviewsTotal: number | null;
  reviewsDelta: number | null;
  salesEstimate: number | null;
  salesGmvEstimate: number | null;
}

const INSERT_SQL = `INSERT INTO aggregated_metrics (
  scope_type, scope_ref, stock_filter, period_type, period_key,
  product_count, avg_price, avg_price_per_kg, discount_depth_pct,
  min_price, max_price,
  price_start, price_end, price_change_pct,
  in_stock_pct, discount_sku_pct,
  avg_rating, rating_start, rating_end, rating_delta,
  reviews_total, reviews_delta, sales_estimate, sales_gmv_estimate
) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;

function num(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function round2(value: number | null): number | null {
  return value == null ? null : Math.round(value * 100) / 100;
}

function metricParams(row: MetricRow, periodType: AggregatedPeriodType, key: string): SqlParam[] {
  return [
    row.scopeType,
    row.scopeRef,
    row.stockFilter,
    periodType,
    key,
    row.productCount,
    row.avgPrice,
    row.avgPricePerKg,
    row.discountDepthPct,
    row.minPrice,
    row.maxPrice,
    row.priceStart,
    row.priceEnd,
    row.priceChangePct,
    row.inStockPct,
    row.discountSkuPct,
    row.avgRating,
    row.ratingStart,
    row.ratingEnd,
    row.ratingDelta,
    row.reviewsTotal,
    row.reviewsDelta,
    row.salesEstimate,
    row.salesGmvEstimate,
  ];
}

async function replacePeriod(
  executor: SqlExecutor,
  periodType: AggregatedPeriodType,
  key: string,
  rows: MetricRow[],
): Promise<number> {
  // Аудит C2: один batch вместо N отдельных run() — 1 subrequest на период
  const statements: SqlStatement[] = [
    {
      sql: "DELETE FROM aggregated_metrics WHERE period_type = ? AND period_key = ?",
      params: [periodType, key],
    },
  ];
  for (const row of rows) {
    statements.push({ sql: INSERT_SQL, params: metricParams(row, periodType, key) });
  }
  await executor.batch(statements);
  return rows.length;
}

export function assertDateKey(value: string): void {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw new Error(`Ожидается дата YYYY-MM-DD, получено: ${value}`);
  }
}

export function enumerateDates(from: string, to: string): string[] {
  assertDateKey(from);
  assertDateKey(to);
  if (from > to) throw new Error(`Диапазон задан наоборот: ${from} > ${to}`);

  const dates: string[] = [];
  const cursor = new Date(`${from}T00:00:00.000Z`);
  const end = new Date(`${to}T00:00:00.000Z`);
  while (cursor.getTime() <= end.getTime()) {
    dates.push(cursor.toISOString().slice(0, 10));
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  return dates;
}

export interface CoveredPeriods {
  months: string[];
  quarters: string[];
  years: string[];
}

export function periodsCovered(from: string, to: string): CoveredPeriods {
  const months = new Set<string>();
  const quarters = new Set<string>();
  const years = new Set<string>();
  for (const date of enumerateDates(from, to)) {
    months.add(periodKey("month", date));
    quarters.add(periodKey("quarter", date));
    years.add(periodKey("year", date));
  }
  return {
    months: [...months].sort(),
    quarters: [...quarters].sort(),
    years: [...years].sort(),
  };
}

interface DayScopeRow {
  scope_type: string;
  scope_ref: string;
  product_count: number;
  avg_price: number | null;
  avg_price_per_kg: number | null;
  discount_depth_pct: number | null;
  min_price: number | null;
  max_price: number | null;
  in_stock_pct: number | null;
  discount_sku_pct: number | null;
  avg_rating: number | null;
  reviews_total: number | null;
  sales_estimate: number | null;
  sales_gmv_estimate: number | null;
}

async function fetchDayScope(
  executor: SqlExecutor,
  date: string,
  stockFilter: StockFilter,
): Promise<DayScopeRow[]> {
  // D1: не более 5 terms в compound SELECT — поэтому два запроса (5 + 2),
  // а не один UNION ALL из 7 веток. Срезы region/caffeine/roast/processing
  // строятся из JSON характеристик products.attributes (миграции 0003–0004),
  // только кофе.
  //
  // Аудит точности пулов наличия: базис base_raw НЕ фильтруется по наличию.
  // Пул на уровне фасовки — pool, а карточка (external_id) относится к пулу
  // по принципу «есть живая фасовка» (cards.card_in_stock). Раньше
  // reviews_total считался по фасовкам, попавшим в пул, и смена наличия
  // уносила все отзывы карточки из пула in_stock при первом же
  // out_of_stock — reviews_delta показывал ложные −N/+N.
  const poolCondition =
    stockFilter === "in_stock"
      ? " AND b2.in_stock = 1"
      : stockFilter === "out_of_stock"
        ? " AND b2.in_stock = 0"
        : "";
  const cardCondition =
    stockFilter === "in_stock"
      ? " AND r.card_in_stock = 1"
      : stockFilter === "out_of_stock"
        ? " AND r.card_in_stock = 0"
        : "";

  // Аудит 2.3: цена за 1 кг — средневзвешенная по массе фасовок
  // (SUM(price)/SUM(weight_g)); пробники легче AVG_PER_KG_MIN_WEIGHT_G
  // исключены — их высокая удельная цена тянула среднюю вверх.
  const aggregates = `
       COUNT(DISTINCT b.product_id) AS product_count,
       AVG(b.price) AS avg_price,
       SUM(CASE WHEN b.weight_g >= ${AVG_PER_KG_MIN_WEIGHT_G} THEN b.price END) * 1000.0
         / NULLIF(SUM(CASE WHEN b.weight_g >= ${AVG_PER_KG_MIN_WEIGHT_G} THEN b.weight_g END), 0) AS avg_price_per_kg,
       AVG(CASE WHEN b.old_price IS NOT NULL AND b.old_price > b.price
                THEN (b.old_price - b.price) * 100.0 / b.old_price END) AS discount_depth_pct,
       MIN(b.price) AS min_price,
       MAX(b.price) AS max_price,
       AVG(b.in_stock) * 100.0 AS in_stock_pct,
       AVG(CASE WHEN b.old_price IS NOT NULL AND b.old_price > b.price THEN 1.0 ELSE 0.0 END) * 100.0 AS discount_sku_pct,
       AVG(b.rating) AS avg_rating,
       COALESCE(SUM(b.sold_qty), 0) AS sales_estimate,
       COALESCE(SUM(b.sold_gmv), 0) AS sales_gmv_estimate`;

  // reviews_total — по уникальным карточкам (MAX по фасовкам) с её
  // стабильной принадлежностью к пулу: сумма пулов in_stock + out_of_stock
  // теперь сходится с пулом all.
  const reviewsTotal = (condition: string): string =>
    `(SELECT COALESCE(SUM(r.reviews_count), 0)
        FROM cards r
       WHERE ${condition}${cardCondition}) AS reviews_total`;

  const roastRaw = `lower(json_extract(p.attributes, '$."Степень обжарки"'))`;
  const processingRaw = `json_extract(p.attributes, '$."Способ обработки"')`;
  // lower()/LIKE в SQLite без ICU не меняют регистр кириллицы, поэтому
  // для legacy-значений проверяем оба регистра первой буквы.
  const processingNorm = `CASE WHEN json_valid(p.attributes) THEN
         COALESCE(
           json_extract(p.attributes, '$."Обработка (норм.)"'),
           CASE
             WHEN ${processingRaw} LIKE '%анаэроб%' OR ${processingRaw} LIKE '%Анаэроб%'
               OR ${processingRaw} LIKE '%anaerob%' THEN 'Анаэробный'
             WHEN ${processingRaw} LIKE '%хани%' OR ${processingRaw} LIKE '%Хани%'
               OR ${processingRaw} LIKE '%honey%' THEN 'Хани'
             WHEN ${processingRaw} LIKE '%смес%' OR ${processingRaw} LIKE '%Смес%'
               OR ${processingRaw} LIKE '%blend%' THEN 'Смесь'
             WHEN ${processingRaw} LIKE '%мыт%' OR ${processingRaw} LIKE '%Мыт%'
               OR ${processingRaw} LIKE '%washed%' THEN 'Мытый'
             WHEN ${processingRaw} LIKE '%натурал%' OR ${processingRaw} LIKE '%Натурал%'
               OR ${processingRaw} LIKE '%natural%' THEN 'Натуральный'
             WHEN ${processingRaw} LIKE '%этилацетат%' OR ${processingRaw} LIKE '%Этилацетат%'
               OR ${processingRaw} LIKE '%ethyl acetate%' THEN 'Без кофеина (EA)'
             WHEN trim(COALESCE(${processingRaw}, '')) <> '' THEN trim(${processingRaw})
           END
         )
       END`;

  // Аудит 2.2: GMV расхода считается по средней удельной цене ФАСОВОК
  // карточки (AVG по всем текущим фасовкам с весом за этот день), а не по
  // цене «представителя» MIN(id) — раньше фасовка-пробник в роли
  // представителя завышала оценку в 1.5–3 раза.
  const soldGmv = `COALESCE((
           SELECT SUM(
             -sm.quantity *
             CASE
               WHEN p.weight_g > 0 THEN COALESCE((
                 SELECT AVG(s3.price * 1000.0 / p3.weight_g)
                   FROM daily_snapshots s3
                   JOIN products p3 ON p3.id = s3.product_id
                  WHERE p3.shop_id = p.shop_id
                    AND p3.external_id = p.external_id
                    AND p3.is_current = 1
                    AND p3.weight_g > 0
                    AND s3.date = ds.date
               ), ds.price * 1.0 / p.weight_g)
               ELSE ds.price
             END
           )
             FROM stock_movements sm
            WHERE sm.product_id = p.id
              AND sm.date = ds.date
              AND sm.quantity < 0
         ), 0) AS sold_gmv`;

  const baseCte = `WITH base_raw AS (
       SELECT
         ds.product_id, ds.price, ds.old_price, ds.in_stock, ds.rating, ds.reviews_count,
         p.shop_id, p.external_id, p.category_id, p.brand, p.weight_g,
         CASE WHEN json_valid(p.attributes) THEN
           COALESCE(
             json_extract(p.attributes, '$."Регион (норм.)"'),
             lower(trim(replace(replace(replace(
               COALESCE(
                 json_extract(p.attributes, '$."Регион"'),
                 json_extract(p.attributes, '$."Страна"')
               ),
               char(160), ' '), '  ', ' '), '  ', ' ')))
           )
         END AS region_norm,
         CASE WHEN json_valid(p.attributes) THEN
           CAST(replace(replace(
             json_extract(p.attributes, '$."Содержание кофеина"'), ',', '.'), '%', ''
           ) AS REAL)
         END AS caffeine_num,
         CASE WHEN json_valid(p.attributes) THEN
           COALESCE(
             json_extract(p.attributes, '$."Обжарка (норм.)"'),
             CASE
               WHEN ${roastRaw} LIKE '%эспрессо%' THEN 'Эспрессо'
               WHEN ${roastRaw} LIKE '%фильтр%' THEN 'Фильтр'
               WHEN ${roastRaw} LIKE '%средн%' THEN 'Средняя'
               WHEN ${roastRaw} LIKE '%тёмн%' OR ${roastRaw} LIKE '%темн%' THEN 'Тёмная'
               WHEN ${roastRaw} LIKE '%светл%' THEN 'Светлая'
               WHEN ${roastRaw} LIKE '%омни%' THEN 'Омни'
             END
           )
         END AS roast_norm,
         ${processingNorm} AS processing_norm,
         COALESCE((
           SELECT -SUM(sm.quantity)
             FROM stock_movements sm
            WHERE sm.product_id = p.id
              AND sm.date = ds.date
              AND sm.quantity < 0
         ), 0) AS sold_qty,
         ${soldGmv},
         EXISTS (
           SELECT 1 FROM product_tags t
            WHERE t.product_id = p.id AND t.tag = 'decaf'
         ) AS is_decaf
       FROM daily_snapshots ds
       JOIN products p ON p.id = ds.product_id
       WHERE ds.date = ?
     ),
     base AS (
       SELECT base_raw.*,
         CASE
           WHEN is_decaf = 1 OR caffeine_num < 0.2 THEN 'Decaf (<0.2%)'
           WHEN caffeine_num < 1.15 THEN 'Низкий (до 1.15%)'
           WHEN caffeine_num <= 1.4 THEN 'Средний (1.15–1.4%)'
           WHEN caffeine_num > 1.4 THEN 'Высокий (>1.4%)'
         END AS caffeine_bucket
       FROM base_raw
     ),
     cards AS (
       SELECT
         shop_id, external_id, category_id, brand, region_norm,
         caffeine_bucket, roast_norm, processing_norm,
         MAX(reviews_count) AS reviews_count,
         MAX(in_stock) AS card_in_stock
       FROM base
       GROUP BY
         shop_id, external_id, category_id, brand, region_norm,
         caffeine_bucket, roast_norm, processing_norm
     ),
     pool AS (
       SELECT b2.* FROM base b2 WHERE 1 = 1${poolCondition}
     )`;

  // Запрос 1 (5 terms): shop, category, brand, region, caffeine.
  const core = await executor.all<DayScopeRow>(
    `${baseCte}
     SELECT 'shop' AS scope_type, CAST(b.shop_id AS TEXT) AS scope_ref,${aggregates},
       ${reviewsTotal("r.shop_id = b.shop_id")}
       FROM pool b GROUP BY b.shop_id
     UNION ALL
     SELECT 'category', CAST(b.category_id AS TEXT),${aggregates},
       ${reviewsTotal("r.category_id = b.category_id")}
       FROM pool b GROUP BY b.category_id
     UNION ALL
     SELECT 'brand', b.brand,${aggregates},
       ${reviewsTotal("r.brand = b.brand")}
       FROM pool b WHERE b.brand IS NOT NULL GROUP BY b.brand
     UNION ALL
     SELECT 'region', b.region_norm,${aggregates},
       ${reviewsTotal("r.region_norm = b.region_norm")}
       FROM pool b
       JOIN categories c ON c.id = b.category_id AND c.slug = 'coffee'
      WHERE b.region_norm IS NOT NULL AND b.region_norm <> ''
      GROUP BY b.region_norm
     UNION ALL
     SELECT 'caffeine', b.caffeine_bucket,${aggregates},
       ${reviewsTotal("r.caffeine_bucket = b.caffeine_bucket")}
       FROM pool b
       JOIN categories c ON c.id = b.category_id AND c.slug = 'coffee'
      WHERE b.caffeine_bucket IS NOT NULL
      GROUP BY b.caffeine_bucket`,
    [date],
  );

  // Запрос 2 (2 terms): roast + processing
  const roastAndProcessing = await executor.all<DayScopeRow>(
    `${baseCte}
     SELECT 'roast' AS scope_type, b.roast_norm AS scope_ref,${aggregates},
       ${reviewsTotal("r.roast_norm = b.roast_norm")}
       FROM pool b
       JOIN categories c ON c.id = b.category_id AND c.slug = 'coffee'
      WHERE b.roast_norm IS NOT NULL
      GROUP BY b.roast_norm
     UNION ALL
     SELECT 'processing' AS scope_type, b.processing_norm AS scope_ref,${aggregates},
       ${reviewsTotal("r.processing_norm = b.processing_norm")}
       FROM pool b
       JOIN categories c ON c.id = b.category_id AND c.slug = 'coffee'
      WHERE b.processing_norm IS NOT NULL AND b.processing_norm <> ''
      GROUP BY b.processing_norm`,
    [date],
  );

  return [...core, ...roastAndProcessing];
}

/**
 * Уровень A: снимки за день → метрики дня по scope (shop/category/brand/
 * region/caffeine/roast/processing) отдельно для пулов all / in_stock /
 * out_of_stock. Возвращает число записанных строк.
 */
export async function rollupDay(executor: SqlExecutor, date: string): Promise<number> {
  assertDateKey(date);

  const rows: MetricRow[] = [];
  for (const stockFilter of STOCK_FILTERS) {
    const scopeRows = await fetchDayScope(executor, date, stockFilter);
    rows.push(
      ...scopeRows.map((row) => {
        if (!row.scope_type) {
          throw new Error("rollupDay: в результате запроса отсутствует scope_type");
        }
        const avgPrice = num(row.avg_price);
        const avgRating = num(row.avg_rating);
        return {
          scopeType: row.scope_type as ScopeType,
          scopeRef: String(row.scope_ref),
          stockFilter,
          productCount: Number(row.product_count ?? 0),
          avgPrice,
          avgPricePerKg: round2(num(row.avg_price_per_kg)),
          discountDepthPct: round2(num(row.discount_depth_pct)),
          minPrice: num(row.min_price),
          maxPrice: num(row.max_price),
          priceStart: avgPrice,
          priceEnd: avgPrice,
          priceChangePct: 0,
          inStockPct: round2(num(row.in_stock_pct)),
          discountSkuPct: round2(num(row.discount_sku_pct)),
          avgRating,
          ratingStart: avgRating,
          ratingEnd: avgRating,
          ratingDelta: 0,
          reviewsTotal: num(row.reviews_total),
          reviewsDelta: 0,
          salesEstimate: Math.round(num(row.sales_estimate) ?? 0),
          salesGmvEstimate: Math.round(num(row.sales_gmv_estimate) ?? 0),
        };
      }),
    );
  }

  return replacePeriod(executor, "day", date, rows);
}

interface DayPeriodRow {
  scope_type: ScopeType;
  scope_ref: string;
  stock_filter: StockFilter;
  period_key: string;
  product_count: number;
  avg_price: number | null;
  avg_price_per_kg: number | null;
  discount_depth_pct: number | null;
  min_price: number | null;
  max_price: number | null;
  in_stock_pct: number | null;
  discount_sku_pct: number | null;
  avg_rating: number | null;
  reviews_total: number | null;
  sales_estimate: number | null;
  sales_gmv_estimate: number | null;
}

function weightedAverage(
  rows: DayPeriodRow[],
  pick: (row: DayPeriodRow) => number | null,
): number | null {
  let sum = 0;
  let weight = 0;
  for (const row of rows) {
    const value = pick(row);
    const rowWeight = Number(row.product_count ?? 0);
    if (value == null || !Number.isFinite(value) || rowWeight <= 0) continue;
    sum += value * rowWeight;
    weight += rowWeight;
  }
  return weight > 0 ? sum / weight : null;
}

function extremum(
  rows: DayPeriodRow[],
  pick: (row: DayPeriodRow) => number | null,
  mode: "min" | "max",
): number | null {
  let result: number | null = null;
  for (const row of rows) {
    const value = pick(row);
    if (value == null || !Number.isFinite(value)) continue;
    result = result == null ? value : mode === "min" ? Math.min(result, value) : Math.max(result, value);
  }
  return result;
}

/** Уровень B: дневные сводки → метрики месяца/квартала/года. */
function computePeriodMetrics(rows: DayPeriodRow[]): MetricRow {
  const first = rows[0]!;
  const last = rows[rows.length - 1]!;

  const avgPrice = weightedAverage(rows, (row) => row.avg_price);
  const priceStart = num(first.avg_price);
  const priceEnd = num(last.avg_price);
  const priceChangePct =
    priceStart != null && priceEnd != null && priceStart !== 0
      ? ((priceEnd - priceStart) / priceStart) * 100
      : null;

  const ratingStart = num(first.avg_rating);
  const ratingEnd = num(last.avg_rating);
  const ratingDelta =
    ratingStart != null && ratingEnd != null ? ratingEnd - ratingStart : null;

  const reviewsTotal = num(last.reviews_total);
  const reviewsDelta =
    num(first.reviews_total) != null && reviewsTotal != null
      ? reviewsTotal - (first.reviews_total as number)
      : null;

  return {
    scopeType: first.scope_type,
    scopeRef: first.scope_ref,
    stockFilter: first.stock_filter,
    productCount: Math.max(...rows.map((row) => Number(row.product_count ?? 0))),
    avgPrice,
    avgPricePerKg: round2(weightedAverage(rows, (row) => row.avg_price_per_kg)),
    discountDepthPct: round2(weightedAverage(rows, (row) => row.discount_depth_pct)),
    minPrice: extremum(rows, (row) => row.min_price, "min"),
    maxPrice: extremum(rows, (row) => row.max_price, "max"),
    priceStart,
    priceEnd,
    priceChangePct: round2(priceChangePct),
    inStockPct: round2(weightedAverage(rows, (row) => row.in_stock_pct)),
    discountSkuPct: round2(weightedAverage(rows, (row) => row.discount_sku_pct)),
    avgRating: round2(weightedAverage(rows, (row) => row.avg_rating)),
    ratingStart,
    ratingEnd,
    ratingDelta: round2(ratingDelta),
    reviewsTotal,
    reviewsDelta,
    salesEstimate: rows.reduce((sum, row) => sum + (num(row.sales_estimate) ?? 0), 0),
    salesGmvEstimate: rows.reduce((sum, row) => sum + (num(row.sales_gmv_estimate) ?? 0), 0),
  };
}

export async function rollupPeriod(
  executor: SqlExecutor,
  periodType: Exclude<PeriodType, "day">,
  key: string,
): Promise<number> {
  const bounds = periodBounds(periodType, key);

  // Читаем только дневные сводки (не сырые снимки) — экономия чтений D1.
  const dayRows = await executor.all<DayPeriodRow>(
    `SELECT scope_type, scope_ref, stock_filter, period_key, product_count,
            avg_price, avg_price_per_kg, discount_depth_pct, min_price, max_price,
            in_stock_pct, discount_sku_pct,
            avg_rating, reviews_total, sales_estimate, sales_gmv_estimate
       FROM aggregated_metrics
      WHERE period_type = 'day' AND period_key BETWEEN ? AND ?
      ORDER BY scope_type, scope_ref, stock_filter, period_key`,
    [bounds.start, bounds.end],
  );

  const groups = new Map<string, DayPeriodRow[]>();
  for (const row of dayRows) {
    const groupKey = `${row.scope_type}|${row.scope_ref}|${row.stock_filter}`;
    const bucket = groups.get(groupKey);
    if (bucket) bucket.push(row);
    else groups.set(groupKey, [row]);
  }

  const metrics = [...groups.values()].map(computePeriodMetrics);
  return replacePeriod(executor, periodType, key, metrics);
}

export interface RollupRangeOptions {
  includeDays?: boolean;
  includeMonths?: boolean;
  includeQuarters?: boolean;
  includeYears?: boolean;
}

export interface RollupRangeResult {
  dates: number;
  dayRows: number;
  monthRows: number;
  quarterRows: number;
  yearRows: number;
}

/** Backfill: дни из снимков, затем месяцы/кварталы/годы из дневных сводок. */
export async function rollupRange(
  executor: SqlExecutor,
  from: string,
  to: string,
  options: RollupRangeOptions = {},
): Promise<RollupRangeResult> {
  const opts = {
    includeDays: true,
    includeMonths: true,
    includeQuarters: true,
    includeYears: true,
    ...options,
  };
  const dates = enumerateDates(from, to);
  const covered = periodsCovered(from, to);

  let dayRows = 0;
  if (opts.includeDays) {
    for (const date of dates) dayRows += await rollupDay(executor, date);
  }

  let monthRows = 0;
  if (opts.includeMonths) {
    for (const key of covered.months) monthRows += await rollupPeriod(executor, "month", key);
  }
  let quarterRows = 0;
  if (opts.includeQuarters) {
    for (const key of covered.quarters) quarterRows += await rollupPeriod(executor, "quarter", key);
  }
  let yearRows = 0;
  if (opts.includeYears) {
    for (const key of covered.years) yearRows += await rollupPeriod(executor, "year", key);
  }

  return { dates: dates.length, dayRows, monthRows, quarterRows, yearRows };
}

/**
 * Движения остатков для реальных продаж (Мойчай: числовой stock).
 * Идемпотентно: пересчитывает движения за конкретную дату.
 *
 * У фасовок одного external_id (Мойчай) stock — общий остаток карточки,
 * поэтому движение пишем только на representative SKU (MIN id), иначе
 * один и тот же расход посчитался бы по каждой фасовке.
 *
 * Аудит 1.6: сравниваем не строго со вчерашним снимком, а с последним
 * доступным не старше DIFF_STOCK_MAX_GAP_DAYS дней — если парсер
 * пропустил карточку на день, расход не теряется. Положительная дельта
 * (пополнение склада) записывается, но в продажи не попадает
 * (фильтр quantity < 0 на уровне rollup).
 *
 * Аудит 2.2: только магазины с shops.has_stock_data = 1 — числовые
 * остатки tastycoffee выуживаются из текстовых статусов и зашумляли
 * sales_estimate / sales_gmv_estimate.
 */
export async function diffStock(executor: SqlExecutor, date: string): Promise<number> {
  assertDateKey(date);
  await executor.run("DELETE FROM stock_movements WHERE date = ?", [date]);
  const result = await executor.run(
    `INSERT INTO stock_movements (product_id, date, quantity)
     SELECT curr.product_id, curr.date, curr.stock - prev.stock
       FROM daily_snapshots curr
       JOIN products p ON p.id = curr.product_id
       JOIN shops sh ON sh.id = p.shop_id AND sh.has_stock_data = 1
       JOIN daily_snapshots prev
         ON prev.product_id = curr.product_id
        AND prev.date = (
          SELECT MAX(s2.date) FROM daily_snapshots s2
           WHERE s2.product_id = curr.product_id AND s2.date < curr.date
        )
      WHERE curr.date = ?
        AND curr.stock IS NOT NULL
        AND prev.stock IS NOT NULL
        AND curr.stock <> prev.stock
        AND prev.date >= date(curr.date, '-${DIFF_STOCK_MAX_GAP_DAYS} day')
        AND curr.product_id = (
          SELECT MIN(p2.id)
            FROM products p2
           WHERE p2.shop_id = p.shop_id
             AND p2.external_id = p.external_id
             AND p2.is_current = 1
        )`,
    [date],
  );
  return result.changes ?? 0;
}

export interface ShopsFreshnessOptions {
  maxAgeHours: number;
  now: Date;
}

export interface ShopFreshness {
  slug: string;
  stale: boolean;
  ageHours: number | null;
  logged: boolean;
}

/**
 * Freshness ВСЕХ активных магазинов одним запросом (аудит лимита
 * subrequests: раньше проверялся только захардкоженный магазин, а на
 * 10 магазинах поштучные проверки съели бы половину лимита 50).
 * Если успешного ingest не было дольше maxAgeHours, пишем failed-строку
 * в ingest_runs, чтобы статус был виден в /api/health и мониторинге.
 * Повторные failed-строки за 24 часа не плодим (аудит H6).
 */
export async function checkShopsFreshness(
  executor: SqlExecutor,
  options: ShopsFreshnessOptions,
): Promise<ShopFreshness[]> {
  const shops = await executor.all<{
    id: number;
    slug: string;
    last_ok_at: string | null;
    last_freshness_at: string | null;
  }>(
    `SELECT s.id, s.slug,
        (SELECT MAX(ir.finished_at) FROM ingest_runs ir
          WHERE ir.shop_id = s.id AND ir.status = 'ok') AS last_ok_at,
        (SELECT MAX(fr.started_at) FROM ingest_runs fr
          WHERE fr.shop_id = s.id AND fr.source = 'freshness') AS last_freshness_at
       FROM shops s
      WHERE s.is_active = 1
      ORDER BY s.id`,
  );

  const results: ShopFreshness[] = [];
  for (const shop of shops) {
    const finishedAt = shop.last_ok_at ?? null;
    const ageMs = finishedAt
      ? options.now.getTime() - new Date(finishedAt).getTime()
      : Number.POSITIVE_INFINITY;
    const stale = finishedAt == null || ageMs > options.maxAgeHours * 3_600_000;

    const lastFreshnessAt = shop.last_freshness_at ?? null;
    const alreadyLogged =
      lastFreshnessAt != null &&
      options.now.getTime() - new Date(lastFreshnessAt).getTime() < 24 * 3_600_000;

    let logged = false;
    if (stale && !alreadyLogged) {
      const message =
        finishedAt == null
          ? "Успешных ingest еще не было"
          : `Нет успешного ingest ${Math.round(ageMs / 3_600_000)} ч (порог ${options.maxAgeHours} ч)`;
      await executor.run(
        `INSERT INTO ingest_runs
           (shop_id, source, status, started_at, finished_at, products_seen, errors)
         VALUES (?, 'freshness', 'failed', ?, ?, 0, ?)`,
        [
          shop.id,
          options.now.toISOString(),
          options.now.toISOString(),
          JSON.stringify([{ message }]),
        ],
      );
      logged = true;
    }

    results.push({
      slug: shop.slug,
      stale,
      ageHours: Number.isFinite(ageMs) ? Math.round(ageMs / 3_600_000) : null,
      logged,
    });
  }
  return results;
}
