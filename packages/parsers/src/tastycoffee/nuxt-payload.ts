/**
 * Разбор встроенного payload Nuxt 4 (`<script id="__NUXT_DATA__">`).
 *
 * Формат — «flattened» представление devalue: массив значений, где вложенные
 * объекты/массивы хранят числа-индексы ссылок на элементы этого массива.
 * Обёртки вида ["ShallowReactive", 1] / ["Ref", N] разворачиваются в значение.
 */

export interface TastyFlag {
  id?: number;
  value: string;
  parameter?: string;
}

export interface TastyOptionValue {
  id?: number;
  title: string;
  price?: number;
  price_without_discount?: number;
  discount_percent?: number;
  grind_size?: string | null;
  quantity?: number | null;
}

export interface TastyOption {
  option?: { title?: string; type?: string };
  values?: TastyOptionValue[];
}

export interface TastyProduct {
  id: number;
  name: string;
  text_title?: string;
  slug: string;
  main_category: string;
  used_for?: string | null;
  rating?: number | null;
  reviews_count?: number | null;
  price: number;
  without?: number | null;
  discount?: number | null;
  week_special?: boolean;
  is_archive?: boolean;
  available_at?: string | null;
  measurable_option?: TastyOption | null;
  selectable_options?: TastyOption[] | null;
  special_flags?: TastyFlag[] | null;
  leftovers?: number | string | null;
  leftover_text?: string | null;
  sku?: string | null;

  // ---- Аналитика (аудит H1/H2) ----
  /** Оценка Q-грейдера 0..100 (0 = не оценен) */
  rating_q?: number | null;
  /** Кислотность 1..5 */
  sourness?: number | null;
  /** Плотность 1..5 */
  saturation?: number | null;
  /** Способ обработки: "мытый" / "натуральный" / "смесь" */
  processing_method?: string | null;
  /** Краткое описание с дескрипторами вкуса (HTML) */
  mini_description?: string | null;
  /** Галерея (первая — обложка) */
  images?: string[] | null;
  /** Способы заваривания */
  cooking_methods?: Array<{ name?: string } | null> | null;
  is_decaf?: boolean;
  is_lowcaf?: boolean;
  is_for_milk?: boolean;
  is_simple_capsule?: boolean;
  is_dolce_gusto_capsule?: boolean;
  is_simple_drip?: boolean;
  is_brew_bag_drip?: boolean;
  /** Блок «Подробнее»: массив характеристик { key, name, value, description } */
  additional_info?: Array<{
    key?: string;
    name?: string;
    value?: unknown;
    description?: string;
  } | null> | null;
}

const SPECIAL_VALUES = new Map<number, unknown>([
  [-1, undefined],
  [-2, Number.NaN],
  [-3, Number.POSITIVE_INFINITY],
  [-4, Number.NEGATIVE_INFINITY],
  [-5, -0],
  [-6, null],
]);

const REVIVER_RE = /^[A-Z][A-Za-z]+$/;

export function decodeNuxtDataArray(array: unknown[]): unknown {
  const seen = new Map<number, unknown>();

  const resolveIndex = (index: number): unknown => {
    if (index < 0) return SPECIAL_VALUES.get(index);
    if (index >= array.length) return undefined;

    const value = array[index];
    if (value === null || typeof value !== "object") return value;
    if (seen.has(index)) return seen.get(index);

    if (Array.isArray(value)) {
      // Обёртка reviver: ["ShallowReactive", innerIndex]
      if (value.length === 2 && typeof value[0] === "string" && REVIVER_RE.test(value[0])) {
        const inner = resolveIndex(value[1] as number);
        seen.set(index, inner);
        return inner;
      }
      const result: unknown[] = [];
      seen.set(index, result);
      for (const item of value) {
        result.push(typeof item === "number" ? resolveIndex(item) : item);
      }
      return result;
    }

    const result: Record<string, unknown> = {};
    seen.set(index, result);
    for (const [key, raw] of Object.entries(value)) {
      // M5: защита от prototype pollution через вредоносный payload
      if (key === "__proto__" || key === "constructor" || key === "prototype") {
        continue;
      }
      result[key] = typeof raw === "number" ? resolveIndex(raw) : raw;
    }
    return result;
  };

  return resolveIndex(0);
}

export function extractNuxtPayload(html: string): unknown | null {
  const match = /<script[^>]*id="__NUXT_DATA__"[^>]*>([\s\S]*?)<\/script>/.exec(html);
  if (!match?.[1]) return null;
  try {
    const array = JSON.parse(match[1]) as unknown[];
    if (!Array.isArray(array)) return null;
    return decodeNuxtDataArray(array);
  } catch {
    return null;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isTastyProduct(value: unknown): value is TastyProduct {
  if (!isRecord(value)) return false;
  return (
    typeof value.slug === "string" &&
    typeof value.name === "string" &&
    typeof value.price === "number" &&
    Number.isFinite(value.price)
  );
}

/**
 * Достает объект товара из payload страницы.
 * Ключ данных Nuxt имеет вид `catalog-data-coffee-brazil-cerrado-`.
 */
export function extractTastyProduct(html: string): TastyProduct | null {
  const payload = extractNuxtPayload(html);
  if (!isRecord(payload) || !isRecord(payload.data)) return null;

  const key = Object.keys(payload.data).find((k) => k.startsWith("catalog-data-"));
  if (!key) return null;

  const rawState = (payload.data as Record<string, unknown>)[key];
  const pages = Array.isArray(rawState) ? rawState : [rawState];
  for (const page of pages) {
    if (!isRecord(page)) continue;
    const product = page.data;
    if (isTastyProduct(product)) return product;
  }
  return null;
}

export type { TastyProduct as TastyProductData };
