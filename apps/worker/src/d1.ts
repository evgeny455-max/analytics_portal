import type { SqlExecutor, SqlParam, SqlStatement } from "@analytics/db";

export interface D1ResultMeta {
  changes?: number;
  last_row_id?: number;
  duration?: number;
  rows_read?: number;
  rows_written?: number;
}

export interface D1Result<T = Record<string, unknown>> {
  results?: T[];
  success: boolean;
  meta: D1ResultMeta;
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
  private _rowsRead = 0;
  private _rowsWritten = 0;

  constructor(private readonly db: D1Database) {}

  /** Суммарные чтения/записи этого executor'а — для лога бюджета D1. */
  get rowsRead(): number {
    return this._rowsRead;
  }

  get rowsWritten(): number {
    return this._rowsWritten;
  }

  private track(meta: D1ResultMeta): void {
    this._rowsRead += meta.rows_read ?? 0;
    this._rowsWritten += meta.rows_written ?? 0;
  }

  async all<T = Record<string, unknown>>(sql: string, params: SqlParam[] = []): Promise<T[]> {
    const result = await this.db.prepare(sql).bind(...params).all<T>();
    this.track(result.meta);
    return result.results ?? [];
  }

  async run(sql: string, params: SqlParam[] = []): Promise<{ changes?: number }> {
    const result = await this.db.prepare(sql).bind(...params).run();
    this.track(result.meta);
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
    for (const result of results) this.track(result.meta);
    return results.map((result) => result.meta.changes ?? 0);
  }
}
