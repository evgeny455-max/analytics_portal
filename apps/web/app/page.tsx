import { logoutAction } from "./actions";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { GmvChart } from "@/components/charts/gmv-chart";
import { MultiSeriesChart } from "@/components/charts/multi-series-chart";
import { PriceDiscountChart } from "@/components/charts/price-discount-chart";
import { ReviewsRatingChart } from "@/components/charts/reviews-rating-chart";
import { StockSkuChart } from "@/components/charts/stock-sku-chart";
import { ControlBar } from "@/components/dashboard/control-bar";
import { KpiCards } from "@/components/dashboard/kpi-cards";
import { LegalCard } from "@/components/dashboard/legal-card";
import { ProductsTable } from "@/components/dashboard/products-table";
import { formatPeriodKey } from "@/lib/format";
import { requireSession } from "@/lib/require-session";
import { getDashboardData } from "@/lib/queries/dashboard";
import { getProductList, parseProductListParams } from "@/lib/queries/products";
import { DIMENSION_LABELS } from "@/lib/queries/types";

export const dynamic = "force-dynamic";

interface HomePageProps {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

function flattenSearchParams(
  raw: Record<string, string | string[] | undefined>,
): Record<string, string | undefined> {
  const result: Record<string, string | undefined> = {};
  for (const [key, value] of Object.entries(raw)) {
    result[key] = Array.isArray(value) ? value[0] : value;
  }
  return result;
}

export default async function DashboardPage({ searchParams }: HomePageProps) {
  // Защита в глубину: сессию проверяет и middleware, и сама страница.
  await requireSession();

  const raw = await searchParams;
  const flat = flattenSearchParams(raw);

  const dashboard = await getDashboardData({
    shop: flat.shop,
    dimension: flat.dimension,
    value: flat.value,
    stock: flat.stock_scope,
    from: flat.from,
    to: flat.to,
    preset: flat.preset,
  });

  if (!dashboard) {
    return (
      <main className="container py-16">
        <Card>
          <CardHeader>
            <CardTitle>Данных пока нет</CardTitle>
            <CardDescription>
              Добавьте магазин и загрузите снимки через <code>POST /api/ingest</code>.
            </CardDescription>
          </CardHeader>
        </Card>
      </main>
    );
  }

  const listParams = parseProductListParams(flat);
  const productList = await getProductList({
    shopSlug: dashboard.shop.slug,
    ...listParams,
  });

  const scopeDescription = `${DIMENSION_LABELS[dashboard.dimension]} · ${dashboard.scopeLabel} · ${
    dashboard.stockLabel
  } · ${formatPeriodKey(dashboard.from)} — ${formatPeriodKey(dashboard.to)}`;

  return (
    <main className="container space-y-4 py-6">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-2xl font-bold tracking-tight">Analytics Portal</h1>
            <Badge variant="secondary">BI · этап 5</Badge>
            <Badge variant="outline">закрытая обкатка</Badge>
          </div>
          <p className="mt-1 max-w-3xl text-sm text-muted-foreground">
            {dashboard.shop.name}: цены, скидки, наличие, рейтинг, отзывы и профессиональные
            срезы по категориям, регионам, кофеину, обжарке и способу обработки.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <div className="text-right text-xs text-muted-foreground">
            <div>обновлено {new Date(dashboard.generatedAt).toLocaleString("ru-RU")}</div>
            <div>период: {scopeDescription}</div>
          </div>
          <form action={logoutAction}>
            <Button type="submit" variant="outline" size="sm">
              Выйти
            </Button>
          </form>
        </div>
      </header>

      <ControlBar
        shops={dashboard.shops}
        categories={dashboard.categories}
        slices={dashboard.slices}
        coffeeShopIds={dashboard.coffeeShopIds}
        dimension={dashboard.dimension}
        value={dashboard.value}
        stockFilter={dashboard.stockFilter}
        from={dashboard.from}
        to={dashboard.to}
        preset={dashboard.preset}
        searchParams={flat}
      />

      <KpiCards kpi={dashboard.kpi} />

      <LegalCard legal={dashboard.legal} />

      <section className="grid gap-4 xl:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>Цена и скидки</CardTitle>
            <CardDescription>
              Средняя цена (левая ось), доля SKU со скидкой и средняя глубина скидки
              (правая ось) по дням выбранного интервала.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <PriceDiscountChart data={dashboard.series} />
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Наличие и активные SKU</CardTitle>
            <CardDescription>
              Доля SKU в наличии (левая ось) и количество активных SKU (правая ось).
            </CardDescription>
          </CardHeader>
          <CardContent>
            <StockSkuChart data={dashboard.series} />
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Отзывы и рейтинг</CardTitle>
            <CardDescription>
              Прирост отзывов (левая ось) и средний рейтинг (правая ось). Для дня прирост
              считается к предыдущему снимку.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <ReviewsRatingChart data={dashboard.series} />
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Модельный GMV</CardTitle>
            <CardDescription>
              {dashboard.shop.has_stock_data
                ? "Для магазина с числовыми остатками — точный GMV по расходу остатков; иначе модельный коридор по отзывам."
                : "Коридор «От — До»: reviews_delta × 50…85 ед. × средняя цена среза."}
            </CardDescription>
          </CardHeader>
          <CardContent>
            <GmvChart
              data={dashboard.series}
              realSales={Boolean(dashboard.shop.has_stock_data)}
            />
          </CardContent>
        </Card>
      </section>

      <Card>
        <CardHeader>
          <CardTitle>
            Динамика по разрезу:{" "}
            {dashboard.dimension === "shop"
              ? "категории"
              : DIMENSION_LABELS[dashboard.dimension].toLowerCase()}
          </CardTitle>
          <CardDescription>
            Мультилинейный график по всем значениям выбранного разреза (топ-8).
            Метрика переключается над графиком. Интервал:{" "}
            {formatPeriodKey(dashboard.from)} — {formatPeriodKey(dashboard.to)}.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <MultiSeriesChart
            data={dashboard.multiSeries}
            realSales={Boolean(dashboard.shop.has_stock_data)}
          />
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Товары</CardTitle>
          <CardDescription>
            Таблица SKU с поиском, фильтрами, сортировкой и переходом в детальную карточку.
            Клик по заголовку сортирует на сервере.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {productList ? (
            <ProductsTable
              shopSlug={dashboard.shop.slug}
              params={{ shopSlug: dashboard.shop.slug, ...listParams }}
              data={productList}
              searchParams={flat}
              dashboardScope={`${dashboard.scopeLabel}, ${formatPeriodKey(dashboard.from)} — ${formatPeriodKey(dashboard.to)}`}
            />
          ) : (
            <p className="text-sm text-muted-foreground">Не удалось загрузить товары.</p>
          )}
        </CardContent>
      </Card>

      <footer className="pb-6 text-[11px] leading-relaxed text-muted-foreground">
        GMV-коридор — модельная оценка: reviews_delta × 50…85 ед. × средняя цена среза,
        а не фактическая выручка. Юридические и финансовые данные — из открытых источников
        (ЕГРЮЛ / ГИР БО / ФНС) и носят справочный характер.
      </footer>
    </main>
  );
}
