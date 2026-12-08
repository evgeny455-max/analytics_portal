import { NextResponse, type NextRequest } from "next/server";
import { SESSION_COOKIE, sessionKeyTag, verifySessionToken } from "@/lib/session";

/**
 * Временная защита дашборда мастер-паролем (этап обкатки).
 *
 * Публично доступны только:
 *   - /api/ingest  (приём данных, Bearer INGEST_TOKEN)
 *   - /api/health  (health-check)
 *   - /login       (страница входа; сюда же уходит POST server action)
 *   - статические ассеты Next.js
 *
 * Все остальные страницы требуют валидную подписанную HttpOnly cookie.
 * При релизе публичных SEO-страниц middleware можно сузить до /dashboard
 * или удалить, а robots.ts — открыть для индексации.
 */
const PUBLIC_EXACT = new Set([
  "/api/ingest",
  "/api/health",
  "/login",
  "/robots.txt",
  "/sitemap.xml",
  "/favicon.ico",
  "/_headers",
]);

const PUBLIC_PREFIXES = ["/_next/", "/static/", "/images/"];

function isPublic(pathname: string): boolean {
  if (PUBLIC_EXACT.has(pathname)) return true;
  // Явный allowlist вместо regex по «файловому суффиксу»: иначе путь
  // вроде /products/foo.jpg считался публичным и обходил middleware.
  return PUBLIC_PREFIXES.some((prefix) => pathname.startsWith(prefix));
}

export async function middleware(request: NextRequest): Promise<NextResponse> {
  const { pathname, search } = request.nextUrl;
  if (isPublic(pathname)) return NextResponse.next();

  const secret = process.env.SESSION_SECRET;
  const token = request.cookies.get(SESSION_COOKIE)?.value;
  // Токен привязан к текущему ADMIN_PASSWORD (аудит 1.5): смена пароля
  // мгновенно инвалидирует все выданные сессии.
  const keyTag = await sessionKeyTag(process.env.ADMIN_PASSWORD);
  if (await verifySessionToken(token, secret, keyTag)) {
    return NextResponse.next();
  }

  if (pathname.startsWith("/api/")) {
    return NextResponse.json(
      { error: "unauthorized", message: "Требуется вход в дашборд" },
      { status: 401, headers: { "Cache-Control": "no-store" } },
    );
  }

  const loginUrl = request.nextUrl.clone();
  loginUrl.pathname = "/login";
  loginUrl.search = "";
  loginUrl.searchParams.set("next", `${pathname}${search}`);
  return NextResponse.redirect(loginUrl);
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],
};
