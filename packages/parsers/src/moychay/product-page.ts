import type { CategorySlug, ProductRecord } from "@analytics/shared";
import { ParseProductError } from "../core/errors";
import {
  absoluteUrl,
  parseWeightGrams,
  stripHtml,
  toNumber,
  uniqueStrings,
} from "../core/parse-utils";
import {
  getArray,
  getNumber,
  getRecord,
  getString,
  isRecord,
  parseInertiaPage,
  type JsonObject,
} from "./inertia";

export class MoychayParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MoychayParseError";
  }
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function readFlavors(product: JsonObject): string[] {
  return uniqueStrings(
    getArray(product, "flavors").map((item) => {
      if (typeof item === "string") return item;
      if (!isRecord(item)) return null;
      return (
        getString(item, "name") ??
        getString(getRecord(item, "ru") ?? {}, "name") ??
        getString(item, "title")
      );
    }),
  );
}

function categoryFromPath(path: string): CategorySlug {
  if (
    path.includes("/posuda") ||
    path.includes("/literatura") ||
    path.includes("/suveniry") ||
    path.includes("/highly-artistic")
  ) {
    return "accessories";
  }
  if (path.includes("/chajnye_nabory") || path.includes("/podarochnyj")) return "giftbox";
  return "tea";
}

function variationSuffix(
  measurementUnit: string,
  weightG: number | null,
  variationId: number | null,
  index: number,
): string {
  if (weightG != null && measurementUnit !== "шт") return `${weightG}g`;
  if (variationId != null) return `var${variationId}`;
  return `v${index + 1}`;
}

export function parseMoychayProductPage(
  html: string,
  pageUrl: string,
  baseUrl = "https://moychay.ru",
): ProductRecord[] {
  const page = parseInertiaPage(html);
  const product = getRecord(getRecord(page?.props, "catalog"), "product");
  if (!product) throw new ParseProductError("В Inertia data-page нет catalog.product");

  const name = getString(product, "name");
  if (!name) throw new MoychayParseError("Не найдено название товара");
  const productUrl = absoluteUrl(baseUrl, getString(product, "url") ?? pageUrl) ?? pageUrl;
  let productPathname: string;
  try {
    productPathname = new URL(productUrl).pathname;
  } catch {
    throw new MoychayParseError(`Некорректный URL карточки: ${productUrl}`);
  }
  const externalId = productPathname.split("/").filter(Boolean).pop() ?? "";
  if (!externalId) throw new MoychayParseError(`Не удалось определить slug: ${productUrl}`);

  const measurementUnit = getString(product, "measurement_unit") ?? "кг";
  const stockRows = getArray(product, "stock");
  const stockAmount = stockRows.reduce<number>((sum, row) => {
    const amount = getNumber(row, "amount") ?? 0;
    return sum + (Number.isFinite(amount) ? amount : 0);
  }, 0);
  const stock = measurementUnit === "шт" ? Math.round(stockAmount) : Math.round(stockAmount * 1000);
  const available = product.available !== false;
  const inStock = available && stock > 0;
  const stockLevel =
    stock <= 0
      ? "закончился"
      : measurementUnit === "шт"
        ? stock < 2
          ? "почти закончился"
          : "в наличии"
        : stock < 100
          ? "почти закончился"
          : "в наличии";

  const categoryPath = getArray(product, "categoryPath");
  const categoryNames = uniqueStrings(
    categoryPath.map((item) => getString(getRecord(item, "ru") ?? {}, "name")),
  );
  const categoryName = getString(product, "categoryName") ?? categoryNames.at(-1) ?? null;
  const category = categoryFromPath(productUrl);

  const flavors = readFlavors(product);
  const preparationTime = getString(product, "preparation_time");
  const preparationTemperature = getString(product, "preparation_temperature");
  const preparationAmount = getString(product, "preparation_amount");
  const description = stripHtml(
    getString(getRecord(product, "ru") ?? {}, "description") ??
      getString(getRecord(product, "en") ?? {}, "description") ??
      getString(getRecord(product, "category") ?? {}, "description") ??
      "",
  ).slice(0, 500);

  const primaryImage = getString(product, "image");
  const images = uniqueStrings([
    ...getArray(product, "images").filter((item): item is string => typeof item === "string"),
    ...(primaryImage ? [primaryImage] : []),
  ]);
  const imageUrl = images.length > 0 ? absoluteUrl(baseUrl, images[0]) : null;

  const ratingValue = getNumber(product, "avgRate");
  const rating =
    ratingValue != null && ratingValue > 0 && ratingValue <= 5
      ? Math.round(ratingValue * 100) / 100
      : null;
  const reviewsCountValue = getNumber(product, "reviewsCount");
  const reviewsCount =
    reviewsCountValue != null && reviewsCountValue >= 0 ? Math.trunc(reviewsCountValue) : null;

  const attributes: Record<string, string> = {};
  if (categoryName) {
    attributes["Категория"] = categoryName;
    if (category === "tea") attributes["Тип чая"] = categoryName;
  }
  if (categoryNames.length > 0) attributes["Категория (путь)"] = categoryNames.join(" / ");
  attributes["Единица измерения"] = measurementUnit;
  if (flavors.length > 0) attributes["Вкусовые дескрипторы"] = flavors.join(", ");
  if (preparationTime) attributes["Время заваривания"] = preparationTime;
  if (preparationTemperature) attributes["Температура заваривания"] = preparationTemperature;
  if (preparationAmount) attributes["Количество заваривания"] = preparationAmount;

  const tagValues: Array<string | null> = [
    categoryName,
    ...categoryNames.filter((item) => item !== "Каталог"),
    ...flavors,
    measurementUnit === "кг" ? "Весовой чай" : measurementUnit === "шт" ? "Штучный товар" : null,
    product.isNew === true ? "Новинка" : null,
    product.isHit === true ? "Хит продаж" : null,
    product.isPopular === true ? "Популярный" : null,
    product.isSale === true ? "Скидка" : null,
    product.isExclusive === true ? "Эксклюзив" : null,
    product.isService === true ? "Услуга" : null,
  ];
  const tags = uniqueStrings(tagValues)
    .map((tag) => tag.slice(0, 80))
    .slice(0, 30);

  const variations = getArray(product, "variations");
  const offers: Array<{
    id: number | null;
    price: number;
    oldPrice: number | null;
    weightG: number | null;
    label: string;
  }> = [];

  variations.forEach((raw, index) => {
    if (!isRecord(raw)) return;
    if (raw.hidden === true) return;
    const price = toNumber(raw.price);
    if (price == null || price <= 0) return;
    const discount = getNumber(raw, "discount") ?? 0;
    const oldPrice =
      discount > 0 && discount < 100 ? round2(price / (1 - discount / 100)) : null;
    const variationWeight = getNumber(raw, "weight");
    const variationName = getString(raw, "name");
    const weightG =
      measurementUnit === "шт"
        ? null
        : variationWeight != null && variationWeight > 0
          ? Math.round(variationWeight)
          : parseWeightGrams(variationName);
    const id = getNumber(raw, "id");
    offers.push({
      id: id != null ? Math.trunc(id) : null,
      price: round2(price),
      oldPrice,
      weightG,
      label: variationName ?? (weightG != null ? `${weightG} г` : ""),
    });
  });

  if (offers.length === 0) {
    throw new MoychayParseError("Нет variations с корректной ценой");
  }

  const seenSku = new Set<string>();
  return offers.map((offer, index) => {
    let suffix = variationSuffix(measurementUnit, offer.weightG, offer.id, index);
    let sku = `${externalId}_${suffix}`;
    if (seenSku.has(sku)) {
      suffix = `${suffix}-${index + 1}`;
      sku = `${externalId}_${suffix}`;
    }
    seenSku.add(sku);

    const offerAttributes = {
      ...attributes,
      ...(offer.label ? { "Фасовка": offer.label } : {}),
    };

    return {
      external_id: externalId,
      sku,
      name: offer.label ? `${name}, ${offer.label}` : name,
      brand: "Мойчай",
      category,
      url: productUrl,
      weight_g: offer.weightG,
      price: offer.price,
      old_price: offer.oldPrice,
      in_stock: inStock,
      stock,
      stock_level: stockLevel,
      rating,
      reviews_count: reviewsCount,
      tags,
      merchant_sku: String(getNumber(product, "id") ?? externalId),
      rating_q: null,
      sourness: null,
      saturation: null,
      description_short: description || null,
      image_url: imageUrl,
      attributes: Object.keys(offerAttributes).length > 0 ? offerAttributes : null,
    } satisfies ProductRecord;
  });
}
