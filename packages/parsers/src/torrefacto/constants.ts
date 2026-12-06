export const TORREFACTO_ID = "torrefacto";
export const DEFAULT_BASE_URL = "https://torrefacto.ru";

export function torrefactoBaseUrl(override?: string): string {
  const base = override ?? process.env.TORREFACTO_BASE_URL ?? DEFAULT_BASE_URL;
  return base.replace(/\/+$/, "");
}

export const TORREFACTO_CATEGORY_ROOTS = [
  "/catalog/roasted/",
  "/catalog/tea/",
  "/catalog/green/",
  "/catalog/capsule/",
  "/catalog/drip-coffee/",
  "/catalog/cocoa/",
  "/catalog/accessories/",
  "/catalog/kits/",
];

export const TORREFACTO_CATEGORY_ROOT_SET = new Set(TORREFACTO_CATEGORY_ROOTS);

/** 3-сегментные URL, которые являются подкатегориями, а не карточками. */
export const TORREFACTO_SUBCATEGORY_SLUGS = new Set([
  "coffee-kits",
  "introductory-kits",
  "tea-kits",
  "gift-certificate",
  "good-mood",
  "other-goods",
  "torrefacto-advent-calendar",
  "kofemolki",
  "vesy",
  "zavarivanie",
  "cups",
  "filtry",
  "chayniki",
  "prochee",
  "cha",
  "bitter-dark-milk-chocolate",
  "white-chocolate",
  "cocoa-with-additives",
  "paste",
  "dragee",
  "powder",
]);
