/**
 * Сверхлёгкая архитектура витрины: единственный период хранения — день.
 * Месяц/квартал/год больше не материализуются в aggregated_metrics —
 * дашборд агрегирует дневные строки «на лету» за выбранный диапазон дат.
 */
export type PeriodType = "day";

export const PERIOD_TYPES: readonly PeriodType[] = ["day"];

/** "YYYY-MM-DD" из Date (UTC) */
export function toDateKey(d: Date): string {
  return d.toISOString().slice(0, 10);
}

/** Ключ периода: для единственного типа "day" это сама дата. */
export function periodKey(_type: PeriodType, dateKey: string): string {
  return dateKey;
}

export interface PeriodBounds {
  /** Первый день периода, "YYYY-MM-DD" (включительно) */
  start: string;
  /** Последний день периода, "YYYY-MM-DD" (включительно) */
  end: string;
}

/** Границы дневного периода по его ключу (для SQL BETWEEN). */
export function periodBounds(_type: PeriodType, key: string): PeriodBounds {
  return { start: key, end: key };
}
