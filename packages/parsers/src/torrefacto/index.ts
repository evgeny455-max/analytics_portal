import * as cheerio from "cheerio";
import type { HtmlFetcher, ShopParser } from "../core/types";
import {
  TORREFACTO_CATEGORY_ROOTS,
  TORREFACTO_CATEGORY_ROOT_SET,
  TORREFACTO_ID,
  TORREFACTO_SUBCATEGORY_SLUGS,
  torrefactoBaseUrl,
} from "./constants";
import { parseTorrefactoProductPage } from "./product-page";

export interface TorrefactoParserOptions {
  baseUrl?: string;
}

function catalogProductUrls(html: string, baseUrl: string): string[] {
  const $ = cheerio.load(html);
  const base = new URL(baseUrl);
  const urls = new Set<string>();

  $("a[href]").each((_, element) => {
    const href = $(element).attr("href");
    if (!href) return;
    let parsed: URL;
    try {
      parsed = new URL(href, base);
    } catch {
      return;
    }
    if (parsed.hostname !== base.hostname) return;
    const segments = parsed.pathname.split("/").filter(Boolean);
    if (segments.length !== 3) return;
    const [root, category, slug] = segments;
    if (root !== "catalog" || !category || !slug) return;
    if (slug === "filter" || TORREFACTO_SUBCATEGORY_SLUGS.has(slug)) return;
    urls.add(`${parsed.origin}/catalog/${category}/${slug}/`);
  });

  return [...urls];
}

export class TorrefactoParser implements ShopParser {
  readonly id = TORREFACTO_ID;
  readonly baseUrl: string;

  constructor(
    private readonly fetcher: HtmlFetcher,
    options: TorrefactoParserOptions = {},
  ) {
    this.baseUrl = torrefactoBaseUrl(options.baseUrl);
  }

  /**
   * Discovery: главная + каталожные корни → 3-сегментные URL карточек.
   * Подкатегории и filter-страницы отбрасываются.
   */
  async discover(): Promise<string[]> {
    const home = await this.fetcher.get(`${this.baseUrl}/`);
    const urls = new Set<string>(catalogProductUrls(home.html, this.baseUrl));

    const $ = cheerio.load(home.html);
    const roots = new Set<string>(TORREFACTO_CATEGORY_ROOTS);
    $("a[href]").each((_, element) => {
      const href = $(element).attr("href");
      if (!href) return;
      let parsed: URL;
      try {
        parsed = new URL(href, this.baseUrl);
      } catch {
        return;
      }
      if (parsed.hostname !== new URL(this.baseUrl).hostname) return;
      const segments = parsed.pathname.split("/").filter(Boolean);
      if (segments.length === 2 && segments[0] === "catalog" && segments[1]) {
        const root = `/catalog/${segments[1]}/`;
        if (TORREFACTO_CATEGORY_ROOT_SET.has(root)) roots.add(root);
      }
    });

    for (const root of roots) {
      try {
        const response = await this.fetcher.get(`${this.baseUrl}${root}`);
        for (const url of catalogProductUrls(response.html, this.baseUrl)) urls.add(url);
      } catch {
        // Один недоступный раздел не должен ломать весь discovery.
      }
    }

    return [...urls].sort();
  }

  parseProduct(html: string, url: string) {
    return parseTorrefactoProductPage(html, url);
  }
}
