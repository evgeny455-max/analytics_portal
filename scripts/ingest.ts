import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import {
  IngestPayloadSchema,
  ProductRecordSchema,
  type IngestPayload,
  type IngestResponse,
  type IngestSource,
  type ProductRecord,
} from "@analytics/shared";
import {
  createParser,
  HttpError,
  ParseProductError,
  PoliteFetcher,
} from "@analytics/parsers";
import {
  filterByState,
  pruneState,
  readState,
  updateStateForChunk,
  writeState,
} from "./ingest-state";

const DEFAULT_SHOP = "tastycoffee";
const DEFAULT_ENDPOINT = process.env.INGEST_ENDPOINT ?? "http://localhost:8788/api/ingest";

interface Args {
  file?: string;
  shop: string;
  endpoint: string;
  token?: string;
  source: IngestSource;
  chunkSize: number;
  dryRun: boolean;
  limit: number | null;
  categories: string[];
  urls: string[];
  minDelay: number;
  maxDelay: number;
  debug: boolean;
  help: boolean;
  /** Сжатый state дельта-кэша (gzip JSON). */
  stateFile?: string;
  /** Игнорировать state и отправить все записи. */
  forceFull: boolean;
}

function usage(): void {
  console.log(`Отправка данных в /api/ingest.

Использование:
  pnpm ingest --file <json> [опции]
  pnpm ingest --shop <slug> --all [опции]

Опции:
  --shop <slug>        Магазин: tastycoffee | torrefacto | moychay (${DEFAULT_SHOP})
  --file <path>        Готовый JSON (Payload из parse:tastycoffee или массив записей)
  --endpoint <url>     URL эндпоинта (по умолчанию ${DEFAULT_ENDPOINT})
  --token <token>      Bearer-токен (по умолчанию env INGEST_TOKEN)
  --source <slug>       cli | vps | cron | github-actions (по умолчанию env GITHUB_ACTIONS)
  --chunk-size <N>     Размер чанка, 1..500 (по умолчанию 500)
  --dry-run            Проверить и показать чанки, не отправляя
  --limit <N>          Для режима парсера: сколько карточек (по умолчанию 50)
  --all                Для режима парсера: обработать весь sitemap (full-run)
  --category <slugs>   Для режима парсера: coffee,tea,accessories
  --url <url>          Для режима парсера: конкретная карточка (можно несколько)
  --min-delay <ms>     Пауза между запросами (по умолчанию 500)
  --max-delay <ms>     Пауза между запросами (по умолчанию 1500)
  --state-file <path>  Дельта-кэш SKU (gzip JSON), обновляется после 200 OK
  --force-full         Игнорировать дельта-кэш и отправить все SKU
  --debug              Подробные логи
  --help               Справка

Примеры:
  pnpm ingest --file out/classic-coffee.json --token dev-ingest-token
  pnpm ingest --shop torrefacto --limit 20 --token dev-ingest-token
  pnpm ingest --shop moychay --all --token $env:INGEST_TOKEN
`);
}

const ALLOWED_SOURCES: readonly IngestSource[] = ["cli", "vps", "cron", "github-actions"];

function defaultSource(): IngestSource {
  // CI (GitHub Actions) помечает прогоны честным source — раньше они
  // приходили как 'cli' и путали наблюдаемость (аудит 3.6).
  return process.env.GITHUB_ACTIONS === "true" ? "github-actions" : "cli";
}

function parseArgs(argv: string[]): Args {
  const args: Args = {
    shop: DEFAULT_SHOP,
    endpoint: DEFAULT_ENDPOINT,
    source: defaultSource(),
    chunkSize: 500,
    dryRun: false,
    limit: 50,
    categories: [],
    urls: [],
    minDelay: 500,
    maxDelay: 1500,
    debug: false,
    help: false,
    forceFull: false,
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
      case "--shop":
        args.shop = nextValue().trim();
        if (!/^[a-z0-9_-]+$/.test(args.shop)) {
          throw new Error(`Некорректный --shop: ${args.shop}`);
        }
        break;
      case "--file":
        args.file = nextValue();
        break;
      case "--endpoint":
        args.endpoint = nextValue();
        break;
      case "--token":
        args.token = nextValue();
        break;
      case "--source": {
        const value = nextValue();
        if (!ALLOWED_SOURCES.includes(value as IngestSource)) {
          throw new Error(`Некорректный --source: ${value}`);
        }
        args.source = value as IngestSource;
        break;
      }
      case "--chunk-size":
        args.chunkSize = Number(nextValue());
        break;
      case "--dry-run":
        args.dryRun = true;
        break;
      case "--limit": {
        const value = nextValue();
        args.limit = value === "all" ? null : Number(value);
        if (args.limit !== null && (!Number.isFinite(args.limit) || args.limit <= 0)) {
          throw new Error(`Некорректный --limit: ${value}`);
        }
        break;
      }
      case "--all":
        args.limit = null;
        break;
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
      case "--min-delay":
        args.minDelay = Number(nextValue());
        break;
      case "--max-delay":
        args.maxDelay = Number(nextValue());
        break;
      case "--state-file":
        args.stateFile = nextValue();
        break;
      case "--force-full":
        args.forceFull = true;
        break;
      case "--debug":
        args.debug = true;
        break;
      case "--help":
        args.help = true;
        break;
      default:
        if (flag.startsWith("-")) throw new Error(`Неизвестный аргумент: ${flag}`);
    }
  }

  if (args.chunkSize < 1 || args.chunkSize > 500) {
    throw new Error("--chunk-size должен быть в диапазоне 1..500");
  }

  return args;
}

function chunk<T>(items: T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let index = 0; index < items.length; index += size) {
    chunks.push(items.slice(index, index + size));
  }
  return chunks;
}

interface SourceMeta {
  collectedAt: string;
  full: boolean;
  source: IngestSource;
  pagesFetched?: number;
}

function readFilePayload(filePath: string): { records: ProductRecord[]; meta: SourceMeta } {
  const raw = JSON.parse(fs.readFileSync(path.resolve(filePath), "utf8")) as unknown;

  let productsRaw: unknown;
  let collectedAt: string | undefined;
  let full: boolean | undefined;
  let source: string | undefined;
  let pagesFetched: number | undefined;

  if (Array.isArray(raw)) {
    productsRaw = raw;
  } else if (raw && typeof raw === "object") {
    const object = raw as Record<string, unknown>;
    productsRaw = object.products;
    collectedAt = typeof object.collected_at === "string" ? object.collected_at : undefined;
    full = typeof object.full === "boolean" ? object.full : undefined;
    source = typeof object.source === "string" ? object.source : undefined;
    pagesFetched = typeof object.pages_fetched === "number" ? object.pages_fetched : undefined;
  }

  if (!Array.isArray(productsRaw) || productsRaw.length === 0) {
    throw new Error(`В файле ${filePath} не найден непустой массив products`);
  }

  const records = productsRaw.map((item, index) => {
    const parsed = ProductRecordSchema.safeParse(item);
    if (!parsed.success) {
      throw new Error(
        `Некорректная запись #${index + 1}: ` +
          parsed.error.issues.map((issue) => `${issue.path.join(".")} — ${issue.message}`).join("; "),
      );
    }
    return parsed.data;
  });

  const allowedSources: IngestSource[] = ["cli", "vps", "cron", "github-actions"];
  const normalizedSource = allowedSources.includes(source as IngestSource)
    ? (source as IngestSource)
    : "cli";

  return {
    records,
    meta: {
      collectedAt: collectedAt ?? new Date().toISOString(),
      full: full ?? false,
      source: normalizedSource,
      pagesFetched,
    },
  };
}

async function parseFromSite(args: Args): Promise<{ records: ProductRecord[]; meta: SourceMeta }> {
  const fetcher = new PoliteFetcher({
    minDelayMs: args.minDelay,
    maxDelayMs: args.maxDelay,
    proxyUrl: process.env.PROXY_URL,
    log: args.debug ? (message) => console.error(`[fetch] ${message}`) : undefined,
  });
  const parser = createParser(args.shop, fetcher);

  let urls = args.urls;
  let discoveredCount = 0;

  if (urls.length === 0) {
    urls = await parser.discover();
    discoveredCount = urls.length;
    console.log(`Sitemap: найдено URL карточек — ${discoveredCount}`);
  }
  if (args.categories.length > 0) {
    urls = urls.filter((url) => {
      const segment = new URL(url).pathname.split("/").filter(Boolean)[0];
      return segment != null && args.categories.includes(segment);
    });
  }
  if (args.limit !== null) urls = urls.slice(0, args.limit);

  const recordsBySku = new Map<string, ProductRecord>();
  const errors: string[] = [];
  const notFound: string[] = [];
  let pages = 0;

  const collect = (parsed: ProductRecord[], url: string): void => {
    for (const item of parsed) {
      const checked = ProductRecordSchema.safeParse(item);
      if (!checked.success) {
        errors.push(`${url}: ${checked.error.issues.map((i) => i.message).join("; ")}`);
        continue;
      }
      recordsBySku.set(checked.data.sku, checked.data);
    }
  };

  for (const url of urls) {
    try {
      const response = await fetcher.get(url);
      pages += 1;
      const parsed = parser.parseProduct(response.html, url);
      collect(parsed, url);
      if (args.debug) {
        const first = parsed[0];
        console.log(
          `✓ ${first?.external_id ?? url}: ${parsed.length} SKU`,
        );
      }
    } catch (error) {
      if (error instanceof ParseProductError) {
        continue; // страница-не-товар (коллекция, снятая с продажи и т.п.)
      }
      if (error instanceof HttpError && error.status === 404) {
        // 404 в sitemap — норма (мертвые карточки) и НЕ рушит full-прогон.
        // Аудит 1.3: для _next/data (МИФ) 404 посреди прогона — это
        // деплой фронта: парсер обновляет buildId и пересобирает URL,
        // повторяем запрос один раз.
        let recovered = false;
        if (typeof parser.on404Retry === "function") {
          const retryUrl = await parser.on404Retry(url);
          if (retryUrl && retryUrl !== url) {
            try {
              const response = await fetcher.get(retryUrl);
              pages += 1;
              const parsed = parser.parseProduct(response.html, retryUrl);
              collect(parsed, retryUrl);
              recovered = true;
              if (args.debug) console.log(`✓ (после обновления buildId) ${url}`);
            } catch {
              // повторный сбой — карточка действительно недоступна
            }
          }
        }
        if (!recovered) notFound.push(url);
        continue;
      }
      if (error instanceof HttpError) {
        errors.push(`${url}: HTTP ${error.status}`);
      } else {
        errors.push(`${url}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  }

  const records = [...recordsBySku.values()];
  const attempted = pages + notFound.length;
  // Шторм 404 (> 25 % попыток) — аномалия (деплой на весь хвост прогона
  // или сломанный sitemap): full-прогон отменяем, иначе делистинг снял бы
  // полкаталога, не увидев его в данных.
  const notFoundOk =
    notFound.length === 0 || notFound.length <= Math.floor(attempted * 0.25);
  const fullRun =
    args.urls.length === 0 &&
    args.categories.length === 0 &&
    args.limit === null &&
    discoveredCount > 0 &&
    urls.length === discoveredCount &&
    errors.length === 0 &&
    notFoundOk &&
    records.length > 0;

  console.log(
    `Собрано: страниц ${pages}, товаров ${new Set(records.map((r) => r.external_id)).size}, ` +
      `SKU ${records.length}, ошибок ${errors.length}, 404 ${notFound.length}, full=${fullRun}`,
  );
  if (notFound.length > 0) {
    console.error(`Не найдено (404 — не блокирует full): ${notFound.length}`);
    for (const url of notFound.slice(0, 5)) console.error(`  • ${url}`);
  }
  if (errors.length > 0) {
    console.error("Ошибки парсинга:");
    for (const message of errors.slice(0, 10)) console.error(`  • ${message}`);
  }

  return {
    records,
    meta: {
      collectedAt: new Date().toISOString(),
      full: fullRun,
      source: args.source,
      pagesFetched: pages,
    },
  };
}

async function postChunk(
  endpoint: string,
  token: string,
  payload: IngestPayload,
  debug: boolean,
): Promise<IngestResponse> {
  let lastError: Error | undefined;

  for (let attempt = 0; attempt <= 2; attempt += 1) {
    try {
      const response = await fetch(endpoint, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(60_000),
      });

      const text = await response.text();

      if (!response.ok) {
        if (response.status === 401) {
          throw new Error("401 Unauthorized: проверьте --token / INGEST_TOKEN");
        }
        if (response.status >= 500 && attempt < 2) {
          lastError = new Error(`HTTP ${response.status}: ${text.slice(0, 300)}`);
          if (debug) console.error(`[ingest] ${lastError.message} — повтор ${attempt + 1}/2`);
          await sleep(1500 * (attempt + 1));
          continue;
        }
        throw new Error(`HTTP ${response.status}: ${text.slice(0, 1000)}`);
      }

      const parsed = JSON.parse(text) as IngestResponse;
      if (typeof parsed.run_id !== "number") {
        throw new Error(`Неожиданный ответ эндпоинта: ${text.slice(0, 300)}`);
      }
      return parsed;
    } catch (error) {
      lastError = error instanceof Error ? error : new Error(String(error));
      const isAuth = /401|Unauthorized/.test(lastError.message);
      if (isAuth || attempt >= 2) break;
      if (debug) console.error(`[ingest] ${lastError.message} — повтор ${attempt + 1}/2`);
      await sleep(1500 * (attempt + 1));
    }
  }

  throw lastError ?? new Error("Не удалось отправить чанк");
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    usage();
    return;
  }

  const token = args.token ?? process.env.INGEST_TOKEN;
  if (!token) {
    throw new Error(
      "Не задан токен: передайте --token или переменную окружения INGEST_TOKEN",
    );
  }

  const { records, meta } = args.file
    ? readFilePayload(args.file)
    : await parseFromSite(args);

  if (records.length === 0) {
    throw new Error("Нет записей для отправки");
  }

  const dateKeyRaw = meta.collectedAt.slice(0, 10);
  const dateKey = /^\d{4}-\d{2}-\d{2}$/.test(dateKeyRaw)
    ? dateKeyRaw
    : new Date().toISOString().slice(0, 10);

  // Клиентский дельта-кэш: неизменные SKU с молодым heartbeat не шлём.
  const state = args.stateFile ? readState(args.stateFile) : null;
  const filtered = state
    ? filterByState(records, state, dateKey, args.forceFull)
    : { toSend: [...records], skipped: [] as ProductRecord[] };
  let outgoing = filtered.toSend;

  // Полный прогон обязан отправить хотя бы один чанк: is_final на сервере
  // запускает делистинг. Если весь каталог «свежий» по state — шлём
  // минимальный heartbeat первой записью.
  if (meta.full && outgoing.length === 0 && records.length > 0) {
    outgoing = [records[0]!];
  }

  const runId = randomUUID();
  const chunks = chunk(outgoing, args.chunkSize);

  console.log(
    `Источник: ${args.file ? `файл ${args.file}` : "парсер"} | записей ${records.length} | ` +
      `к отправке ${outgoing.length} | чанков ${chunks.length} по ≤${args.chunkSize} | full=${meta.full}`,
  );
  if (args.stateFile) {
    console.log(
      `Дельта-кэш: ${args.stateFile} | пропущено ${filtered.skipped.length} из ${records.length}` +
        (args.forceFull ? " (--force-full)" : ""),
    );
  }
  console.log(`Endpoint: ${args.endpoint} | run_id: ${runId}`);

  const totals = {
    created: 0,
    updated: 0,
    snapshots: 0,
    deactivated: 0,
    skippedOutOfStock: 0,
    warnings: 0,
  };
  const serverRunIds: number[] = [];

  for (const [index, chunkRecords] of chunks.entries()) {
    const payload: IngestPayload = {
      shop: args.shop,
      collected_at: meta.collectedAt,
      source: meta.source,
      full: meta.full,
      is_final: index === chunks.length - 1,
      run_id: runId,
      pages_fetched: meta.pagesFetched,
      products: chunkRecords,
    };

    // Валидация чанка ровно тем же контрактом, что использует сервер.
    const checked = IngestPayloadSchema.safeParse(payload);
    if (!checked.success) {
      throw new Error(
        `Чанк ${index + 1} не прошел валидацию: ` +
          checked.error.issues.map((issue) => `${issue.path.join(".")} — ${issue.message}`).join("; "),
      );
    }

    if (args.dryRun) {
      console.log(`· чанк ${index + 1}/${chunks.length}: ${chunkRecords.length} записей (dry-run)`);
      continue;
    }

    console.log(`→ чанк ${index + 1}/${chunks.length}: ${chunkRecords.length} записей`);
    const result = await postChunk(args.endpoint, token, checked.data, args.debug);

    totals.created += result.created;
    totals.updated += result.updated;
    totals.snapshots += result.snapshots_upserted;
    totals.deactivated += result.deactivated ?? 0;
    totals.skippedOutOfStock += result.skipped_out_of_stock ?? 0;
    totals.warnings += result.warnings?.length ?? 0;
    serverRunIds.push(result.run_id);

    // State обновляем СТРОГО после успешного 200 OK: при падении чанка
    // записи останутся «грязными» и уйдут в следующем прогоне.
    if (state && args.stateFile) {
      updateStateForChunk(state, chunkRecords, dateKey);
      writeState(args.stateFile, state);
    }

    console.log(
      `✓ run #${result.run_id}: создано ${result.created}, обновлено ${result.updated}, ` +
        `снимков ${result.snapshots_upserted}, делистинг ${result.deactivated ?? 0}, ` +
        `отброшено out_of_stock ${result.skipped_out_of_stock ?? 0}` +
        (result.warnings?.length ? `, предупреждений ${result.warnings.length}` : ""),
    );
    for (const warning of result.warnings ?? []) console.log(`  ! ${warning}`);
  }

  if (args.dryRun) {
    console.log("\nDry-run завершен, данные не отправлены.");
    return;
  }

  // Чистим state от SKU, пропавших из каталога, только после успешного
  // полного прогона (partial/failed прогон не должен терять маркеры).
  if (state && args.stateFile && meta.full) {
    pruneState(state, records.map((record) => record.sku));
    writeState(args.stateFile, state);
  }

  console.log(
    `\nИтого: создано ${totals.created}, обновлено ${totals.updated}, ` +
      `снимков ${totals.snapshots}, делистинг ${totals.deactivated}, ` +
      `отброшено out_of_stock ${totals.skippedOutOfStock}, ` +
      `предупреждений ${totals.warnings}`,
  );
  console.log(`Серверные run_id: ${serverRunIds.join(", ")}`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
