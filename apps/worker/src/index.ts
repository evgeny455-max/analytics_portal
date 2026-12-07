import {
  checkShopsFreshness,
  diffStock,
  getJobState,
  maxOkIngestFinishedAt,
  rollupDay,
  rollupPeriod,
  setJobState,
  type SqlExecutor,
} from "@analytics/db";
import { periodKey, toDateKey } from "@analytics/shared";
import { D1Executor, type D1Database } from "./d1";

const DAILY_CRON = "30 3 * * *"; // 03:30 UTC = 06:30 MSK
const WEEKLY_CRON = "0 4 * * SUN"; // воскресенье, 04:00 UTC = 07:00 MSK

/**
 * Окно пересчета daily-задачи. Ингест GitHub Actions стартует в 00:10 UTC
 * (после сброса дневных квот D1) и при 3+ магазинах идёт 1–3 часа: хвост
 * прогона может наложиться на запуск daily-задачи. Раньше «вчера»
 * считалось один раз и навсегда — день с опоздавшими чанками оставался
 * битым (включая месяц, который собирается из day-строк). Окно
 * гарантирует пересчёт: rollupDay и diffStock идемпотентны
 * (DELETE + INSERT за дату).
 */
const RECOMPUTE_WINDOW_DAYS = 3;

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

    if (event.cron === WEEKLY_CRON) {
      await runWeekly(executor, now);
    } else {
      await runDaily(executor, now);
    }
  },
};

async function runDaily(executor: SqlExecutor, now: Date): Promise<void> {
  const today = toDateKey(now);

  // Freshness по всем активным магазинам (не только первому пилоту)
  const freshness = await checkShopsFreshness(executor, {
    maxAgeHours: 26,
    now,
  });

  let movements = 0;
  let dayRows = 0;
  const skippedDays: string[] = [];
  for (let offset = RECOMPUTE_WINDOW_DAYS; offset >= 1; offset -= 1) {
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

  const monthKey = periodKey("month", today);
  const monthRows = await rollupPeriod(executor, "month", monthKey);

  let previousMonthRows = 0;
  if (now.getUTCDate() === 1) {
    previousMonthRows = await rollupPeriod(executor, "month", previousMonthKey(monthKey));
  }

  console.log(
    JSON.stringify({
      task: "daily",
      today,
      windowDays: RECOMPUTE_WINDOW_DAYS,
      freshness,
      movements,
      dayRows,
      skippedDays,
      monthRows,
      previousMonthRows,
    }),
  );
}

async function runWeekly(executor: SqlExecutor, now: Date): Promise<void> {
  const today = toDateKey(now);
  const currentQuarter = periodKey("quarter", today);
  const currentYear = periodKey("year", today);

  const result = {
    // SQL-агрегация уровня B (аудит CPU Free: 10 мс): месяцы/кварталы/годы
    // считаются одним INSERT..SELECT внутри D1, JS не читает day-строки.
    previousQuarter: await rollupPeriod(
      executor,
      "quarter",
      previousQuarterKey(currentQuarter),
    ),
    currentQuarter: await rollupPeriod(executor, "quarter", currentQuarter),
    previousYear: await rollupPeriod(executor, "year", String(Number(currentYear) - 1)),
    currentYear: await rollupPeriod(executor, "year", currentYear),
  };

  console.log(JSON.stringify({ task: "weekly", today, ...result }));
}

function previousMonthKey(key: string): string {
  const [year, month] = key.split("-").map(Number);
  const previous = new Date(Date.UTC(year, month - 2, 1));
  return `${previous.getUTCFullYear()}-${String(previous.getUTCMonth() + 1).padStart(2, "0")}`;
}

function previousQuarterKey(key: string): string {
  const match = /^(\d{4})-Q([1-4])$/.exec(key);
  if (!match) throw new Error(`Некорректный ключ квартала: ${key}`);
  let year = Number(match[1]);
  let quarter = Number(match[2]) - 1;
  if (quarter === 0) {
    quarter = 4;
    year -= 1;
  }
  return `${year}-Q${quarter}`;
}
