import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  enumerateDates,
  periodsCovered,
  rollupRange,
  type SqlExecutor,
  type SqlParam,
  type SqlStatement,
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

  // Все миграции проекта — актуальная база должна содержать их все
  // (защита от осиротевших файлов после смены database_id в конфиге).
  const migrationsDir = path.resolve("packages/db/migrations");
  const requiredMigrations = fs
    .readdirSync(migrationsDir)
    .filter((name) => name.endsWith(".sql"))
    .sort();

  const candidates: Array<{ file: string; mtime: number }> = [];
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
        try {
          const probe = new DatabaseSync(full);
          const hasProducts = probe
            .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'products'")
            .get();
          const applied = hasProducts
            ? probe.prepare("SELECT name FROM d1_migrations").all() as Array<{ name: string }>
            : [];
          probe.close();
          if (!hasProducts) continue;
          const appliedNames = new Set(applied.map((row) => row.name));
          if (requiredMigrations.every((name) => appliedNames.has(name))) {
            candidates.push({ file: full, mtime: fs.statSync(full).mtimeMs });
          }
        } catch {
          // не наш файл — пропускаем
        }
      }
    }
  };
  walk(root, 0);

  if (candidates.length === 0) {
    throw new Error(
      "Не найдена локальная D1 со всеми применёнными миграциями. " +
        "Выполните `pnpm db:migrate:local` или укажите --db.",
    );
  }

  candidates.sort((a, b) => b.mtime - a.mtime);
  return candidates[0]!.file;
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

  /** Аудит C2: локально — в одной транзакции. Возвращает changes по стейтментам. */
  async batch(statements: SqlStatement[]): Promise<number[]> {
    if (statements.length === 0) return [];
    const changes: number[] = [];
    this.db.exec("BEGIN");
    try {
      for (const statement of statements) {
        const result = this.db.prepare(statement.sql).run(...(statement.params ?? []));
        changes.push(Number(result.changes ?? 0));
      }
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
    return changes;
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
