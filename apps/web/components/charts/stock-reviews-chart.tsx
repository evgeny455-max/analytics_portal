"use client";

import {
  Area,
  Bar,
  CartesianGrid,
  ComposedChart,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { formatNumber, formatPercent, formatPeriodKey } from "@/lib/format";
import type { SeriesPoint } from "@/lib/queries/types";
import { EmptyChart } from "./price-discount-chart";

export function StockReviewsChart({ data }: { data: SeriesPoint[] }) {
  if (data.length === 0) return <EmptyChart />;
  const rows = data.map((point) => ({ ...point, label: formatPeriodKey(point.periodKey) }));
  return (
    <ResponsiveContainer width="100%" height={300}>
      <ComposedChart data={rows} margin={{ top: 8, right: 16, bottom: 0, left: 0 }}>
        <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" />
        <XAxis dataKey="label" tick={{ fontSize: 11 }} tickMargin={8} minTickGap={16} />
        <YAxis
          yAxisId="stock"
          tick={{ fontSize: 11 }}
          tickFormatter={(value) => `${Number(value).toFixed(0)}%`}
          width={44}
        />
        <YAxis
          yAxisId="reviews"
          orientation="right"
          tick={{ fontSize: 11 }}
          tickFormatter={(value) => formatNumber(Number(value))}
          width={52}
        />
        <Tooltip
          formatter={(value, name) =>
            name === "В наличии" ? formatPercent(Number(value)) : formatNumber(Number(value))
          }
          labelStyle={{ fontSize: 12 }}
        />
        <Legend wrapperStyle={{ fontSize: 12 }} />
        <Area
          yAxisId="stock"
          type="monotone"
          dataKey="inStockPct"
          name="В наличии"
          stroke="#0f766e"
          fill="#0f766e"
          fillOpacity={0.14}
          strokeWidth={2}
          connectNulls
        />
        <Bar
          yAxisId="reviews"
          dataKey="reviewsDelta"
          name="Прирост отзывов"
          fill="#6366f1"
          radius={[3, 3, 0, 0]}
          maxBarSize={22}
        />
      </ComposedChart>
    </ResponsiveContainer>
  );
}
