"use client";

import { useMemo, useState } from "react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { cn } from "@/lib/utils";
import { formatMoney, formatNumber, formatPercent } from "@/lib/format";
import type { ComparisonRow } from "@/lib/queries/types";

type Metric = "avgPrice" | "inStockPct" | "discountSkuPct" | "avgRating" | "reviewsDelta";

const METRICS: Array<{ key: Metric; label: string; color: string }> = [
  { key: "avgPrice", label: "Средняя цена", color: "#0f766e" },
  { key: "inStockPct", label: "Наличие", color: "#2563eb" },
  { key: "discountSkuPct", label: "Доля скидок", color: "#f59e0b" },
  { key: "avgRating", label: "Рейтинг", color: "#7c3aed" },
  { key: "reviewsDelta", label: "Прирост отзывов", color: "#6366f1" },
];

function formatValue(metric: Metric, value: number | null): string {
  if (value == null) return "—";
  if (metric === "avgPrice") return formatMoney(value);
  if (metric === "inStockPct" || metric === "discountSkuPct") return formatPercent(value);
  if (metric === "avgRating") return value.toFixed(2).replace(".", ",");
  return formatNumber(value);
}

export function ComparisonChart({ data }: { data: ComparisonRow[] }) {
  const [metric, setMetric] = useState<Metric>("avgPrice");
  const rows = useMemo(
    () => data.filter((row) => row[metric] != null).slice(0, 12),
    [data, metric],
  );
  const active = METRICS.find((item) => item.key === metric)!;

  if (data.length === 0) {
    return (
      <div className="flex h-[320px] items-center justify-center rounded-lg border border-dashed text-sm text-muted-foreground">
        Нет данных для сравнения
      </div>
    );
  }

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
      <ResponsiveContainer width="100%" height={Math.max(320, rows.length * 38)}>
        <BarChart
          data={rows}
          layout="vertical"
          margin={{ top: 4, right: 24, bottom: 4, left: 0 }}
        >
          <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" horizontal={false} />
          <XAxis
            type="number"
            tick={{ fontSize: 11 }}
            tickFormatter={(value) => {
              const number = Number(value);
              if (metric === "avgPrice") return `${Math.round(number / 1000)}k`;
              if (metric === "inStockPct" || metric === "discountSkuPct") return `${number}%`;
              return formatNumber(number);
            }}
          />
          <YAxis
            type="category"
            dataKey="label"
            width={150}
            tick={{ fontSize: 11 }}
            tickLine={false}
          />
          <Tooltip
            formatter={(value) => formatValue(metric, Number(value))}
            labelStyle={{ fontSize: 12 }}
          />
          <Bar dataKey={metric} name={active.label} radius={[0, 4, 4, 0]} maxBarSize={22}>
            {rows.map((row) => (
              <Cell key={row.scopeRef} fill={active.color} />
            ))}
          </Bar>
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}
