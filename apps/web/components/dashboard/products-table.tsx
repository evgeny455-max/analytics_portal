"use client";

import { useEffect, useMemo, useRef, useState, useTransition } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import {
  flexRender,
  getCoreRowModel,
  useReactTable,
  type ColumnDef,
  type SortingState,
} from "@tanstack/react-table";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { cn } from "@/lib/utils";
import {
  formatDate,
  formatMoney,
  formatNumber,
  formatPercent,
} from "@/lib/format";
import type {
  ProductListItem,
  ProductListParams,
  ProductListResult,
} from "@/lib/queries/types";

interface ProductsTableProps {
  shopSlug: string;
  params: ProductListParams;
  data: ProductListResult;
  searchParams: Record<string, string | undefined>;
  dashboardScope: string;
}

function SortIndicator({ direction }: { direction: false | "asc" | "desc" }) {
  if (!direction) return <span className="ml-1 text-muted-foreground/50">↕</span>;
  return <span className="ml-1">{direction === "asc" ? "↑" : "↓"}</span>;
}

function StockBadge({ product }: { product: ProductListItem }) {
  if (product.inStock) {
    return (
      <Badge variant="success" title={product.stockLevel ?? undefined}>
        в наличии
      </Badge>
    );
  }
  return <Badge variant="destructive">нет</Badge>;
}

function buildColumns(shopSlug: string): ColumnDef<ProductListItem>[] {
  return [
  {
    id: "name",
    accessorKey: "name",
    header: "SKU",
    enableSorting: true,
    cell: ({ row }) => {
      const product = row.original;
      return (
        <div className="min-w-[260px] max-w-[440px]">
          <Link
            href={`/products/${encodeURIComponent(product.sku)}?shop=${encodeURIComponent(shopSlug)}`}
            className="font-medium leading-snug hover:underline"
          >
            {product.name}
          </Link>
          <div className="mt-0.5 text-xs text-muted-foreground">
            {product.brand ?? "без бренда"} · {product.categoryName} · {product.sku}
          </div>
          {product.tags.length > 0 ? (
            <div className="mt-1 flex flex-wrap gap-1">
              {product.tags.slice(0, 4).map((tag) => (
                <Badge key={tag.tag} variant="secondary" className="px-1.5 py-0 text-[10px] font-normal">
                  {tag.label}
                </Badge>
              ))}
              {product.tags.length > 4 ? (
                <span className="text-[10px] text-muted-foreground">+{product.tags.length - 4}</span>
              ) : null}
            </div>
          ) : null}
        </div>
      );
    },
  },
  {
    id: "price",
    accessorKey: "price",
    header: "Цена",
    enableSorting: true,
    cell: ({ row }) => {
      const product = row.original;
      return (
        <div className="whitespace-nowrap">
          <div className="font-medium tabular-nums">{formatMoney(product.price)}</div>
          {product.oldPrice != null && product.price != null && product.oldPrice > product.price ? (
            <div className="text-xs text-muted-foreground">
              <span className="line-through">{formatMoney(product.oldPrice)}</span>{" "}
              <span className="text-amber-700">−{formatPercent(product.discountPct)}</span>
            </div>
          ) : null}
          {product.weightG ? (
            <div className="text-[11px] text-muted-foreground">
              {product.weightG} г
              {product.price != null
                ? ` · ~${formatMoney((product.price * 1000) / product.weightG)}/кг`
                : ""}
            </div>
          ) : null}
        </div>
      );
    },
  },
  {
    id: "stock",
    accessorKey: "inStock",
    header: "Наличие",
    enableSorting: false,
    cell: ({ row }) => (
      <div className="space-y-1">
        <StockBadge product={row.original} />
        {row.original.stockLevel ? (
          <div className="max-w-[120px] text-[11px] text-muted-foreground">{row.original.stockLevel}</div>
        ) : null}
      </div>
    ),
  },
  {
    id: "rating",
    accessorKey: "rating",
    header: "Рейтинг",
    enableSorting: true,
    cell: ({ row }) => {
      const product = row.original;
      return (
        <div className="whitespace-nowrap">
          <div className="font-medium tabular-nums">
            {product.rating == null ? "—" : product.rating.toFixed(2).replace(".", ",")}
          </div>
          <div className="text-xs text-muted-foreground">
            {formatNumber(product.reviewsCount)} отзывов
          </div>
        </div>
      );
    },
  },
  {
    id: "reviews",
    accessorKey: "reviewsCount",
    header: "Отзывы",
    enableSorting: true,
    cell: ({ row }) => (
      <div className="tabular-nums">{formatNumber(row.original.reviewsCount)}</div>
    ),
  },
  {
    id: "q",
    accessorKey: "qGrade",
    header: "Q",
    enableSorting: false,
    cell: ({ row }) =>
      row.original.qGrade == null ? (
        <span className="text-muted-foreground">—</span>
      ) : (
        <Badge variant={row.original.qGrade >= 86 ? "success" : "outline"}>
          {row.original.qGrade}
        </Badge>
      ),
  },
  {
    id: "origin",
    accessorKey: "region",
    header: "Происхождение",
    enableSorting: false,
    cell: ({ row }) => {
      const product = row.original;
      return (
        <div className="min-w-[180px] max-w-[260px] text-xs leading-relaxed">
          <div>
            <span className="text-muted-foreground">Регион:</span> {product.region ?? "—"}
          </div>
          <div>
            <span className="text-muted-foreground">Обжарка:</span> {product.roast ?? "—"}
          </div>
          <div>
            <span className="text-muted-foreground">Обработка:</span> {product.processing ?? "—"}
          </div>
          <div>
            <span className="text-muted-foreground">Кофеин:</span> {product.caffeine ?? "—"}
          </div>
        </div>
      );
    },
  },
  {
    id: "snapshot",
    accessorKey: "snapshotDate",
    header: "Снимок",
    enableSorting: false,
    cell: ({ row }) => (
      <div className="whitespace-nowrap text-xs text-muted-foreground">
        {formatDate(row.original.snapshotDate)}
      </div>
    ),
  },
  ];
}

const TABLE_PARAM_KEYS = [
  "q",
  "category",
  "stock",
  "tag",
  "min_q",
  "roast",
  "processing",
  "region",
  "sort",
  "dir",
  "page",
];

export function ProductsTable({
  shopSlug,
  params,
  data,
  searchParams,
  dashboardScope,
}: ProductsTableProps) {
  const router = useRouter();
  const pathname = usePathname();
  const [pending, startTransition] = useTransition();
  const [search, setSearch] = useState(params.q);
  const initial = useRef(true);

  const navigate = (updates: Record<string, string | undefined>) => {
    const next = new URLSearchParams();
    for (const [key, value] of Object.entries(searchParams)) {
      if (value != null && value !== "") next.set(key, value);
    }
    for (const [key, value] of Object.entries(updates)) {
      if (value == null || value === "") next.delete(key);
      else next.set(key, value);
    }
    const query = next.toString();
    startTransition(() => {
      router.push(query ? `${pathname}?${query}` : pathname, { scroll: false });
    });
  };

  useEffect(() => {
    setSearch(params.q);
  }, [params.q]);

  useEffect(() => {
    if (initial.current) {
      initial.current = false;
      return;
    }
    const timer = setTimeout(() => {
      if (search !== params.q) {
        navigate({ q: search.trim() || undefined, page: undefined });
      }
    }, 400);
    return () => clearTimeout(timer);
    // navigate намеренно не в зависимостях: нужен только ввод пользователя
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [search]);

  const clearTableFilters = () => {
    const updates: Record<string, undefined> = {};
    for (const key of TABLE_PARAM_KEYS) updates[key] = undefined;
    navigate(updates);
  };

  const columns = useMemo(() => buildColumns(shopSlug), [shopSlug]);
  const sorting: SortingState = useMemo(
    () => [{ id: params.sort, desc: params.dir === "desc" }],
    [params.sort, params.dir],
  );

  const table = useReactTable({
    data: data.rows,
    columns,
    getCoreRowModel: getCoreRowModel(),
    manualSorting: true,
    manualPagination: true,
    pageCount: data.pageCount,
    state: {
      sorting,
      pagination: { pageIndex: params.page - 1, pageSize: params.pageSize },
    },
    onSortingChange: (updater) => {
      const next = typeof updater === "function" ? updater(sorting) : updater;
      const first = next[0];
      if (!first) return;
      navigate({
        sort: first.id,
        dir: first.desc ? "desc" : "asc",
        page: undefined,
      });
    },
    onPaginationChange: (updater) => {
      const current = { pageIndex: params.page - 1, pageSize: params.pageSize };
      const next = typeof updater === "function" ? updater(current) : updater;
      navigate({ page: String(next.pageIndex + 1) });
    },
  });

  const from = data.total === 0 ? 0 : (data.page - 1) * data.pageSize + 1;
  const to = Math.min(data.total, data.page * data.pageSize);
  const activeFilters =
    (params.q ? 1 : 0) +
    (params.category ? 1 : 0) +
    (params.stock !== "all" ? 1 : 0) +
    (params.tag ? 1 : 0) +
    (params.minQ != null ? 1 : 0) +
    (params.roast ? 1 : 0) +
    (params.processing ? 1 : 0) +
    (params.region ? 1 : 0);

  return (
    <div className={cn("space-y-3 transition-opacity", pending && "opacity-60")}>
      <div className="grid gap-2 md:grid-cols-2 xl:grid-cols-4">
        <div className="space-y-1">
          <Label htmlFor="product-search">Поиск по названию / SKU / бренду</Label>
          <Input
            id="product-search"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="например, Эфиопия или 4АФ001"
          />
        </div>
        <div className="space-y-1">
          <Label htmlFor="filter-category">Категория</Label>
          <Select
            id="filter-category"
            value={params.category}
            onChange={(event) => navigate({ category: event.target.value, page: undefined })}
          >
            <option value="">Все категории</option>
            {data.filters.categories.map((item) => (
              <option key={item.value} value={item.value}>
                {item.label} ({item.count})
              </option>
            ))}
          </Select>
        </div>
        <div className="space-y-1">
          <Label htmlFor="filter-stock">Наличие в таблице</Label>
          <Select
            id="filter-stock"
            value={params.stock}
            onChange={(event) => navigate({ stock: event.target.value, page: undefined })}
          >
            <option value="all">Все</option>
            <option value="in">В наличии</option>
            <option value="out">Нет в наличии</option>
          </Select>
        </div>
        <div className="space-y-1">
          <Label htmlFor="filter-tag">Тег</Label>
          <Select
            id="filter-tag"
            value={params.tag}
            onChange={(event) => navigate({ tag: event.target.value, page: undefined })}
          >
            <option value="">Все теги</option>
            {data.filters.tags.map((item) => (
              <option key={item.value} value={item.value}>
                {item.label} ({item.count})
              </option>
            ))}
          </Select>
        </div>
        <div className="space-y-1">
          <Label htmlFor="filter-q">Q-грейдер, не ниже</Label>
          <Select
            id="filter-q"
            value={params.minQ == null ? "" : String(params.minQ)}
            onChange={(event) => navigate({ min_q: event.target.value, page: undefined })}
          >
            <option value="">Любой</option>
            {[80, 82, 84, 86, 88, 90].map((value) => (
              <option key={value} value={value}>
                {value}+
              </option>
            ))}
          </Select>
        </div>
        <div className="space-y-1">
          <Label htmlFor="filter-roast">Обжарка</Label>
          <Select
            id="filter-roast"
            value={params.roast}
            onChange={(event) => navigate({ roast: event.target.value, page: undefined })}
          >
            <option value="">Любая</option>
            {data.filters.slices.roasts.map((item) => (
              <option key={item.value} value={item.value}>
                {item.label} ({item.count})
              </option>
            ))}
          </Select>
        </div>
        <div className="space-y-1">
          <Label htmlFor="filter-processing">Обработка</Label>
          <Select
            id="filter-processing"
            value={params.processing}
            onChange={(event) => navigate({ processing: event.target.value, page: undefined })}
          >
            <option value="">Любая</option>
            {data.filters.slices.processings.map((item) => (
              <option key={item.value} value={item.value}>
                {item.label} ({item.count})
              </option>
            ))}
          </Select>
        </div>
        <div className="space-y-1">
          <Label htmlFor="filter-region">Регион</Label>
          <Select
            id="filter-region"
            value={params.region}
            onChange={(event) => navigate({ region: event.target.value, page: undefined })}
          >
            <option value="">Все регионы</option>
            {data.filters.slices.regions.map((item) => (
              <option key={item.value} value={item.value}>
                {item.label} ({item.count})
              </option>
            ))}
          </Select>
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
        <div>
          Показано {formatNumber(from)}–{formatNumber(to)} из {formatNumber(data.total)} SKU
          {activeFilters > 0 ? ` · фильтров: ${activeFilters}` : ""}
          {dashboardScope ? ` · срез: ${dashboardScope}` : ""}
        </div>
        <div className="flex items-center gap-2">
          {pending ? <span>обновление…</span> : null}
          <Button variant="ghost" size="sm" onClick={clearTableFilters} disabled={activeFilters === 0}>
            Сбросить фильтры
          </Button>
        </div>
      </div>

      <div className="rounded-lg border">
        <Table>
          <TableHeader>
            {table.getHeaderGroups().map((headerGroup) => (
              <TableRow key={headerGroup.id}>
                {headerGroup.headers.map((header) => {
                  const sortable = header.column.getCanSort();
                  return (
                    <TableHead
                      key={header.id}
                      className={sortable ? "cursor-pointer select-none hover:text-foreground" : undefined}
                      onClick={sortable ? header.column.getToggleSortingHandler() : undefined}
                    >
                      {header.isPlaceholder ? null : (
                        <span className="inline-flex items-center">
                          {flexRender(header.column.columnDef.header, header.getContext())}
                          {sortable ? <SortIndicator direction={header.column.getIsSorted()} /> : null}
                        </span>
                      )}
                    </TableHead>
                  );
                })}
              </TableRow>
            ))}
          </TableHeader>
          <TableBody>
            {table.getRowModel().rows.length === 0 ? (
              <TableRow>
                <TableCell colSpan={columns.length} className="h-24 text-center text-muted-foreground">
                  Ничего не найдено. Измените фильтры или поисковый запрос.
                </TableCell>
              </TableRow>
            ) : (
              table.getRowModel().rows.map((row) => (
                <TableRow key={row.id}>
                  {row.getVisibleCells().map((cell) => (
                    <TableCell key={cell.id}>
                      {flexRender(cell.column.columnDef.cell, cell.getContext())}
                    </TableCell>
                  ))}
                </TableRow>
              ))
            )}
          </TableBody>
        </Table>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="text-xs text-muted-foreground">
          Страница {data.page} из {data.pageCount}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Label htmlFor="page-size" className="normal-case tracking-normal">
            Строк на странице
          </Label>
          <Select
            id="page-size"
            className="h-8 w-[84px]"
            value={String(params.pageSize)}
            onChange={(event) =>
              navigate({ page_size: event.target.value, page: undefined })
            }
          >
            {[10, 20, 50, 100].map((size) => (
              <option key={size} value={size}>
                {size}
              </option>
            ))}
          </Select>
          <Button
            variant="outline"
            size="sm"
            onClick={() => table.previousPage()}
            disabled={!table.getCanPreviousPage()}
          >
            Назад
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={() => table.nextPage()}
            disabled={!table.getCanNextPage()}
          >
            Вперёд
          </Button>
        </div>
      </div>
    </div>
  );
}
