export const MOYCHAY_ID = "moychay";
export const DEFAULT_BASE_URL = "https://moychay.ru";

export function moychayBaseUrl(override?: string): string {
  const base = override ?? process.env.MOYCHAY_BASE_URL ?? DEFAULT_BASE_URL;
  return base.replace(/\/+$/, "");
}
