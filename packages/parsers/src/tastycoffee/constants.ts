export const TASTYCOFFEE_ID = "tastycoffee";

export const DEFAULT_BASE_URL = "https://shop.tastycoffee.ru";

export function tastyBaseUrl(override?: string): string {
  const base = override ?? process.env.TASTYCOFFEE_BASE_URL ?? DEFAULT_BASE_URL;
  return base.replace(/\/+$/, "");
}

/**
 * Категории витрины, которые парсятся как товары (аудит C4):
 * coffee, tea, accessories, chocolate, giftbox.
 * Названия — единый источник @analytics/shared CATEGORY_LABELS.
 */
export const TASTY_CATEGORIES = [
  { slug: "coffee", name: "Кофе" },
  { slug: "tea", name: "Чай" },
  { slug: "accessories", name: "Аксессуары" },
  { slug: "chocolate", name: "Шоколад" },
  { slug: "giftbox", name: "Подарочные наборы" },
] as const;

export type TastyCategorySlug = (typeof TASTY_CATEGORIES)[number]["slug"];

export const TASTY_CATEGORY_SLUGS: readonly string[] = TASTY_CATEGORIES.map((c) => c.slug);

/** Описание страниц (blog, community, internal и т.п.) в sitemap — не товары. */
export const TASTY_BRAND = "Tasty Coffee";
