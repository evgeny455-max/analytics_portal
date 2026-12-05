import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  enumerateDates,
  periodsCovered,
  rollupRange,
  type SqlExecutor,
  type SqlParam,
} from "@analytics/db";

type TypeFilter = "all" | "day" | "month" | "quarter" | "year";

interface Args {
  from: string;
  to: string;
  db?: string;
  type: TypeFilter;
  dryRun: boolean;
  help: boolean;
}

const TYPES: TypeFilter[] = ["all", "day", "month", "quarter", "year"];

function usage(): void {
  console.log(`Rollup / backfill локальной D1.

Использование:
  pnpm rollup --from <YYYY-MM-DD> --to <YYYY-MM-DD> [опции]

Опции:
  --from <date>     Начало диапазона (включительно)
  --to <date>       Конец диапазона (включительно)
  --db <path>       Файл SQLite (по умолчанию — локальная D1 apps/web)
  --type <type>     all | day | month | quarter | year (по умолчанию all)
  --dry-run         Показать план без изменений
  --help            Справка

Примеры:
  pnpm rollup --from 2026-12-04 --to 2026-12-07
  pnpm rollup --from 2026-12-01 --to 2026-12-31 --type month

Перед запуском остановите wrangler pages dev / wrangler dev,
чтобы не блокировать файл SQLite.
`);
}

function parseArgs(argv: string[]): Args {
  const args: Args = { from: "", to: "", type: "all", dryRun: false, help: false };
  for (let i = 0; i < argv.length; i += 1) {
    const raw = argv[i] ?? "";
    const eq = raw.indexOf("=");
    const flag = eq >= 0 ? raw.slice(0, eq) : raw;
    const inline = eq >= 0 ? raw.slice(eq + 1) : undefined;
    const next = (): string => inline ?? argv[(i += 1)] ?? "";

    switch (flag) {
      case "--":
        break;
      case "--from":
        args.from = next();
        break;
      case "--to":
        args.to = next();
        break;
      case "--db":
        args.db = next();
        break;
      case "--type": {
        const value = next() as TypeFilter;
        if (!TYPES.includes(value)) throw new Error(`Некорректный --type: ${value}`);
        args.type = value;
        break;
      }
      case "--dry-run":
        args.dryRun = true;
        break;
      case "--help":
        args.help = true;
        break;
      default:
        if (flag.startsWith("-")) throw new Error(`Неизвестный аргумент: ${flag}`);
    }
  }
  return args;
}

function findD1File(explicit?: string): string {
  if (explicit) {
    const resolved = path.resolve(explicit);
    if (!fs.existsSync(resolved)) throw new Error(`Файл D1 не найден: ${resolved}`);
    return resolved;
  }

  const root = path.resolve("apps/web/.wrangler/state/v3/d1");
  if (!fs.existsSync(root)) {
    throw new Error(
      "Локальная D1 не найдена. Выполните `pnpm db:migrate:local` и загрузите данные.",
    );
  }

  const candidates: string[] = [];
  const walk = (directory: string, depth: number): void => {
    if (depth > 4) return;
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const full = path.join(directory, entry.name);
      if (entry.isDirectory()) walk(full, depth + 1);
      else if (
        entry.isFile() &&
        entry.name.endsWith(".sqlite") &&
        !entry.name.startsWith("metadata")
      ) {
        candidates.push(full);
      }
    }
  };
  walk(root, 0);

  for (const candidate of candidates) {
    try {
      const probe = new DatabaseSync(candidate);
      const row = probe
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'products'")
        .get();
      probe.close();
      if (row) return candidate;
    } catch {
      // не наш файл — пропускаем
    }
  }

  throw new Error("Не найден файл локальной D1 с таблицей products. Укажите --db.");
}

class NodeSqliteExecutor implements SqlExecutor {
  constructor(private readonly db: DatabaseSync) {}

  async all<T = Record<string, unknown>>(sql: string, params: SqlParam[] = []): Promise<T[]> {
    return this.db.prepare(sql).all(...params) as T[];
  }

  async run(sql: string, params: SqlParam[] = []): Promise<{ changes?: number }> {
    const result = this.db.prepare(sql).run(...params);
    return { changes: Number(result.changes ?? 0) };
  }
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    usage();
    return;
  }
  if (!args.from || !args.to) {
    throw new Error("Укажите --from и --to (YYYY-MM-DD). Справка: --help");
  }

  const dates = enumerateDates(args.from, args.to);
  const covered = periodsCovered(args.from, args.to);

  console.log(`Диапазон: ${args.from}..${args.to} — ${dates.length} дн.`);
  console.log(`Месяцы: ${covered.months.join(", ") || "—"}`);
  console.log(`Кварталы: ${covered.quarters.join(", ") || "—"}`);
  console.log(`Годы: ${covered.years.join(", ") || "—"}`);
  console.log(`Режим: ${args.type}`);

  if (args.dryRun) {
    console.log("dry-run: изменения не вносились");
    return;
  }

  const dbPath = findD1File(args.db);
  console.log(`D1: ${dbPath}`);

  const db = new DatabaseSync(dbPath);
  const executor = new NodeSqliteExecutor(db);
  try {
    const result = await rollupRange(executor, args.from, args.to, {
      includeDays: args.type === "all" || args.type === "day",
      includeMonths: args.type === "all" || args.type === "month",
      includeQuarters: args.type === "all" || args.type === "quarter",
      includeYears: args.type === "all" || args.type === "year",
    });
    console.log(
      `Готово: дней ${result.dates}, day-строк ${result.dayRows}, ` +
        `month ${result.monthRows}, quarter ${result.quarterRows}, year ${result.yearRows}`,
    );
  } finally {
    db.close();
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
