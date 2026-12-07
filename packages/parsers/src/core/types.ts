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
  /**
   * Опциональный хук восстановления URL после HTTP 404 (аудит 1.3).
   * Парсер пересобирает адрес (например, обновляет buildId Next.js
   * после деплоя фронта посреди прогона) и возвращает URL для одной
   * повторной попытки либо null, если карточка мертва и ретраю
   * нечего делать. CLI вызывает хук до того, как 404 станет ошибкой.
   */
  on404Retry?(url: string): Promise<string | null>;
}
