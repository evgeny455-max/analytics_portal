/**
 * Агрегация дневных строк aggregated_metrics «на лету» за диапазон дат.
 *
 * Сверхлёгкая архитектура: в БД хранятся только period_type = 'day'.
 * Дашборд читает не более 365 (плюс одна базовая) дневных строк на срез
 * и вычисляет KPI/серии в JS, не материализуя месяц/квартал/год.
 *
 * Правила (ТЗ):
 *  - reviews_delta / sales_estimate / sales_gmv_estimate — суммы за интервал;
 *  - avg_price / avg_price_per_kg / discount_depth_pct / in_stock_pct /
 *    discount_sku_pct / avg_rating — взвешенное среднее по product_count;
 *  - product_count — значение последнего дня интервала;
 *  - price_change_pct / rating_delta — разница последнего и первого дня.
 */

/** Минимальный набор полей дневной строки, нужный для сводки. */
export interface DailyMetricLike {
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
  reviews_delta: number | null;
  sales_estimate: number | null;
  sales_gmv_estimate: number | null;
}

export interface RangeMetricSummary {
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

function num(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function round2(value: number | null): number | null {
  return value == null ? null : Math.round(value * 100) / 100;
}

/** Взвешенное по product_count среднее; дни с null/нулевым весом пропускаются. */
function weightedAverage(
  rows: readonly DailyMetricLike[],
  pick: (row: DailyMetricLike) => number | null,
): number | null {
  let sum = 0;
  let weight = 0;
  for (const row of rows) {
    const value = num(pick(row));
    const rowWeight = num(row.product_count) ?? 0;
    if (value == null || rowWeight <= 0) continue;
    sum += value * rowWeight;
    weight += rowWeight;
  }
  return weight > 0 ? sum / weight : null;
}

/**
 * Прирост отзывов по дням: total(i) − total(i−1). Базовая строка (день до
 * начала интервала) позволяет честно посчитать дельту первого дня.
 * Если totals нет, берём неявные дневные reviews_delta.
 */
export function deriveReviewsDeltas(
  rows: readonly DailyMetricLike[],
  baseline?: DailyMetricLike | null,
): Array<number | null> {
  // Пустой пул (product_count = 0) пишет reviews_total = 0 даже когда
  // товаров в нём нет: как база для дельты он завысил бы «прирост» первого
  // дня на весь reviews_total интервала. Такую базовую строку игнорируем.
  const usableBaseline =
    baseline != null && (num(baseline.product_count) ?? 0) > 0 ? baseline : null;
  let previous = num(usableBaseline?.reviews_total);
  return rows.map((row) => {
    const total = num(row.reviews_total);
    let delta: number | null = null;
    if (previous != null && total != null) {
      delta = total - previous;
    } else {
      const explicit = num(row.reviews_delta);
      if (explicit != null && explicit !== 0) delta = explicit;
    }
    if (total != null) previous = total;
    return delta;
  });
}

function sumNullable(rows: readonly DailyMetricLike[], pick: (row: DailyMetricLike) => number | null): number | null {
  let sum = 0;
  let seen = false;
  for (const row of rows) {
    const value = num(pick(row));
    if (value == null) continue;
    sum += value;
    seen = true;
  }
  return seen ? sum : null;
}

/**
 * Сводка по диапазону дневных строк (rows должны быть отсортированы по
 * period_key возрастанию). baseline — день до интервала для дельты отзывов.
 */
export function summarizeDailyRange(
  rows: readonly DailyMetricLike[],
  baseline?: DailyMetricLike | null,
): RangeMetricSummary {
  const first = rows[0] ?? null;
  const last = rows[rows.length - 1] ?? null;

  const priceStart = num(first?.avg_price);
  const priceEnd = num(last?.avg_price);
  const ratingStart = num(first?.avg_rating);
  const ratingEnd = num(last?.avg_rating);

  const reviewsDeltas = deriveReviewsDeltas(rows, baseline);
  const reviewsDelta = reviewsDeltas.some((value) => value != null)
    ? reviewsDeltas.reduce<number>((sum, value) => sum + (value ?? 0), 0)
    : null;

  const minPrices = rows.map((row) => num(row.min_price)).filter((value): value is number => value != null);
  const maxPrices = rows.map((row) => num(row.max_price)).filter((value): value is number => value != null);

  return {
    productCount: Number(last?.product_count ?? 0),
    avgPrice: weightedAverage(rows, (row) => row.avg_price),
    avgPricePerKg: round2(weightedAverage(rows, (row) => row.avg_price_per_kg)),
    discountDepthPct: round2(weightedAverage(rows, (row) => row.discount_depth_pct)),
    minPrice: minPrices.length > 0 ? Math.min(...minPrices) : null,
    maxPrice: maxPrices.length > 0 ? Math.max(...maxPrices) : null,
    priceStart,
    priceEnd,
    priceChangePct:
      priceStart != null && priceEnd != null && priceStart !== 0
        ? round2(((priceEnd - priceStart) * 100) / priceStart)
        : null,
    inStockPct: round2(weightedAverage(rows, (row) => row.in_stock_pct)),
    discountSkuPct: round2(weightedAverage(rows, (row) => row.discount_sku_pct)),
    avgRating: weightedAverage(rows, (row) => row.avg_rating),
    ratingStart,
    ratingEnd,
    ratingDelta:
      ratingStart != null && ratingEnd != null
        ? round2(ratingEnd - ratingStart)
        : null,
    reviewsTotal: num(last?.reviews_total),
    reviewsDelta,
    salesEstimate: sumNullable(rows, (row) => row.sales_estimate),
    salesGmvEstimate: sumNullable(rows, (row) => row.sales_gmv_estimate),
  };
}

// ==========================================================================
// Диапазоны дат и пресеты (общие для сервера и ControlBar).
// ==========================================================================

export const MAX_RANGE_DAYS = 365;

export const RANGE_PRESETS = [
  { value: "1d", label: "1 день", days: 1 },
  { value: "7d", label: "7 дней (неделя)", days: 7 },
  { value: "30d", label: "30 дней (месяц)", days: 30 },
  { value: "90d", label: "90 дней (квартал)", days: 90 },
  { value: "365d", label: "1 год", days: 365 },
] as const;

export type RangePresetValue = (typeof RANGE_PRESETS)[number]["value"];
export type RangePreset = RangePresetValue | "custom";

export const DEFAULT_RANGE_PRESET: RangePresetValue = "30d";

export function isDateKey(value: string | undefined | null): value is string {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const time = Date.parse(`${value}T00:00:00.000Z`);
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value;
}

export function addDays(dateKey: string, days: number): string {
  const date = new Date(`${dateKey}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

/** Разница в днях (to − from). */
export function daysBetweenIso(from: string, to: string): number {
  const fromTime = Date.parse(`${from}T00:00:00.000Z`);
  const toTime = Date.parse(`${to}T00:00:00.000Z`);
  return Math.round((toTime - fromTime) / 86_400_000);
}

function presetDays(value: string | undefined): number | null {
  const preset = RANGE_PRESETS.find((item) => item.value === value);
  return preset ? preset.days : null;
}

export interface ResolvedRange {
  from: string;
  to: string;
  /** Пресет из URL, либо "custom" для календарного диапазона. */
  preset: RangePreset;
  rangeDays: number;
}

/** Разбирает from/to/preset, ограничивает интервал MAX_RANGE_DAYS днями. */
export function resolveRange(
  params: { from?: string; to?: string; preset?: string },
  now: Date = new Date(),
): ResolvedRange {
  const today = now.toISOString().slice(0, 10);
  let to = isDateKey(params.to) ? params.to : today;

  let from: string;
  let preset: RangePreset;
  if (isDateKey(params.from)) {
    from = params.from;
    preset = "custom";
  } else {
    const requested = presetDays(params.preset) ?? presetDays(DEFAULT_RANGE_PRESET)!;
    from = addDays(to, -(requested - 1));
    const known = RANGE_PRESETS.find((item) => item.days === requested);
    preset = (known?.value ?? DEFAULT_RANGE_PRESET) as RangePreset;
  }

  if (from > to) {
    const swap = from;
    from = to;
    to = swap;
  }

  const minFrom = addDays(to, -(MAX_RANGE_DAYS - 1));
  if (from < minFrom) from = minFrom;

  return { from, to, preset, rangeDays: daysBetweenIso(from, to) + 1 };
}
