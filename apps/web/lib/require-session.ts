import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { SESSION_COOKIE, sessionKeyTag, verifySessionToken } from "./session";

/**
 * Защита в глубину (аудит 1.5): приватные страницы проверяют сессию сами,
 * а не только в middleware. Любая будущая правка matcher'а, миграция на
 * proxy.ts или особенность роутинга OpenNext не откроет данные, если
 * middleware окажется отключённым.
 */
export async function requireSession(): Promise<void> {
  const secret = process.env.SESSION_SECRET;
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  const keyTag = await sessionKeyTag(process.env.ADMIN_PASSWORD);
  if (!(await verifySessionToken(token, secret, keyTag))) {
    redirect("/login");
  }
}
