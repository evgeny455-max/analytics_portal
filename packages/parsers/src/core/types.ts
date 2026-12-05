import type { ProductRecord } from "@analytics/shared";

export interface FetchResult {
  url: string;
  status: number;
  html: string;
  fetchedAt: string;
  durationMs: number;
}

/** Минимальный контракт загрузчика, чтобы парсер можно было тестировать без сети. */
export interface HtmlFetcher {
  get(url: string): Promise<FetchResult>;
}

export interface ShopParser {
  readonly id: string;
  readonly baseUrl: string;
  /** Список URL карточек товаров (источник — sitemap магазина). */
  discover(): Promise<string[]>;
  /** Чистая функция: HTML + URL → нормализованные SKU-записи. */
  parseProduct(html: string, url: string): ProductRecord[];
}
