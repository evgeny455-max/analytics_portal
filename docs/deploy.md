# Деплой Analytics Portal на Cloudflare

Пошаговая инструкция для продакшена: D1, Worker с Next.js (`@opennextjs/cloudflare`),
cron-воркер и GitHub Actions. Локальные команды — в `README.md`.

> `apps/web` больше не использует `@cloudflare/next-on-pages`. Приложение
> собирается в Worker + Static Assets через OpenNext. Старые Pages-команды
> (`wrangler pages deploy`, `pages secret put`) не применяются.

## 0. Предварительно

```bash
pnpm install
wrangler login
```

Нужны: аккаунт Cloudflare, домен/поддомен (опционально), GitHub-репозиторий.

## 1. Создать прод-D1 и применить схему

Если база уже создана — пропустите `create`, но проверьте `database_id`.

```bash
wrangler d1 create analytics-db
```

Команда выведет `database_id`. Подставьте его в **оба** конфига:

- `apps/web/wrangler.toml` → `[[d1_databases]].database_id`
- `apps/worker/wrangler.toml` → `[[d1_databases]].database_id`

Применить все миграции (включая `0004_processing_and_legal.sql`,
`0005_stock_filter.sql`, `0006_multi_shop_and_per_kg.sql` и
`0007_sales_gmv_estimate.sql`):

```bash
pnpm db:migrate:remote
# = wrangler d1 migrations apply analytics-db --remote -c apps/web/wrangler.toml
```

Проверить:

```bash
pnpm db:query:remote --command "SELECT name FROM d1_migrations ORDER BY id"
pnpm db:query:remote --command "SELECT slug, json_extract(legal_info, '$.primary_entity') FROM shops"
```

## 2. Секреты Worker

`INGEST_TOKEN` — тот же, что в GitHub Secrets (случайная строка ≥ 32 символов).
`SESSION_SECRET` — ключ HMAC для cookie `ap_session` (случайная строка ≥ 32 символов).
`ADMIN_PASSWORD` — мастер-пароль для входа в дашборд на время обкатки.

```bash
wrangler secret put INGEST_TOKEN -c apps/web/wrangler.toml
wrangler secret put SESSION_SECRET -c apps/web/wrangler.toml
wrangler secret put ADMIN_PASSWORD -c apps/web/wrangler.toml
```

Либо из каталога `apps/web` без `-c`:

```bash
cd apps/web
wrangler secret put ADMIN_PASSWORD
wrangler secret put SESSION_SECRET
wrangler secret put INGEST_TOKEN
```

Сгенерировать секреты (PowerShell / bash):

```bash
# PowerShell
[Convert]::ToBase64String((1..48 | ForEach-Object { Get-Random -Maximum 256 }))

# bash
openssl rand -base64 48
```

Смена `SESSION_SECRET` инвалидирует все выданные cookie. Смена
`ADMIN_PASSWORD` не инвалидирует уже выданные сессии — для принудительного
выхода меняйте `SESSION_SECRET`.

## 3. Собрать и задеплоить web (Worker)

```bash
# из корня репозитория
pnpm web:build      # opennextjs-cloudflare build
pnpm web:deploy     # build + opennextjs-cloudflare deploy
```

`pnpm web:build` создаёт `.open-next/worker.js` и `.open-next/assets`.
Windows-сборка идёт через `scripts/opennext.mjs`: он подключает shim симлинков,
чтобы Next standalone не падал с `EPERM` без Developer Mode.
`nodeLinker: hoisted` в `pnpm-workspace.yaml` фиксирует раскладку зависимостей.

Проверка:

```bash
curl -i https://analytics-portal-web.<account>.workers.dev/api/health
curl -i https://analytics-portal-web.<account>.workers.dev/          # 307 -> /login
curl -i https://analytics-portal-web.<account>.workers.dev/login     # 200
curl    https://analytics-portal-web.<account>.workers.dev/robots.txt
```

`INGEST_URL` для GitHub Actions:

```
https://analytics-portal-web.<account>.workers.dev/api/ingest
```

(или ваш кастомный домен).

## 4. Задеплоить cron-воркер

```bash
pnpm worker:deploy
```

Убедитесь, что в `apps/worker/wrangler.toml` тот же `database_id`, что и у web.
Cron Triggers задеплоятся вместе с воркером:

- `0 1 * * *` — ежедневно 04:00 MSK: freshness, diff-stock, rollup day + month;
- `0 2 * * SUN` — воскресенье 05:00 MSK: rollup quarter/year.

> После миграций `0004`–`0007` воркер нужно передеплоить: в нём появились
> срез `processing`, пулы `stock_filter`, цена за 1 кг, дедупликация отзывов
> по `external_id` и реальные продажи по остаткам.

Логи:

```bash
wrangler tail analytics-portal-worker
```

Ручной локальный прогон тех же задач:

```bash
pnpm exec wrangler dev -c apps/worker/wrangler.toml \
  --test-scheduled --persist-to out/worker-state --port 8787

curl "http://127.0.0.1:8787/__scheduled?cron=0%201%20*%20*%20*"  # daily
curl "http://127.0.0.1:8787/__scheduled?cron=0%202%20*%20*%20SUN"  # weekly
```

## 5. Секреты GitHub Actions

В репозитории: **Settings → Secrets and variables → Actions → New repository secret**.

| Секрет | Обязателен | Значение |
|---|---|---|
| `INGEST_URL` | да | `https://<worker>/api/ingest` |
| `INGEST_TOKEN` | да | тот же токен, что в Cloudflare |
| `PROXY_URL` | нет | HTTP/SOCKS-прокси, если IP GitHub блокируются |

Workflow: `.github/workflows/ingest.yml`.

- Расписание: `0 23 * * *` UTC = **02:00 MSK**.
- Matrix по магазинам: `tastycoffee`, `torrefacto`, `moychay`.
- Ручной запуск: **Actions → Ingest shops → Run workflow**.
  Поле `shop` — `all` или один магазин; `limit` — тестовый прогон
  (например, `5`); пусто = полный прогон с правом делистинга.

## 6. Проверка после деплоя

```bash
# 1. API жив и видит D1
curl https://<worker>/api/health

# 2. Дашборд закрыт паролем
curl -I https://<worker>/

# 3. Вход по ADMIN_PASSWORD в браузере, проверка KPI/графиков/таблицы
# 4. Досье юрлица в карточке компании (ИНН/ОГРН/выручка)
# 5. robots.txt: Disallow: /

# 6. Данные в D1
pnpm db:query:remote --command "SELECT COUNT(*) AS products FROM products WHERE is_current=1"

# 7. Rollup после ночного cron
pnpm db:query:remote --command "SELECT period_type, period_key, scope_type, COUNT(*) FROM aggregated_metrics GROUP BY 1,2,3"
```

Замечания по лимитам (после техаудита):

- GitHub Actions шлет чанки по **250 SKU** (`--chunk-size 250`), чтобы
  укладываться в CPU-лимит.
- `/api/health` не делает `COUNT(*)` (D1 тарифицирует их как rows read) и
  кэшируется на edge (`Cache-Control: max-age=60`).
- Rollup day использует два compound SELECT (5 + 2 terms): D1 допускает
  не более 5 terms в одном compound SELECT, и считает три пула наличия
  (`all` / `in_stock` / `out_of_stock`).
- GMV-коридор в дашборде: `reviews_delta × 50…85 ед. × avg_price` — модельная
  оценка, не фактическая выручка.
- Таблица товаров в дашборде читает страницу по 40 SKU; поиск/фильтры/сортировка
  выполняются на сервере, чтобы не отдавать все ~3000 карточек в RSC-пейлоаде.

## 7. Rollup / backfill и досье юрлица

Локально (основной сценарий CLI):

```bash
pnpm rollup --from 2026-12-01 --to 2026-12-31
pnpm rollup --from 2026-12-01 --to 2026-12-31 --type month
```

CLI работает с локальной D1 (`apps/web/.wrangler/...`) или с файлом `--db`.
В проде rollup выполняется автоматически по cron-расписанию воркера.
Для немедленного пересчёта после миграции можно запустить тот же scheduled
handler с remote-D1 (локальный dev-воркер, прод-база):

```bash
cd apps/worker
npx wrangler dev --remote --test-scheduled --port 8789
# в другом терминале:
curl "http://127.0.0.1:8789/__scheduled?cron=0%201%20*%20*%20*"
```

Либо дождаться ближайшего cron (04:00 MSK). После миграций `0005`–`0007`
пересчитайте и quarter/year (weekly handler), иначе для них не будет
пулов `in_stock` / `out_of_stock`, цены за 1 кг и sales_gmv_estimate:

```bash
curl "http://127.0.0.1:8789/__scheduled?cron=0%202%20*%20*%20SUN"
```

Для ручного SQL-бэкфилла используйте `wrangler d1 execute --remote`.

Досье юрлица хранится в `data/legal/<slug>.json`
(`tastycoffee`, `torrefacto`, `moychay`):

```bash
pnpm legal:update            # локальная D1
pnpm legal:update:remote     # прод D1
```

Скрипт формирует `UPDATE shops SET legal_info = ...` и выполняет его через
`wrangler d1 execute`. Миграцию править не нужно.

## 8. Публичный релиз (после обкатки)

1. В `apps/web/app/robots.ts` заменить `disallow: "/"` на
   `{ userAgent: "*", allow: "/" }` и добавить `sitemap`.
2. В `apps/web/middleware.ts` сузить `PUBLIC_*` до публичных страниц или
   оставить защиту только для `/dashboard` и `/products`.
3. Убрать бейдж «закрытая обкатка» и `/login`-ссылку из публичного layout.
4. Настроить кастомный домен и `NEXT_PUBLIC_SITE_URL` (если понадобится
   для sitemap/OG).
