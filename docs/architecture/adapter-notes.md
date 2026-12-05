# Заметки по адаптеру Cloudflare Pages (next-on-pages)

Дата: 2026-12-05. Контекст: локальная Windows-сборка `apps/web`.

## Итог

- `POST /api/ingest`, `GET /api/health` (edge-функции) и статические страницы работают.
- **Динамический App Router-рендеринг (RSC) падает** в собранном Pages-воркере:
  `Error: Could not find the module "NNNN" in the React Server Consumer Manifest`.
- `@cloudflare/next-on-pages` находится в maintenance (pnpm предупреждает о deprecated).
  Для динамического SSR в 2026 рекомендуется `@opennextjs/cloudflare` (Workers + static assets).

## Что пробовали (все комбинации дали ту же ошибку)

| Вариант | Результат |
|---|---|
| Next 15.5.2 + React 19.1.0 + Vercel 47.0.4 | RSC manifest error |
| Next 15.5.2 + React 19.3.1 | RSC manifest error |
| Next 15.3.5 + React 19.1.0 / 19.3.1 | RSC manifest error |
| Vercel CLI 68.6.0 вместо 47.0.4 | RSC manifest error |
| Симлинки → junction'ы (Windows shim) | RSC manifest error |
| Симлинки → полное копирование каталогов | RSC manifest error |
| `--disableChunksDedup` | RSC manifest error |
| `compatibility_flags = ["nodejs_compat"]` | RSC manifest error |
| Минимальная server-страница без импортов и D1 | RSC manifest error |

Ошибка не зависит от содержимого страницы: ломается сам runtime RSC в
собранном Pages-воркере.

## Почему так вышло на Windows

1. `next-on-pages` вызывает Vercel CLI; на Windows без Developer Mode
   создание symlink'ов падает (`EPERM`). Пришлось добавить shim
   (`scripts/vercel-symlink-shim.cjs`), который заменяет симлинки.
2. Vercel CLI в `pnpm dlx` тянет версию 68.x (адаптер рассчитан на ≤47),
   поэтому сборка разбита на два шага с локальным `vercel@47.0.4`
   (`scripts/build-web.mjs`).
3. Даже при успешной сборке RSC-манифест в бандле не соответствует
   идентификаторам модулей. Вероятно, это ограничение самого
   `next-on-pages@1.13.16` при работе с App Router Next 15 (адаптер
   разрабатывался в эпоху Next 13/14/Pages Router).

## Что делать на этапе 4 (динамический SSR/SEO)

Рекомендуемый вариант — **перейти на `@opennextjs/cloudflare`**:
- официальный актуальный адаптер Next.js для Cloudflare Workers;
- полноценный App Router/RSC, ISR, `getCloudflareContext()` для D1;
- деплой: Workers + static assets (Pages для новых проектов Cloudflare
  считает legacy);
- локальный запуск: `wrangler dev` (вместо `wrangler pages dev`).

Альтернатива — сначала прогнать текущую сборку в Linux CI (GitHub Actions):
там создаются настоящие symlink'и, и поведение `next-on-pages` может
отличаться. Но для долгосрочного проекта миграция на OpenNext выглядит
правильнее.

## Временное решение в этом этапе

Главная страница сделана **статической** (prerender), без runtime-RSC:
она отдается как обычный HTML и не задействует сломанный RSC-рендерер.
API-роуты (`/api/ingest`, `/api/health`) — edge-функции и работают штатно.
