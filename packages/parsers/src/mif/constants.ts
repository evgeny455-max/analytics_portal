export const MIF_ID = "mif";

/**
 * Канонический хост магазина — www: apex mann-ivanov-ferber.ru отвечает
 * 301 на www (DDoS-Guard). В shops.base_url хранится apex-домен,
 * парсер ходит по www, чтобы не ловить редирект на каждый запрос.
 */
export const DEFAULT_BASE_URL = "https://www.mann-ivanov-ferber.ru";

export function mifBaseUrl(override?: string): string {
  const base = override ?? process.env.MIF_BASE_URL ?? DEFAULT_BASE_URL;
  return base.replace(/\/+$/, "");
}
