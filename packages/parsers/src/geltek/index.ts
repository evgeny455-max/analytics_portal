import type { HtmlFetcher, ShopParser } from "../core/types";
import { loadRobotsRules, robotsAllowsUrl, type RobotsRules } from "../core/robots";
import { GELTEK_ID, geltekBaseUrl } from "./constants";
import { parseGeltekProductPage } from "./product-page";

export interface GeltekParserOptions {
  baseUrl?: string;
}

function productUrlsFromSitemap(xml: string, baseUrl: string): string[] {
  const host = new URL(baseUrl).hostname;
  const urls = new Set<string>();
  for (const match of xml.matchAll(/<loc>\s*([^<]+?)\s*<\/loc>/g)) {
    const raw = match[1] ?? "";
    let url: URL;
    try {
      url = new URL(raw);
    } catch {
      continue;
    }
    if (url.hostname !== host) continue;
    if (url.search) continue; // robots.txt: Disallow: /*?
    if (!/^\/catalog\/product\/[^/]+\/?$/.test(url.pathname)) continue;
    urls.add(url.toString());
  }
  return [...urls].sort();
}

/**
 * Гельтек (geltek.ru) — профессиональная косметика.
 *
 * Discovery: товарный sitemap sitemap-iblock-25.xml (раздел «Косметика»,
 * ~380 карточек /catalog/product/*). robots.txt (проверено 2026-12-07)
 * запрещает URL с query-параметрами (правило «Disallow: *?»), а также
 * разделы /eng/, /filter/ и /horeca/ — карточки без query разрешены
 * и дополнительно прогоняются через robotsAllowsUrl.
 * См. docs/parsers/geltek.md.
 */
export class GeltekParser implements ShopParser {
  readonly id = GELTEK_ID;
  readonly baseUrl: string;

  constructor(
    private readonly fetcher: HtmlFetcher,
    options: GeltekParserOptions = {},
  ) {
    this.baseUrl = geltekBaseUrl(options.baseUrl);
  }

  async discover(): Promise<string[]> {
    const robots = await loadRobotsRules(this.fetcher, this.baseUrl);

    const sitemap = await this.fetcher.get(`${this.baseUrl}/sitemap-iblock-25.xml`);
    let urls = productUrlsFromSitemap(sitemap.html, this.baseUrl);

    urls = urls.filter((url) => {
      try {
        return robotsAllowsUrl(new URL(url), robots);
      } catch {
        return false;
      }
    });

    if (urls.length === 0) {
      throw new Error("Гельтек: sitemap-iblock-25.xml не содержит карточек /catalog/product/*");
    }
    return urls;
  }

  parseProduct(html: string, url: string) {
    return parseGeltekProductPage(html, url);
  }
}
