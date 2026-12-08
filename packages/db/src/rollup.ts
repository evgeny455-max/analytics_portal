import {
  DELIST_AFTER_STALE_DAYS,
  SNAPSHOT_CARRY_WINDOW_DAYS,
} from "@analytics/shared";
import type { SqlExecutor, SqlParam, SqlStatement } from "./executor";

export type ScopeType =
  | "shop"
  | "category"
  | "brand"
  | "region"
  | "caffeine"
  | "roast"
  | "processing";
/** Сверхлёгкая архитектура: материализуем только дневные сводки. */
export type AggregatedPeriodType = "day";

export type StockFilter = "all" | "in_stock" | "out_of_stock";
export const STOCK_FILTERS: readonly StockFilter[] = ["all", "in_stock", "out_of_stock"];

/**
 * Минимальная фасовка для средневзвешенной цены за 1 кг: пробники (8–25 г)
 * с высокой удельной ценой искажали невзвешенное среднее (аудит 2.3).
 * Штучные товары (weight_g IS NULL) в метрике не участвуют.
 */
const AVG_PER_KG_MIN_WEIGHT_G = 50;

/**
 * Аудит бюджета D1 (бренды): в дневном rollup бренд-скоп считаем только
 * для брендов с >= 3 карточками. Мультибрендовые каталоги следующей
 * волны (зоотовары, химия) дали бы сотни скоупов × 3 пула × 2 записи
 * (DELETE+INSERT) в день, раздувая aggregated_metrics и чтения периодов.
 */
const BRAND_MIN_PRODUCT_COUNT = 3;

/**
 * На сколько дней назад допустим последний снимок при расчёте движения
 * остатков. Сравнение строго «со вчера» теряло расход, если парсер
 * пропускал карточку на день; дальше N дней атрибуция сомнительна —
 * там могли быть циклы пополнения (аудит 1.6).
 *
 * Аудит дельта-снимков: окно обязано покрывать фактический heartbeat
 * (клиентский дельта-кэш шлёт неизменный SKU раз в 7 дней) — иначе расход
 * после «тихой» недели (снимки не менялись, пока цена/остаток стояли на
 * месте) терялся бы целиком. Запас до 13 дней (DELIST_AFTER_STALE_DAYS)
 * переживает и пропуски прогонов. Промежуточные изменения остатка всегда
 * пишут снимок, поэтому атрибуция внутри окна остается точной.
 */
export const DIFF_STOCK_MAX_GAP_DAYS = DELIST_AFTER_STALE_DAYS;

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

function metricParams(row: MetricRow, key: string): SqlParam[] {
  return [
    row.scopeType,
    row.scopeRef,
    row.stockFilter,
    "day",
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

async function replaceDay(
  executor: SqlExecutor,
  key: string,
  rows: MetricRow[],
): Promise<number> {
  // Аудит C2: один batch вместо N отдельных run() — 1 subrequest на день
  const statements: SqlStatement[] = [
    {
      sql: "DELETE FROM aggregated_metrics WHERE period_type = 'day' AND period_key = ?",
      params: [key],
    },
  ];
  for (const row of rows) {
    statements.push({ sql: INSERT_SQL, params: metricParams(row, key) });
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

// ==========================================================================
// Уровень A: снимки -> метрики дня. Однопроходная схема (аудит бюджета D1).
// ==========================================================================

/**
 * Суффиксы пулов наличия в колонках однопроходного запроса.
 */
type PoolKey = StockFilter;

const POOL_ROW_CONDITION: Record<PoolKey, string> = {
  all: "TRUE",
  in_stock: "b.in_stock = 1",
  out_of_stock: "b.in_stock = 0",
};

const POOL_CARD_CONDITION: Record<PoolKey, string> = {
  all: "TRUE",
  in_stock: "b.card_in_stock = 1",
  out_of_stock: "b.card_in_stock = 0",
};

function withPool(pool: PoolKey, condition: string): string {
  return pool === "all" ? condition : `${POOL_ROW_CONDITION[pool]} AND ${condition}`;
}

/**
 * Агрегаты одного дня сразу для трёх пулов наличия в ОДНОМ проходе по
 * снимкам. Раньше каждый пул сканировал базу отдельно (2 запроса × 3
 * пула = 6 полных проходов на дату; на 8 магазинах это ~5M rows read —
 * весь дневной лимит Free). CASE-условие внутри агрегата эквивалентно
 * FILTER (WHERE ...) по стоимости, но переносимо между сборками SQLite.
 */
function dayAggregateColumns(): string {
  const cols: string[] = [];
  const push = (name: string, expr: (pool: PoolKey) => string): void => {
    for (const pool of STOCK_FILTERS) cols.push(`${expr(pool)} AS ${name}_${pool}`);
  };

  push("product_count", (pool) =>
    pool === "all"
      ? "COUNT(DISTINCT b.product_id)"
      : `COUNT(DISTINCT CASE WHEN ${POOL_ROW_CONDITION[pool]} THEN b.product_id END)`,
  );
  push("avg_price", (pool) => `AVG(CASE WHEN ${POOL_ROW_CONDITION[pool]} THEN b.price END)`);
  push("avg_price_per_kg", (pool) => {
    const heavy = withPool(pool, `b.weight_g >= ${AVG_PER_KG_MIN_WEIGHT_G}`);
    return (
      `SUM(CASE WHEN ${heavy} THEN b.price END) * 1000.0 / ` +
      `NULLIF(SUM(CASE WHEN ${heavy} THEN b.weight_g END), 0)`
    );
  });
  push("discount_depth_pct", (pool) => {
    const discounted = withPool(pool, "b.old_price IS NOT NULL AND b.old_price > b.price");
    return `AVG(CASE WHEN ${discounted} THEN (b.old_price - b.price) * 100.0 / b.old_price END)`;
  });
  push("min_price", (pool) => `MIN(CASE WHEN ${POOL_ROW_CONDITION[pool]} THEN b.price END)`);
  push("max_price", (pool) => `MAX(CASE WHEN ${POOL_ROW_CONDITION[pool]} THEN b.price END)`);
  push("in_stock_pct", (pool) => `AVG(CASE WHEN ${POOL_ROW_CONDITION[pool]} THEN b.in_stock END) * 100.0`);
  push("discount_sku_pct", (pool) => {
    const discounted = withPool(pool, "b.old_price IS NOT NULL AND b.old_price > b.price");
    return `AVG(CASE WHEN ${discounted} THEN 1.0 WHEN ${POOL_ROW_CONDITION[pool]} THEN 0.0 END) * 100.0`;
  });
  push("avg_rating", (pool) => `AVG(CASE WHEN ${POOL_ROW_CONDITION[pool]} THEN b.rating END)`);
  push("sales_estimate", (pool) => `COALESCE(SUM(CASE WHEN ${POOL_ROW_CONDITION[pool]} THEN b.sold_qty END), 0)`);
  push("sales_gmv_estimate", (pool) =>
    `COALESCE(SUM(CASE WHEN ${POOL_ROW_CONDITION[pool]} THEN b.sold_gmv END), 0)`,
  );
  // Аудит точности пулов наличия: отзывы считаются по УНИКАЛЬНЫМ
  // карточкам (MAX по фасовкам, pool — по card_in_stock), а не по
  // фасовкам: строка-представитель card_rn = 1 вносит card_reviews
  // карточки ровно один раз.
  push("reviews_total", (pool) =>
    `COALESCE(SUM(CASE WHEN b.card_rn = 1 AND ${POOL_CARD_CONDITION[pool]} THEN b.card_reviews END), 0)`,
  );
  return cols.join(",\n        ");
}

/**
 * База дня: carry-forward (аудит дельта-снимков). Берём последний снимок
 * каждого живого товара (is_current/is_active) в окне до
 * SNAPSHOT_CARRY_WINDOW_DAYS (13) дней — «тихие» дни без записей не
 * выкалывают товар из метрик. Доступ к снимкам идёт через узкий диапазон
 * дат по idx_snapshots_date (CTE recent), а не коррелированным MAX(date)
 * на каждую строку. Окно работоспособно вместе с ingest-heartbeat
 * (SNAPSHOT_HEARTBEAT_DAYS=7): carry-запас 13 дней переживает ещё и
 * пропуски прогонов до 6 дней — см. packages/shared/src/snapshot-policy.ts.
 */
function dayBaseCte(): string {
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

  return `WITH decaf AS (
    SELECT DISTINCT product_id FROM product_tags WHERE tag = 'decaf'
  ),
  snap AS (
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
      (dc.product_id IS NOT NULL) AS is_decaf
    FROM (
      -- Сначала узкий диапазон дат по idx_snapshots_date, затем last-date
      -- каждого товара. Раньше коррелированный MAX(date) по ds.product_id
      -- заставлял сканировать все накопленные снимки/все текущие товары.
      SELECT product_id, MAX(date) AS last_date
        FROM daily_snapshots
       WHERE date <= ? AND date >= date(?, '-${SNAPSHOT_CARRY_WINDOW_DAYS} day')
       GROUP BY product_id
    ) recent
    JOIN daily_snapshots ds
      ON ds.product_id = recent.product_id AND ds.date = recent.last_date
    JOIN products p ON p.id = ds.product_id AND p.is_current = 1 AND p.is_active = 1
    LEFT JOIN decaf dc ON dc.product_id = ds.product_id
  ),
  perkg AS (
    SELECT shop_id, external_id, AVG(price * 1000.0 / weight_g) AS avg_price_per_g
      FROM snap
     WHERE weight_g > 0
     GROUP BY shop_id, external_id
  ),
  movements AS (
    SELECT
      sm.product_id,
      SUM(CASE WHEN sm.quantity < 0 THEN -sm.quantity ELSE 0 END) AS sold_qty,
      SUM(CASE WHEN sm.quantity < 0
          THEN -sm.quantity * CASE
                 WHEN s.weight_g > 0 THEN COALESCE(pk.avg_price_per_g, s.price * 1000.0 / s.weight_g)
                 ELSE s.price
               END
          ELSE 0 END) AS sold_gmv
    FROM stock_movements sm
    JOIN snap s ON s.product_id = sm.product_id
    LEFT JOIN perkg pk ON pk.shop_id = s.shop_id AND pk.external_id = s.external_id
    WHERE sm.date = ?
    GROUP BY sm.product_id
  ),
  base_raw AS (
    SELECT
      sn.*,
      CASE WHEN sn.is_decaf = 1 OR sn.caffeine_num < 0.2 THEN 'Decaf (<0.2%)'
           WHEN sn.caffeine_num < 1.15 THEN 'Низкий (до 1.15%)'
           WHEN sn.caffeine_num <= 1.4 THEN 'Средний (1.15–1.4%)'
           WHEN sn.caffeine_num > 1.4 THEN 'Высокий (>1.4%)'
      END AS caffeine_bucket,
      COALESCE(mv.sold_qty, 0) AS sold_qty,
      COALESCE(mv.sold_gmv, 0) AS sold_gmv
    FROM snap sn
    LEFT JOIN movements mv ON mv.product_id = sn.product_id
  ),
  base_win AS (
    SELECT
      base_raw.*,
      MAX(base_raw.reviews_count) OVER w_card AS card_reviews,
      MAX(base_raw.in_stock) OVER w_card AS card_in_stock,
      ROW_NUMBER() OVER w_card_order AS card_rn
    FROM base_raw
    WINDOW
      w_card AS (PARTITION BY base_raw.shop_id, base_raw.external_id, base_raw.category_id,
                 base_raw.brand, base_raw.region_norm, base_raw.caffeine_bucket,
                 base_raw.roast_norm, base_raw.processing_norm),
      w_card_order AS (PARTITION BY base_raw.shop_id, base_raw.external_id, base_raw.category_id,
                 base_raw.brand, base_raw.region_norm, base_raw.caffeine_bucket,
                 base_raw.roast_norm, base_raw.processing_norm ORDER BY base_raw.product_id)
  )`;
}

const COFFEE_JOIN = `JOIN categories c ON c.id = b.category_id AND c.slug = 'coffee'`;

/**
 * Уровень A: снимки за день → метрики дня по scope (shop/category/brand/
 * region/caffeine/roast/processing) отдельно для пулов all / in_stock /
 * out_of_stock — одним проходом на запрос (аудит бюджета D1).
 * Возвращает число записанных строк.
 */
export async function rollupDay(executor: SqlExecutor, date: string): Promise<number> {
  assertDateKey(date);

  const aggCols = dayAggregateColumns();
  const base = dayBaseCte();
  const params: SqlParam[] = [date, date, date];

  // D1: не более 5 terms в compound SELECT — поэтому два запроса (5 + 2),
  // а не один UNION ALL из 7 веток. Срезы region/caffeine/roast/processing
  // строятся из JSON характеристик products.attributes (миграции 0003–0004),
  // только кофе. Бренды — с порогом BRAND_MIN_PRODUCT_COUNT.
  const [core, roastAndProcessing] = await Promise.all([
    executor.all(`${base}
      SELECT 'shop' AS scope_type, CAST(b.shop_id AS TEXT) AS scope_ref,
        ${aggCols}
        FROM base_win b
       GROUP BY b.shop_id
      UNION ALL
      SELECT 'category', CAST(b.category_id AS TEXT),
        ${aggCols}
        FROM base_win b
       GROUP BY b.category_id
      UNION ALL
      SELECT 'brand', b.brand,
        ${aggCols}
        FROM base_win b
       WHERE b.brand IS NOT NULL
       GROUP BY b.brand
      HAVING COUNT(DISTINCT b.product_id) >= ${BRAND_MIN_PRODUCT_COUNT}
      UNION ALL
      SELECT 'region', b.region_norm,
        ${aggCols}
        FROM base_win b
        ${COFFEE_JOIN}
       WHERE b.region_norm IS NOT NULL AND b.region_norm <> ''
       GROUP BY b.region_norm
      UNION ALL
      SELECT 'caffeine', b.caffeine_bucket,
        ${aggCols}
        FROM base_win b
        ${COFFEE_JOIN}
       WHERE b.caffeine_bucket IS NOT NULL
       GROUP BY b.caffeine_bucket`, params),
    executor.all(`${base}
      SELECT 'roast' AS scope_type, b.roast_norm AS scope_ref,
        ${aggCols}
        FROM base_win b
        ${COFFEE_JOIN}
       WHERE b.roast_norm IS NOT NULL
       GROUP BY b.roast_norm
      UNION ALL
      SELECT 'processing', b.processing_norm,
        ${aggCols}
        FROM base_win b
        ${COFFEE_JOIN}
       WHERE b.processing_norm IS NOT NULL AND b.processing_norm <> ''
       GROUP BY b.processing_norm`, params),
  ]);

  const rows: MetricRow[] = [];
  for (const row of [...core, ...roastAndProcessing]) {
    const scopeType = row["scope_type"];
    if (typeof scopeType !== "string" || !scopeType) {
      throw new Error("rollupDay: в результате запроса отсутствует scope_type");
    }
    const scopeRef = String(row["scope_ref"]);
    for (const stockFilter of STOCK_FILTERS) {
      const avgPrice = num(row[`avg_price_${stockFilter}`]);
      const avgRating = num(row[`avg_rating_${stockFilter}`]);
      rows.push({
        scopeType: scopeType as ScopeType,
        scopeRef,
        stockFilter,
        productCount: Number(row[`product_count_${stockFilter}`] ?? 0),
        avgPrice,
        avgPricePerKg: round2(num(row[`avg_price_per_kg_${stockFilter}`])),
        discountDepthPct: round2(num(row[`discount_depth_pct_${stockFilter}`])),
        minPrice: num(row[`min_price_${stockFilter}`]),
        maxPrice: num(row[`max_price_${stockFilter}`]),
        priceStart: avgPrice,
        priceEnd: avgPrice,
        priceChangePct: 0,
        inStockPct: round2(num(row[`in_stock_pct_${stockFilter}`])),
        discountSkuPct: round2(num(row[`discount_sku_pct_${stockFilter}`])),
        avgRating,
        ratingStart: avgRating,
        ratingEnd: avgRating,
        ratingDelta: 0,
        reviewsTotal: num(row[`reviews_total_${stockFilter}`]),
        reviewsDelta: 0,
        salesEstimate: Math.round(num(row[`sales_estimate_${stockFilter}`]) ?? 0),
        salesGmvEstimate: Math.round(num(row[`sales_gmv_estimate_${stockFilter}`]) ?? 0),
      });
    }
  }

  return replaceDay(executor, date, rows);
}

// ==========================================================================
// Backfill: только дневные сводки. Месяц/квартал/год материализованно
// больше не считаются — дашборд агрегирует дни на лету (packages/shared).
// ==========================================================================

export interface RollupRangeResult {
  dates: number;
  dayRows: number;
}

/** Backfill: последовательно пересчитывает дневные сводки диапазона. */
export async function rollupRange(
  executor: SqlExecutor,
  from: string,
  to: string,
): Promise<RollupRangeResult> {
  const dates = enumerateDates(from, to);
  let dayRows = 0;
  for (const date of dates) dayRows += await rollupDay(executor, date);
  return { dates: dates.length, dayRows };
}

// ==========================================================================
// Движения остатков, watermark и freshness.
// ==========================================================================

/**
 * Движения остатков для реальных продаж (Мойчай/МИФ/Гельтек:
 * shops.has_stock_data = 1). Идемпотентно: пересчитывает движения за дату.
 *
 * Представитель карточки (external_id): MIN(id) среди SKU, У КОТОРЫХ
 * ЕСТЬ численный остаток на эту дату (аудит 1.2). Раньше брался голый
 * MIN(id) среди текущих версий: у МИФа формат paperbook пишется первым
 * (минимальный id), но SCD-2-переиздание (новая обложка/ISBN) давало
 * бумажной книге НОВЫЙ id — представителем становился ebook с
 * stock = NULL, и diffStock терял все продажи бумажной книги. Новый
 * вариант выбирает paperbook даже после переиздания; для Мойчая
 * (остаток дублируется на все фасовки) поведение не меняется.
 *
 * Аудит 1.6: сравниваем не строго со вчерашним снимком, а с последним
 * доступным не старше DIFF_STOCK_MAX_GAP_DAYS дней (окно покрывает
 * heartbeat дельта-снимков). Положительная дельта (пополнение склада)
 * записывается, но в продажи не попадает (фильтр quantity < 0).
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
            JOIN daily_snapshots s2 ON s2.product_id = p2.id AND s2.date = curr.date
           WHERE p2.shop_id = p.shop_id
             AND p2.external_id = p.external_id
             AND p2.is_current = 1
             AND s2.stock IS NOT NULL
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

// ==========================================================================
// Guard пересчета (аудит бюджета D1): job_state + watermark ingest_runs.
// ==========================================================================

export async function getJobState(executor: SqlExecutor, key: string): Promise<string | null> {
  const rows = await executor.all<{ value: string }>(
    "SELECT value FROM job_state WHERE key = ?",
    [key],
  );
  return rows[0]?.value ?? null;
}

export async function setJobState(
  executor: SqlExecutor,
  key: string,
  value: string,
): Promise<void> {
  await executor.run(
    `INSERT INTO job_state (key, value, updated_at)
     VALUES (?, ?, datetime('now'))
     ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    [key, value],
  );
}

/**
 * Watermark успешных чанков для payload-даты (ingest_runs.payload_date,
 * миграция 0010): время последнего завершенного 'ok'-чанка с этой датой
 * collected_at. По finished_at срез нельзя: хвостовые чанки прогона могут
 * дописываться после запуска daily-задачи, а бэкфиллы носят старую
 * payload-дату при свежем finished_at.
 */
export async function maxOkIngestFinishedAt(
  executor: SqlExecutor,
  payloadDate: string,
): Promise<string> {
  const rows = await executor.all<{ watermark: string }>(
    `SELECT COALESCE(MAX(finished_at), '') AS watermark
       FROM ingest_runs
      WHERE status = 'ok' AND payload_date = ?`,
    [payloadDate],
  );
  return rows[0]?.watermark ?? "";
}
