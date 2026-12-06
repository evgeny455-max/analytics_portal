import * as cheerio from "cheerio";

export type JsonObject = Record<string, unknown>;

export interface InertiaPage {
  component?: string;
  props?: JsonObject;
  url?: string;
}

export function isRecord(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function getRecord(value: unknown, key: string): JsonObject | null {
  if (!isRecord(value)) return null;
  const child = value[key];
  return isRecord(child) ? child : null;
}

export function getArray(value: unknown, key: string): unknown[] {
  if (!isRecord(value)) return [];
  const child = value[key];
  return Array.isArray(child) ? child : [];
}

export function getString(value: unknown, key: string): string | null {
  if (!isRecord(value)) return null;
  const child = value[key];
  return typeof child === "string" && child.trim() ? child.trim() : null;
}

export function getNumber(value: unknown, key: string): number | null {
  if (!isRecord(value)) return null;
  const child = value[key];
  if (typeof child === "number" && Number.isFinite(child)) return child;
  if (typeof child === "string" && child.trim()) {
    const parsed = Number(child);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

/** Inertia.js: JSON в data-page у <div id="app">. */
export function parseInertiaPage(html: string): InertiaPage | null {
  const $ = cheerio.load(html);
  const raw = $("#app").attr("data-page");
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed)) return null;
    return {
      component: getString(parsed, "component") ?? undefined,
      props: getRecord(parsed, "props") ?? undefined,
      url: getString(parsed, "url") ?? undefined,
    };
  } catch {
    return null;
  }
}
