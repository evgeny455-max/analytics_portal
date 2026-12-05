import fs from "node:fs";
import path from "node:path";
import { ProductRecordSchema, type ProductRecord } from "@analytics/shared";
import {
  createParser,
  HttpError,
  ParseProductError,
  PoliteFetcher,
} from "@analytics/parsers";

const SHOP = "tastycoffee";

interface CliArgs {
  limit: number;
  categories: string[];
  urls: string[];
  file?: string;
  out?: string;
  debug: boolean;
  strict: boolean;
  minDelay: number;
  maxDelay: number;
  saveHtml: boolean;
  help: boolean;
}

interface Task {
  url: string;
  html?: string;
}

function usage(): void {
  console.log(`Парсер Tasty Coffee — локальный CLI-тест.

Использование:
  pnpm parse:tastycoffee [опции]

Опции:
  --limit <N|all>      Сколько карточек обработать (по умолчанию 10)
  --category <slugs>   Фильтр категорий через запятую: coffee,tea,accessories
  --url <url>          Конкретный URL карточки (можно указывать несколько раз)
  --file <path>        Разобрать сохраненный HTML вместо сети (нужен --url)
  --out <path>         Записать результат в JSON (формат IngestPayload)
  --save-html          Сохранить скачанные HTML в out/html/
  --min-delay <ms>     Минимальная пауза между запросами (по умолчанию 500)
  --max-delay <ms>     Максимальная пауза между запросами (по умолчанию 1500)
  --strict             Ненулевой код возврата при ошибках парсинга
  --debug              Подробные логи (запросы, причины пропусков)
  --help               Показать эту справку

Примеры:
  pnpm parse:tastycoffee --limit 8
  pnpm parse:tastycoffee --category coffee --limit 10 --out out/coffee.json
  pnpm parse:tastycoffee --url https://shop.tastycoffee.ru/coffee/brazil-cerrado
  pnpm parse:tastycoffee --file out/html/brazil-cerrado.html --url https://shop.tastycoffee.ru/coffee/brazil-cerrado
`);
}

function parseArgs(argv: string[]): CliArgs {
  const args: CliArgs = {
    limit: 10,
    categories: [],
    urls: [],
    debug: false,
    strict: false,
    minDelay: 500,
    maxDelay: 1500,
    saveHtml: false,
    help: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const raw = argv[i] ?? "";
    const eq = raw.indexOf("=");
    const flag = eq >= 0 ? raw.slice(0, eq) : raw;
    const inlineValue = eq >= 0 ? raw.slice(eq + 1) : undefined;
    const nextValue = (): string => inlineValue ?? argv[(i += 1)] ?? "";

    switch (flag) {
      case "--":
        break;
      case "--limit": {
        const value = nextValue();
        args.limit = value === "all" ? Number.POSITIVE_INFINITY : Number(value);
        if (Number.isNaN(args.limit) || args.limit <= 0) {
          throw new Error(`Некорректный --limit: ${value}`);
        }
        break;
      }
      case "--category":
        args.categories.push(
          ...nextValue()
            .split(/[\s,]+/)
            .map((item) => item.trim())
            .filter(Boolean),
        );
        break;
      case "--url":
        args.urls.push(nextValue());
        break;
      case "--file":
        args.file = nextValue();
        break;
      case "--out":
        args.out = nextValue();
        break;
      case "--min-delay":
        args.minDelay = Number(nextValue());
        break;
      case "--max-delay":
        args.maxDelay = Number(nextValue());
        break;
      case "--debug":
        args.debug = true;
        break;
      case "--strict":
        args.strict = true;
        break;
      case "--save-html":
        args.saveHtml = true;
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

function canonicalFromHtml(html: string): string | null {
  const match = /<link[^>]+rel="canonical"[^>]+href="([^"]+)"/i.exec(html);
  return match?.[1] ?? null;
}

function formatWeight(record: ProductRecord): string {
  if (record.weight_g != null) return `${record.weight_g} г`;
  const suffix = record.sku.split("_").pop() ?? "";
  return suffix === "std" ? "—" : suffix;
}

function displayWidth(value: string): number {
  return [...value].length;
}

function truncate(value: string, max: number): string {
  return value.length <= max ? value : `${value.slice(0, Math.max(0, max - 1))}…`;
}

function printTable(rows: ProductRecord[]): void {
  const headers = [
    "категория",
    "sku",
    "название",
    "цена ₽",
    "старая ₽",
    "наличие",
    "рейтинг",
    "отзывы",
    "теги",
  ];
  const data = rows.map((record) => [
    record.category,
    record.sku,
    truncate(record.name, 42),
    String(record.price),
    record.old_price != null ? String(record.old_price) : "—",
    record.in_stock ? "да" : "нет",
    record.rating != null ? record.rating.toFixed(1) : "—",
    record.reviews_count != null ? String(record.reviews_count) : "—",
    record.tags.join(",") || "—",
  ]);

  const widths = headers.map((header, column) =>
    Math.max(displayWidth(header), ...data.map((row) => displayWidth(row[column] ?? ""))),
  );
  const formatRow = (cells: string[]): string =>
    cells.map((cell, column) => cell.padEnd(widths[column] ?? 0)).join(" | ");

  console.log("");
  console.log(formatRow(headers));
  console.log(widths.map((width) => "─".repeat(width)).join("─┼─"));
  for (const row of data) console.log(formatRow(row));
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    usage();
    return;
  }

  const fetcher = new PoliteFetcher({
    minDelayMs: args.minDelay,
    maxDelayMs: args.maxDelay,
    proxyUrl: process.env.PROXY_URL,
    log: args.debug ? (message) => console.error(`[fetch] ${message}`) : undefined,
  });
  const parser = createParser(SHOP, fetcher);

  const startedAt = Date.now();
  const tasks: Task[] = [];
  let totalDiscovered = 0;

  if (args.file) {
    const html = fs.readFileSync(path.resolve(args.file), "utf8");
    const url = args.urls[0] ?? canonicalFromHtml(html);
    if (!url) throw new Error("Для --file не удалось определить URL; передайте --url");
    tasks.push({ url, html });
    console.log(`Режим фикстуры: ${args.file}`);
  } else {
    let urls = args.urls;
    if (urls.length === 0) {
      const discovered = await parser.discover();
      totalDiscovered = discovered.length;
      urls = discovered;
      console.log(`Sitemap: найдено URL карточек — ${discovered.length}`);
    }
    if (args.categories.length > 0) {
      urls = urls.filter((url) => {
        const segment = new URL(url).pathname.split("/").filter(Boolean)[0];
        return segment != null && args.categories.includes(segment);
      });
    }
    if (Number.isFinite(args.limit)) urls = urls.slice(0, args.limit);
    tasks.push(...urls.map((url) => ({ url })));
    console.log(`К обработке: ${tasks.length}`);
  }

  const recordsBySku = new Map<string, ProductRecord>();
  const errors: string[] = [];
  let pages = 0;
  let skipped = 0;
  let totalFetchMs = 0;

  for (const task of tasks) {
    try {
      let html = task.html;
      if (html == null) {
        const response = await fetcher.get(task.url);
        html = response.html;
        pages += 1;
        totalFetchMs += response.durationMs;
      }

      if (args.saveHtml) {
        const slug = new URL(task.url).pathname.split("/").filter(Boolean).slice(-1)[0] ?? "page";
        const dir = path.resolve("out/html");
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(path.join(dir, `${slug}.html`), html, "utf8");
      }

      const parsed = parser.parseProduct(html, task.url);
      const valid: ProductRecord[] = [];
      for (const item of parsed) {
        const checked = ProductRecordSchema.safeParse(item);
        if (checked.success) {
          valid.push(checked.data);
        } else {
          errors.push(
            `${task.url}: ${checked.error.issues
              .map((issue) => `${issue.path.join(".")} — ${issue.message}`)
              .join("; ")}`,
          );
        }
      }

      if (valid.length === 0) {
        skipped += 1;
        if (args.debug) console.log(`— ${task.url}: данные не найдены (пропуск)`);
        continue;
      }

      for (const record of valid) {
        if (recordsBySku.has(record.sku)) {
          if (args.debug) console.log(`! Дубликат SKU ${record.sku} — оставляю первую версию`);
          continue;
        }
        recordsBySku.set(record.sku, record);
      }

      const first = valid[0]!;
      const summary = valid
        .map((record) => {
          const old = record.old_price != null ? ` (было ${record.old_price} ₽)` : "";
          return `${formatWeight(record)} = ${record.price} ₽${old}`;
        })
        .join("; ");
      const rating =
        first.rating != null ? ` | рейтинг ${first.rating.toFixed(1)} (${first.reviews_count ?? 0})` : "";
      const tags = first.tags.length > 0 ? ` | теги: ${first.tags.join(", ")}` : "";
      console.log(`✓ ${first.external_id}: ${valid.length} SKU: ${summary}${rating}${tags}`);
    } catch (error) {
      if (error instanceof ParseProductError) {
        skipped += 1;
        if (args.debug) console.log(`— ${task.url}: ${error.message} (пропуск)`);
      } else if (error instanceof HttpError) {
        errors.push(`${task.url}: HTTP ${error.status}`);
        console.error(`✗ ${task.url}: HTTP ${error.status}`);
      } else {
        const message = error instanceof Error ? error.message : String(error);
        errors.push(`${task.url}: ${message}`);
        console.error(`✗ ${task.url}: ${message}`);
      }
    }
  }

  const records = [...recordsBySku.values()];
  const uniqueProducts = new Set(records.map((record) => record.external_id)).size;
  const elapsedSeconds = ((Date.now() - startedAt) / 1000).toFixed(1);
  const avgFetchMs = pages > 0 ? Math.round(totalFetchMs / pages) : 0;

  console.log("");
  console.log(
    `Итого: страниц ${pages}, товаров ${uniqueProducts}, SKU ${records.length}, ` +
      `пропущено ${skipped}, ошибок ${errors.length}, время ${elapsedSeconds} с, ` +
      `средний ответ ${avgFetchMs} мс`,
  );

  if (errors.length > 0) {
    console.error("\nОшибки:");
    for (const message of errors.slice(0, 15)) console.error(`  • ${message}`);
    if (errors.length > 15) console.error(`  … и еще ${errors.length - 15}`);
  }

  if (records.length > 0) {
    printTable(records);
  }

  if (args.out && records.length > 0) {
    const fullRun =
      !args.file &&
      args.urls.length === 0 &&
      args.categories.length === 0 &&
      totalDiscovered > 0 &&
      tasks.length === totalDiscovered &&
      errors.length === 0;
    const payload = {
      shop: SHOP,
      collected_at: new Date().toISOString(),
      source: "cli" as const,
      full: fullRun,
      products: records,
    };
    const outPath = path.resolve(args.out);
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
    console.log(`\nJSON сохранен: ${outPath} (full=${fullRun})`);
  }

  if (records.length === 0) {
    console.error("\nНе удалось получить ни одной записи.");
    process.exitCode = 1;
    return;
  }
  if (args.strict && errors.length > 0) {
    process.exitCode = 1;
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
