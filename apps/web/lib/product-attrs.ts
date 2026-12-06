import { TAG_LABELS } from "@analytics/shared";

export type ProductAttributes = Record<string, string>;

export function parseAttributes(value: string | null | undefined): ProductAttributes {
  if (!value) return {};
  try {
    const parsed: unknown = JSON.parse(value);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const result: ProductAttributes = {};
    for (const [key, raw] of Object.entries(parsed as Record<string, unknown>)) {
      if (raw == null) continue;
      result[key] = String(raw);
    }
    return result;
  } catch {
    return {};
  }
}

export function normalizeProcessing(value: string | null | undefined): string | null {
  if (!value) return null;
  const v = value.toLocaleLowerCase("ru").trim();
  if (!v) return null;
  if (v.includes("анаэроб") || v.includes("anaerob")) return "Анаэробный";
  if (v.includes("хани") || v.includes("honey")) return "Хани";
  if (v.includes("смес") || v.includes("blend")) return "Смесь";
  if (v.includes("мыт") || v.includes("washed")) return "Мытый";
  if (v.includes("натурал") || v.includes("natural")) return "Натуральный";
  if (v.includes("этилацетат") || v.includes("ethyl acetate")) return "Без кофеина (EA)";
  return value.replace(/\s+/g, " ").trim();
}

export function normalizeRoast(value: string | null | undefined): string | null {
  if (!value) return null;
  const v = value.toLocaleLowerCase("ru").trim();
  if (!v) return null;
  if (v.includes("эспрессо")) return "Эспрессо";
  if (v.includes("фильтр")) return "Фильтр";
  if (v.includes("омни")) return "Омни";
  if (v.includes("средн")) return "Средняя";
  if (v.includes("тёмн") || v.includes("темн")) return "Тёмная";
  if (v.includes("светл")) return "Светлая";
  return value.replace(/\s+/g, " ").trim();
}

export function caffeineBucket(attributes: ProductAttributes, isDecaf = false): string | null {
  const raw = attributes["Содержание кофеина"];
  const value = raw ? Number(raw.replace(",", ".").replace("%", "")) : null;
  if (isDecaf || (value != null && Number.isFinite(value) && value < 0.2)) {
    return "Decaf (<0.2%)";
  }
  if (value == null || !Number.isFinite(value)) return null;
  if (value < 1.15) return "Низкий (до 1.15%)";
  if (value <= 1.4) return "Средний (1.15–1.4%)";
  return "Высокий (>1.4%)";
}

export function regionOf(attributes: ProductAttributes): string | null {
  return attributes["Регион (норм.)"] ?? attributes["Регион"] ?? attributes["Страна"] ?? null;
}

export function qGradeOf(attributes: ProductAttributes, ratingQ: number | null): number | null {
  if (ratingQ != null) return ratingQ;
  const raw = attributes["Оценка Q-грейдера"];
  if (!raw) return null;
  const value = Number(raw);
  return Number.isFinite(value) ? Math.round(value) : null;
}

export function processingOf(attributes: ProductAttributes): string | null {
  return normalizeProcessing(attributes["Обработка (норм.)"] ?? attributes["Способ обработки"]);
}

export function roastOf(attributes: ProductAttributes): string | null {
  return normalizeRoast(attributes["Обжарка (норм.)"] ?? attributes["Степень обжарки"]);
}

export function tagsWithLabels(tags: string[]): Array<{ tag: string; label: string }> {
  return tags.filter(Boolean).map((tag) => ({ tag, label: TAG_LABELS[tag] ?? tag }));
}

/** Характеристики для карточки SKU (порядок важен для читаемости). */
export const ATTRIBUTE_DISPLAY_ORDER = [
  "Регион",
  "Регион (норм.)",
  "Страна",
  "Разновидность",
  "Способ обработки",
  "Обработка (норм.)",
  "Степень обжарки",
  "Обжарка (норм.)",
  "Высота произрастания",
  "Содержание кофеина",
  "Ростер для обжарки",
  "Оценка Q-грейдера",
  "Для чего",
  "Вес",
];

export function orderedAttributes(attributes: ProductAttributes): Array<[string, string]> {
  const seen = new Set<string>();
  const result: Array<[string, string]> = [];
  for (const key of ATTRIBUTE_DISPLAY_ORDER) {
    const value = attributes[key];
    if (value && !seen.has(key)) {
      seen.add(key);
      result.push([key, value]);
    }
  }
  for (const [key, value] of Object.entries(attributes)) {
    if (!seen.has(key) && value) result.push([key, value]);
  }
  return result;
}
