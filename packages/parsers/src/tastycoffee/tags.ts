import type { TastyProduct } from "./nuxt-payload";

const TRANSLIT: Record<string, string> = {
  а: "a", б: "b", в: "v", г: "g", д: "d", е: "e", ё: "e", ж: "zh", з: "z",
  и: "i", й: "y", к: "k", л: "l", м: "m", н: "n", о: "o", п: "p", р: "r",
  с: "s", т: "t", у: "u", ф: "f", х: "h", ц: "c", ч: "ch", ш: "sh", щ: "sch",
  ъ: "", ы: "y", ь: "", э: "e", ю: "yu", я: "ya",
};

export function slugifyRu(input: string): string {
  return input
    .toLowerCase()
    .split("")
    .map((ch) => TRANSLIT[ch] ?? ch)
    .join("")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
}

/** Канонические slug'и бейджей. */
const FLAG_TAGS: Record<string, string> = {
  Популярный: "popular",
  Рекомендуем: "recommended",
  Микролот: "microlot",
  Новинка: "new",
  Новый: "new",
  "Товар недели": "week-special",
  "Хит продаж": "bestseller",
  "Лимитированная серия": "limited",
  "Limited edition": "limited",
  Декаф: "decaf",
};

/** `used_for` с карточки («Для эспрессо», «Для фильтра» и т.д.) → slug. */
const USED_FOR_TAGS: Record<string, string> = {
  "Для эспрессо": "espresso",
  "Для фильтра": "filter",
  "Для молочных напитков": "milk",
  "Для турки": "turka",
  "Для кофемашины": "coffee-machine",
  "Дрип-пакеты": "drip",
  "Дрип кофе": "drip",
  "Кофе в капсулах": "capsules",
  "Черный чай": "black-tea",
  "Зеленый чай": "green-tea",
  "Белый чай": "white-tea",
  Улун: "oolong",
  Пуэр: "puer",
  "Травяной чай": "herbal-tea",
  "Specialty tea": "specialty-tea",
};

/** Способ обработки кофейного зерна → slug. */
const PROCESSING_TAGS: Record<string, string> = {
  мытый: "washed",
  натуральный: "natural",
  хани: "honey",
  анаэробный: "anaerobic",
  смесь: "blend",
};

/** Подписи для UI приходят из общего словаря @analytics/shared. */
export { TAG_LABELS } from "@analytics/shared";

export function tagsForTastyProduct(product: TastyProduct): string[] {
  const tags = new Set<string>();

  for (const flag of product.special_flags ?? []) {
    const label = flag.value?.trim();
    if (!label) continue;
    tags.add(FLAG_TAGS[label] ?? slugifyRu(label));
  }

  if (product.used_for && !/аксессуар/i.test(product.used_for)) {
    tags.add(USED_FOR_TAGS[product.used_for] ?? slugifyRu(product.used_for));
  }

  if (product.week_special) {
    tags.add("week-special");
  }

  // ---- Аудит H1: обработка, флаги типов, способы заваривания ----
  if (product.processing_method) {
    tags.add(PROCESSING_TAGS[product.processing_method] ?? slugifyRu(product.processing_method));
  }
  if (product.is_decaf) tags.add("decaf");
  if (product.is_lowcaf) tags.add("lowcaf");
  if (product.is_for_milk) tags.add("milk");
  if (product.is_simple_capsule || product.is_dolce_gusto_capsule) tags.add("capsules");
  if (product.is_simple_drip || product.is_brew_bag_drip) tags.add("drip");
  for (const method of product.cooking_methods ?? []) {
    const name = method?.name?.trim();
    if (name) tags.add(slugifyRu(name));
  }

  return [...tags].filter(Boolean);
}
