import { registerParser } from "./core/registry";
import { MoychayParser } from "./moychay";
import { TastyCoffeeParser } from "./tastycoffee";
import { TorrefactoParser } from "./torrefacto";

registerParser("tastycoffee", (fetcher) => new TastyCoffeeParser(fetcher));
registerParser("torrefacto", (fetcher) => new TorrefactoParser(fetcher));
registerParser("moychay", (fetcher) => new MoychayParser(fetcher));

export { PoliteFetcher, HttpError } from "./core/polite-fetch";
export { createParser, listParserIds, registerParser } from "./core/registry";
export { ParseProductError } from "./core/errors";
export {
  EMPTY_ROBOTS_RULES,
  loadRobotsRules,
  parseRobotsRules,
  robotsAllowsUrl,
  type RobotsRules,
} from "./core/robots";
export { TastyCoffeeParser } from "./tastycoffee";
export { TorrefactoParser } from "./torrefacto";
export { TorrefactoParseError } from "./torrefacto/product-page";
export { MoychayParser } from "./moychay";
export { MoychayParseError } from "./moychay/product-page";
export * from "./core/types";
export type { TastyProduct } from "./tastycoffee/nuxt-payload";
