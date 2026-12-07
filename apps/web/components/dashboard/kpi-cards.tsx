import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  formatCompactMoney,
  formatMoney,
  formatNumber,
  formatPercent,
  formatPeriodKey,
  formatSignedNumber,
} from "@/lib/format";
import type { KpiSummary } from "@/lib/queries/types";

function Delta({ value, suffix = "" }: { value: number | null; suffix?: string }) {
  if (value == null) return <span className="text-muted-foreground">нет сравнения</span>;
  const positive = value > 0;
  const negative = value < 0;
  return (
    <span
      className={
        positive
          ? "text-emerald-600"
          : negative
            ? "text-rose-600"
            : "text-muted-foreground"
      }
    >
      {formatSignedNumber(value)}
      {suffix}
    </span>
  );
}

export function KpiCards({ kpi }: { kpi: KpiSummary }) {
  return (
    <section className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
            Всего SKU
          </CardTitle>
        </CardHeader>
        <CardContent>
          <div className="text-2xl font-semibold">{formatNumber(kpi.productCount)}</div>
          <p className="mt-1 text-xs text-muted-foreground">В выбранном срезе и периоде</p>
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
            В наличии
          </CardTitle>
        </CardHeader>
        <CardContent>
          <div className="text-2xl font-semibold">{formatPercent(kpi.inStockPct)}</div>
          <p className="mt-1 text-xs text-muted-foreground">Доля SKU в наличии</p>
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
            Средняя цена
          </CardTitle>
        </CardHeader>
        <CardContent>
          <div className="text-2xl font-semibold">{formatMoney(kpi.avgPrice)}</div>
          {/* Аудит 3.2: «за 1 кг» имеет смысл только для весовых
              ассортиментов (кофе/чай); у книг и косметики weight_g нет —
              не показываем пустую метрику. */}
          {kpi.avgPricePerKg == null ? null : (
            <p className="mt-1 text-xs text-muted-foreground">
              за 1 кг:{" "}
              <span className="font-medium text-foreground">{formatMoney(kpi.avgPricePerKg)}</span>
            </p>
          )}
          <p className="mt-0.5 text-xs">
            <Delta value={kpi.priceChangePct} suffix="%" /> к прошлому периоду
          </p>
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
            Скидки
          </CardTitle>
        </CardHeader>
        <CardContent>
          <div className="text-2xl font-semibold">{formatPercent(kpi.discountSkuPct)}</div>
          <p className="mt-1 text-xs text-muted-foreground">
            глубина: <span className="font-medium text-foreground">{formatPercent(kpi.discountDepthPct)}</span>
          </p>
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
            Средний рейтинг
          </CardTitle>
        </CardHeader>
        <CardContent>
          <div className="text-2xl font-semibold">
            {kpi.avgRating == null ? "—" : kpi.avgRating.toFixed(2).replace(".", ",")}
          </div>
          <p className="mt-1 text-xs">
            <Delta value={kpi.ratingDelta} /> к прошлому периоду
          </p>
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
            Прирост отзывов
          </CardTitle>
        </CardHeader>
        <CardContent>
          <div className="text-2xl font-semibold">
            {formatSignedNumber(kpi.reviewsDelta)}
          </div>
          <p className="mt-1 text-xs text-muted-foreground">
            всего отзывов: {formatNumber(kpi.reviewsTotal)}
          </p>
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="flex-row items-start justify-between space-y-0 pb-2">
          <CardTitle className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
            {kpi.salesEstimate != null && kpi.salesEstimate > 0
              ? "GMV по остаткам"
              : "GMV — модельный коридор"}
          </CardTitle>
          <Badge variant={kpi.salesEstimate != null && kpi.salesEstimate > 0 ? "success" : "warning"}>
            {kpi.salesEstimate != null && kpi.salesEstimate > 0 ? "остатки" : "модель"}
          </Badge>
        </CardHeader>
        <CardContent>
          {kpi.salesEstimate != null && kpi.salesEstimate > 0 ? (
            <>
              <div className="text-lg font-semibold leading-tight">
                {formatCompactMoney(kpi.salesGmv)}
              </div>
              <p className="mt-1 text-[11px] leading-relaxed text-muted-foreground">
                расход по остаткам: {formatNumber(kpi.salesEstimate)} ед. Реальные продажи, не модель.
              </p>
            </>
          ) : (
            <>
              <div className="text-lg font-semibold leading-tight">
                {kpi.gmvLow == null || kpi.gmvHigh == null
                  ? "—"
                  : `${formatCompactMoney(kpi.gmvLow)} — ${formatCompactMoney(kpi.gmvHigh)}`}
              </div>
              <p className="mt-1 text-[11px] leading-relaxed text-muted-foreground">
                reviews_delta × 50…85 ед. × ср. цену. Не фактическая выручка.
              </p>
            </>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
            Период
          </CardTitle>
        </CardHeader>
        <CardContent>
          <div className="text-lg font-semibold leading-tight">{formatPeriodKey(kpi.periodKey)}</div>
          <p className="mt-1 text-xs text-muted-foreground">
            сравнение:{" "}
            {kpi.previousPeriodKey ? formatPeriodKey(kpi.previousPeriodKey) : "нет предыдущего"}
          </p>
        </CardContent>
      </Card>
    </section>
  );
}
