/**
 * Кэш в памяти изолята Worker с TTL. Нужен справочникам фильтров
 * (категории, теги, кофейные магазины, значения разрезов): при переключении
 * дат в календаре они не должны повторно читать D1.
 */
export interface TtlCacheOptions {
  /** Время жизни записи в секундах. */
  ttlSeconds: number;
  /** Источник времени — подменяется в тестах. */
  now?: () => number;
}

interface CacheEntry<T> {
  value: T;
  expiresAt: number;
}

export class TtlCache<T = unknown> {
  private readonly entries = new Map<string, CacheEntry<T>>();
  private readonly ttlMs: number;
  private readonly now: () => number;

  constructor(options: TtlCacheOptions) {
    this.ttlMs = Math.max(0, options.ttlSeconds) * 1000;
    this.now = options.now ?? Date.now;
  }

  /** Значение из кэша или загрузка через loader с сохранением на TTL. */
  async get(key: string, loader: () => Promise<T>): Promise<T> {
    const cached = this.entries.get(key);
    const current = this.now();
    if (cached && cached.expiresAt > current) return cached.value;

    const value = await loader();
    this.entries.set(key, { value, expiresAt: current + this.ttlMs });
    return value;
  }

  delete(key: string): void {
    this.entries.delete(key);
  }

  clear(): void {
    this.entries.clear();
  }

  get size(): number {
    return this.entries.size;
  }
}

/** TTL справочников фильтров дашборда — 1 час. */
export const REFERENCE_CACHE_TTL_SECONDS = 3600;
