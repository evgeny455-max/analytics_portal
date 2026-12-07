export const GELTEK_ID = "geltek";
export const DEFAULT_BASE_URL = "https://geltek.ru";

export function geltekBaseUrl(override?: string): string {
  const base = override ?? process.env.GELTEK_BASE_URL ?? DEFAULT_BASE_URL;
  return base.replace(/\/+$/, "");
}
