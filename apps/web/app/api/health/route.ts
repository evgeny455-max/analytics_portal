import { NextResponse } from "next/server";
import { getDb } from "@/lib/d1";

export const runtime = "edge";
export const dynamic = "force-dynamic";

interface HealthStats {
  products: number;
  products_total: number;
  snapshots: number;
  tags: number;
  ingest_runs: number;
  last_run_status: string | null;
  last_run_at: string | null;
}

export async function GET(): Promise<Response> {
  try {
    const db = getDb();
    const stats = await db
      .prepare(
        `SELECT
           (SELECT COUNT(*) FROM products WHERE is_current = 1) AS products,
           (SELECT COUNT(*) FROM products) AS products_total,
           (SELECT COUNT(*) FROM daily_snapshots) AS snapshots,
           (SELECT COUNT(*) FROM product_tags) AS tags,
           (SELECT COUNT(*) FROM ingest_runs) AS ingest_runs,
           (SELECT status FROM ingest_runs ORDER BY id DESC LIMIT 1) AS last_run_status,
           (SELECT started_at FROM ingest_runs ORDER BY id DESC LIMIT 1) AS last_run_at`,
      )
      .first<HealthStats>();

    const migration = await db
      .prepare("SELECT name FROM d1_migrations ORDER BY id DESC LIMIT 1")
      .first<{ name: string }>();

    return NextResponse.json({
      ok: true,
      database: "analytics-db",
      last_migration: migration?.name ?? null,
      stats: stats ?? null,
      now: new Date().toISOString(),
    });
  } catch (error) {
    return NextResponse.json(
      {
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      },
      { status: 500 },
    );
  }
}
