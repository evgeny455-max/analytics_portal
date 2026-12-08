import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { gunzipSync, gzipSync } from "node:zlib";
import type { ProductRecord } from "@analytics/shared";

/**
 * Клиентский дельта-кэш GitHub Actions.
 *
 * Формат state-файла (gzip JSON):
 *   { "version": 1, "skus": { "<sku>": { "h": "<12 hex>", "d": "YYYY-MM-DD" } } }
 *
 * h — SHA-256 (12 символов) отслеживаемых полей записи; d — дата последнего
 * успешного heartbeat на сервере. Если хэш не изменился и с d прошло
 * меньше 6 дней — SKU не включается в батч /api/ingest.
 *
 * Запись state обновляется ТОЛЬКО после успешного ответа 200 OK на чанк.
 * Для отброшенных сервером новинок in_stock=false храним обычный маркер:
 * это экономит трафик, а при появлении in_stock=true хэш автоматически
 * меняется и товар сразу уходит на сервер.
 */

export const STATE_VERSION = 1;
/**
 * Heartbeat живого (in_stock=true) SKU. Должен совпадать с серверным
 * SNAPSHOT_HEARTBEAT_DAYS (7): иначе очередная отправка не пишет снимок,
 * и rollup carry-forward теряет товар из product_count между heartbeat'ами.
 */
export const STATE_HEARTBEAT_DAYS = 7;
/**
 * Heartbeat «мёртвой» карточки (in_stock=false): сервер такие новинки
 * отбрасывает, поэтому нет смысла гонять их каждую неделю. Хэш изменится
 * сразу, как только товар появится в наличии (in_stock участвует в хэше),
 * и SKU уйдёт на сервер вне зависимости от этого интервала.
 */
export const STATE_DEAD_HEARTBEAT_DAYS = 27;

export interface SkuState {
  h: string;
  d: string;
}

export interface DeltaState {
  version: number;
  skus: Record<string, SkuState>;
}

const TRACKED_FIELDS: Array<keyof ProductRecord> = [
  "external_id",
  "name",
  "brand",
  "category",
  "url",
  "weight_g",
  "price",
  "old_price",
  "in_stock",
  "stock",
  "stock_level",
  "rating",
  "reviews_count",
  "tags",
  "merchant_sku",
  "rating_q",
  "sourness",
  "saturation",
  "description_short",
  "image_url",
  "attributes",
];

/** Разница в днях между двумя датами YYYY-MM-DD (to − from). */
export function daysBetweenIso(fromIso: string, toIso: string): number {
  const from = Date.parse(`${fromIso}T00:00:00.000Z`);
  const to = Date.parse(`${toIso}T00:00:00.000Z`);
  if (!Number.isFinite(from) || !Number.isFinite(to)) {
    return Number.POSITIVE_INFINITY;
  }
  return Math.round((to - from) / 86_400_000);
}

function stableFieldValue(record: ProductRecord, field: keyof ProductRecord): unknown {
  const value = record[field];
  if (field === "tags" && Array.isArray(value)) return [...value].sort();
  if (field === "attributes" && value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, string>).sort(([a], [b]) =>
      a.localeCompare(b, "ru"),
    );
    return entries;
  }
  return value;
}

/** 12-символьный SHA-256 хэш отслеживаемых полей (SKU — ключ, не входит). */
export function recordHash(record: ProductRecord): string {
  const payload = TRACKED_FIELDS.map((field) => [field, stableFieldValue(record, field)]);
  return createHash("sha256").update(JSON.stringify(payload)).digest("hex").slice(0, 12);
}

export function emptyState(): DeltaState {
  return { version: STATE_VERSION, skus: {} };
}

/** Читает .json.gz (или обычный JSON — для отладки). Битый файл = пустой state. */
export function readState(file: string): DeltaState {
  if (!fs.existsSync(file)) return emptyState();

  try {
    const buffer = fs.readFileSync(file);
    const isGzip = buffer.length >= 2 && buffer[0] === 0x1f && buffer[1] === 0x8b;
    const text = (isGzip ? gunzipSync(buffer) : buffer).toString("utf8");
    const parsed = JSON.parse(text) as unknown;
    if (!parsed || typeof parsed !== "object") return emptyState();

    const skusRaw = (parsed as { skus?: unknown }).skus;
    if (!skusRaw || typeof skusRaw !== "object") return emptyState();

    const skus: Record<string, SkuState> = {};
    for (const [sku, value] of Object.entries(skusRaw as Record<string, unknown>)) {
      if (!value || typeof value !== "object") continue;
      const h = (value as { h?: unknown }).h;
      const d = (value as { d?: unknown }).d;
      if (typeof h === "string" && /^[0-9a-f]{12}$/.test(h) && typeof d === "string") {
        skus[sku] = { h, d };
      }
    }
    return { version: STATE_VERSION, skus };
  } catch {
    return emptyState();
  }
}

/** Атомарно (через temp-файл) пишет gzip JSON. */
export function writeState(file: string, state: DeltaState): void {
  const directory = path.dirname(path.resolve(file));
  fs.mkdirSync(directory, { recursive: true });
  const target = path.resolve(file);
  const temporary = `${target}.${process.pid}.tmp`;
  const payload = gzipSync(Buffer.from(JSON.stringify({ ...state, version: STATE_VERSION })));
  fs.writeFileSync(temporary, payload);
  fs.renameSync(temporary, target);
}

/** Обновляет state для успешно отправленного (200 OK) чанка. */
export function updateStateForChunk(
  state: DeltaState,
  records: readonly ProductRecord[],
  dateKey: string,
): void {
  for (const record of records) {
    state.skus[record.sku] = { h: recordHash(record), d: dateKey };
  }
}

export interface StateFilterResult {
  toSend: ProductRecord[];
  skipped: ProductRecord[];
}

/**
 * Оставляет только записи, которые нужно отправить:
 *  - --force-full → все;
 *  - нового SKU в state нет → отправляем;
 *  - хэш изменился → отправляем;
 *  - с даты heartbeat прошло >= 7 дней (27 для in_stock=false) → отправляем;
 *  - иначе — пропускаем (экономия трафика).
 */
export function filterByState(
  records: readonly ProductRecord[],
  state: DeltaState,
  dateKey: string,
  forceFull: boolean,
): StateFilterResult {
  if (forceFull) return { toSend: [...records], skipped: [] };

  const toSend: ProductRecord[] = [];
  const skipped: ProductRecord[] = [];
  for (const record of records) {
    const previous = state.skus[record.sku];
    const hash = recordHash(record);
    const heartbeatDays = record.in_stock
      ? STATE_HEARTBEAT_DAYS
      : STATE_DEAD_HEARTBEAT_DAYS;
    const fresh =
      previous != null &&
      previous.h === hash &&
      daysBetweenIso(previous.d, dateKey) < heartbeatDays;
    if (fresh) skipped.push(record);
    else toSend.push(record);
  }
  return { toSend, skipped };
}

/** Удаляет из state SKU, которых больше нет в текущем каталоге (full-run). */
export function pruneState(state: DeltaState, keepSkus: Iterable<string>): void {
  const keep = new Set(keepSkus);
  for (const sku of Object.keys(state.skus)) {
    if (!keep.has(sku)) delete state.skus[sku];
  }
}
