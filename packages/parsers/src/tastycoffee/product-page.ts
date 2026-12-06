import * as cheerio from "cheerio";
import {
  CATEGORY_SLUGS,
  type CategorySlug,
  type ProductRecord,
} from "@analytics/shared";
import { extractTastyProduct, type TastyProduct } from "./nuxt-payload";
import { slugifyRu, tagsForTastyProduct } from "./tags";

export class ParseProductError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ParseProductError";
  }
}

interface LdOffer {
  price?: string | number;
  availability?: string;
  url?: string;
  additionalProperty?: { name?: string; value?: string } | Array<{ name?: string; value?: string }>;
}

interface LdProduct {
  "@type"?: string | string[];
  name?: string;
  description?: string;
  brand?: { name?: string } | string;
  image?: string | string[];
  offers?: LdOffer[] | LdOffer;
  aggregateRating?: { ratingValue?: string | number; reviewCount?: string | number } | Array<unknown>;
}

interface VariantDraft {
  suffix: string;
  name: string;
  weight_g: number | null;
  price: number;
  old_price: number | null;
  in_stock: boolean;
  url: string;
}

function toNumber(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string") {
    const cleaned = value.replace(/[^\d.,]/g, "").replace(",", ".");
    if (!cleaned) return null;
    const parsed = Number(cleaned);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

/** "250 г" → 250, "1 кг" → 1000, "10 шт" → null */
export function parseGrams(label: string | null | undefined): number | null {
  if (!label) return null;
  const match = /(\d+(?:[.,]\d+)?)\s*(кг|гр|г|kg|g)/i.exec(label.replace(/\u00a0/g, " "));
  if (!match) return null;
  const value = Number(match[1]?.replace(",", "."));
  if (!Number.isFinite(value) || value <= 0) return null;
  const unit = (match[2] ?? "").toLowerCase();
  return Math.round(unit === "кг" || unit === "kg" ? value * 1000 : value);
}

function normalizeRating(value: unknown): number | null {
  const n = toNumber(value);
  if (n == null || n <= 0 || n > 5) return null;
  return Math.round(n * 10) / 10;
}

function normalizeCount(value: unknown): number | null {
  const n = toNumber(value);
  if (n == null || n < 0) return null;
  return Math.trunc(n);
}

function parseLeftovers(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) {
    return Math.max(0, Math.trunc(value));
  }
  if (typeof value === "string") {
    const match = /\d+/.exec(value);
    return match ? Number(match[0]) : null;
  }
  return null;
}

/**
 * Аудит H2: `leftovers` — текстовый статус ("ещё есть в наличии",
 * "почти закончился", "закончился"). Числовой остаток здесь не ищем —
 * сохраняем статус и признак "кончился".
 */
function parseStockLevel(value: unknown): { level: string | null; outOfStock: boolean } {
  if (typeof value !== "string") return { level: null, outOfStock: false };
  const level = value.trim().slice(0, 40);
  return { level: level.length > 0 ? level : null, outOfStock: /законч/i.test(value) };
}

/** Аудит H1: оценка Q-грейдера 0..100 (0 = не оценен). */
function normalizeQGrade(value: unknown): number | null {
  const q = toNumber(value);
  if (q == null || q <= 0 || q > 100) return null;
  return Math.round(q);
}

/** Аудит H1: шкала вкуса 1..5. */
function normalizeScale(value: unknown): number | null {
  const n = toNumber(value);
  if (n == null || n <= 0 || n > 5) return null;
  return Math.round(n);
}

function stripHtml(input: string): string {
  return input
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Характеристики из блока «Подробнее» (`additional_info`).
 * Ключи — русские названия из карточки; по ним rollup строит срезы
 * region / caffeine / roast (json_extract по русским ключам).
 *
 * Дополнительно кладем производные ключи с нормализованными значениями:
 * SQLite lower() не умеет кириллицу без ICU, поэтому регистр приводим здесь.
 */
function extractAttributes(
  info: TastyProduct["additional_info"],
): Record<string, string> | null {
  if (!Array.isArray(info)) return null;
  const attributes: Record<string, string> = {};
  for (const item of info) {
    const name = typeof item?.name === "string" ? item.name.trim() : "";
    const value = item?.value;
    if (!name || value == null) continue;
    const text = String(value).trim();
    if (!text) continue;
    attributes[name.slice(0, 100)] = text.slice(0, 500);
  }

  const region = attributes["Регион"] ?? attributes["Страна"];
  if (region) {
    const normalized = region.replace(/\s+/g, " ").trim().toLocaleLowerCase("ru");
    if (normalized) attributes["Регион (норм.)"] = normalized;
  }

  const roast = attributes["Степень обжарки"];
  if (roast) {
    const normalized = normalizeRoastLabel(roast);
    if (normalized) attributes["Обжарка (норм.)"] = normalized;
  }

  const processing = attributes["Способ обработки"];
  if (processing) {
    const normalized = normalizeProcessingLabel(processing);
    if (normalized) attributes["Обработка (норм.)"] = normalized;
  }

  return Object.keys(attributes).length > 0 ? attributes : null;
}

/** Нормализация способа обработки (та же логика, что в rollup). */
function normalizeProcessingLabel(value: string): string | null {
  const v = value.toLocaleLowerCase("ru");
  if (v.includes("анаэроб") || v.includes("anaerob")) return "Анаэробный";
  if (v.includes("хани") || v.includes("honey")) return "Хани";
  if (v.includes("смес") || v.includes("blend")) return "Смесь";
  if (v.includes("мыт") || v.includes("washed")) return "Мытый";
  if (v.includes("натурал") || v.includes("natural")) return "Натуральный";
  if (v.includes("этилацетат") || v.includes("ethyl acetate")) return "Без кофеина (EA)";
  return value.replace(/\s+/g, " ").trim() || null;
}

/** Нормализация степени обжарки к основным бакетам (та же логика, что в rollup). */
function normalizeRoastLabel(value: string): string | null {
  const v = value.toLocaleLowerCase("ru");
  if (v.includes("эспрессо")) return "Эспрессо";
  if (v.includes("фильтр")) return "Фильтр";
  if (v.includes("средн")) return "Средняя";
  if (v.includes("тёмн") || v.includes("темн")) return "Тёмная";
  if (v.includes("светл")) return "Светлая";
  if (v.includes("омни")) return "Омни";
  return null;
}

function availabilityToStock(availability: string | undefined): boolean | null {
  if (!availability) return null;
  if (/OutOfStock|SoldOut|Discontinued|BackOrder|PreOrder/i.test(availability)) return false;
  if (/InStock|OnlineOnly|LimitedAvailability/i.test(availability)) return true;
  return null;
}

function isProductType(type: unknown): boolean {
  if (typeof type === "string") return type === "Product";
  if (Array.isArray(type)) return type.includes("Product");
  return false;
}

/** JSON-LD Product из SSR-страницы (официально машинночитаемая разметка). */
export function extractJsonLdProduct(html: string): LdProduct | null {
  const $ = cheerio.load(html);
  let found: LdProduct | null = null;

  $('script[type="application/ld+json"]').each((_, element) => {
    if (found) return;
    const text = $(element).text();
    if (!text) return;
    try {
      const parsed: unknown = JSON.parse(text);
      const items = Array.isArray(parsed) ? parsed : [parsed];
      for (const item of items) {
        if (item && typeof item === "object" && isProductType((item as LdProduct)["@type"])) {
          found = item as LdProduct;
          break;
        }
      }
    } catch {
      // поврежденный JSON-LD пропускаем — есть другие источники данных
    }
  });

  return found;
}

function normalizeOffers(ld: LdProduct | null): LdOffer[] {
  if (!ld?.offers) return [];
  return Array.isArray(ld.offers) ? ld.offers : [ld.offers];
}

function offerWeightLabel(offer: LdOffer): string | null {
  const property = Array.isArray(offer.additionalProperty)
    ? offer.additionalProperty[0]
    : offer.additionalProperty;
  if (property && typeof property === "object" && property.value) {
    if (!property.name || /вес|объ[её]м/i.test(property.name)) return property.value;
  }
  return null;
}

function matchOffer(offers: LdOffer[], title: string, grams: number | null): LdOffer | undefined {
  for (const offer of offers) {
    const label = offerWeightLabel(offer);
    if (!label) continue;
    if (grams != null && parseGrams(label) === grams) return offer;
    if (label.trim().toLowerCase() === title.trim().toLowerCase()) return offer;
  }
  return undefined;
}

/**
 * Аудит C5/H3: brand у аксессуаров в данных отсутствует (JSON-LD name=""),
 * поэтому честно возвращаем null, а не приписываем "Tasty Coffee".
 */
function readBrand(ld: LdProduct | null): string | null {
  const brand = ld?.brand;
  if (typeof brand === "string" && brand.trim()) return brand.trim();
  if (brand && typeof brand === "object" && typeof brand.name === "string" && brand.name.trim()) {
    return brand.name.trim();
  }
  return null;
}

function readAggregate(ld: LdProduct | null): { rating: number | null; reviews: number | null } {
  const aggregate = ld?.aggregateRating;
  if (!aggregate || Array.isArray(aggregate)) return { rating: null, reviews: null };
  return {
    rating: normalizeRating(aggregate.ratingValue),
    reviews: normalizeCount(aggregate.reviewCount),
  };
}

/**
 * Аудит C5: принимаем URL оффера только если это https и он с того же origin,
 * что и страница товара (защита от посторонних ссылок в справочнике).
 */
function safeOfferUrl(offerUrl: string | undefined, pageUrl: URL): string | null {
  if (!offerUrl || !/^https:\/\//i.test(offerUrl)) return null;
  try {
    return new URL(offerUrl).origin === pageUrl.origin ? offerUrl : null;
  } catch {
    return null;
  }
}

function pickHttpsImage(...candidates: Array<string | undefined>): string | null {
  for (const candidate of candidates) {
    if (typeof candidate === "string" && /^https:\/\//i.test(candidate)) {
      return candidate.slice(0, 1000);
    }
  }
  return null;
}

/**
 * SSR-страница товара → нормализованные SKU.
 * Основной источник: `__NUXT_DATA__` (полный объект товара).
 * Кросс-проверка и фолбэк: JSON-LD Product/Offer (фасовки, цены, наличие).
 */
export function parseTastyProductPage(html: string, pageUrl: string): ProductRecord[] {
  const url = new URL(pageUrl);
  const segments = url.pathname.split("/").filter(Boolean);
  const categoryRaw = segments[0] ?? "";
  if (!(CATEGORY_SLUGS as readonly string[]).includes(categoryRaw)) {
    throw new ParseProductError(`Неизвестная категория в URL: ${pageUrl}`);
  }
  const category = categoryRaw as CategorySlug;
  const externalId = segments[1];
  if (!externalId) {
    throw new ParseProductError(`Не удалось выделить slug товара из URL: ${pageUrl}`);
  }

  const canonicalBase = `${url.origin}/${category}/${externalId}`;
  const product = extractTastyProduct(html);
  const ld = extractJsonLdProduct(html);
  const offers = normalizeOffers(ld);

  if (!product && offers.length === 0) {
    throw new ParseProductError("Не найдены данные товара (`__NUXT_DATA__` / JSON-LD)");
  }

  const ldAggregate = readAggregate(ld);
  const brand = readBrand(ld);
  const rating = normalizeRating(product?.rating ?? ldAggregate.rating);
  const reviewsCount = normalizeCount(product?.reviews_count ?? ldAggregate.reviews);
  const tags = product ? tagsForTastyProduct(product) : [];
  const stock = parseLeftovers(product?.leftovers);
  const { level: stockLevel, outOfStock } = parseStockLevel(product?.leftovers);

  // Аудит H2: "закончился" в leftovers — товар отсутствует, даже если
  // JSON-LD availability это не отражает.
  const inStockFallback = product ? !product.is_archive && !outOfStock : true;

  // Аудит H1: аналитические поля справочника
  const ratingQ = normalizeQGrade(product?.rating_q);
  const sourness = normalizeScale(product?.sourness);
  const saturation = normalizeScale(product?.saturation);
  const merchantSku =
    typeof product?.sku === "string" && product.sku.trim()
      ? product.sku.trim().slice(0, 50)
      : null;
  const descriptionShort =
    [product?.mini_description, ld?.description]
      .map((value) => (typeof value === "string" ? stripHtml(value).slice(0, 500) : ""))
      .find((value) => value.length > 0) ?? null;
  const imageUrl = pickHttpsImage(
    Array.isArray(ld?.image) ? ld.image[0] : ld?.image,
    product?.images?.find((image) => typeof image === "string"),
  );
  const attributes = extractAttributes(product?.additional_info);

  const firstOfferPrice = offers
    .map((offer) => toNumber(offer.price))
    .find((price): price is number => price != null && price > 0);
  const basePrice = product && product.price > 0 ? product.price : firstOfferPrice;
  if (basePrice == null || basePrice <= 0) {
    throw new ParseProductError("Не удалось определить цену товара");
  }

  const productName = product?.name ?? ld?.name ?? externalId;
  const optionValues = product?.measurable_option?.values ?? [];
  const variants: VariantDraft[] = [];

  if (optionValues.length > 0) {
    optionValues.forEach((value, index) => {
      const grams = parseGrams(value.title);
      const offer = matchOffer(offers, value.title, grams);
      const price = round2(basePrice + (value.price ?? 0));
      const oldCandidate =
        (value.discount_percent ?? 0) > 0 ? toNumber(value.price_without_discount) : null;
      const oldPrice = oldCandidate != null && oldCandidate > price ? round2(oldCandidate) : null;
      const offerUrl = safeOfferUrl(offer?.url, url);
      const variantUrl =
        index === 0
          ? canonicalBase
          : (offerUrl ?? (grams != null ? `${canonicalBase}/${grams}g` : canonicalBase));
      const suffix = grams != null ? `${grams}g` : slugifyRu(value.title) || `v${index + 1}`;

      variants.push({
        suffix,
        name: `${productName}, ${value.title}`,
        weight_g: grams,
        price,
        old_price: oldPrice,
        in_stock: availabilityToStock(offer?.availability) ?? inStockFallback,
        url: variantUrl,
      });
    });
  } else if (offers.length > 0) {
    for (const [index, offer] of offers.entries()) {
      const price = toNumber(offer.price);
      if (price == null || price <= 0) continue;
      const label = offerWeightLabel(offer);
      const grams = parseGrams(label);
      const suffix =
        grams != null ? `${grams}g` : offers.length === 1 ? "std" : `v${index + 1}`;
      variants.push({
        suffix,
        name: label ? `${productName}, ${label}` : productName,
        weight_g: grams,
        price: round2(price),
        old_price: null,
        in_stock: availabilityToStock(offer.availability) ?? inStockFallback,
        url: safeOfferUrl(offer.url, url) ?? canonicalBase,
      });
    }
  }

  if (variants.length === 0) {
    const oldCandidate =
      product && (product.discount ?? 0) > 0 ? toNumber(product.without) : null;
    variants.push({
      suffix: "std",
      name: productName,
      weight_g: null,
      price: round2(basePrice),
      old_price: oldCandidate != null && oldCandidate > basePrice ? round2(oldCandidate) : null,
      in_stock: inStockFallback,
      url: canonicalBase,
    });
  }

  const usedSuffixes = new Set<string>();
  return variants.map((variant) => {
    let suffix = variant.suffix;
    if (usedSuffixes.has(suffix)) suffix = `${suffix}-${usedSuffixes.size + 1}`;
    usedSuffixes.add(suffix);

    return {
      external_id: externalId,
      sku: `${externalId}_${suffix}`,
      name: variant.name,
      brand,
      category,
      url: variant.url,
      weight_g: variant.weight_g,
      price: variant.price,
      old_price: variant.old_price,
      in_stock: variant.in_stock,
      stock,
      stock_level: stockLevel,
      rating,
      reviews_count: reviewsCount,
      tags,
      merchant_sku: merchantSku,
      rating_q: ratingQ,
      sourness,
      saturation,
      description_short: descriptionShort,
      image_url: imageUrl,
      attributes,
    } satisfies ProductRecord;
  });
}
