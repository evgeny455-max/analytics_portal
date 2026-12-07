import type { SqlExecutor, SqlParam, SqlStatement } from "@analytics/db";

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
  batch<T = Record<string, unknown>>(statements: D1Statement[]): Promise<Array<D1Result<T>>>;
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

  /** Аудит C2: db.batch() — один subrequest на весь пакет. */
  async batch(statements: SqlStatement[]): Promise<number[]> {
    if (statements.length === 0) return [];
    const results = await this.db.batch(
      statements.map((statement) =>
        this.db.prepare(statement.sql).bind(...(statement.params ?? [])),
      ),
    );
    return results.map((result) => result.meta.changes ?? 0);
  }
}
