import {
  checkShopsFreshness,
  diffStock,
  getJobState,
  maxOkIngestFinishedAt,
  rollupDay,
  setJobState,
} from "@analytics/db";
import { toDateKey } from "@analytics/shared";
import { D1Executor, type D1Database } from "./d1";

/**
 * Окно пересчета daily-задачи: [today − 3, today] включительно.
 *
 * Ингест GitHub Actions стартует в 00:10 UTC и при 20+ магазинах идёт
 * до ~03:00 UTC; cron в 03:30 UTC считает в том числе СЕГОДНЯШНИЙ payload
 * (offset 0) — витрина получает свежий день уже к 06:30 MSK, а не сутками
 * позже. Хвостовые чанки, дописанные после запуска cron, повышают watermark
 * (ingest_runs.payload_date) и пересчитываются окном в последующие дни.
 * rollupDay и diffStock идемпотентны (DELETE + INSERT за дату).
 */
const RECOMPUTE_WINDOW_DAYS = 3;

/**
 * Ротация логов ingest_runs. Таблица обслуживает freshness/watchdog и
 * watermark пересчёта, но старые строки (и их payload_date-индекс) только
 * раздувают базу — храним 30 дней.
 */
const INGEST_RUN_RETENTION_DAYS = 30;

/** Ключ watermark в job_state: `day:<date>` → последний обработанный finished_at. */
const dayStateKey = (date: string): string => `day:${date}`;

export interface Env {
  DB: D1Database;
}

interface ScheduledEvent {
  cron: string;
  scheduledTime: number;
}

interface ExecutionContext {
  waitUntil(promise: Promise<unknown>): void;
}

export default {
  async scheduled(
    event: ScheduledEvent,
    env: Env,
    _ctx: ExecutionContext,
  ): Promise<void> {
    const executor = new D1Executor(env.DB);
    const now = new Date(event.scheduledTime || Date.now());

    // Сверхлёгкая архитектура: единственный cron считает только день.
    await runDaily(executor, now);
  },
};

async function runDaily(executor: D1Executor, now: Date): Promise<void> {
  const today = toDateKey(now);

  // Freshness по всем активным магазинам (не только первому пилоту)
  const freshness = await checkShopsFreshness(executor, {
    maxAgeHours: 26,
    now,
  });

  let movements = 0;
  let dayRows = 0;
  const skippedDays: string[] = [];
  for (let offset = RECOMPUTE_WINDOW_DAYS; offset >= 0; offset -= 1) {
    const date = toDateKey(new Date(now.getTime() - offset * 86_400_000));

    // Guard пересчета (аудит бюджета D1): окно из 3 дней раньше
    // пересчитывалось целиком каждый день (~2/3 записей и чтений rollup
    // тратились на не менявшиеся даты). Пропускаем дату, если после
    // последней обработки не было успешных чанков с этой payload-датой
    // (ingest_runs.payload_date, миграция 0010): watermark сравнивается
    // как строка ISO — «>=» означает «новых чанков не приходило».
    const watermark = await maxOkIngestFinishedAt(executor, date);
    const processedAt = await getJobState(executor, dayStateKey(date));
    if (processedAt != null && processedAt >= watermark) {
      skippedDays.push(date);
      continue;
    }

    movements += await diffStock(executor, date);
    dayRows += await rollupDay(executor, date);
    await setJobState(executor, dayStateKey(date), watermark);
  }

  // Одно-строчная ротация старых логов: 30 дней достаточно freshness,
  // watchdog и watermark-guard; дальше ingest_runs только раздувает БД.
  // date(...) нормализует ISO ('T'/'Z') и datetime('now') к YYYY-MM-DD.
  const rotated = await executor.run(
    `DELETE FROM ingest_runs WHERE date(started_at) < date('now', '-${INGEST_RUN_RETENTION_DAYS} day')`,
  );

  console.log(
    JSON.stringify({
      task: "daily",
      today,
      windowDays: RECOMPUTE_WINDOW_DAYS,
      freshness,
      movements,
      dayRows,
      skippedDays,
      rotatedRuns: rotated.changes ?? 0,
      // Бюджет D1: воркер — главный потребитель rows_read; логируем, чтобы
      // пробой дневного лимита Free (5M) был виден до 500-х от D1.
      rowsRead: executor.rowsRead,
      rowsWritten: executor.rowsWritten,
    }),
  );
}
