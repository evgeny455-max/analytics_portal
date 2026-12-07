"use client";

import {
  Area,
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
import { formatCompactMoney, formatMoney, formatPeriodKey } from "@/lib/format";
import type { SeriesPoint } from "@/lib/queries/types";
import { EmptyChart } from "./price-discount-chart";

export function GmvChart({ data, realSales = false }: { data: SeriesPoint[]; realSales?: boolean }) {
  if (data.length === 0) return <EmptyChart />;
  const hasRealSales = realSales && data.some((point) => (point.salesGmv ?? 0) > 0);
  const rows = data.map((point) => {
    const reviews = point.reviewsDelta != null && point.reviewsDelta > 0 ? point.reviewsDelta : null;
    const price = point.avgPrice;
    const low = reviews != null && price != null ? reviews * 50 * price : null;
    const high = reviews != null && price != null ? reviews * 85 * price : null;
    return {
      label: formatPeriodKey(point.periodKey),
      gmvLow: low,
      gmvHigh: high,
      salesGmv: point.salesGmv,
    };
  });

  if (hasRealSales) {
    return (
      <div>
        <ResponsiveContainer width="100%" height={300}>
          <ComposedChart data={rows} margin={{ top: 8, right: 16, bottom: 0, left: 0 }}>
            <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" />
            <XAxis dataKey="label" tick={{ fontSize: 11 }} tickMargin={8} minTickGap={16} />
            <YAxis
              tick={{ fontSize: 11 }}
              tickFormatter={(value) => formatCompactMoney(Number(value))}
              width={72}
            />
            <Tooltip
              formatter={(value) => formatMoney(Number(value))}
              labelStyle={{ fontSize: 12 }}
            />
            <Legend wrapperStyle={{ fontSize: 12 }} />
            <Bar
              dataKey="salesGmv"
              name="GMV по остаткам"
              fill="#0f766e"
              radius={[3, 3, 0, 0]}
              maxBarSize={26}
            />
          </ComposedChart>
        </ResponsiveContainer>
        <p className="mt-2 text-[11px] text-muted-foreground">
          Точные продажи по падению числовых остатков: sales_gmv_estimate в рублях по цене дня.
        </p>
      </div>
    );
  }

  if (realSales) {
    // Аудит 3.2: магазин с числовыми остатками (has_stock_data = 1) не
    // показываем с модельным коридором по отзывам — только честное «нет
    // движения за период». Раньше сюда проваливался misleading-коридор
    // (у МИФа отзывов в данных нет — reviews_delta всегда null).
    return (
      <div className="flex h-[300px] flex-col items-center justify-center gap-1 text-sm text-muted-foreground">
        <span>Нет движения числовых остатков за выбранный период.</span>
        <span className="text-[11px]">
          Модельный коридор по отзывам для этого магазина не используется.
        </span>
      </div>
    );
  }

  return (
    <ResponsiveContainer width="100%" height={300}>
      <ComposedChart data={rows} margin={{ top: 8, right: 16, bottom: 0, left: 0 }}>
        <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" />
        <XAxis dataKey="label" tick={{ fontSize: 11 }} tickMargin={8} minTickGap={16} />
        <YAxis
          tick={{ fontSize: 11 }}
          tickFormatter={(value) => formatCompactMoney(Number(value))}
          width={72}
        />
        <Tooltip
          formatter={(value) => formatMoney(Number(value))}
          labelStyle={{ fontSize: 12 }}
        />
        <Legend wrapperStyle={{ fontSize: 12 }} />
        <Area
          type="monotone"
          dataKey="gmvHigh"
          name="GMV до"
          stroke="#0f766e"
          fill="#0f766e"
          fillOpacity={0.16}
          strokeWidth={2}
          connectNulls
        />
        <Area
          type="monotone"
          dataKey="gmvLow"
          name="GMV от"
          stroke="#0f766e"
          strokeDasharray="5 4"
          fill="hsl(var(--card))"
          fillOpacity={1}
          strokeWidth={2}
          connectNulls
        />
        <Line
          type="monotone"
          dataKey="gmvHigh"
          name="GMV до"
          stroke="#0f766e"
          strokeWidth={2}
          dot={{ r: 2 }}
          connectNulls
          legendType="none"
        />
        <Line
          type="monotone"
          dataKey="gmvLow"
          name="GMV от"
          stroke="#0f766e"
          strokeDasharray="5 4"
          strokeWidth={2}
          dot={{ r: 2 }}
          connectNulls
          legendType="none"
        />
      </ComposedChart>
    </ResponsiveContainer>
  );
}
