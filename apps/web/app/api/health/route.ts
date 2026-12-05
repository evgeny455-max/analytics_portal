import { NextResponse } from "next/server";
import { getDb } from "@/lib/d1";

export const runtime = "edge";
export const dynamic = "force-dynamic";

interface HealthStats {
  last_run_status: string | null;
  last_run_at: string | null;
  last_snapshot_date: string | null;
}

/**
 * Аудит C1: никаких COUNT(*) — только O(log n) запросы
 * (ORDER BY id DESC LIMIT 1 по PK, MAX(date) по idx_snapshots_date).
 * Ответ кэшируется на edge (Cache-Control), чтобы частые проверки
 * не расходовали дневной лимит чтений D1.
 */
export async function GET(): Promise<Response> {
  try {
    const db = getDb();
    const stats = await db
      .prepare(
        `SELECT
           (SELECT status FROM ingest_runs ORDER BY id DESC LIMIT 1) AS last_run_status,
           (SELECT started_at FROM ingest_runs ORDER BY id DESC LIMIT 1) AS last_run_at,
           (SELECT MAX(date) FROM daily_snapshots) AS last_snapshot_date`,
      )
      .first<HealthStats>();

    const migration = await db
      .prepare("SELECT name FROM d1_migrations ORDER BY id DESC LIMIT 1")
      .first<{ name: string }>();

    return NextResponse.json(
      {
        ok: true,
        database: "analytics-db",
        last_migration: migration?.name ?? null,
        stats: stats ?? null,
        now: new Date().toISOString(),
      },
      {
        headers: {
          "Cache-Control": "public, max-age=60, s-maxage=60",
        },
      },
    );
  } catch (error) {
    return NextResponse.json(
      {
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      },
      { status: 500, headers: { "Cache-Control": "no-store" } },
    );
  }
}
