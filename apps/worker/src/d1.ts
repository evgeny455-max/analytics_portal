import type { SqlExecutor, SqlParam } from "@analytics/db";

export interface D1Result<T = Record<string, unknown>> {
  results?: T[];
  success: boolean;
  meta: {
    changes?: number;
    last_row_id?: number;
    duration?: number;
  };
}

export interface D1Statement {
  bind(...values: SqlParam[]): D1Statement;
  all<T = Record<string, unknown>>(): Promise<D1Result<T>>;
  run<T = Record<string, unknown>>(): Promise<D1Result<T>>;
}

export interface D1Database {
  prepare(sql: string): D1Statement;
}

/** Адаптер D1 → общий SqlExecutor (используется rollup-модулем). */
export class D1Executor implements SqlExecutor {
  constructor(private readonly db: D1Database) {}

  async all<T = Record<string, unknown>>(sql: string, params: SqlParam[] = []): Promise<T[]> {
    const result = await this.db.prepare(sql).bind(...params).all<T>();
    return result.results ?? [];
  }

  async run(sql: string, params: SqlParam[] = []): Promise<{ changes?: number }> {
    const result = await this.db.prepare(sql).bind(...params).run();
    return { changes: result.meta.changes ?? 0 };
  }
}
