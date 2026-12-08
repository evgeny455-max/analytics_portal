# Analytics Portal — BI-дашборд e-commerce (MVP)

Сервис ежедневной аналитики товаров интернет-магазинов: цены, скидки,
наличие, рейтинг, отзывы, история и сводки по периодам.
Пилотные магазины: **Tasty Coffee** (`https://shop.tastycoffee.ru`),
**Torrefacto** (`https://torrefacto.ru`) и **Мойчай** (`https://moychay.ru`).

Стек: **Cloudflare Workers + Static Assets** (Next.js 15 App Router через
`@opennextjs/cloudflare`), Cloudflare D1 (SQLite), отдельный Worker с Cron
Triggers для rollup, GitHub Actions для ежедневного парсинга.
Выполнены **этапы 1–5**.

## Структура

```
apps/
  web/                  Next.js App Router на Cloudflare Workers (OpenNext)
    app/                дашборд, /login, /products/[sku], /api/ingest, /api/health
    components/         shadcn-подобные UI, Recharts, TanStack Table
    lib/queries/        SQL-слой дашборда, товаров и справочников
    lib/                D1, auth, подписанная сессия, форматирование
    middleware.ts       мастер-пароль на время обкатки
    wrangler.toml       Worker + D1 binding + migrations_dir
    open-next.config.ts конфиг OpenNext
  worker/               Cron Worker (та же D1)
    src/index.ts        scheduled: daily (только дневной rollup)
packages/
  shared/               zod-контракты, теги, TTL-кэш, агрегация диапазона дат
  db/                   migrations + rollup-логика (executor, day rollup, freshness)
  parsers/              tastycoffee (NUXT_DATA + JSON-LD), torrefacto (microdata),
                        moychay (Inertia.js + числовые остатки)
data/legal/             открытое досье юрлица (обновляется скриптом)
scripts/
  parse-tastycoffee.ts
  ingest.ts             отправка в /api/ingest (файл или парсер, чанки)
  ingest-state.ts       дельта-кэш SKU для GitHub Actions (.json.gz)
  rollup.ts             ручной дневной rollup/backfill локальной D1
  update-legal-info.ts  обновление shops.legal_info
  opennext.mjs          запуск OpenNext с Windows-обходом symlink EPERM
docs/
  deploy.md             деплой Worker/D1/секретов + напоминания
  architecture/adapter-notes.md
```

## Быстрый старт

Требования: Node.js ≥ 20, pnpm ≥ 10, интернет. На Windows без Developer Mode
сборка идёт через `scripts/opennext.mjs` + shim симлинков; hoisted-раскладка
pnm зафиксирована в `pnpm-workspace.yaml` (`nodeLinker: hoisted`).

```bash
pnpm install
pnpm db:migrate:local               # схема в apps/web/.wrangler

# локальные секреты (файл .dev.vars, gitignored)
# INGEST_TOKEN=dev-ingest-token
# SESSION_SECRET=dev-session-secret
# ADMIN_PASSWORD=dev-admin-password

pnpm web:build
pnpm web:preview                    # http://localhost:8787
```

Вход в дашборд — по `ADMIN_PASSWORD` (по умолчанию локально
`dev-admin-password`). Публично доступны только `/api/ingest`, `/api/health`
и `/login`; остальные страницы требуют подписанную HttpOnly-cookie.

В другом терминале:

```bash
# данные
pnpm ingest --file out/classic-coffee.json --token dev-ingest-token
pnpm ingest --shop torrefacto --limit 5 --token dev-ingest-token
pnpm ingest --shop moychay --limit 5 --token dev-ingest-token

# свертка локальной D1 (обязательна после изменения rollup)
pnpm rollup --from 2026-12-05 --to 2026-12-06

# досье юрлица (локально / прод)
pnpm legal:update
pnpm legal:update:remote

# cron-воркер на общей локальной D1 (тест scheduled)
pnpm worker:dev
curl "http://127.0.0.1:8787/__scheduled?cron=0%201%20*%20*%20*"
```

## API

```
POST /api/ingest     # Bearer INGEST_TOKEN, чанки ≤500 SKU, идемпотентно
GET  /api/health     # счетчики D1 + последний ingest
```

`/api/ingest` и `/api/health` остаются публичными в middleware: ingest защищён
Bearer-токеном, health не содержит чувствительных данных и кэшируется на edge.

## Rollup и cron

**Уровень A** (`day`): сырые снимки дня → метрики по scope
(`shop`, `category`, `brand`, `region`, `caffeine`, `roast`, `processing`)
и по пулу наличия (`stock_filter`: `all` / `in_stock` / `out_of_stock`):
`avg/min/max_price`, `avg_price_per_kg`, `in_stock_pct`, `discount_sku_pct`,
`avg_rating`, `reviews_total`, `sales_estimate`, `sales_gmv_estimate`.

- `reviews_total` считается по уникальным `(shop_id, external_id)` через
  `MAX(reviews_count)` — отзывы не дублируются между фасовками.
- `avg_price_per_kg = AVG(price * 1000 / weight_g)` для весовых SKU.
- `sales_estimate` / `sales_gmv_estimate` — реальный расход числовых остатков
  (Мойчай) и его рублевая оценка; движение пишется один раз на external_id.

- `region`, `caffeine`, `roast`, `processing` строятся из JSON
  `products.attributes` (миграции 0003–0004), только кофе.
- `processing` — нормализованный «Способ обработки»: Мытый / Натуральный /
  Хани / Анаэробный / Смесь / Без кофеина (EA).
- D1 не поддерживает больше 5 terms в compound SELECT, поэтому day-срез
  считается двумя запросами (5 + 2 terms).

**Уровень B удалён.** `month` / `quarter` / `year` больше не материализуются:
дашборд читает дневные строки за выбранный интервал (≤365 + базовая строка)
и агрегирует их на лету (`packages/shared/src/range.ts`). Суммы — для
`sales_*` и `reviews_delta`; взвешенные средние по `product_count` — для
цен, скидок, наличия и рейтинга; `price_change_pct` / `rating_delta` —
разница последнего и первого дня.

Cron-воркер (`apps/worker`) — единственное расписание:

| Расписание (UTC) | MSK | Задачи |
|---|---|---|
| `30 3 * * *` | 06:30 | freshness, diff-stock, rollup day (окно 3 дня), ротация `ingest_runs` за 30 дней |

## BI-дашборд

- **Control bar:** магазин, разрез (магазин / категория / регион / кофеин /
  обжарка / способ обработки), значение, пул наличия
  (**Все / В наличии / Out of stock**), пресеты интервала
  (1 / 7 / 30 / 90 / 365 дней) и календарные даты `from`–`to`.
- **KPI (2 × 4):** SKU на последний день, наличие, средняя цена и **цена за
  1 кг**, доля и глубина скидок, рейтинг, прирост отзывов, GMV (для Мойчая —
  точные продажи по остаткам `sales_gmv_estimate`, иначе модель
  `reviews_delta × 50…85 ед. × средняя цена`), интервал.
- **Справочники фильтров** (категории, теги, кофейные магазины, значения
  разрезов) кэшируются в памяти изолята Worker на **1 час**, поэтому
  переключение дат не читает D1 повторно.
- **Графики Recharts:** цена + цена за 1 кг + скидки; наличие + активные SKU;
  отзывы + рейтинг; GMV-коридор «От — До» или реальные продажи по остаткам;
  мультилинейный график динамики по всем значениям разреза (топ-8 регионов)
  с переключателем метрики, включая цену за 1 кг.
- **TanStack Table:** серверные поиск/фильтры (категория, наличие, тег,
  Q-грейдер, обжарка, обработка, регион), сортировка и пагинация
  с выбором 10 / 20 / 50 / 100 строк (по умолчанию 10).
  Переход в `/products/[sku]` — история цены/отзывов и все `attributes`.
- **Карточка юрлица:** `shops.legal_info` (ИНН, ОГРН, КПП, ОКВЭД, адрес,
  выручка/чистая прибыль по годам, арбитражи, ФССП, надежность).

## Безопасность обкатки

- `middleware.ts` проверяет HMAC-SHA256 подпись cookie `ap_session`
  (`SESSION_SECRET`), TTL 12 часов.
- Пароль сравнивается через SHA-256 + constant-time (`ADMIN_PASSWORD`).
- Cookie `HttpOnly`, `SameSite=Lax`, `Secure` вне localhost.
- `app/robots.ts` временно закрывает индексацию (`Disallow: /`) с
  комментарием, как открыть публичные SEO-страницы при релизе.

## Команды

| Команда | Назначение |
|---|---|
| `pnpm parse:tastycoffee --limit N` | Парсинг N карточек в JSON |
| `pnpm ingest --file <json>` | Отправить JSON в `/api/ingest` |
| `pnpm ingest --shop <slug> --limit N` | Парсить магазин (tastycoffee / torrefacto / moychay) |
| `pnpm ingest --shop <slug> --all` | Полный прогон магазина |
| `pnpm ingest ... --state-file .cache/state-<shop>.json.gz` | Дельта-кэш SKU (неизменное не отправляется) |
| `pnpm ingest ... --force-full` | Игнорировать дельта-кэш |
| `pnpm rollup --from ... --to ...` | Дневной rollup/backfill локальной D1 |
| `pnpm legal:update[:remote]` | Обновить досье юрлица из `data/legal` |
| `pnpm worker:dev` | Cron-воркер на общей локальной D1 |
| `pnpm worker:deploy` | Деплой cron-воркера |
| `pnpm db:migrate:local` / `:remote` | Миграции D1 |
| `pnpm db:query:local --command "..."` | SQL к локальной D1 |
| `pnpm db:reset:local` | Пересоздать локальную D1 |
| `pnpm web:build` / `web:preview` / `web:deploy` | OpenNext build / preview / deploy |
| `pnpm typecheck` | Типы root + web + worker |

## Этапы

1. ✅ Monorepo, схема D1, парсер, CLI.
2. ✅ Pages + `/api/ingest` + CLI + e2e (идемпотентность, SCD-2, делистинг).
3. ✅ Cron-воркер (rollup/freshness/diff-stock), CLI rollup, GitHub Actions.
4. ✅ Миграция на OpenNext/Workers, BI-дашборд, срез `processing`,
   `stock_filter`, досье юрлица, мастер-пароль.
5. ✅ Torrefacto и Мойчай, дедупликация отзывов по external_id,
   цена за 1 кг, реальные продажи по остаткам.
6. Анонимный Access Token, публичный SEO-фронтенд, Passkeys.

Деплой: `docs/deploy.md`. Данные парсера: `docs/parsers/tastycoffee.md`.
