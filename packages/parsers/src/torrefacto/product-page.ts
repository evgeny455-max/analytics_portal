import * as cheerio from "cheerio";
import type { CategorySlug, ProductRecord } from "@analytics/shared";
import { ParseProductError } from "../core/errors";
import {
  clampScale,
  normalizeProcessing,
  normalizeRoast,
  parsePriceRub,
  parseWeightGrams,
  slugifyRu,
  stripHtml,
  toNumber,
  uniqueStrings,
} from "../core/parse-utils";
import { torrefactoTags } from "./tags";

export class TorrefactoParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TorrefactoParseError";
  }
}

function normalizeRating(value: unknown): number | null {
  const n = toNumber(value);
  if (n == null || n <= 0 || n > 5) return null;
  return Math.round(n * 100) / 100;
}

function normalizeCount(value: unknown): number | null {
  const n = toNumber(value);
  if (n == null || n < 0) return null;
  return Math.trunc(n);
}

function categoryFromPath(pathname: string): CategorySlug {
  if (pathname.startsWith("/catalog/tea/")) return "tea";
  if (pathname.startsWith("/catalog/cocoa/")) return "chocolate";
  if (pathname.startsWith("/catalog/kits/")) return "giftbox";
  if (pathname.startsWith("/catalog/accessories/")) return "accessories";
  return "coffee";
}

interface VisibleOffer {
  weightLabel: string | null;
  price: number | null;
  oldPrice: number | null;
}

interface HiddenOffer {
  name: string | null;
  price: number | null;
  availability: string;
}

function readVisibleOffers($: cheerio.CheerioAPI): VisibleOffer[] {
  const offers: VisibleOffer[] = [];
  $('[data-type="weight"]').each((_, element) => {
    const weightNode = $(element);
    const label = weightNode.closest("label");
    const weightLabel = weightNode.text().replace(/\s+/g, " ").trim();
    const priceNode = label.find('[data-type="price"]').first();
    const oldNode = label.find('[data-type="old-price"]').first();
    offers.push({
      weightLabel: weightLabel || null,
      price: parsePriceRub(priceNode.text()),
      oldPrice: parsePriceRub(oldNode.text()),
    });
  });
  return offers;
}

function readHiddenOffers($: cheerio.CheerioAPI): HiddenOffer[] {
  const offers: HiddenOffer[] = [];
  $('[itemtype="https://schema.org/Offer"]').each((_, element) => {
    const offer = $(element);
    const price = toNumber(offer.find('[itemprop="price"]').attr("content"));
    const name = offer.find('[itemprop="name"]').attr("content") ?? null;
    const availability = offer.find('[itemprop="availability"]').attr("href") ?? "";
    offers.push({ name, price, availability });
  });
  return offers;
}

function isInStock(availability: string): boolean {
  if (!availability) return true;
  return !/OutOfStock|SoldOut|Discontinued|BackOrder|PreOrder/i.test(availability);
}

/**
 * Сопоставление весовой фасовки и Schema.org Offer (аудит устойчивости):
 * сначала ищем Offer с той же ценой — индексное сопоставление ломалось
 * при рассинхроне порядка в разметке и приписывало наличие не той фасовке.
 * Фолбэк на индекс — прежнее поведение для старой разметки.
 */
function matchHiddenOffer(
  hidden: HiddenOffer[],
  visible: VisibleOffer,
  index: number,
): HiddenOffer | null {
  if (hidden.length === 0) return null;
  if (visible.price != null) {
    const byPrice = hidden.find(
      (offer) => offer.price != null && Math.abs(offer.price - visible.price!) < 0.005,
    );
    if (byPrice) return byPrice;
  }
  return hidden[index] ?? null;
}

function characteristicKey(code: string | undefined, name: string): string {
  switch (code) {
    case "vid_kofe":
      return "Вид кофе";
    case "raznovidnost":
      return "Разновидность";
    case "sposob":
      return "Способ обработки";
    case "sca_score":
      return "Оценка SCA";
    case "growth_altitude":
      return "Высота произрастания";
    case "region_char":
      return "Регион";
    case "locality":
      return "Район производства";
    case "harvest":
      return "Урожай";
    case "tea_type":
      return "Вид чая";
    case "name_chinese":
      return "Название оригинальное";
    case "name_russian":
      return "Название на русском";
    default:
      return name || "Характеристика";
  }
}

function readScales($: cheerio.CheerioAPI): Record<string, number> {
  const scales: Record<string, number> = {};
  $(".scales__item").each((_, element) => {
    const name = $(element).find(".scales__name-text").first().text().replace(/\s+/g, " ").trim();
    const value = toNumber($(element).find('[data-element="scale-value"]').first().text());
    if (name && value != null && scales[name] == null) scales[name] = value;
  });
  return scales;
}

export function parseTorrefactoProductPage(html: string, pageUrl: string): ProductRecord[] {
  const $ = cheerio.load(html);
  const productNode = $('[itemtype*="schema.org/Product"]').first();
  if (!productNode.length) {
    throw new ParseProductError("На странице нет Schema.org Product");
  }

  let url: URL;
  try {
    url = new URL(pageUrl);
  } catch {
    throw new TorrefactoParseError(`Некорректный URL карточки: ${pageUrl}`);
  }
  const segments = url.pathname.split("/").filter(Boolean);
  const externalId = segments[segments.length - 1] ?? "";
  if (!externalId) throw new TorrefactoParseError(`Не удалось определить slug: ${pageUrl}`);
  const canonicalUrl = `${url.origin}/${segments.join("/")}/`;

  const name =
    $("h1").first().text().replace(/\s+/g, " ").trim() ||
    productNode.find('[itemprop="name"]').first().text().replace(/\s+/g, " ").trim();
  if (!name) throw new TorrefactoParseError("Не найдено название товара");

  const rating = normalizeRating(
    $('meta[itemprop="ratingValue"]').first().attr("content") ??
      productNode.find('[itemprop="ratingValue"]').first().attr("content"),
  );
  const reviewsCount = normalizeCount(
    $('meta[itemprop="reviewCount"]').first().attr("content") ??
      $('meta[itemprop="ratingCount"]').first().attr("content"),
  );
  const imageUrl =
    $('meta[property="og:image"]').attr("content") ??
    productNode.find('[itemprop="image"]').first().attr("content") ??
    null;
  const description = stripHtml(
    $('meta[property="og:description"]').attr("content") ??
      $('meta[name="description"]').attr("content") ??
      productNode.find('[itemprop="description"]').first().text(),
  ).slice(0, 500);

  const visibleOffers = readVisibleOffers($);
  const hiddenOffers = readHiddenOffers($);

  const draftOffers = (visibleOffers.length > 0 ? visibleOffers : hiddenOffers.map((offer) => ({
    weightLabel: offer.name,
    price: offer.price,
    oldPrice: null,
  }))).map((visible, index) => {
    const hidden = matchHiddenOffer(hiddenOffers, visible, index);
    const price = visible.price ?? hidden?.price ?? null;
    const weightLabel = visible.weightLabel ?? hidden?.name ?? null;
    const weightG = parseWeightGrams(weightLabel);
    const inStock = isInStock(hidden?.availability ?? "");
    return {
      price,
      weightLabel,
      weightG,
      inStock,
      oldPrice: visible.oldPrice,
    };
  });

  const validOffers = draftOffers.filter((offer) => offer.price != null && offer.price > 0);
  if (validOffers.length === 0) {
    throw new TorrefactoParseError("Не удалось извлечь ни одного Offer с ценой");
  }

  const badges = uniqueStrings(
    $(".pdp-product-badge").map((_, element) => $(element).text()).get(),
  );
  const tastes = uniqueStrings(
    $(".pdp-taste-words li").map((_, element) => $(element).text()).get(),
  );
  const subName = $(".product-card__sub-name").first().text().replace(/\s+/g, " ").trim();
  const scales = readScales($);
  const sournessValue = scales["Кислинка"] ?? null;
  const saturationValue = scales["Насыщенность"] ?? null;
  const sourness =
    sournessValue != null && sournessValue > 0
      ? clampScale(Math.round(sournessValue / 2))
      : null;
  const saturation =
    saturationValue != null && saturationValue > 0
      ? clampScale(Math.round(saturationValue / 2))
      : null;

  const attributes: Record<string, string> = {};
  $(".characteristics__item").each((_, element) => {
    const node = $(element);
    const code = node.attr("data-code");
    const rawName = node
      .find(".characteristic__name")
      .text()
      .replace(/\s+/g, " ")
      .replace(/:$/, "")
      .trim();
    const value = node.find(".characteristic__value").text().replace(/\s+/g, " ").trim();
    if (!value) return;
    attributes[characteristicKey(code, rawName)] = value.slice(0, 500);
  });

  const region = attributes["Регион"] ?? attributes["Район производства"];
  if (region) attributes["Регион (норм.)"] = region.toLocaleLowerCase("ru");
  const processingValue = attributes["Способ обработки"];
  if (processingValue) {
    const normalized = normalizeProcessing(processingValue);
    if (normalized) attributes["Обработка (норм.)"] = normalized;
  }
  const roastSource = badges.find((badge) => /эспрессо|фильтр|омни/i.test(badge));
  const roast = normalizeRoast(roastSource);
  if (roast) attributes["Обжарка (норм.)"] = roast;
  if (tastes.length > 0) attributes["Вкусовые дескрипторы"] = tastes.join(", ");
  for (const [scaleName, scaleValue] of Object.entries(scales)) {
    attributes[scaleName] = `${scaleValue}/10`;
  }

  const merchantSku =
    $(".product-card__number").first().text().replace(/\s+/g, " ").trim() ||
    $("[data-item-id]").first().attr("data-item-id") ||
    externalId;

  const tags = torrefactoTags([
    ...badges,
    ...tastes.slice(0, 5),
    subName,
    attributes["Вид кофе"],
    attributes["Вид чая"],
    attributes["Разновидность"],
    attributes["Обработка (норм.)"],
    attributes["Обжарка (норм.)"],
    attributes["Регион"],
  ]);

  const seenSuffixes = new Set<string>();
  return validOffers.map((offer, index) => {
    let suffix = offer.weightG != null ? `${offer.weightG}g` : slugifyRu(offer.weightLabel ?? "");
    if (!suffix) suffix = validOffers.length === 1 ? "std" : `v${index + 1}`;
    if (seenSuffixes.has(suffix)) suffix = `${suffix}-${index + 1}`;
    seenSuffixes.add(suffix);

    const price = offer.price as number;
    const oldPrice =
      offer.oldPrice != null && offer.oldPrice > price
        ? Math.round(offer.oldPrice * 100) / 100
        : null;

    return {
      external_id: externalId,
      sku: `${externalId}_${suffix}`,
      name: offer.weightG != null ? `${name}, ${offer.weightG} г` : name,
      brand: "Torrefacto",
      category: categoryFromPath(url.pathname),
      url: canonicalUrl,
      weight_g: offer.weightG,
      price,
      old_price: oldPrice,
      in_stock: offer.inStock,
      stock: null,
      stock_level: offer.inStock ? "в наличии" : "закончился",
      rating,
      reviews_count: reviewsCount,
      tags,
      merchant_sku: merchantSku,
      rating_q: null,
      sourness,
      saturation,
      description_short: description || null,
      image_url: imageUrl,
      attributes: Object.keys(attributes).length > 0 ? attributes : null,
    } satisfies ProductRecord;
  });
}
