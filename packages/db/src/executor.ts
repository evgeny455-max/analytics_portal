export type SqlParam = string | number | null;

/** Абстракция над D1 / node:sqlite для общего кода rollup. */
export interface SqlExecutor {
  all<T = Record<string, unknown>>(sql: string, params?: SqlParam[]): Promise<T[]>;
  run(sql: string, params?: SqlParam[]): Promise<{ changes?: number }>;
}
