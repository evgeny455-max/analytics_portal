import { z } from "zod";

export const CATEGORY_SLUGS = ["coffee", "tea", "accessories"] as const;
export type CategorySlug = (typeof CATEGORY_SLUGS)[number];

export const CategorySlugSchema = z.enum(CATEGORY_SLUGS);

/**
 * Одна запись = одна фасовка товара (SKU).
 * Контракт общий для парсеров, CLI и эндпоинта /api/ingest.
 */
export const ProductRecordSchema = z
  .object({
    external_id: z.string().min(1).max(200),
    sku: z.string().min(1).max(220),
    name: z.string().min(1).max(500),
    brand: z.string().min(1).max(200),
    category: CategorySlugSchema,
    url: z.string().url().max(1000),
    weight_g: z.number().int().positive().nullable(),
    price: z.number().nonnegative(),
    old_price: z.number().nonnegative().nullable(),
    in_stock: z.boolean(),
    stock: z.number().int().nonnegative().nullable(),
    rating: z.number().min(0).max(5).nullable(),
    reviews_count: z.number().int().nonnegative().nullable(),
    tags: z.array(z.string().min(1).max(80)).max(50),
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
  warnings: string[];
}
