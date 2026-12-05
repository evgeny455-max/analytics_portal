import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";

export default function HomePage() {
  return (
    <main className="container py-10">
      <div className="mb-8 flex flex-col gap-3">
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="text-3xl font-bold tracking-tight">Analytics Portal</h1>
          <Badge variant="secondary">MVP · этап 2</Badge>
        </div>
        <p className="max-w-2xl text-muted-foreground">
          Ежедневная аналитика витрины{" "}
          <span className="font-medium text-foreground">Tasty Coffee</span>: цены и скидки,
          наличие, рейтинг и отзывы. Данные принимает{" "}
          <code className="rounded bg-muted px-1.5 py-0.5 text-xs">POST /api/ingest</code>.
        </p>
      </div>

      <section className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Card>
          <CardHeader className="pb-2">
            <CardDescription>Приём данных</CardDescription>
            <CardTitle className="text-2xl">/api/ingest</CardTitle>
          </CardHeader>
          <CardContent className="text-xs text-muted-foreground">
            Bearer-токен, zod-валидация, чанки до 500 SKU
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-2">
            <CardDescription>Хранилище</CardDescription>
            <CardTitle className="text-2xl">Cloudflare D1</CardTitle>
          </CardHeader>
          <CardContent className="text-xs text-muted-foreground">
            SCD-2 справочник, ежедневные снимки, теги
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-2">
            <CardDescription>Проверка состояния</CardDescription>
            <CardTitle className="text-2xl">/api/health</CardTitle>
          </CardHeader>
          <CardContent className="text-xs text-muted-foreground">
            Живые счетчики D1 и последний ingest
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-2">
            <CardDescription>Пилотный магазин</CardDescription>
            <CardTitle className="text-2xl">Tasty Coffee</CardTitle>
          </CardHeader>
          <CardContent className="text-xs text-muted-foreground">
            ~2995 карточек из sitemap (coffee, tea, accessories, chocolate, giftbox)
          </CardContent>
        </Card>
      </section>

      <section className="mt-6 grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>Как отправить данные</CardTitle>
            <CardDescription>CLI поддерживает файл и прямой парсинг.</CardDescription>
          </CardHeader>
          <CardContent>
            <pre className="overflow-x-auto rounded-lg bg-muted p-4 text-xs leading-relaxed">
{`# из сохраненного JSON
pnpm ingest --file out/classic-coffee.json \\
  --endpoint http://localhost:8788/api/ingest \\
  --token dev-ingest-token

# сразу с парсингом (50 карточек)
pnpm ingest --limit 50 --token dev-ingest-token`}
            </pre>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Формат запроса</CardTitle>
            <CardDescription>Идемпотентно по (SKU, дата).</CardDescription>
          </CardHeader>
          <CardContent>
            <pre className="overflow-x-auto rounded-lg bg-muted p-4 text-xs leading-relaxed">
{`POST /api/ingest
Authorization: Bearer <INGEST_TOKEN>
Content-Type: application/json

{
  "shop": "tastycoffee",
  "collected_at": "2026-12-05T09:00:00Z",
  "source": "cli",
  "full": false,
  "is_final": true,
  "products": [ /* <= 500 SKU */ ]
}`}
            </pre>
          </CardContent>
        </Card>
      </section>

      <p className="mt-6 text-xs text-muted-foreground">
        Раздел с интерактивной аналитикой появится на этапе 5 (анонимный Access Token).
      </p>
    </main>
  );
}
