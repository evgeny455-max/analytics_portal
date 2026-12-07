export type SqlParam = string | number | null;

export interface SqlStatement {
  sql: string;
  params?: SqlParam[];
}

/** Абстракция над D1 / node:sqlite для общего кода rollup. */
export interface SqlExecutor {
  all<T = Record<string, unknown>>(sql: string, params?: SqlParam[]): Promise<T[]>;
  run(sql: string, params?: SqlParam[]): Promise<{ changes?: number }>;
  /**
   * Аудит C2: пакетное выполнение — в D1 считается ОДНИМ запросом
   * против лимита subrequests (Free: 50/invocation).
   *
   * Возвращает число измененных строк ПО КАЖДОМУ стейтменту —
   * SQL-агрегация периодов (rollupPeriod) считает результатом
   * changes INSERT-стейтмента, не вычитывая строки в JS.
   */
  batch(statements: SqlStatement[]): Promise<number[]>;
}
