import * as cheerio from "cheerio";
import type { ProductRecord } from "@analytics/shared";
import type { HtmlFetcher, ShopParser } from "../core/types";
import { loadRobotsRules, robotsAllowsUrl } from "../core/robots";
import { TASTYCOFFEE_ID, TASTY_CATEGORY_SLUGS, tastyBaseUrl } from "./constants";
import { parseTastyProductPage } from "./product-page";

export interface TastyCoffeeParserOptions {
  baseUrl?: string;
}

export class TastyCoffeeParser implements ShopParser {
  readonly id = TASTYCOFFEE_ID;
  readonly baseUrl: string;

  constructor(
    private readonly fetcher: HtmlFetcher,
    options: TastyCoffeeParserOptions = {},
  ) {
    this.baseUrl = tastyBaseUrl(options.baseUrl);
  }

  /**
   * Список карточек — из sitemap.xml магазина.
   * Отбрасываем страницы коллекций/служебные (они не 2-сегментные),
   * парсятся только URL вида /<category>/<slug>. Карточки дополнительно
   * фильтруются по robots.txt (группа User-agent: *).
   */
  async discover(): Promise<string[]> {
    const robots = await loadRobotsRules(this.fetcher, this.baseUrl);
    const response = await this.fetcher.get(`${this.baseUrl}/sitemap.xml`);
    const $ = cheerio.load(response.html, { xmlMode: true });
    const allowedHost = new URL(this.baseUrl).hostname;
    const urls = new Set<string>();

    $("url > loc").each((_, element) => {
      const loc = $(element).text().trim();
      if (!loc) return;

      let parsed: URL;
      try {
        parsed = new URL(loc);
      } catch {
        return;
      }
      if (parsed.hostname !== allowedHost) return;

      const segments = parsed.pathname.split("/").filter(Boolean);
      if (segments.length !== 2) return;
      const [category, slug] = segments;
      if (!category || !slug || !TASTY_CATEGORY_SLUGS.includes(category)) return;

      const candidate = new URL(`${this.baseUrl}/${category}/${slug}`);
      if (!robotsAllowsUrl(candidate, robots)) return;

      urls.add(candidate.toString());
    });

    return [...urls].sort();
  }

  parseProduct(html: string, url: string): ProductRecord[] {
    return parseTastyProductPage(html, url);
  }
}
