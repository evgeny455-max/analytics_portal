import { z } from "zod";

/**
 * Справочник известных слагов категорий. Контракт категории — гибкая строка
 * (CategorySlugSchema), поэтому новые ниши (книги, косметика и т.д.) не
 * требуют правок контракта; список нужен только для человекочитаемых
 * названий и проверок в парсерах кофейных магазинов.
 */
export const CATEGORY_SLUGS = [
  "coffee",
  "tea",
  "accessories",
  "chocolate",
  "giftbox",
  "books",
  "cosmetics",
] as const;
export type CategorySlug = string;

/** Единый источник человекочитаемых названий категорий (аудит M2). */
export const CATEGORY_LABELS: Record<string, string> = {
  coffee: "Кофе",
  tea: "Чай",
  accessories: "Аксессуары",
  chocolate: "Шоколад",
  giftbox: "Подарочные наборы",
  books: "Книги",
  cosmetics: "Косметика",
};

/** Гибкий слаг категории: 1..64 символа (новые ниши без миграций контракта). */
export const CategorySlugSchema = z.string().min(1).max(64);

/** Только https (аудит C5: защита от javascript: и прочих схем в href). */
const httpsUrl = z
  .string()
  .url()
  .max(1000)
  .refine((value) => value.startsWith("https://"), "ожидается https URL");

/**
 * Одна запись = одна фасовка товара (SKU).
 * Контракт общий для парсеров, CLI и эндпоинта /api/ingest.
 */
export const ProductRecordSchema = z
  .object({
    external_id: z.string().min(1).max(200),
    sku: z.string().min(1).max(220),
    name: z.string().min(1).max(500),
    /** null = бренд неизвестен (аудит H3: у аксессуаров бренда в данных нет) */
    brand: z.string().min(1).max(200).nullable(),
    category: CategorySlugSchema,
    url: httpsUrl,
    weight_g: z.number().int().positive().nullable(),
    price: z.number().nonnegative(),
    old_price: z.number().nonnegative().nullable(),
    in_stock: z.boolean(),
    stock: z.number().int().nonnegative().nullable(),
    rating: z.number().min(0).max(5).nullable(),
    reviews_count: z.number().int().nonnegative().nullable(),
    tags: z.array(z.string().min(1).max(80)).max(50),

    // ---- Аналитика из __NUXT_DATA__ (аудит H1) ----
    /** Артикул магазина ("4АФ001") */
    merchant_sku: z.string().min(1).max(50).nullable().default(null),
    /** Оценка Q-грейдера 0..100 (0 = не оценен → null) */
    rating_q: z.number().int().min(0).max(100).nullable().default(null),
    /** Кислотность 1..5 */
    sourness: z.number().int().min(0).max(5).nullable().default(null),
    /** Плотность 1..5 */
    saturation: z.number().int().min(0).max(5).nullable().default(null),
    /** Краткое описание (дескрипторы вкуса) */
    description_short: z.string().min(1).max(500).nullable().default(null),
    image_url: httpsUrl.nullable().default(null),
    /** Характеристики из блока «Подробнее» (русский ключ → значение) */
    attributes: z.record(z.string(), z.string()).nullable().default(null),

    // ---- Статус остатков (аудит H2: "закончился", "почти закончился") ----
    stock_level: z.string().min(1).max(40).nullable().default(null),
  })
  .refine((r) => r.old_price === null || r.old_price >= r.price, {
    message: "old_price не может быть меньше price",
    path: ["old_price"],
  });

export type ProductRecord = z.infer<typeof ProductRecordSchema>;

export const IngestSourceSchema = z.enum(["cli", "vps", "cron", "github-actions"]);
export type IngestSource = z.infer<typeof IngestSourceSchema>;

export const INGEST_MAX_PRODUCTS = 500;

export const IngestPayloadSchema = z.object({
  shop: z.string().min(1).max(100),
  collected_at: z.string().datetime(),
  source: IngestSourceSchema.default("cli"),
  /** Полный прогон: разрешает делистинг пропавших SKU (только вместе с is_final) */
  full: z.boolean().default(true),
  /**
   * Последний чанк запуска. Делистинг выполняется только при full && is_final,
   * чтобы не помечать товары из ещё не отправленных чанков.
   */
  is_final: z.boolean().default(true),
  /** Идентификатор запуска, общий для всех чанков (корреляция на клиенте) */
  run_id: z.string().uuid().optional(),
  pages_fetched: z.number().int().nonnegative().optional(),
  products: z.array(ProductRecordSchema).min(1).max(INGEST_MAX_PRODUCTS),
});

export type IngestPayload = z.infer<typeof IngestPayloadSchema>;

export interface IngestResponse {
  run_id: number;
  created: number;
  updated: number;
  snapshots_upserted: number;
  /** Сколько текущих SKU помечено неактивными (только full + is_final) */
  deactivated: number;
  /**
   * Новинки, отброшенные на входе: SKU отсутствует в products и пришёл
   * с in_stock = false. Такие «мёртвые» карточки не создают products,
   * product_tags и daily_snapshots.
   */
  skipped_out_of_stock: number;
  warnings: string[];
}
