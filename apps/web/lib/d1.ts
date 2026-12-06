import { getCloudflareContext } from "@opennextjs/cloudflare";

/**
 * Минимальные структурные типы D1, чтобы не конфликтовать
 * с DOM-типами Next.js (вместо глобальных @cloudflare/workers-types).
 */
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
  error?: string;
}

export interface D1Statement {
  bind(...values: unknown[]): D1Statement;
  first<T = Record<string, unknown>>(column?: string): Promise<T | null>;
  run<T = Record<string, unknown>>(): Promise<D1Result<T>>;
  all<T = Record<string, unknown>>(): Promise<D1Result<T>>;
}

export interface D1Database {
  prepare(sql: string): D1Statement;
  batch<T = Record<string, unknown>>(statements: D1Statement[]): Promise<Array<D1Result<T>>>;
}

export interface Env {
  DB: D1Database;
  INGEST_TOKEN?: string;
  SESSION_SECRET?: string;
  ADMIN_PASSWORD?: string;
}

export function getEnv(): Env {
  const context = getCloudflareContext() as unknown as { env: Env };
  return context.env;
}

export function getDb(): D1Database {
  return getEnv().DB;
}
