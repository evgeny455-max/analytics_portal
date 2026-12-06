const TRANSLIT: Record<string, string> = {
  а: "a", б: "b", в: "v", г: "g", д: "d", е: "e", ё: "e", ж: "zh", з: "z",
  и: "i", й: "y", к: "k", л: "l", м: "m", н: "n", о: "o", п: "p", р: "r",
  с: "s", т: "t", у: "u", ф: "f", х: "h", ц: "c", ч: "ch", ш: "sh", щ: "sch",
  ъ: "", ы: "y", ь: "", э: "e", ю: "yu", я: "ya",
};

export function slugifyRu(input: string): string {
  return input
    .toLocaleLowerCase("ru")
    .split("")
    .map((ch) => TRANSLIT[ch] ?? ch)
    .join("")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
}

export function toNumber(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string") {
    const cleaned = value.replace(/\s|\u00a0/g, "").replace(",", ".");
    if (!cleaned) return null;
    const parsed = Number(cleaned);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

/** "250 г" → 250, "1 кг" → 1000, "10 шт" → null */
export function parseWeightGrams(label: string | null | undefined): number | null {
  if (!label) return null;
  const normalized = label.replace(/\s|\u00a0/g, " ").trim();
  const match = /(\d+(?:[.,]\d+)?)\s*(кг|гр|г|kg|g)(?=\s|$|\.)/i.exec(normalized);
  if (!match) return null;
  const value = Number(match[1]?.replace(",", "."));
  if (!Number.isFinite(value) || value <= 0) return null;
  const unit = (match[2] ?? "").toLowerCase();
  return Math.round(unit === "кг" || unit === "kg" ? value * 1000 : value);
}

export function parsePriceRub(value: string | null | undefined): number | null {
  if (!value) return null;
  const cleaned = value
    .replace(/\s|\u00a0/g, "")
    .replace(/[^\d.,]/g, "")
    .replace(",", ".");
  if (!cleaned) return null;
  const parsed = Number(cleaned);
  return Number.isFinite(parsed) && parsed > 0 ? Math.round(parsed * 100) / 100 : null;
}

export function stripHtml(input: string | null | undefined): string {
  if (!input) return "";
  return input
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/\s+/g, " ")
    .trim();
}

export function absoluteUrl(baseUrl: string, value: string | null | undefined): string | null {
  if (!value) return null;
  try {
    const url = new URL(value, baseUrl);
    return /^https?:$/.test(url.protocol) ? url.toString() : null;
  } catch {
    return null;
  }
}

export function normalizeProcessing(value: string | null | undefined): string | null {
  if (!value) return null;
  const v = value.toLocaleLowerCase("ru");
  if (v.includes("анаэроб") || v.includes("anaerob")) return "Анаэробный";
  if (v.includes("хани") || v.includes("honey")) return "Хани";
  if (v.includes("смес") || v.includes("blend")) return "Смесь";
  if (v.includes("мыт") || v.includes("washed")) return "Мытый";
  if (v.includes("натурал") || v.includes("natural") || v.includes("сух")) return "Натуральный";
  if (v.includes("этилацетат") || v.includes("ethyl acetate")) return "Без кофеина (EA)";
  return value.replace(/\s+/g, " ").trim() || null;
}

export function normalizeRoast(value: string | null | undefined): string | null {
  if (!value) return null;
  const v = value.toLocaleLowerCase("ru");
  if (v.includes("эспрессо")) return "Эспрессо";
  if (v.includes("фильтр")) return "Фильтр";
  if (v.includes("омни")) return "Омни";
  if (v.includes("средн")) return "Средняя";
  if (v.includes("тёмн") || v.includes("темн")) return "Тёмная";
  if (v.includes("светл")) return "Светлая";
  return value.replace(/\s+/g, " ").trim() || null;
}

export function uniqueStrings(values: Array<string | null | undefined>): string[] {
  return [...new Set(values.map((value) => value?.replace(/\s+/g, " ").trim()).filter((value): value is string => Boolean(value)))];
}

export function clampScale(value: number, min = 1, max = 5): number {
  return Math.min(max, Math.max(min, Math.round(value)));
}
