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
import { formatNumber, formatPeriodKey } from "@/lib/format";
import type { SeriesPoint } from "@/lib/queries/types";
import { EmptyChart } from "./price-discount-chart";

export function ReviewsRatingChart({ data }: { data: SeriesPoint[] }) {
  if (data.length === 0) return <EmptyChart />;
  const rows = data.map((point) => ({ ...point, label: formatPeriodKey(point.periodKey) }));
  const showDots = data.length <= 12;
  return (
    <ResponsiveContainer width="100%" height={300}>
      <ComposedChart data={rows} margin={{ top: 8, right: 16, bottom: 0, left: 0 }}>
        <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" />
        <XAxis dataKey="label" tick={{ fontSize: 11 }} tickMargin={8} minTickGap={16} />
        <YAxis
          yAxisId="reviews"
          tick={{ fontSize: 11 }}
          tickFormatter={(value) => formatNumber(Number(value))}
          width={54}
        />
        <YAxis
          yAxisId="rating"
          orientation="right"
          domain={[0, 5]}
          tick={{ fontSize: 11 }}
          tickFormatter={(value) => Number(value).toFixed(1)}
          width={36}
        />
        <Tooltip
          formatter={(value, name) =>
            name === "Средний рейтинг"
              ? Number(value).toFixed(2).replace(".", ",")
              : formatNumber(Number(value))
          }
          labelStyle={{ fontSize: 12 }}
        />
        <Legend wrapperStyle={{ fontSize: 12 }} />
        <Bar
          yAxisId="reviews"
          dataKey="reviewsDelta"
          name="Прирост отзывов"
          fill="#6366f1"
          radius={[3, 3, 0, 0]}
          maxBarSize={22}
        />
        <Line
          yAxisId="rating"
          type="monotone"
          dataKey="avgRating"
          name="Средний рейтинг"
          stroke="#7c3aed"
          strokeWidth={2}
          dot={showDots ? { r: 2 } : false}
          connectNulls
        />
      </ComposedChart>
    </ResponsiveContainer>
  );
}
