import { logoutAction } from "./actions";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { ComparisonChart } from "@/components/charts/comparison-chart";
import { PriceDiscountChart } from "@/components/charts/price-discount-chart";
import { StockReviewsChart } from "@/components/charts/stock-reviews-chart";
import { ControlBar } from "@/components/dashboard/control-bar";
import { KpiCards } from "@/components/dashboard/kpi-cards";
import { LegalCard } from "@/components/dashboard/legal-card";
import { ProductsTable } from "@/components/dashboard/products-table";
import { formatPeriodKey } from "@/lib/format";
import { getDashboardData } from "@/lib/queries/dashboard";
import { getProductList, parseProductListParams } from "@/lib/queries/products";
import { DIMENSION_LABELS, PERIOD_LABELS } from "@/lib/queries/types";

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
  const raw = await searchParams;
  const flat = flattenSearchParams(raw);

  const dashboard = await getDashboardData({
    shop: flat.shop,
    dimension: flat.dimension,
    value: flat.value,
    period: flat.period,
    key: flat.key,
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
    PERIOD_LABELS[dashboard.periodType]
  } ${formatPeriodKey(dashboard.periodKey)}`;

  return (
    <main className="container space-y-4 py-6">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-2xl font-bold tracking-tight">Analytics Portal</h1>
            <Badge variant="secondary">BI · этап 4</Badge>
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
        dimension={dashboard.dimension}
        value={dashboard.value}
        periodType={dashboard.periodType}
        periodKey={dashboard.periodKey}
        periodKeys={dashboard.periodKeys}
        searchParams={flat}
      />

      <KpiCards kpi={dashboard.kpi} />

      <LegalCard legal={dashboard.legal} />

      <section className="grid gap-4 xl:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>Динамика цены и скидок</CardTitle>
            <CardDescription>
              Средняя цена (левая ось) и доля SKU со скидкой (правая ось) по периодам.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <PriceDiscountChart data={dashboard.series} />
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Наличие и прирост отзывов</CardTitle>
            <CardDescription>
              Доля SKU в наличии и прирост отзывов. Для дня прирост считается к предыдущему
              снимку.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <StockReviewsChart data={dashboard.series} />
          </CardContent>
        </Card>
      </section>

      <Card>
        <CardHeader>
          <CardTitle>
            Сравнение:{" "}
            {dashboard.comparisonDimension === "category"
              ? "категории"
              : DIMENSION_LABELS[dashboard.comparisonDimension].toLowerCase()}
          </CardTitle>
          <CardDescription>
            Значения за {formatPeriodKey(dashboard.periodKey)}. Переключайте метрику над
            диаграммой. Топ-12 значений по количеству SKU.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <ComparisonChart data={dashboard.comparison} />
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
              dashboardScope={`${dashboard.scopeLabel}, ${formatPeriodKey(dashboard.periodKey)}`}
            />
          ) : (
            <p className="text-sm text-muted-foreground">Не удалось загрузить товары.</p>
          )}
        </CardContent>
      </Card>

      <footer className="pb-6 text-[11px] leading-relaxed text-muted-foreground">
        GMV-коридор — модельная оценка по приросту отзывов (reviews_delta × 50…85 ₽), а не
        фактическая выручка. Юридические и финансовые данные — из открытых источников
        (ЕГРЮЛ / ГИР БО / ФНС) и носят справочный характер.
      </footer>
    </main>
  );
}
