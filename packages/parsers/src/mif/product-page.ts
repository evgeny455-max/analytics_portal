import type { ProductRecord } from "@analytics/shared";
import { ParseProductError } from "../core/errors";
import { absoluteUrl, stripHtml, uniqueStrings } from "../core/parse-utils";

export class MifParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MifParseError";
  }
}

/** Порядок форматов в выводе: бумажная книга первой (основная карточка). */
const FORMAT_ORDER = ["paperbook", "ebook", "audiobook"] as const;

const FORMAT_NAMES: Record<string, string> = {
  paperbook: "Бумажная книга",
  ebook: "Электронная книга",
  audiobook: "Аудиокнига",
};

const FORMAT_SUFFIXES: Record<string, string> = {
  paperbook: "",
  ebook: " (электронная книга)",
  audiobook: " (аудиокнига)",
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function getString(source: Record<string, unknown>, key: string): string | null {
  const value = source[key];
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

function getNumber(source: Record<string, unknown>, key: string): number | null {
  const value = source[key];
  if (typeof value === "number" && Number.isFinite(value)) return value;
  return null;
}

function getRecord(source: Record<string, unknown>, key: string): Record<string, unknown> {
  const value = source[key];
  return isRecord(value) ? value : {};
}

function getArray(source: Record<string, unknown>, key: string): unknown[] {
  const value = source[key];
  return Array.isArray(value) ? value : [];
}

interface PriceBase {
  base: number | null;
  final: number | null;
}

interface FormatOffer {
  stock: number | null;
  priceBase: PriceBase;
  isAvailable: boolean;
  fileTypes: string[];
}

function readFormat(raw: unknown): FormatOffer | null {
  if (!isRecord(raw)) return null;
  const priceRaw = getRecord(raw, "priceBase");
  const fileTypes = uniqueStrings(
    getArray(getRecord(raw, "files"), "items").map((item) =>
      isRecord(item) ? getString(item, "type") : null,
    ),
  );
  return {
    stock: getNumber(raw, "stock"),
    priceBase: { base: getNumber(priceRaw, "base"), final: getNumber(priceRaw, "final") },
    isAvailable: raw.isAvailable !== false,
    fileTypes,
  };
}

/** Свойства издания из HTML-блока releaseParameters (ISBN, объем, переплет). */
function readReleaseParameters(html: string | null): {
  isbn: string | null;
  pages: string | null;
  binding: string | null;
} {
  const text = stripHtml(html).replace(/\u00a0/g, " ");
  const isbn = /ISBN\s*([0-9][0-9\-—]{8,20}[0-9Xx])/i.exec(text)?.[1] ?? null;
  const pages = /Объем\s*(\d+)\s*стр/i.exec(text)?.[1] ?? null;
  const binding = /((?:тверд|мягк|суперобложк)[а-яё]*\s*переплет)/i.exec(text)?.[1] ?? null;
  return {
    isbn: isbn ? isbn.replace(/—/g, "-") : null,
    pages,
    binding: binding ? binding.replace(/\s+/g, " ").trim() : null,
  };
}

function paperbookStockLevel(stock: number): string {
  if (stock <= 0) return "закончился";
  if (stock < 3) return "почти закончился";
  return "в наличии";
}

/**
 * Данные карточки МИФа приходят JSON'ом `_next/data` (HTML карточки —
 * SSG-fallback оболочка без данных). parseProduct принимает и «сырой»
 * JSON data-URL, и полную страницу с заполненным __NEXT_DATA__.
 */
export function parseMifProductPage(payload: string, pageUrl: string): ProductRecord[] {
  let root: unknown;
  try {
    root = JSON.parse(payload);
  } catch {
    throw new ParseProductError("Не JSON (_next/data): " + pageUrl);
  }
  if (!isRecord(root)) throw new ParseProductError("Пустой ответ _next/data: " + pageUrl);
  if (root.notFound === true) {
    throw new ParseProductError("Карточка не найдена (notFound): " + pageUrl);
  }

  // _next/data JSON: {"pageProps":{"storeSnapshot":...}} — без обёртки props.
  // Полная SSR-страница (__NEXT_DATA__): {"props":{"pageProps":{...}}}.
  const pageProps = isRecord(root.pageProps)
    ? root.pageProps
    : getRecord(getRecord(root, "props"), "pageProps");
  const snapshot = pageProps.storeSnapshot;
  if (!isRecord(snapshot)) {
    throw new ParseProductError("В ответе нет storeSnapshot (SSG-оболочка без данных): " + pageUrl);
  }

  const productFull = getRecord(getRecord(snapshot, "productCardStore"), "product");
  const product = getRecord(productFull, "baseData");
  if (Object.keys(product).length === 0) {
    throw new ParseProductError(
      "В storeSnapshot нет productCardStore.product.baseData: " + pageUrl,
    );
  }

  const title = getString(product, "title") ?? getString(product, "titleInList");
  if (!title) throw new MifParseError("Не найдено название книги");

  // Slug карточки: из canonical URL карточки или из переданной страницы.
  const productUrlRaw = getString(product, "url") ?? pageUrl;
  let slug: string | null = null;
  try {
    const path = new URL(productUrlRaw).pathname;
    slug = /^\/catalog\/product\/([^/]+)/.exec(path)?.[1] ?? null;
  } catch {
    slug = null;
  }
  if (!slug) throw new MifParseError(`Не удалось определить slug: ${productUrlRaw}`);
  const productUrl = `https://www.mann-ivanov-ferber.ru/catalog/product/${slug}/`;

  const category = getRecord(product, "category");
  const categoryName = getString(category, "name");
  const authors = uniqueStrings(
    getArray(product, "authors").map((item) => (isRecord(item) ? getString(item, "name") : null)),
  );

  const cover = getRecord(product, "cover");
  const coverPath = getString(cover, "large") ?? getString(cover, "small");
  const imageUrl = coverPath ? absoluteUrl("https://www.mann-ivanov-ferber.ru", coverPath) : null;

  const tagItems = uniqueStrings(
    getArray(getRecord(productFull, "tags"), "items").map((item) =>
      isRecord(item) ? getString(item, "title") : null,
    ),
  );

  const release = readReleaseParameters(getString(productFull, "releaseParameters"));
  const merchantSku = getNumber(product, "id");

  const formats = getRecord(product, "types");
  const offers: Array<{ format: string; offer: FormatOffer }> = [];
  for (const format of FORMAT_ORDER) {
    const offer = readFormat(formats[format]);
    if (offer) offers.push({ format, offer });
  }
  // Неизвестные форматы сверх трёх известных тоже забираем.
  for (const [format, raw] of Object.entries(formats)) {
    if ((FORMAT_ORDER as readonly string[]).includes(format)) continue;
    const offer = readFormat(raw);
    if (offer) offers.push({ format, offer });
  }

  const baseAttributes: Record<string, string> = {};
  if (authors.length > 0) baseAttributes["Автор"] = authors.join(", ");
  if (release.isbn) baseAttributes["ISBN"] = release.isbn;
  if (release.pages) baseAttributes["Количество страниц"] = release.pages;
  if (release.binding) baseAttributes["Переплет"] = release.binding;
  if (categoryName) baseAttributes["Категория"] = categoryName;

  const records: ProductRecord[] = [];
  const seenSku = new Set<string>();

  for (const { format, offer } of offers) {
    const final = offer.priceBase.final;
    if (final == null || final <= 0) continue; // нет цены — формат не продаётся
    const base = offer.priceBase.base;
    const oldPrice = base != null && base > final ? base : null;

    const isDigital = format !== "paperbook";
    // Аудит diffStock: числовой остаток пишем только для бумажных книг —
    // у цифровых форматов store отдаёт заглушку (stock: 1), которая не
    // является расходом физического склада.
    const stock = !isDigital && offer.stock != null ? Math.max(0, Math.trunc(offer.stock)) : null;
    const inStock = offer.isAvailable && (isDigital || (stock ?? 0) > 0);
    const stockLevel = isDigital ? null : paperbookStockLevel(stock ?? 0);

    const attributes: Record<string, string> = { ...baseAttributes };
    if (offer.fileTypes.length > 0) attributes["Форматы файлов"] = offer.fileTypes.join(", ");

    const tags = uniqueStrings([FORMAT_NAMES[format] ?? format, ...tagItems, categoryName])
      .map((tag) => tag.slice(0, 80))
      .slice(0, 30);

    let sku = `mif:${slug}:${format}`;
    if (seenSku.has(sku)) sku = `${sku}-${records.length + 1}`;
    seenSku.add(sku);

    records.push({
      external_id: `mif:${slug}`,
      sku,
      name: `${title}${FORMAT_SUFFIXES[format] ?? ""}`,
      brand: "МИФ",
      category: "books",
      url: productUrl,
      weight_g: null,
      price: final,
      old_price: oldPrice,
      in_stock: inStock,
      stock,
      stock_level: stockLevel,
      rating: null,
      reviews_count: null,
      tags,
      merchant_sku: merchantSku != null ? String(merchantSku) : null,
      rating_q: null,
      sourness: null,
      saturation: null,
      description_short: null,
      image_url: imageUrl,
      attributes: Object.keys(attributes).length > 0 ? attributes : null,
    });
  }

  if (records.length === 0) {
    // Карточка без продаваемых форматов (final = 0, снятые с продажи
    // переиздания) — нормальное состояние сайта, а не дефект парсинга:
    // пропускаем молча, чтобы не блокировать делистинг full-прогона.
    throw new ParseProductError("Нет форматов с ценой: " + productUrl);
  }
  return records;
}
