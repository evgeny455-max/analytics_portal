export const TASTYCOFFEE_ID = "tastycoffee";

export const DEFAULT_BASE_URL = "https://shop.tastycoffee.ru";

export function tastyBaseUrl(override?: string): string {
  const base = override ?? process.env.TASTYCOFFEE_BASE_URL ?? DEFAULT_BASE_URL;
  return base.replace(/\/+$/, "");
}

export const TASTY_CATEGORIES = [
  { slug: "coffee", name: "Кофе" },
  { slug: "tea", name: "Чай" },
  { slug: "accessories", name: "Аксессуары" },
] as const;

export type TastyCategorySlug = (typeof TASTY_CATEGORIES)[number]["slug"];

export const TASTY_CATEGORY_SLUGS: readonly string[] = TASTY_CATEGORIES.map((c) => c.slug);

export const TASTY_BRAND = "Tasty Coffee";
