import type { HtmlFetcher } from "./types";

export interface RobotsRules {
  /** Правила `Allow:` группы `User-agent: *`. */
  allows: string[];
  /** Правила `Disallow:` группы `User-agent: *`. */
  disallows: string[];
}

/**
 * Минимальный разбор robots.txt (RFC 9309): берём правила группы
 * `User-agent: *`. Последовательные строки User-agent до первой директивы
 * относятся к одной группе; пустой `Disallow:` (разрешить всё) игнорируем.
 * Sitemap-строки и прочие директивы не важны для фильтра URL.
 */
export function parseRobotsRules(text: string): RobotsRules {
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.split("#")[0]!.trim());

  interface Group {
    agents: Set<string>;
    allows: string[];
    disallows: string[];
  }
  const groups: Group[] = [];
  let current: Group | null = null;

  for (const line of lines) {
    if (!line) continue;
    const userAgent = /^user-agent\s*:\s*(.+)$/i.exec(line);
    if (userAgent) {
      if (!current || current.allows.length > 0 || current.disallows.length > 0) {
        current = { agents: new Set(), allows: [], disallows: [] };
        groups.push(current);
      }
      current.agents.add(userAgent[1]!.trim().toLowerCase());
      continue;
    }
    const allow = /^allow\s*:\s*(\S.*)$/i.exec(line);
    if (allow && current) {
      current.allows.push(allow[1]!.trim());
      continue;
    }
    const disallow = /^disallow\s*:\s*(\S.*)$/i.exec(line);
    if (disallow && current) {
      current.disallows.push(disallow[1]!.trim());
    }
  }

  const star = groups.find((group) => group.agents.has("*"));
  return { allows: star?.allows ?? [], disallows: star?.disallows ?? [] };
}

/** RFC 9309: `*` — любой фрагмент, `$` в конце — якорь конца пути/запроса. */
function ruleToRegExp(rule: string): RegExp {
  let source = "^";
  for (let index = 0; index < rule.length; index += 1) {
    const ch = rule[index]!;
    if (ch === "*") {
      source += ".*";
      continue;
    }
    if (ch === "$" && index === rule.length - 1) {
      source += "$";
      continue;
    }
    source += ch.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(source);
}

/**
 * Разрешён ли URL по robots.txt. Побеждает самое длинное правило,
 * совпавшее с `pathname + search`; при равной длине — Allow.
 */
export function robotsAllowsUrl(url: URL, rules: RobotsRules): boolean {
  const target = url.pathname + url.search;
  let best: { allow: boolean; length: number } | null = null;

  for (const rule of rules.disallows) {
    if (!ruleToRegExp(rule).test(target)) continue;
    if (best == null || rule.length > best.length) {
      best = { allow: false, length: rule.length };
    }
  }
  for (const rule of rules.allows) {
    if (!ruleToRegExp(rule).test(target)) continue;
    if (best == null || rule.length >= best.length) {
      best = { allow: true, length: rule.length };
    }
  }
  return best?.allow ?? true;
}

export const EMPTY_ROBOTS_RULES: RobotsRules = { allows: [], disallows: [] };

/**
 * Загрузка robots.txt базового URL. Недоступность robots.txt не фатальна
 * (fail-open), но логируется: сравнивать фильтр не с чем.
 */
export async function loadRobotsRules(
  fetcher: HtmlFetcher,
  baseUrl: string,
  log?: (message: string) => void,
): Promise<RobotsRules> {
  let html: string;
  try {
    html = (await fetcher.get(`${baseUrl.replace(/\/+$/, "")}/robots.txt`)).html;
  } catch (error) {
    log?.(
      `robots.txt недоступен (${
        error instanceof Error ? error.message : String(error)
      }); фильтр URL пропущен`,
    );
    return EMPTY_ROBOTS_RULES;
  }
  return parseRobotsRules(html);
}
