"use client";

import { useMemo, useState } from "react";
import {
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { cn } from "@/lib/utils";
import {
  formatCompactMoney,
  formatMoney,
  formatNumber,
  formatPercent,
  formatPeriodKey,
} from "@/lib/format";
import type { MultiSeriesData, MultiSeriesPoint } from "@/lib/queries/types";
import { EmptyChart } from "./price-discount-chart";

type Metric =
  | "avgPrice"
  | "avgPricePerKg"
  | "inStockPct"
  | "discountSkuPct"
  | "avgRating"
  | "reviewsDelta"
  | "gmv";

const METRICS: Array<{ key: Metric; label: string }> = [
  { key: "avgPrice", label: "Средняя цена" },
  { key: "avgPricePerKg", label: "Цена за 1 кг" },
  { key: "inStockPct", label: "Доля наличия" },
  { key: "discountSkuPct", label: "Доля скидок" },
  { key: "avgRating", label: "Рейтинг" },
  { key: "reviewsDelta", label: "Прирост отзывов" },
  { key: "gmv", label: "GMV" },
];

const COLORS = [
  "#0f766e",
  "#2563eb",
  "#f59e0b",
  "#7c3aed",
  "#db2777",
  "#0891b2",
  "#65a30d",
  "#ea580c",
];

function metricValue(
  metric: Metric,
  point: MultiSeriesPoint | undefined,
  realSales: boolean,
): number | null {
  if (!point) return null;
  if (metric === "gmv") {
    if (realSales && point.salesGmv != null && point.salesGmv > 0) {
      return point.salesGmv;
    }
    if (point.reviewsDelta == null || point.reviewsDelta <= 0 || point.avgPrice == null) return null;
    return point.reviewsDelta * 67.5 * point.avgPrice;
  }
  return point[metric];
}

function formatMetricValue(metric: Metric, value: number | null): string {
  if (value == null) return "—";
  if (metric === "avgPrice" || metric === "avgPricePerKg" || metric === "gmv") {
    return formatMoney(value);
  }
  if (metric === "inStockPct" || metric === "discountSkuPct") return formatPercent(value);
  if (metric === "avgRating") return value.toFixed(2).replace(".", ",");
  return formatNumber(value);
}

function axisTick(metric: Metric, value: number): string {
  if (metric === "avgPrice" || metric === "avgPricePerKg" || metric === "gmv") {
    return formatCompactMoney(value);
  }
  if (metric === "inStockPct" || metric === "discountSkuPct") return `${value}%`;
  if (metric === "avgRating") return value.toFixed(1);
  return formatNumber(value);
}

export function MultiSeriesChart({
  data,
  realSales = false,
}: {
  data: MultiSeriesData;
  realSales?: boolean;
}) {
  const [metric, setMetric] = useState<Metric>("avgPrice");

  const rows = useMemo(
    () =>
      data.periods.map((periodKey, index) => {
        const row: Record<string, string | number | null> = {
          label: formatPeriodKey(periodKey),
        };
        data.lines.forEach((line, lineIndex) => {
          row[`s${lineIndex}`] = metricValue(metric, line.points[index], realSales);
        });
        return row;
      }),
    [data, metric, realSales],
  );

  if (data.lines.length === 0) {
    return (
      <div className="flex h-[360px] items-center justify-center rounded-lg border border-dashed text-sm text-muted-foreground">
        Нет данных для мультилинейного графика
      </div>
    );
  }
  if (data.periods.length === 0) return <EmptyChart />;

  return (
    <div>
      <div className="mb-4 flex flex-wrap gap-1.5">
        {METRICS.map((item) => (
          <button
            key={item.key}
            type="button"
            onClick={() => setMetric(item.key)}
            className={cn(
              "rounded-md border px-2.5 py-1 text-xs transition-colors",
              metric === item.key
                ? "border-foreground/20 bg-foreground text-background"
                : "bg-background text-muted-foreground hover:bg-muted",
            )}
          >
            {item.label}
          </button>
        ))}
      </div>
      <ResponsiveContainer width="100%" height={360}>
        <LineChart data={rows} margin={{ top: 8, right: 20, bottom: 0, left: 0 }}>
          <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" />
          <XAxis dataKey="label" tick={{ fontSize: 11 }} tickMargin={8} minTickGap={16} />
          <YAxis
            tick={{ fontSize: 11 }}
            tickFormatter={(value) => axisTick(metric, Number(value))}
            width={metric === "avgPrice" || metric === "avgPricePerKg" || metric === "gmv" ? 76 : 52}
          />
          <Tooltip
            formatter={(value, name) => [formatMetricValue(metric, Number(value)), name]}
            labelStyle={{ fontSize: 12 }}
            itemStyle={{ fontSize: 11 }}
          />
          <Legend wrapperStyle={{ fontSize: 11 }} />
          {data.lines.map((line, index) => (
            <Line
              key={line.key}
              type="monotone"
              dataKey={`s${index}`}
              name={line.label}
              stroke={COLORS[index % COLORS.length]}
              strokeWidth={2}
              dot={false}
              connectNulls
            />
          ))}
        </LineChart>
      </ResponsiveContainer>
      {metric === "gmv" ? (
        <p className="mt-2 text-[11px] text-muted-foreground">
          {realSales
            ? "GMV по остаткам: sales_gmv_estimate из падения числовых остатков; при отсутствии остатков — модель по отзывам."
            : "GMV на графике — середина коридора: reviews_delta × 67,5 ед. × средняя цена."}
        </p>
      ) : null}
    </div>
  );
}
