import { setTimeout as sleep } from "node:timers/promises";
import { fetch as undiciFetch, ProxyAgent, type Dispatcher } from "undici";
import type { FetchResult, HtmlFetcher } from "./types";

const DEFAULT_USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 " +
  "(KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";

export interface PoliteFetcherOptions {
  minDelayMs?: number;
  maxDelayMs?: number;
  maxRetries?: number;
  timeoutMs?: number;
  userAgent?: string;
  /** HTTP/SOCKS прокси (undici.ProxyAgent). В Workers не поддерживается. */
  proxyUrl?: string;
  /** Отключить паузы между запросами (только тесты на локальных фикстурах). */
  noDelay?: boolean;
  log?: (message: string) => void;
}

export class HttpError extends Error {
  constructor(
    readonly url: string,
    readonly status: number,
  ) {
    super(`HTTP ${status} для ${url}`);
    this.name = "HttpError";
  }
}

/**
 * Аудит M4: лимит размера ответа (враждебный/сломанный сайт не съест память).
 * 10 МБ: каталожные страницы Bitrix/Torrefacto бывают больше 5 МБ.
 */
const MAX_RESPONSE_BYTES = 10 * 1024 * 1024;

/**
 * Вежливый загрузчик: последовательные запросы, случайная пауза
 * между ними, ретраи с backoff, реалистичный User-Agent.
 */
export class PoliteFetcher implements HtmlFetcher {
  private readonly minDelayMs: number;
  private readonly maxDelayMs: number;
  private readonly maxRetries: number;
  private readonly timeoutMs: number;
  private readonly userAgent: string;
  private readonly noDelay: boolean;
  private readonly log?: (message: string) => void;
  private readonly dispatcher?: Dispatcher;
  private requestCount = 0;

  constructor(options: PoliteFetcherOptions = {}) {
    this.minDelayMs = options.minDelayMs ?? 500;
    this.maxDelayMs = options.maxDelayMs ?? 1500;
    this.maxRetries = options.maxRetries ?? 2;
    this.timeoutMs = options.timeoutMs ?? 30_000;
    this.userAgent = options.userAgent ?? DEFAULT_USER_AGENT;
    this.noDelay = options.noDelay ?? false;
    this.log = options.log;

    const proxyUrl = options.proxyUrl ?? process.env.PROXY_URL;
    if (proxyUrl) {
      this.dispatcher = new ProxyAgent(proxyUrl);
      this.log?.(`Используется прокси: ${new URL(proxyUrl).host}`);
    }
  }

  async get(url: string): Promise<FetchResult> {
    let lastError: Error | undefined;

    for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
      if (this.requestCount > 0 && !this.noDelay) {
        await this.delayBeforeRequest(attempt);
      }

      const startedAt = Date.now();
      try {
        const response = await undiciFetch(url, {
          headers: {
            "User-Agent": this.userAgent,
            Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
            "Accept-Language": "ru-RU,ru;q=0.9,en;q=0.8",
          },
          dispatcher: this.dispatcher,
          redirect: "follow",
          signal: AbortSignal.timeout(this.timeoutMs),
        });
        this.requestCount += 1;

        const status = response.status;
        const retryable = status === 429 || (status >= 500 && status <= 599);
        if (retryable && attempt < this.maxRetries) {
          lastError = new HttpError(url, status);
          this.log?.(`HTTP ${status}, повтор ${attempt + 1}/${this.maxRetries}: ${url}`);
          continue;
        }
        if (!response.ok) {
          throw new HttpError(url, status);
        }

        const contentLength = Number(response.headers.get("content-length") ?? "");
        if (Number.isFinite(contentLength) && contentLength > MAX_RESPONSE_BYTES) {
          throw new Error(
            `Ответ слишком большой: ${contentLength} байт (лимит ${MAX_RESPONSE_BYTES})`,
          );
        }

        // Аудит M4: потоковое чтение с капом MAX_RESPONSE_BYTES (10 МБ)
        let html: string;
        const body = response.body;
        if (body) {
          const reader = body.getReader();
          const decoder = new TextDecoder();
          let received = 0;
          let text = "";
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            received += value.byteLength;
            if (received > MAX_RESPONSE_BYTES) {
              await reader.cancel();
              throw new Error(
                `Ответ превысил ${MAX_RESPONSE_BYTES} байт для ${url}`,
              );
            }
            text += decoder.decode(value, { stream: true });
          }
          html = text + decoder.decode();
        } else {
          html = await response.text();
          if (html.length > MAX_RESPONSE_BYTES) {
            throw new Error(`Ответ превысил ${MAX_RESPONSE_BYTES} байт для ${url}`);
          }
        }

        return {
          url,
          status,
          html,
          fetchedAt: new Date().toISOString(),
          durationMs: Date.now() - startedAt,
        };
      } catch (error) {
        lastError = error instanceof Error ? error : new Error(String(error));
        const isAbort = lastError.name === "TimeoutError" || lastError.name === "AbortError";
        if (isAbort && attempt < this.maxRetries) {
          this.log?.(`Таймаут, повтор ${attempt + 1}/${this.maxRetries}: ${url}`);
          continue;
        }
        if (lastError instanceof HttpError) {
          throw lastError;
        }
        if (attempt >= this.maxRetries) {
          break;
        }
        this.log?.(`Ошибка сети, повтор ${attempt + 1}/${this.maxRetries}: ${lastError.message}`);
      }
    }

    throw lastError ?? new Error(`Не удалось загрузить ${url}`);
  }

  get requests(): number {
    return this.requestCount;
  }

  private async delayBeforeRequest(attempt: number): Promise<void> {
    const base = this.minDelayMs + Math.random() * Math.max(0, this.maxDelayMs - this.minDelayMs);
    const backoff = attempt > 0 ? 1000 * 2 ** (attempt - 1) : 0;
    const jitter = Math.random() * 300;
    await sleep(base + backoff + jitter);
  }
}
