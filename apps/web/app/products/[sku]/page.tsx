import Link from "next/link";
import { notFound } from "next/navigation";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { ProductHistoryChart } from "@/components/charts/product-history-chart";
import { formatDate, formatMoney, formatNumber, formatPercent } from "@/lib/format";
import { requireSession } from "@/lib/require-session";
import { getProductDetail } from "@/lib/queries/products";
import { listShops } from "@/lib/queries/shared";

export const dynamic = "force-dynamic";

interface ProductPageProps {
  params: Promise<{ sku: string }>;
  searchParams: Promise<{ shop?: string | string[] }>;
}

export default async function ProductPage({ params, searchParams }: ProductPageProps) {
  // Защита в глубину: сессию проверяет и middleware, и сама страница.
  await requireSession();

  const { sku } = await params;
  const search = await searchParams;
  const shop = Array.isArray(search.shop) ? search.shop[0] : search.shop;
  // Без параметра — первый активный магазин (раньше был захардкожен
  // tastycoffee, что ломало прямые ссылки после добавления магазинов).
  const shopSlug = shop || (await listShops())[0]?.slug;
  if (!shopSlug) notFound();

  const detail = await getProductDetail(shopSlug, sku);
  if (!detail) notFound();

  const { product, attributes, history } = detail;
  const backHref = shop ? `/?shop=${encodeURIComponent(shop)}` : "/";

  return (
    <main className="container space-y-4 py-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <Link href={backHref} className="text-sm text-muted-foreground hover:text-foreground">
            ← Вернуться в дашборд
          </Link>
          <div className="mt-1 flex flex-wrap items-center gap-2">
            <h1 className="text-2xl font-bold tracking-tight">{product.name}</h1>
            <Badge variant={product.inStock ? "success" : "destructive"}>
              {product.inStock ? "в наличии" : "нет в наличии"}
            </Badge>
            {product.qGrade != null ? <Badge variant="outline">Q {product.qGrade}</Badge> : null}
          </div>
          <p className="mt-1 text-sm text-muted-foreground">
            {product.brand ?? "без бренда"} · {product.categoryName} · SKU{" "}
            <code className="rounded bg-muted px-1 py-0.5 text-xs">{product.sku}</code>
          </p>
        </div>
        <a
          href={product.url}
          target="_blank"
          rel="noreferrer noopener"
          className="inline-flex h-8 items-center justify-center rounded-md border border-input bg-background px-3 text-xs font-medium shadow-sm transition-colors hover:bg-accent hover:text-accent-foreground"
        >
          Открыть на сайте магазина
        </a>
      </div>

      <section className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Card>
          <CardHeader className="pb-2">
            <CardDescription>Текущая цена</CardDescription>
            <CardTitle className="text-2xl">{formatMoney(product.price)}</CardTitle>
          </CardHeader>
          <CardContent className="text-xs text-muted-foreground">
            {product.oldPrice != null && product.price != null && product.oldPrice > product.price ? (
              <>
                до скидки {formatMoney(product.oldPrice)} · скидка{" "}
                <span className="text-amber-700">{formatPercent(product.discountPct)}</span>
              </>
            ) : (
              "без скидки"
            )}
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-2">
            <CardDescription>Рейтинг</CardDescription>
            <CardTitle className="text-2xl">
              {product.rating == null ? "—" : product.rating.toFixed(2).replace(".", ",")}
            </CardTitle>
          </CardHeader>
          <CardContent className="text-xs text-muted-foreground">
            {formatNumber(product.reviewsCount)} отзывов
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-2">
            <CardDescription>Фасовка</CardDescription>
            <CardTitle className="text-2xl">
              {product.weightG ? `${product.weightG} г` : "—"}
            </CardTitle>
          </CardHeader>
          <CardContent className="text-xs text-muted-foreground">
            внешний ID: {product.externalId}
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-2">
            <CardDescription>Последний снимок</CardDescription>
            <CardTitle className="text-2xl">{formatDate(product.snapshotDate)}</CardTitle>
          </CardHeader>
          <CardContent className="text-xs text-muted-foreground">
            {product.stockLevel ?? "статус остатков не указан"}
          </CardContent>
        </Card>
      </section>

      {product.tags.length > 0 ? (
        <div className="flex flex-wrap gap-1.5">
          {product.tags.map((tag) => (
            <Badge key={tag.tag} variant="secondary">
              {tag.label}
            </Badge>
          ))}
        </div>
      ) : null}

      <section className="grid gap-4 xl:grid-cols-[1.35fr_1fr]">
        <Card>
          <CardHeader>
            <CardTitle>История цены и отзывов</CardTitle>
            <CardDescription>
              Все накопленные снимки. Цена — левая ось, отзывы — правая.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <ProductHistoryChart data={history} />
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Характеристики</CardTitle>
            <CardDescription>Все поля из блока «Подробнее» карточки товара.</CardDescription>
          </CardHeader>
          <CardContent>
            {attributes.length === 0 ? (
              <p className="text-sm text-muted-foreground">Характеристики не заполнены.</p>
            ) : (
              <dl className="divide-y text-sm">
                {attributes.map(([key, value]) => (
                  <div key={key} className="grid grid-cols-[minmax(120px,0.9fr)_1.4fr] gap-3 py-2">
                    <dt className="text-muted-foreground">{key}</dt>
                    <dd className="font-medium">{value}</dd>
                  </div>
                ))}
              </dl>
            )}
          </CardContent>
        </Card>
      </section>

      {product.descriptionShort ? (
        <Card>
          <CardHeader>
            <CardTitle>Краткое описание</CardTitle>
          </CardHeader>
          <CardContent className="text-sm leading-relaxed text-muted-foreground">
            {product.descriptionShort}
          </CardContent>
        </Card>
      ) : null}
    </main>
  );
}
