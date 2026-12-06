"use client";

import {
  Bar,
  CartesianGrid,
  ComposedChart,
  Legend,
  Line,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { formatDate, formatMoney, formatNumber } from "@/lib/format";
import type { ProductHistoryPoint } from "@/lib/queries/types";

export function ProductHistoryChart({ data }: { data: ProductHistoryPoint[] }) {
  if (data.length === 0) {
    return (
      <div className="flex h-[280px] items-center justify-center rounded-lg border border-dashed text-sm text-muted-foreground">
        История цен ещё не накоплена
      </div>
    );
  }
  const rows = data.map((point) => ({ ...point, label: formatDate(point.date) }));
  return (
    <ResponsiveContainer width="100%" height={300}>
      <ComposedChart data={rows} margin={{ top: 8, right: 16, bottom: 0, left: 0 }}>
        <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" />
        <XAxis dataKey="label" tick={{ fontSize: 11 }} tickMargin={8} minTickGap={16} />
        <YAxis
          yAxisId="price"
          tick={{ fontSize: 11 }}
          tickFormatter={(value) => `${Math.round(Number(value))}`}
          width={54}
        />
        <YAxis
          yAxisId="reviews"
          orientation="right"
          tick={{ fontSize: 11 }}
          tickFormatter={(value) => formatNumber(Number(value))}
          width={48}
        />
        <Tooltip
          formatter={(value, name) =>
            name === "Отзывы" ? formatNumber(Number(value)) : formatMoney(Number(value))
          }
          labelStyle={{ fontSize: 12 }}
        />
        <Legend wrapperStyle={{ fontSize: 12 }} />
        <Line
          yAxisId="price"
          type="monotone"
          dataKey="price"
          name="Цена"
          stroke="hsl(var(--primary))"
          strokeWidth={2}
          dot={{ r: 2 }}
          connectNulls
        />
        <Line
          yAxisId="price"
          type="monotone"
          dataKey="oldPrice"
          name="Цена до скидки"
          stroke="#94a3b8"
          strokeDasharray="4 4"
          strokeWidth={1.5}
          dot={false}
          connectNulls
        />
        <Bar
          yAxisId="reviews"
          dataKey="reviewsCount"
          name="Отзывы"
          fill="#6366f1"
          fillOpacity={0.35}
          radius={[3, 3, 0, 0]}
          maxBarSize={20}
        />
      </ComposedChart>
    </ResponsiveContainer>
  );
}
