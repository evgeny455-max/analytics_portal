import {
  checkIngestFreshness,
  diffStock,
  rollupDay,
  rollupPeriod,
  type SqlExecutor,
} from "@analytics/db";
import { periodKey, toDateKey } from "@analytics/shared";
import { D1Executor, type D1Database } from "./d1";

const DAILY_CRON = "0 1 * * *"; // 04:00 MSK
const WEEKLY_CRON = "0 2 * * SUN"; // воскресенье, 05:00 MSK
const SHOP_SLUG = "tastycoffee";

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
  const yesterday = toDateKey(new Date(now.getTime() - 86_400_000));

  const freshness = await checkIngestFreshness(executor, {
    shopSlug: SHOP_SLUG,
    maxAgeHours: 26,
    now,
  });

  const movements = await diffStock(executor, yesterday);

  const dayRows =
    (await rollupDay(executor, yesterday)) + (await rollupDay(executor, today));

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
      yesterday,
      freshness,
      movements,
      dayRows,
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
