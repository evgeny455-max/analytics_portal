# Analytics Portal — аналитика e-commerce (MVP)

Сервис ежедневной аналитики товаров интернет-магазинов: цены, скидки,
наличие, рейтинг, отзывы, история и сводки по периодам.
Первый пилот — **Tasty Coffee** (`https://shop.tastycoffee.ru`).

Стек: Cloudflare Pages (Next.js 15 + `@cloudflare/next-on-pages`), Cloudflare D1
(SQLite), отдельный Worker с Cron Triggers для rollup, GitHub Actions для
ежедневного парсинга. Выполнены **этапы 1–3**.

## Структура

```
apps/
  web/                  Next.js App Router на Pages
    app/                layout, статическая главная, /api/ingest, /api/health
    lib/                d1, auth (SHA-256), ingest (SCD-2, снимки, теги)
    components/ui/      shadcn-компоненты
    wrangler.toml       binding DB + путь к миграциям
  worker/               Cron Worker (та же D1)
    src/index.ts        scheduled: daily / weekly
    src/d1.ts           D1Executor
    wrangler.toml       crons + binding DB
packages/
  shared/               zod-контракты, теги, периоды
  db/                   migrations + rollup-логика (executor, day/period, freshness)
  parsers/              tastycoffee (NUXT_DATA + JSON-LD + cheerio)
scripts/
  parse-tastycoffee.ts
  ingest.ts             отправка в /api/ingest (файл или парсер, чанки)
  rollup.ts             ручной rollup/backfill локальной D1
  build-web.mjs         сборка Pages (обход Windows-ограничений)
.github/workflows/ingest.yml
docs/
  deploy.md             пошаговый деплой на Cloudflare + секреты
  architecture/adapter-notes.md
```

## Быстрый старт

Требования: Node.js ≥ 20, pnpm ≥ 10, интернет. На Windows для сборки нужен
Git Bash — `scripts/build-web.mjs` добавляет его в PATH сам.

```bash
pnpm install
pnpm db:migrate:local               # схема в apps/web/.wrangler

pnpm web:build
pnpm web:preview                    # http://localhost:8788
```

В другом терминале:

```bash
# данные
pnpm ingest --file out/classic-coffee.json --token dev-ingest-token

# свертка локальной D1
pnpm rollup --from 2026-12-04 --to 2026-12-05

# cron-воркер на общей локальной D1 (тест scheduled)
pnpm worker:dev
curl "http://127.0.0.1:8787/__scheduled?cron=0%201%20*%20*%20*"
```

Локальный токен: `apps/web/.dev.vars` (`dev-ingest-token`).

## API

```
POST /api/ingest     # Bearer INGEST_TOKEN, чанки ≤500 SKU, идемпотентно
GET  /api/health     # счетчики D1 + последний ingest
```

Детали контракта, SCD-2, делистинга (`full` + `is_final`) — в README этапа 2
и `docs/deploy.md`.

## Rollup и cron

**Уровень A** (`day`): сырые снимки дня → метрики по scope
(`shop`, `category`, `brand`): `avg/min/max_price`, `in_stock_pct`,
`discount_sku_pct`, `avg_rating`, `reviews_total`.

**Уровень B** (`month`, `quarter`, `year`): только из дневных сводок
(не из сырых снимков) — экономия чтений D1. Взвешенные средние,
`price_start/end`, `reviews_delta`, `rating_delta`.

Cron-воркер (`apps/worker`):

| Расписание (UTC) | MSK | Задачи |
|---|---|---|
| `0 1 * * *` | 04:00 | freshness (failed в `ingest_runs`, если успешного ingest > 26 ч), diff-stock, rollup day (вчера/сегодня) + текущий month |
| `0 2 * * SUN` | вс 05:00 | rollup текущего и предыдущего quarter/year из дневных сводок |

Проверено на копии локальной D1: freshness записал `failed`-строку (116 ч),
daily создал day/month, weekly — quarter/year.

Контрольные метрики на реальных данных (8 SKU, 2026-12-04):

| Метрика | Значение |
|---|---|
| `avg_price` | 1670.25 |
| `in_stock_pct` | 75.0 |
| `discount_sku_pct` | 50.0 |
| `avg_rating` | 4.725 |
| `reviews_delta` (месяц, +синтетический день) | +800 |
| Дубликаты `(scope, period)` | нет |

## GitHub Actions

`.github/workflows/ingest.yml`:

- cron `0 23 * * *` UTC = **02:00 MSK**;
- `workflow_dispatch` с опциональным `limit` (пусто = полный прогон);
- секреты: `INGEST_URL`, `INGEST_TOKEN`, опционально `PROXY_URL`;
- `concurrency`, чтобы прогоны не пересекались.

## Команды

| Команда | Назначение |
|---|---|
| `pnpm parse:tastycoffee --limit N` | Парсинг N карточек в JSON |
| `pnpm ingest --file <json>` | Отправить JSON в `/api/ingest` |
| `pnpm ingest --limit N` / `--all` | Парсить и отправить / полный прогон |
| `pnpm rollup --from ... --to ...` | Rollup/backfill локальной D1 |
| `pnpm worker:dev` | Cron-воркер на общей локальной D1 |
| `pnpm worker:deploy` | Деплой cron-воркера |
| `pnpm db:migrate:local` | Миграции локальной D1 |
| `pnpm db:query:local --command "..."` | SQL к локальной D1 |
| `pnpm db:reset:local` | Пересоздать локальную D1 |
| `pnpm web:build` / `pnpm web:preview` | Сборка и запуск Pages |
| `pnpm typecheck` | Типы root + web + worker |

## Важное ограничение (этап 4)

Локальная сборка `next-on-pages` не рендерит **динамические** App Router-страницы
(RSC-манифест). Поэтому главная — статическая, а серверная часть этапа 2 —
edge-API. Для динамического SSR/SEO на этапе 4 планируется миграция на
`@opennextjs/cloudflare`. Детали: `docs/architecture/adapter-notes.md`.

## Этапы

1. ✅ Monorepo, схема D1, парсер, CLI.
2. ✅ Pages + `/api/ingest` + CLI + e2e (идемпотентность, SCD-2, делистинг).
3. ✅ Cron-воркер (rollup/freshness/diff-stock), CLI rollup, GitHub Actions.
4. Публичный SEO-фронтенд + миграция на OpenNext для SSR.
5. Анонимный Access Token (SHA-256 + HMAC-cookie), дашборд, Passkeys.

Деплой: `docs/deploy.md`. Данные парсера: `docs/parsers/tastycoffee.md`.
