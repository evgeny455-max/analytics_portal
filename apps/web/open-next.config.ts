import { defineCloudflareConfig } from "@opennextjs/cloudflare";

/**
 * BI-дашборд полностью динамический (D1 + приватный доступ), поэтому
 * ISR/R2-кэш не настраиваем. OpenNext будет рендерить страницы на каждый
 * запрос в Workers runtime.
 */
export default defineCloudflareConfig({});
