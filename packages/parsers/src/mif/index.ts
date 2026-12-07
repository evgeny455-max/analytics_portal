import type { HtmlFetcher, ShopParser } from "../core/types";
import { loadRobotsRules, robotsAllowsUrl } from "../core/robots";
import { MIF_ID, mifBaseUrl } from "./constants";
import { parseMifProductPage } from "./product-page";

export interface MifParserOptions {
  baseUrl?: string;
}

interface NextData {
  buildId?: unknown;
  locale?: unknown;
}

/** __NEXT_DATA__ SSG-оболочки: buildId и locale для URL данных карточки. */
function readNextData(html: string): NextData | null {
  const raw = /<script id="__NEXT_DATA__" type="application\/json">([\s\S]*?)<\/script>/.exec(
    html,
  )?.[1];
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (typeof parsed === "object" && parsed !== null) return parsed as NextData;
  } catch {
    // битанный JSON — обработает вызывающий код
  }
  return null;
}

function productSlugsFromSitemap(xml: string, baseUrl: string): string[] {
  const host = new URL(baseUrl).hostname;
  const slugs = new Set<string>();
  for (const match of xml.matchAll(/<loc>\s*([^<]+?)\s*<\/loc>/g)) {
    const raw = match[1] ?? "";
    let url: URL;
    try {
      url = new URL(raw);
    } catch {
      continue;
    }
    if (url.hostname !== host) continue;
    if (url.search) continue; // robots.txt: Disallow: *?
    const slug = /^\/catalog\/product\/([^/]+)\/?$/.exec(url.pathname)?.[1];
    if (slug) slugs.add(slug);
  }
  return [...slugs].sort();
}

/**
 * Издательство МИФ (mann-ivanov-ferber.ru).
 *
 * Карточки — Next.js SSG с fallback: HTML отдаёт только оболочку загрузки,
 * реальные данные лежат в `/_next/data/<buildId>/<locale>/catalog/product/
 * <slug>.json` (storeSnapshot.productCardStore.product.baseData + форматы
 * paperbook/ebook/audiobook). Поэтому discover() возвращает data-URL,
 * а не адреса страниц: CLI скачивает именно JSON.
 *
 * buildId меняется с каждым деплоем сайта. Аудит 1.3: раньше он читался
 * один раз в discover() и запекался во все ~6,5 тыс. URL — деплой
 * посреди прогона оставлял хвост каталога на 404 (full-прогон деградировал
 * в partial, делистинг отменялся). Теперь buildId хранится в инстансе,
 * обновляется с главной и пересобирает data-URL через on404Retry —
 * один рефреш на прогон, мертвые карточки после него не дублируют запросы.
 *
 * robots.txt (проверено 2026-12-07): `Disallow: *?` — карточки без
 * query-параметров разрешены; sitemap.xml (~6,5 тыс. /catalog/product/*)
 * фильтруется через robotsAllowsUrl. См. docs/parsers/mif.md.
 */
export class MifParser implements ShopParser {
  readonly id = MIF_ID;
  readonly baseUrl: string;

  private buildId: string | null = null;
  private locale = "";
  private refreshedOnce = false;

  constructor(
    private readonly fetcher: HtmlFetcher,
    options: MifParserOptions = {},
  ) {
    this.baseUrl = mifBaseUrl(options.baseUrl);
  }

  async discover(): Promise<string[]> {
    const robots = await loadRobotsRules(this.fetcher, this.baseUrl);

    // buildId меняется с каждым деплоем сайта — читаем из оболочки главной.
    await this.refreshBuildId();

    const sitemap = await this.fetcher.get(`${this.baseUrl}/sitemap.xml`);
    const slugs = productSlugsFromSitemap(sitemap.html, this.baseUrl).filter((slug) => {
      try {
        return robotsAllowsUrl(
          new URL(`/catalog/product/${slug}/`, this.baseUrl),
          robots,
        );
      } catch {
        return false;
      }
    });
    if (slugs.length === 0) {
      throw new Error("МИФ: sitemap.xml не содержит карточек /catalog/product/*");
    }

    return slugs.map((slug) => this.dataUrlFor(slug));
  }

  parseProduct(html: string, url: string) {
    return parseMifProductPage(html, url);
  }

  /**
   * Аудит 1.3: 404 на `_next/data` посреди прогона = выкатили новый
   * деплой (buildId сменился). Один раз за прогон обновляем buildId
   * с главной и пересобираем URL карточки. Если URL уже собран с
   * актуальным buildId — карточка мертва, ретрай бессмыслен (null).
   */
  async on404Retry(url: string): Promise<string | null> {
    const slug = /\/_next\/data\/[^/]+(?:\/[^/]*)?\/catalog\/product\/([^/.]+)\.json$/.exec(
      url,
    )?.[1];
    if (!slug || !this.buildId) return null;

    if (!this.refreshedOnce) {
      try {
        await this.refreshBuildId();
      } catch {
        return null;
      }
      this.refreshedOnce = true;
    }

    const rebuilt = this.dataUrlFor(slug);
    return rebuilt === url ? null : rebuilt;
  }

  private dataUrlFor(slug: string): string {
    const localePath = this.locale ? `/${this.locale}` : "";
    return `${this.baseUrl}/_next/data/${this.buildId}${localePath}/catalog/product/${slug}.json`;
  }

  /** buildId и locale из __NEXT_DATA__ главной; бросает ошибку без buildId. */
  async refreshBuildId(): Promise<void> {
    const home = await this.fetcher.get(`${this.baseUrl}/`);
    const next = readNextData(home.html);
    const buildId = typeof next?.buildId === "string" ? next.buildId : null;
    if (!buildId) {
      throw new Error("МИФ: не найден buildId в __NEXT_DATA__ главной страницы");
    }
    this.buildId = buildId;
    this.locale = typeof next?.locale === "string" ? next.locale : "";
  }
}
