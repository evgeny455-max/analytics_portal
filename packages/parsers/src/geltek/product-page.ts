import type { ProductRecord } from "@analytics/shared";
import { ParseProductError } from "../core/errors";
import { absoluteUrl, uniqueStrings } from "../core/parse-utils";

export class GeltekParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "GeltekParseError";
  }
}

interface JsonLdOffer {
  price: number | null;
  availability: string | null;
}

interface JsonLdVariant {
  name: string | null;
  price: number | null;
  availability: string | null;
}

interface ProductGroup {
  name: string | null;
  images: string[];
  brand: string | null;
  category: string | null;
  properties: Array<{ name: string; value: string }>;
  variants: JsonLdVariant[];
  ratingValue: number | null;
  reviewCount: number | null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** JSON-LD ProductGroup карточки (name/image/brand/hasVariant/aggregateRating). */
function readProductGroup(html: string, pageUrl: string): ProductGroup | null {
  for (const match of html.matchAll(
    /<script type="application\/ld\+json">([\s\S]*?)<\/script>/g,
  )) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(match[1] ?? "");
    } catch {
      continue;
    }
    if (!isRecord(parsed) || parsed["@type"] !== "ProductGroup") continue;

    const group = parsed as Record<string, unknown>;
    const images = Array.isArray(group.image)
      ? (group.image as unknown[]).filter((item): item is string => typeof item === "string")
      : typeof group.image === "string"
        ? [group.image]
        : [];

    const brandRaw = isRecord(group.brand) ? group.brand : {};
    const properties = (Array.isArray(group.additionalProperty) ? group.additionalProperty : [])
      .filter(isRecord)
      .map((item) => ({
        name: typeof item.name === "string" ? item.name : "",
        value: typeof item.value === "string" ? item.value : "",
      }))
      .filter((item) => item.name && item.value);

    const variants: JsonLdVariant[] = (Array.isArray(group.hasVariant) ? group.hasVariant : [])
      .filter(isRecord)
      .map((variant) => {
        const offerRaw = isRecord(variant.offers) ? variant.offers : {};
        const offer: JsonLdOffer = {
          price: typeof offerRaw.price === "number" ? offerRaw.price : null,
          availability: typeof offerRaw.availability === "string" ? offerRaw.availability : null,
        };
        return {
          name: typeof variant.name === "string" ? variant.name : null,
          price: offer.price,
          availability: offer.availability,
        };
      });

    const ratingRaw = isRecord(group.aggregateRating) ? group.aggregateRating : {};
    const ratingValue = typeof ratingRaw.ratingValue === "string" ? Number(ratingRaw.ratingValue) : null;
    const reviewCountRaw =
      typeof ratingRaw.reviewCount === "string"
        ? Number(ratingRaw.reviewCount)
        : typeof ratingRaw.reviewCount === "number"
          ? ratingRaw.reviewCount
          : null;

    return {
      name: typeof group.name === "string" ? group.name : null,
      images,
      brand: typeof brandRaw.name === "string" ? brandRaw.name : null,
      category: typeof group.category === "string" ? group.category : null,
      properties,
      variants,
      ratingValue: ratingValue != null && Number.isFinite(ratingValue) ? ratingValue : null,
      reviewCount:
        reviewCountRaw != null && Number.isFinite(reviewCountRaw) ? Math.trunc(reviewCountRaw) : null,
    };
  }
  return null;
}

interface BitrixOffer {
  id: string;
  name: string;
  article: string | null;
  price: number | null;
  basePrice: number | null;
  maxQuantity: number | null;
  canBuy: boolean;
}

/**
 * Торговые предложения из inline JS `var JS_OFFER_ELEMENT = {'OFFERS': {...}}`
 * (Bitrix): ID, NAME, артикул CML2_ARTICLE, цены ITEM_PRICES (PRICE — со
 * скидкой, BASE_PRICE — до), числовой остаток MAX_QUANTITY, CAN_BUY.
 *
 * Важно: чанк оффера ограничен картой OFFERS (хвост переменной содержит
 * OFFERS_FULL с ценами других товаров), а цены ищутся только внутри
 * собственного блока ITEM_PRICES оффера — у непродающихся офферов
 * (пробники, CAN_BUY: false) ключа PRICE там просто нет.
 */
function readBitrixOffers(html: string): BitrixOffer[] {
  const raw =
    /var JS_OFFER_ELEMENT = \{[\s\S]*?\};?\s*(?:<\/script>|$)/.exec(html)?.[0] ?? "";
  if (!raw) return [];

  const starts = [
    ...raw.matchAll(/'(\d+)':\{'ID':'(\d+)','CODE':'(?:[^']*)','NAME':'((?:[^'\\]|\\.)*)'/g),
  ];

  const offers: BitrixOffer[] = [];
  for (let index = 0; index < starts.length; index += 1) {
    const match = starts[index]!;
    const chunkStart = match.index ?? 0;

    // Граница чанка: следующий оффер, конец карты OFFERS (,'OFFER_SELECTED')
    // или конец переменной.
    let chunkEnd = raw.length;
    if (index + 1 < starts.length) {
      chunkEnd = starts[index + 1]!.index ?? raw.length;
    } else {
      const offersMapEnd = raw.indexOf(",'OFFER_SELECTED'", chunkStart);
      if (offersMapEnd > chunkStart) chunkEnd = offersMapEnd;
    }
    const chunk = raw.slice(chunkStart, chunkEnd);

    const itemPrices = /'ITEM_PRICES'\s*:\s*\[([\s\S]*?)\]/.exec(chunk)?.[1] ?? "";
    const article =
      /'CODE'\s*:\s*'CML2_ARTICLE'\s*,\s*'NAME'\s*:\s*'[^']*'\s*,\s*'VALUE'\s*:\s*'([^']*)'/.exec(
        chunk,
      )?.[1] ?? null;
    // Аудит 1.5: значения Bitrix-хэша бывают и без кавычек (PRICE:761
    // вместо 'PRICE':'761') — допускаем оба варианта и пробелы вокруг
    // двоеточия, чтобы смена форматирования шаблона не выключала цены
    // молча (деградация ловится warnings ниже).
    const price = /'PRICE'\s*:\s*['"]?([\d.]+)['"]?/.exec(itemPrices)?.[1];
    const basePrice = /'BASE_PRICE'\s*:\s*['"]?([\d.]+)['"]?/.exec(itemPrices)?.[1];
    const maxQuantity = /'MAX_QUANTITY'\s*:\s*['"]?(\d+)['"]?/.exec(chunk)?.[1];
    const canBuy = /'CAN_BUY'\s*:\s*['"]?(true|false)['"]?/.exec(chunk)?.[1];

    offers.push({
      id: match[2] ?? match[1] ?? "",
      name: (match[3] ?? "").replace(/\\'/g, "'").replace(/\s+/g, " ").trim(),
      article: article ? article.trim() : null,
      price: price != null ? Number(price) : null,
      basePrice: basePrice != null ? Number(basePrice) : null,
      maxQuantity: maxQuantity != null ? Math.max(0, Math.trunc(Number(maxQuantity))) : null,
      canBuy: canBuy !== "false",
    });
  }
  return offers;
}

/** Фасовка из названия оффера: «Крем … (100 мл)» / «… 5 мл*». */
function volumeFromName(name: string): string | null {
  return /(\d+(?:[.,]\d+)?\s*(?:мл|л|г|мг|кг|шт))/i.exec(name)?.[1] ?? null;
}

function stockLevel(stock: number | null): string | null {
  if (stock == null) return null;
  if (stock <= 0) return "закончился";
  if (stock <= 5) return "почти закончился";
  return null;
}

function suffixFromName(name: string, offerId: string, used: Set<string>): string {
  const volume = volumeFromName(name)?.replace(/\s+/g, " ");
  let suffix = (volume ?? offerId).slice(0, 40);
  if (used.has(suffix)) suffix = `${suffix}-${offerId}`;
  used.add(suffix);
  return suffix;
}

/**
 * Карточка Гельтека: JSON-LD ProductGroup + Bitrix JS_OFFER_ELEMENT.
 * Каждая фасовка (оффер из detail__options / OFFERS) — отдельный SKU.
 *
 * Рейтинг и отзывы — из JSON-LD aggregateRating: виджеты верстки
 * (detail__common-rating, product-rating) в статическом HTML —
 * заглушки с одинаковыми значениями на всех страницах.
 */
export function parseGeltekProductPage(html: string, pageUrl: string): ProductRecord[] {
  const group = readProductGroup(html, pageUrl);
  if (!group) throw new ParseProductError("Нет JSON-LD ProductGroup: " + pageUrl);

  let slug: string;
  try {
    slug = new URL(pageUrl).pathname.split("/").filter(Boolean).pop() ?? "";
  } catch {
    throw new GeltekParseError(`Некорректный URL карточки: ${pageUrl}`);
  }
  if (!slug) throw new GeltekParseError(`Не удалось определить slug: ${pageUrl}`);

  const productUrl = `https://geltek.ru/catalog/product/${slug}/`;
  const imageUrl = group.images.length > 0 ? absoluteUrl("https://geltek.ru", group.images[0]) : null;
  const rating =
    group.ratingValue != null && group.ratingValue > 0 && group.ratingValue <= 5
      ? Math.round(group.ratingValue * 100) / 100
      : null;

  const offers = readBitrixOffers(html);
  const usedSuffixes = new Set<string>();
  const records: ProductRecord[] = [];

  // Аудит 1.5: тихая деградация — inline JS не распознан (сменился формат
  // Bitrix), фолбэк на JSON-LD теряет stock/old_price/merchant_sku.
  // Кричим в лог CI, чтобы дрейф замечали до 26-часового freshness.
  if (offers.length === 0 && group.variants.length > 0) {
    console.warn(
      `[geltek] ${pageUrl}: JS_OFFER_ELEMENT не распознан (0 офферов), ` +
        `fallback на JSON-LD hasVariant (${group.variants.length} шт.) — проверьте формат inline JS`,
    );
  }

  if (offers.length > 0) {
    for (const offer of offers) {
      if (offer.price == null || offer.price <= 0) continue; // пробники за 0 ₽ и пр.
      const oldPrice =
        offer.basePrice != null && offer.basePrice > offer.price ? offer.basePrice : null;
      const inStock = offer.canBuy && (offer.maxQuantity == null || offer.maxQuantity > 0);
      const suffix = suffixFromName(offer.name, offer.id, usedSuffixes);

      const attributes: Record<string, string> = {};
      if (offer.article) attributes["Артикул"] = offer.article;
      if (group.category) attributes["Категория"] = group.category;
      if (volumeFromName(offer.name)) attributes["Объем"] = volumeFromName(offer.name) ?? "";
      for (const property of group.properties) attributes[property.name] = property.value;

      const tags = uniqueStrings([
        group.category,
        ...group.properties.map((property) => property.value),
      ])
        .map((tag) => tag.slice(0, 80))
        .slice(0, 30);

      records.push({
        external_id: `geltek:${slug}`,
        sku: `geltek:${slug}:${suffix}`,
        name: offer.name || group.name || slug,
        brand: group.brand ?? "Geltek",
        category: "cosmetics",
        url: productUrl,
        weight_g: null,
        price: offer.price,
        old_price: oldPrice,
        in_stock: inStock,
        stock: offer.maxQuantity,
        stock_level: stockLevel(offer.maxQuantity),
        rating,
        reviews_count: group.reviewCount,
        tags,
        merchant_sku: offer.article ?? offer.id,
        rating_q: null,
        sourness: null,
        saturation: null,
        description_short: null,
        image_url: imageUrl,
        attributes: Object.keys(attributes).length > 0 ? attributes : null,
      });
    }
  } else {
    // Нет inline-офферов: фасовки из JSON-LD hasVariant (цена/availability).
    for (const variant of group.variants) {
      if (variant.price == null || variant.price <= 0) continue;
      const availability = variant.availability?.split("/").pop()?.toLowerCase() ?? "";
      const inStock = availability !== "outofstock" && availability !== "soldout";
      const suffix = suffixFromName(variant.name ?? "", variant.name ?? slug, usedSuffixes);

      const attributes: Record<string, string> = {};
      if (group.category) attributes["Категория"] = group.category;
      if (volumeFromName(variant.name ?? "")) {
        attributes["Объем"] = volumeFromName(variant.name ?? "") ?? "";
      }
      for (const property of group.properties) attributes[property.name] = property.value;

      records.push({
        external_id: `geltek:${slug}`,
        sku: `geltek:${slug}:${suffix}`,
        name: variant.name || group.name || slug,
        brand: group.brand ?? "Geltek",
        category: "cosmetics",
        url: productUrl,
        weight_g: null,
        price: variant.price,
        old_price: null,
        in_stock: inStock,
        stock: null,
        stock_level: null,
        rating,
        reviews_count: group.reviewCount,
        tags: uniqueStrings([group.category, ...group.properties.map((p) => p.value)])
          .map((tag) => tag.slice(0, 80))
          .slice(0, 30),
        merchant_sku: null,
        rating_q: null,
        sourness: null,
        saturation: null,
        description_short: null,
        image_url: imageUrl,
        attributes: Object.keys(attributes).length > 0 ? attributes : null,
      });
    }
  }

  if (records.length === 0 && offers.length > 0 && group.variants.length > 0) {
    // Аудит 1.5: офферы найдены, но ни у одного нет PRICE — вероятен дрейф
    // форматирования JS_OFFER_ELEMENT. Ниже карточка уйдет в skip как
    // «нет офферов с ценой»; предупреждение делает это видимым в CI.
    console.warn(
      `[geltek] ${pageUrl}: ${offers.length} офферов без цены (PRICE не найден в ITEM_PRICES) — проверьте форматирование JS`,
    );
  }

  if (records.length === 0) {
    // Все офферы без цены (пробники за 0 ₽ и т.п.) — нормальное
    // состояние сайта, а не дефект парсинга: пропускаем молча, чтобы
    // не блокировать делистинг full-прогона.
    throw new ParseProductError("Нет офферов с ценой: " + productUrl);
  }
  return records;
}
