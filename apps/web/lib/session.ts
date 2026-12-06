import { sha256Hex, timingSafeEqualHex } from "./auth";

export const SESSION_COOKIE = "ap_session";
/** Время жизни сессии обкатки: 12 часов. */
export const SESSION_TTL_SECONDS = 12 * 60 * 60;

const TOKEN_VERSION = "v1";
/** Тег для токенов, у которых ADMIN_PASSWORD ещё не был задан. */
const KEY_TAG_NO_PASSWORD = "no-password";
const encoder = new TextEncoder();

function bytesToHex(bytes: Uint8Array): string {
  let hex = "";
  for (const byte of bytes) hex += byte.toString(16).padStart(2, "0");
  return hex;
}

async function hmacSha256Hex(secret: string, value: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = await crypto.subtle.sign("HMAC", key, encoder.encode(value));
  return bytesToHex(new Uint8Array(signature));
}

/** Сравнение пароля через SHA-256 + constant-time (без утечки длины). */
export async function verifyAdminPassword(
  provided: string,
  expected: string | undefined,
): Promise<boolean> {
  if (!expected) return false;
  const [providedHash, expectedHash] = await Promise.all([
    sha256Hex(provided),
    sha256Hex(expected),
  ]);
  return timingSafeEqualHex(providedHash, expectedHash);
}

/**
 * Привязка токенов сессии к текущему мастер-паролю (аудит 1.5): смена
 * ADMIN_PASSWORD мгновенно инвалидирует все выданные cookie, не дожидаясь
 * окончания их 12-часового TTL. В HMAC-подпись входит короткий тег —
 * хэш-префикс пароля, поэтому сам пароль из токена не восстановить.
 */
export async function sessionKeyTag(adminPassword: string | undefined): Promise<string> {
  if (!adminPassword) return KEY_TAG_NO_PASSWORD;
  return (await sha256Hex(adminPassword)).slice(0, 16);
}

export async function createSessionToken(
  secret: string,
  keyTag: string,
  ttlSeconds: number = SESSION_TTL_SECONDS,
): Promise<string> {
  const expiresAt = Math.floor(Date.now() / 1000) + ttlSeconds;
  const payload = `${TOKEN_VERSION}.${keyTag}.${expiresAt}`;
  const signature = await hmacSha256Hex(secret, payload);
  return `${payload}.${signature}`;
}

export async function verifySessionToken(
  token: string | undefined,
  secret: string | undefined,
  keyTag: string = KEY_TAG_NO_PASSWORD,
  nowSeconds: number = Math.floor(Date.now() / 1000),
): Promise<boolean> {
  if (!token || !secret) return false;
  const parts = token.split(".");
  if (parts.length !== 4) return false;
  const [version, tokenKeyTag, expiresRaw, signature] = parts;
  if (version !== TOKEN_VERSION || !tokenKeyTag || !expiresRaw || !signature) return false;
  if (tokenKeyTag !== keyTag) return false;
  if (!/^\d+$/.test(expiresRaw)) return false;

  const expiresAt = Number(expiresRaw);
  if (!Number.isFinite(expiresAt) || expiresAt <= nowSeconds) return false;

  const expected = await hmacSha256Hex(secret, `${version}.${tokenKeyTag}.${expiresRaw}`);
  return timingSafeEqualHex(expected, signature);
}

/** Безопасный локальный redirect: только внутренние пути. */
export function safeNextPath(value: unknown): string {
  if (typeof value !== "string") return "/";
  if (!value.startsWith("/") || value.startsWith("//")) return "/";
  return value;
}
