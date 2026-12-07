"use client";

import { useTransition } from "react";
import { usePathname, useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { cn } from "@/lib/utils";
import { formatPeriodKey } from "@/lib/format";
import type { PeriodType } from "@analytics/shared";
import {
  DIMENSIONS,
  DIMENSION_LABELS,
  PERIOD_LABELS,
  STOCK_SCOPE_FILTERS,
  STOCK_SCOPE_LABELS,
  type CategoryOption,
  type Dimension,
  type ProductSlices,
  type ShopRow,
  type StockScopeFilter,
} from "@/lib/queries/types";

interface ControlBarProps {
  shops: ShopRow[];
  categories: CategoryOption[];
  slices: ProductSlices;
  /** Магазины с кофейным ассортиментом — для скрытия пустых кофейных разрезов. */
  coffeeShopIds: number[];
  dimension: Dimension;
  value: string;
  stockFilter: StockScopeFilter;
  periodType: PeriodType;
  periodKey: string;
  periodKeys: string[];
  searchParams: Record<string, string | undefined>;
}

function countForDimension(
  dimension: Dimension,
  categories: CategoryOption[],
  slices: ProductSlices,
): number {
  if (dimension === "shop") return categories.reduce((sum, item) => sum + item.count, 0);
  if (dimension === "category") return categories.length;
  if (dimension === "region") return slices.regions.length;
  if (dimension === "roast") return slices.roasts.length;
  if (dimension === "processing") return slices.processings.length;
  return slices.caffeine.length;
}

export function ControlBar({
  shops,
  categories,
  slices,
  coffeeShopIds,
  dimension,
  value,
  stockFilter,
  periodType,
  periodKey,
  periodKeys,
  searchParams,
}: ControlBarProps) {
  const router = useRouter();
  const pathname = usePathname();
  const [pending, startTransition] = useTransition();

  const navigate = (updates: Record<string, string | undefined>) => {
    const params = new URLSearchParams();
    for (const [key, current] of Object.entries(searchParams)) {
      if (current != null && current !== "") params.set(key, current);
    }
    for (const [key, next] of Object.entries(updates)) {
      if (next == null || next === "") params.delete(key);
      else params.set(key, next);
    }
    const query = params.toString();
    startTransition(() => {
      router.push(query ? `${pathname}?${query}` : pathname, { scroll: false });
    });
  };

  const valueOptions =
    dimension === "category"
      ? categories
      : dimension === "region"
        ? slices.regions
        : dimension === "caffeine"
          ? slices.caffeine
          : dimension === "roast"
            ? slices.roasts
            : dimension === "processing"
              ? slices.processings
              : [];

  const isShop = dimension === "shop";

  // Аудит 3.1: кофейные разрезы показываем только магазинам с кофейным
  // ассортиментом (coffeeShopIds) и только при непустых значениях — у
  // МИФа, Гельтека и Мойчая больше не висят «Обжарка (0)» и «Нет значений».
  const coffeeShops = new Set(coffeeShopIds);
  const selectedShop =
    shops.find((item) => item.slug === (searchParams.shop ?? shops[0]?.slug)) ??
    shops[0];
  const selectedShopHasCoffee = selectedShop != null && coffeeShops.has(selectedShop.id);
  const availableDimensions = DIMENSIONS.filter(
    (item) =>
      item === "shop" ||
      item === "category" ||
      (selectedShopHasCoffee && countForDimension(item, categories, slices) > 0),
  );
  // Глубокая ссылка на недоступный срез (dimension=roast у магазина без
  // кофе) отображается как «Магазин целиком» — сервер и так фолбэчит.
  const effectiveDimension = availableDimensions.includes(dimension) ? dimension : "shop";

  return (
    <div
      className={cn(
        "rounded-xl border bg-card p-4 shadow-sm transition-opacity",
        pending && "opacity-60",
      )}
    >
      <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-[1.1fr_1fr_1.2fr_0.7fr_0.85fr_0.9fr_auto]">
        <div className="space-y-1.5">
          <Label htmlFor="shop">Магазин</Label>
          <Select
            id="shop"
            value={searchParams.shop ?? shops[0]?.slug ?? ""}
            onChange={(event) => {
              const nextShop = shops.find((item) => item.slug === event.target.value);
              // Аудит 3.1: если у следующего магазина нет кофейного
              // ассортимента — сбрасываем кофейный срез на «магазин
              // целиком», вместо тихого фолбэка пустого фильтра.
              const resetDimension =
                nextShop != null &&
                !coffeeShops.has(nextShop.id) &&
                dimension !== "shop" &&
                dimension !== "category";
              navigate({
                shop: event.target.value,
                value: undefined,
                key: undefined,
                ...(resetDimension ? { dimension: undefined } : {}),
              });
            }}
          >
            {shops.map((shop) => (
              <option key={shop.slug} value={shop.slug}>
                {shop.name}
              </option>
            ))}
          </Select>
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="dimension">Разрез</Label>
          <Select
            id="dimension"
            value={effectiveDimension}
            onChange={(event) =>
              navigate({ dimension: event.target.value, value: undefined, key: undefined })
            }
          >
            {availableDimensions.map((item) => (
              <option key={item} value={item}>
                {DIMENSION_LABELS[item]} ({countForDimension(item, categories, slices)})
              </option>
            ))}
          </Select>
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="value">Значение</Label>
          <Select
            id="value"
            value={isShop ? "" : value}
            disabled={isShop || valueOptions.length === 0}
            onChange={(event) =>
              navigate({ value: event.target.value, key: undefined })
            }
          >
            {isShop ? (
              <option value="">Все категории</option>
            ) : valueOptions.length === 0 ? (
              <option value="">Нет значений</option>
            ) : (
              valueOptions.map((item) => (
                <option key={item.value} value={item.value}>
                  {item.label} ({item.count})
                </option>
              ))
            )}
          </Select>
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="period">Период</Label>
          <Select
            id="period"
            value={periodType}
            onChange={(event) =>
              navigate({ period: event.target.value, key: undefined })
            }
          >
            {(Object.keys(PERIOD_LABELS) as PeriodType[]).map((item) => (
              <option key={item} value={item}>
                {PERIOD_LABELS[item]}
              </option>
            ))}
          </Select>
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="stock">Пул наличия</Label>
          <Select
            id="stock"
            value={stockFilter}
            onChange={(event) =>
              navigate({ stock_scope: event.target.value, key: undefined })
            }
          >
            {STOCK_SCOPE_FILTERS.map((item) => (
              <option key={item} value={item}>
                {STOCK_SCOPE_LABELS[item]}
              </option>
            ))}
          </Select>
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="key">Дата / период</Label>
          <Select
            id="key"
            value={periodKey}
            disabled={periodKeys.length === 0}
            onChange={(event) => navigate({ key: event.target.value })}
          >
            {periodKeys.length === 0 ? (
              <option value={periodKey}>Нет данных</option>
            ) : (
              periodKeys.map((key) => (
                <option key={key} value={key}>
                  {formatPeriodKey(key)}
                </option>
              ))
            )}
          </Select>
        </div>

        <div className="flex items-end gap-2">
          <Button
            variant="outline"
            size="sm"
            onClick={() => startTransition(() => router.refresh())}
            className="h-9"
          >
            Обновить
          </Button>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => startTransition(() => router.push(pathname))}
            className="h-9"
          >
            Сброс
          </Button>
        </div>
      </div>
    </div>
  );
}
