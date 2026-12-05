# Деплой Analytics Portal на Cloudflare

Пошаговая инструкция для продакшена: D1, Pages-приложение, cron-воркер и
GitHub Actions. Локальные команды — в `README.md`.

> Важно: `apps/web` использует `@cloudflare/next-on-pages` (Pages) — адаптер
> в maintenance. Динамический App Router SSR на локальной сборке падает
> (см. `docs/architecture/adapter-notes.md`). Для этапа 4 планируется
> миграция на `@opennextjs/cloudflare` (Workers + static assets).

## 0. Предварительно

```bash
pnpm install
wrangler login
```

Нужны: аккаунт Cloudflare, домен/поддомен (опционально), GitHub-репозиторий.

## 1. Создать прод-D1

```bash
wrangler d1 create analytics-db
```

Команда выведет `database_id`. Подставьте его в **оба** конфига:

- `apps/web/wrangler.toml` → `[[d1_databases]].database_id`
- `apps/worker/wrangler.toml` → `[[d1_databases]].database_id`

Применить схему:

```bash
wrangler d1 migrations apply analytics-db --remote -c apps/web/wrangler.toml
```

Проверить:

```bash
wrangler d1 execute analytics-db --remote -c apps/web/wrangler.toml \
  --command "SELECT name FROM sqlite_master WHERE type='table' ORDER BY name"
```

## 2. Секреты Cloudflare (Pages)

`INGEST_TOKEN` — тот же, что будет в GitHub Secrets. Сгенерируйте случайную
строку ≥ 32 символов. `SESSION_SECRET` — для этапа 5 (HMAC-cookie).

```bash
cd apps/web
wrangler pages secret put INGEST_TOKEN --project-name analytics-portal-web
wrangler pages secret put SESSION_SECRET --project-name analytics-portal-web
```

Если проекта ещё нет:

```bash
wrangler pages project create analytics-portal-web --production-branch main
```

## 3. Собрать и задеплоить web (Pages)

```bash
# из корня репозитория
pnpm web:build

# из apps/web
wrangler pages deploy .vercel/output/static --project-name analytics-portal-web
```

Проверка:

```bash
curl -i https://analytics-portal-web.pages.dev/api/health
```

Должно вернуться `{"ok":true, ...}`. `INGEST_URL` для GitHub Actions:

```
https://analytics-portal-web.pages.dev/api/ingest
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

> Cloudflare нумерует дни недели 1 = воскресенье … 7 = суббота
> (или используйте `SUN`/`MON`/…).

Логи:

```bash
wrangler tail analytics-portal-worker
```

Ручной локальный прогон тех же задач (на копии локальной D1):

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
| `INGEST_URL` | да | `https://<project>.pages.dev/api/ingest` |
| `INGEST_TOKEN` | да | тот же токен, что в Cloudflare Pages |
| `PROXY_URL` | нет | HTTP/SOCKS-прокси, если IP GitHub блокируются |

Workflow: `.github/workflows/ingest.yml`.

- Расписание: `0 23 * * *` UTC = **02:00 MSK**.
- Ручной запуск: **Actions → Ingest Tasty Coffee → Run workflow**.
  Поле `limit` — тестовый прогон (например, `5`); пусто = полный прогон
  с правом делистинга.

## 6. Проверка после деплоя

```bash
# 1. API жив и видит D1 (health кэшируется на edge на 60 секунд)
curl https://<project>.pages.dev/api/health

# 2. Ручной тестовый ingest (5 карточек) — из GitHub Actions с limit=5

# 3. Данные в D1
wrangler d1 execute analytics-db --remote -c apps/web/wrangler.toml \
  --command "SELECT COUNT(*) AS products FROM products WHERE is_current=1"

# 4. Rollup после ночного cron (на следующий день)
wrangler d1 execute analytics-db --remote -c apps/web/wrangler.toml \
  --command "SELECT period_type, period_key, COUNT(*) FROM aggregated_metrics GROUP BY 1,2"
```

Замечания по лимитам (после техаудита):

- GitHub Actions шлет чанки по **250 SKU** (`--chunk-size 250`), чтобы
  укладываться в CPU-лимит бесплатных Pages Functions (10 мс).
- `/api/health` не делает `COUNT(*)` (D1 тарифицирует их как rows read) и
  кэшируется на edge (`Cache-Control: max-age=60`).
- Категории парсера: `coffee`, `tea`, `accessories`, `chocolate`, `giftbox`
  (остальные разделы sitemap — blog/community/internal — не товары).
- Миграция `0002_audit_improvements.sql` пересоздает products/daily_snapshots
  с переносом данных: безопасно и для пустой, и для наполненной базы.

## 7. Rollup / backfill

Локально (основной сценарий CLI):

```bash
pnpm rollup --from 2026-12-01 --to 2026-12-31
pnpm rollup --from 2026-12-01 --to 2026-12-31 --type month
```

CLI работает с локальной D1 (`apps/web/.wrangler/...`) или с файлом `--db`.
В проде rollup выполняется автоматически по cron-расписанию воркера.
Для ручного прод-бэкфилла пока нет remote-режима CLI: используйте cron
(он пересчитает текущие периоды) либо выполните SQL через
`wrangler d1 execute --remote` (добавьте при необходимости отдельную
админ-команду/эндпоинт).
