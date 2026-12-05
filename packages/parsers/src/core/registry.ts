import type { HtmlFetcher, ShopParser } from "./types";

export type ParserFactory = (fetcher: HtmlFetcher) => ShopParser;

const factories = new Map<string, ParserFactory>();

export function registerParser(id: string, factory: ParserFactory): void {
  factories.set(id, factory);
}

export function createParser(id: string, fetcher: HtmlFetcher): ShopParser {
  const factory = factories.get(id);
  if (!factory) {
    throw new Error(`Парсер "${id}" не зарегистрирован. Доступны: ${[...factories.keys()].join(", ")}`);
  }
  return factory(fetcher);
}

export function listParserIds(): string[] {
  return [...factories.keys()];
}
