import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

/**
 * Обновление досье юрлица в shops.legal_info.
 *
 * Источник — data/legal/<slug>.json. Скрипт формирует UPDATE и выполняет
 * его через wrangler d1 execute (локально или на проде), поэтому не требует
 * правки миграции при изменении открытых данных.
 *
 * Примеры:
 *   pnpm legal:update
 *   pnpm legal:update --remote
 *   pnpm legal:update --slug tastycoffee --remote
 */

interface Args {
  slug: string;
  remote: boolean;
  config: string;
  help: boolean;
}

function parseArgs(argv: string[]): Args {
  const args: Args = {
    slug: "tastycoffee",
    remote: false,
    config: "apps/web/wrangler.toml",
    help: false,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index] ?? "";
    switch (arg) {
      case "--slug":
        args.slug = argv[(index += 1)] ?? args.slug;
        break;
      case "--remote":
        args.remote = true;
        break;
      case "--config":
        args.config = argv[(index += 1)] ?? args.config;
        break;
      case "--help":
        args.help = true;
        break;
      default:
        if (arg.startsWith("-")) throw new Error(`Неизвестный аргумент: ${arg}`);
    }
  }
  return args;
}

function usage(): void {
  console.log(`Обновление shops.legal_info из data/legal/<slug>.json.

Опции:
  --slug <slug>      Магазин (по умолчанию tastycoffee)
  --remote           Применить к прод-D1 (по умолчанию локальная D1)
  --config <path>    Конфиг wrangler (по умолчанию apps/web/wrangler.toml)
  --help             Справка
`);
}

function main(): void {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    usage();
    return;
  }

  const sourcePath = path.resolve("data", "legal", `${args.slug}.json`);
  if (!fs.existsSync(sourcePath)) {
    throw new Error(`Не найден файл досье: ${sourcePath}`);
  }

  const legalInfo = JSON.parse(fs.readFileSync(sourcePath, "utf8")) as unknown;
  const json = JSON.stringify(legalInfo).replace(/'/g, "''");
  const slug = args.slug.replace(/'/g, "''");
  const sql = `UPDATE shops
   SET legal_info = '${json}',
       updated_at = datetime('now')
 WHERE slug = '${slug}';\n`;

  const sqlPath = path.resolve("out", `legal-info-${args.slug}.sql`);
  fs.mkdirSync(path.dirname(sqlPath), { recursive: true });
  fs.writeFileSync(sqlPath, sql, "utf8");

  const wranglerCandidates = [
    path.join(process.cwd(), "node_modules", "wrangler", "bin", "wrangler.js"),
    path.join(process.cwd(), "apps", "web", "node_modules", "wrangler", "bin", "wrangler.js"),
  ];
  const wranglerPath = wranglerCandidates.find((candidate) => fs.existsSync(candidate));
  if (!wranglerPath) {
    throw new Error("Не найден wrangler. Выполните pnpm install.");
  }

  const wranglerArgs = [
    wranglerPath,
    "d1",
    "execute",
    "analytics-db",
    args.remote ? "--remote" : "--local",
    "-c",
    args.config,
    "--file",
    path.relative(process.cwd(), sqlPath),
  ];

  console.log(`▸ ${args.remote ? "Прод" : "Локальная"} D1: ${args.slug}`);
  console.log(`  SQL: ${sqlPath}`);
  const result = spawnSync(process.execPath, wranglerArgs, { stdio: "inherit" });
  if (result.status !== 0) {
    throw new Error(`wrangler завершился с кодом ${result.status ?? "unknown"}`);
  }
}

try {
  main();
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
