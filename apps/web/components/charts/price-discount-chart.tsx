"use client";

import {
  CartesianGrid,
  ComposedChart,
  Legend,
  Line,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { formatMoney, formatNumber, formatPercent, formatPeriodKey } from "@/lib/format";
import type { SeriesPoint } from "@/lib/queries/types";

export function PriceDiscountChart({ data }: { data: SeriesPoint[] }) {
  if (data.length === 0) {
    return <EmptyChart />;
  }
  const rows = data.map((point) => ({ ...point, label: formatPeriodKey(point.periodKey) }));
  const showDots = data.length <= 12;
  return (
    <ResponsiveContainer width="100%" height={300}>
      <ComposedChart data={rows} margin={{ top: 8, right: 16, bottom: 0, left: 0 }}>
        <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" />
        <XAxis dataKey="label" tick={{ fontSize: 11 }} tickMargin={8} minTickGap={16} />
        <YAxis
          yAxisId="price"
          tick={{ fontSize: 11 }}
          tickFormatter={(value) => formatNumber(Number(value))}
          width={58}
        />
        <YAxis
          yAxisId="discount"
          orientation="right"
          tick={{ fontSize: 11 }}
          tickFormatter={(value) => `${Number(value).toFixed(0)}%`}
          width={44}
        />
        <Tooltip
          formatter={(value, name) =>
            name === "Средняя цена" || name === "Цена за 1 кг"
              ? formatMoney(Number(value))
              : formatPercent(Number(value))
          }
          labelStyle={{ fontSize: 12 }}
        />
        <Legend wrapperStyle={{ fontSize: 12 }} />
        <Line
          yAxisId="price"
          type="monotone"
          dataKey="avgPrice"
          name="Средняя цена"
          stroke="hsl(var(--primary))"
          strokeWidth={2}
          dot={showDots ? { r: 2 } : false}
          connectNulls
        />
        <Line
          yAxisId="price"
          type="monotone"
          dataKey="avgPricePerKg"
          name="Цена за 1 кг"
          stroke="#2563eb"
          strokeWidth={1.5}
          strokeDasharray="2 4"
          dot={showDots ? { r: 2 } : false}
          connectNulls
        />
        <Line
          yAxisId="discount"
          type="monotone"
          dataKey="discountSkuPct"
          name="Доля SKU со скидкой"
          stroke="#f59e0b"
          strokeWidth={2}
          strokeDasharray="5 4"
          dot={showDots ? { r: 2 } : false}
          connectNulls
        />
        <Line
          yAxisId="discount"
          type="monotone"
          dataKey="discountDepthPct"
          name="Глубина скидки"
          stroke="#dc2626"
          strokeWidth={1.5}
          strokeDasharray="2 3"
          dot={showDots ? { r: 2 } : false}
          connectNulls
        />
      </ComposedChart>
    </ResponsiveContainer>
  );
}

export function EmptyChart() {
  return (
    <div className="flex h-[300px] items-center justify-center rounded-lg border border-dashed text-sm text-muted-foreground">
      Нет данных за выбранный период
    </div>
  );
}
