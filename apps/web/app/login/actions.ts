"use server";

import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import {
  SESSION_COOKIE,
  SESSION_TTL_SECONDS,
  createSessionToken,
  safeNextPath,
  sessionKeyTag,
  verifyAdminPassword,
} from "@/lib/session";

export async function loginAction(formData: FormData): Promise<void> {
  const password = String(formData.get("password") ?? "");
  const next = safeNextPath(formData.get("next"));
  const expected = process.env.ADMIN_PASSWORD;
  const secret = process.env.SESSION_SECRET;

  if (!expected || !secret) {
    redirect(`/login?error=config&next=${encodeURIComponent(next)}`);
  }

  if (!(await verifyAdminPassword(password, expected))) {
    redirect(`/login?error=invalid&next=${encodeURIComponent(next)}`);
  }

  const token = await createSessionToken(secret, await sessionKeyTag(expected));
  const host = (await headers()).get("host") ?? "";
  const isLocal = /^(localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i.test(host);

  (await cookies()).set(SESSION_COOKIE, token, {
    httpOnly: true,
    secure: !isLocal,
    sameSite: "lax",
    path: "/",
    maxAge: SESSION_TTL_SECONDS,
  });

  redirect(next);
}
