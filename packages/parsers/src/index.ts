import { registerParser } from "./core/registry";
import { TastyCoffeeParser } from "./tastycoffee";

registerParser("tastycoffee", (fetcher) => new TastyCoffeeParser(fetcher));

export { PoliteFetcher, HttpError } from "./core/polite-fetch";
export { createParser, listParserIds, registerParser } from "./core/registry";
export { ParseProductError } from "./tastycoffee/product-page";
export { TastyCoffeeParser } from "./tastycoffee";
export * from "./core/types";
export type { TastyProduct } from "./tastycoffee/nuxt-payload";
