import type { PeriodType } from "@analytics/shared";

export const DIMENSIONS = ["shop", "category", "region", "caffeine", "roast", "processing"] as const;
export type Dimension = (typeof DIMENSIONS)[number];

export const DIMENSION_LABELS: Record<Dimension, string> = {
  shop: "Магазин целиком",
  category: "Категория",
  region: "Регион",
  caffeine: "Кофеин",
  roast: "Обжарка",
  processing: "Способ обработки",
};

export const PERIOD_LABELS: Record<PeriodType, string> = {
  day: "День",
  month: "Месяц",
  quarter: "Квартал",
  year: "Год",
};

export const STOCK_SCOPE_FILTERS = ["all", "in_stock", "out_of_stock"] as const;
export type StockScopeFilter = (typeof STOCK_SCOPE_FILTERS)[number];

export const STOCK_SCOPE_LABELS: Record<StockScopeFilter, string> = {
  all: "Все",
  in_stock: "В наличии",
  out_of_stock: "Out of stock",
};

export interface ShopRow {
  id: number;
  slug: string;
  name: string;
  base_url: string;
  legal_info: string | null;
  has_stock_data: number;
}

export interface CategoryOption {
  id: number;
  value: string;
  label: string;
  count: number;
}

export interface SliceOption {
  value: string;
  label: string;
  count: number;
}

export interface ProductSlices {
  regions: SliceOption[];
  roasts: SliceOption[];
  processings: SliceOption[];
  caffeine: SliceOption[];
}

export interface MetricRow {
  scope_type: string;
  scope_ref: string;
  stock_filter: StockScopeFilter;
  period_type: PeriodType;
  period_key: string;
  product_count: number;
  avg_price: number | null;
  avg_price_per_kg: number | null;
  min_price: number | null;
  max_price: number | null;
  price_start: number | null;
  price_end: number | null;
  price_change_pct: number | null;
  in_stock_pct: number | null;
  discount_sku_pct: number | null;
  discount_depth_pct: number | null;
  avg_rating: number | null;
  rating_start: number | null;
  rating_end: number | null;
  rating_delta: number | null;
  reviews_total: number | null;
  reviews_delta: number | null;
  sales_estimate: number | null;
  sales_gmv_estimate: number | null;
}

export interface KpiSummary {
  scopeType: string;
  scopeRef: string;
  periodKey: string;
  previousPeriodKey: string | null;
  productCount: number;
  inStockPct: number | null;
  avgPrice: number | null;
  avgPricePerKg: number | null;
  priceChangePct: number | null;
  discountSkuPct: number | null;
  discountDepthPct: number | null;
  avgRating: number | null;
  ratingDelta: number | null;
  reviewsTotal: number | null;
  reviewsDelta: number | null;
  gmvLow: number | null;
  gmvHigh: number | null;
  salesEstimate: number | null;
  salesGmv: number | null;
}

export interface SeriesPoint {
  periodKey: string;
  avgPrice: number | null;
  avgPricePerKg: number | null;
  discountSkuPct: number | null;
  discountDepthPct: number | null;
  inStockPct: number | null;
  reviewsDelta: number | null;
  reviewsTotal: number | null;
  productCount: number;
  avgRating: number | null;
  salesEstimate: number | null;
  salesGmv: number | null;
}

export interface MultiSeriesPoint {
  periodKey: string;
  avgPrice: number | null;
  avgPricePerKg: number | null;
  inStockPct: number | null;
  discountSkuPct: number | null;
  avgRating: number | null;
  reviewsDelta: number | null;
  reviewsTotal: number | null;
  productCount: number;
  salesEstimate: number | null;
  salesGmv: number | null;
}

export interface MultiSeriesLine {
  key: string;
  label: string;
  points: MultiSeriesPoint[];
}

export interface MultiSeriesData {
  periods: string[];
  lines: MultiSeriesLine[];
}

export interface DashboardData {
  shop: ShopRow;
  shops: ShopRow[];
  categories: CategoryOption[];
  slices: ProductSlices;
  /** Магазины с кофейным ассортиментом — UI прячет пустые кофейные разрезы. */
  coffeeShopIds: number[];
  dimension: Dimension;
  value: string;
  stockFilter: StockScopeFilter;
  stockLabel: string;
  periodType: PeriodType;
  periodKey: string;
  periodKeys: string[];
  scopeLabel: string;
  kpi: KpiSummary;
  series: SeriesPoint[];
  multiSeries: MultiSeriesData;
  legal: import("@/lib/legal").LegalInfo | null;
  generatedAt: string;
}

export interface ProductListItem {
  id: number;
  sku: string;
  externalId: string;
  name: string;
  brand: string | null;
  url: string;
  weightG: number | null;
  categorySlug: string;
  categoryName: string;
  price: number | null;
  oldPrice: number | null;
  inStock: boolean;
  stockLevel: string | null;
  rating: number | null;
  reviewsCount: number | null;
  snapshotDate: string | null;
  imageUrl: string | null;
  descriptionShort: string | null;
  qGrade: number | null;
  sourness: number | null;
  saturation: number | null;
  region: string | null;
  roast: string | null;
  processing: string | null;
  caffeine: string | null;
  roaster: string | null;
  altitude: string | null;
  variety: string | null;
  tags: Array<{ tag: string; label: string }>;
  discountPct: number | null;
}

export type ProductSort = "name" | "price" | "reviews" | "rating" | "discount";
export type SortDirection = "asc" | "desc";
export type StockFilter = "all" | "in" | "out";

export interface ProductListParams {
  shopSlug: string;
  q: string;
  category: string;
  stock: StockFilter;
  tag: string;
  minQ: number | null;
  roast: string;
  processing: string;
  region: string;
  sort: ProductSort;
  dir: SortDirection;
  page: number;
  pageSize: number;
}

export interface ProductFilterOptions {
  categories: CategoryOption[];
  tags: SliceOption[];
  slices: ProductSlices;
}

export interface ProductListResult {
  rows: ProductListItem[];
  total: number;
  page: number;
  pageSize: number;
  pageCount: number;
  filters: ProductFilterOptions;
}

export interface ProductHistoryPoint {
  date: string;
  price: number;
  oldPrice: number | null;
  inStock: boolean;
  rating: number | null;
  reviewsCount: number | null;
}

export interface ProductDetail {
  product: ProductListItem;
  attributes: Array<[string, string]>;
  history: ProductHistoryPoint[];
}
