import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { SESSION_COOKIE, safeNextPath, sessionKeyTag, verifySessionToken } from "@/lib/session";
import { loginAction } from "./actions";

export const dynamic = "force-dynamic";

interface LoginPageProps {
  searchParams: Promise<{ error?: string; next?: string }>;
}

const ERROR_MESSAGES: Record<string, string> = {
  invalid: "Неверный пароль. Попробуйте ещё раз.",
  config: "ADMIN_PASSWORD или SESSION_SECRET не заданы в окружении. Обратитесь к администратору.",
};

export default async function LoginPage({ searchParams }: LoginPageProps) {
  const params = await searchParams;
  const next = safeNextPath(params.next);
  const secret = process.env.SESSION_SECRET;
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  const keyTag = await sessionKeyTag(process.env.ADMIN_PASSWORD);
  if (await verifySessionToken(token, secret, keyTag)) redirect(next);

  const error = params.error ? (ERROR_MESSAGES[params.error] ?? "Не удалось войти.") : null;

  return (
    <main className="flex min-h-screen items-center justify-center bg-muted/30 px-4">
      <Card className="w-full max-w-md">
        <CardHeader className="space-y-2">
          <div className="flex items-center justify-between gap-3">
            <CardTitle className="text-xl">Analytics Portal</CardTitle>
            <Badge variant="secondary">закрытая обкатка</Badge>
          </div>
          <CardDescription>
            BI-дашборд Tasty Coffee временно закрыт мастер-паролем. Вход по паролю
            выдаёт подписанную HttpOnly-сессию на 12 часов.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <form action={loginAction} className="space-y-4">
            <input type="hidden" name="next" value={next} />
            <div className="space-y-1.5">
              <Label htmlFor="password">Мастер-пароль</Label>
              <Input
                id="password"
                name="password"
                type="password"
                autoComplete="current-password"
                autoFocus
                required
                placeholder="••••••••••••"
              />
            </div>
            {error ? (
              <p className="rounded-md border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive">
                {error}
              </p>
            ) : null}
            <Button type="submit" className="w-full">
              Войти в дашборд
            </Button>
          </form>
          <p className="mt-4 text-[11px] leading-relaxed text-muted-foreground">
            Публичные эндпоинты: <code>/api/ingest</code> и <code>/api/health</code>.
            Индексация поисковиками временно отключена в <code>app/robots.ts</code>.
          </p>
        </CardContent>
      </Card>
    </main>
  );
}
