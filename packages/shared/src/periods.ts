export type PeriodType = "day" | "month" | "quarter" | "year";

export const PERIOD_TYPES: readonly PeriodType[] = ["day", "month", "quarter", "year"];

/** "YYYY-MM-DD" из Date (UTC) */
export function toDateKey(d: Date): string {
  return d.toISOString().slice(0, 10);
}

/** Ключ периода: 2026-12-04 | 2026-12 | 2026-Q4 | 2026 */
export function periodKey(type: PeriodType, dateKey: string): string {
  const [year, month] = dateKey.split("-").map(Number);
  switch (type) {
    case "day":
      return dateKey;
    case "month":
      return `${year}-${String(month).padStart(2, "0")}`;
    case "quarter":
      return `${year}-Q${Math.ceil(month / 3)}`;
    case "year":
      return String(year);
  }
}

export interface PeriodBounds {
  /** Первый день периода, "YYYY-MM-DD" (включительно) */
  start: string;
  /** Последний день периода, "YYYY-MM-DD" (включительно) */
  end: string;
}

function pad(n: number): string {
  return String(n).padStart(2, "0");
}

function lastDayOfMonth(year: number, month1to12: number): number {
  return new Date(Date.UTC(year, month1to12, 0)).getUTCDate();
}

/** Границы периода по его ключу (для SQL BETWEEN) */
export function periodBounds(type: PeriodType, key: string): PeriodBounds {
  switch (type) {
    case "day":
      return { start: key, end: key };
    case "month": {
      const [year, month] = key.split("-").map(Number);
      return {
        start: `${year}-${pad(month)}-01`,
        end: `${year}-${pad(month)}-${pad(lastDayOfMonth(year, month))}`,
      };
    }
    case "quarter": {
      const m = /^(\d{4})-Q([1-4])$/.exec(key);
      if (!m) throw new Error(`Некорректный ключ квартала: ${key}`);
      const year = Number(m[1]);
      const quarter = Number(m[2]);
      const firstMonth = (quarter - 1) * 3 + 1;
      const lastMonth = firstMonth + 2;
      return {
        start: `${year}-${pad(firstMonth)}-01`,
        end: `${year}-${pad(lastMonth)}-${pad(lastDayOfMonth(year, lastMonth))}`,
      };
    }
    case "year": {
      const year = Number(key);
      return { start: `${year}-01-01`, end: `${year}-12-31` };
    }
  }
}
