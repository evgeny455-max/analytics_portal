import type { HtmlFetcher, ShopParser } from "../core/types";
import { MOYCHAY_ID, moychayBaseUrl } from "./constants";
import {
  getArray,
  getNumber,
  getRecord,
  getString,
  isRecord,
  parseInertiaPage,
} from "./inertia";
import { parseMoychayProductPage } from "./product-page";

export interface MoychayParserOptions {
  baseUrl?: string;
}

function productUrlsFromInertia(html: string, baseUrl: string): string[] {
  const page = parseInertiaPage(html);
  if (!page) return [];
  const catalog = getRecord(page.props, "catalog");
  const hosts = new Set([new URL(baseUrl).hostname]);

  return getArray(catalog, "products")
    .map((item) => (isRecord(item) ? getString(item, "url") : null))
    .filter((url): url is string => Boolean(url))
    .map((url) => {
      try {
        const absolute = new URL(url, baseUrl);
        return hosts.has(absolute.hostname) ? absolute.toString() : null;
      } catch {
        return null;
      }
    })
    .filter((url): url is string => Boolean(url));
}

function productUrlsFromHomeProps(html: string, baseUrl: string): string[] {
  const page = parseInertiaPage(html);
  if (!page) return [];
  const urls: string[] = [];
  for (const key of ["popularItems", "hitItems", "newItems", "faveItems"]) {
    for (const item of getArray(page.props, key)) {
      if (!isRecord(item)) continue;
      const url = getString(item, "url");
      if (!url) continue;
      try {
        urls.push(new URL(url, baseUrl).toString());
      } catch {
        // ignore
      }
    }
  }
  return urls;
}

export class MoychayParser implements ShopParser {
  readonly id = MOYCHAY_ID;
  readonly baseUrl: string;

  constructor(
    private readonly fetcher: HtmlFetcher,
    options: MoychayParserOptions = {},
  ) {
    this.baseUrl = moychayBaseUrl(options.baseUrl);
  }

  /**
   * Discovery: sitemap сломан, поэтому идём по дереву site_info.categories.
   * Верхнеуровневые категории запрашиваются с ?per=100, затем листаются
   * страницы через catalog.paging.next. Используется браузерный UA
   * (Scrapy запрещён robots.txt, но обычный браузерный обход разрешён).
   */
  async discover(): Promise<string[]> {
    const home = await this.fetcher.get(`${this.baseUrl}/`);
    const page = parseInertiaPage(home.html);
    if (!page) throw new Error("Мойчай: не найден Inertia data-page на главной");
    const siteInfo = getRecord(page.props, "site_info");
    const categories = getArray(siteInfo, "categories");

    const categoryUrls: string[] = [];
    for (const item of categories) {
      if (!isRecord(item)) continue;
      const url = getString(item, "url");
      if (url && url.startsWith("/catalog/")) categoryUrls.push(url);
    }

    const urls = new Set<string>(productUrlsFromHomeProps(home.html, this.baseUrl));

    for (const categoryUrl of [...new Set(categoryUrls)]) {
      let pageNumber: number | null = 1;
      let guard = 0;
      while (pageNumber != null && guard < 30) {
        guard += 1;
        const query = new URLSearchParams({ per: "100" });
        if (pageNumber > 1) query.set("page", String(pageNumber));
        const target = `${this.baseUrl}${categoryUrl}?${query.toString()}`;
        let response;
        try {
          response = await this.fetcher.get(target);
        } catch {
          break;
        }
        for (const url of productUrlsFromInertia(response.html, this.baseUrl)) urls.add(url);
        const parsed = parseInertiaPage(response.html);
        const catalog = getRecord(parsed?.props, "catalog");
        const paging = getRecord(catalog, "paging");
        const next = getNumber(paging, "next");
        pageNumber = next != null && next > pageNumber ? Math.trunc(next) : null;
      }
    }

    return [...urls].sort();
  }

  parseProduct(html: string, url: string) {
    return parseMoychayProductPage(html, url, this.baseUrl);
  }
}
