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
`0005_stock_filter.sql`, `0006_multi_shop_and_per_kg.sql`,
`0007_sales_gmv_estimate.sql`, `0008_discount_depth.sql` и
`0009_mif_and_geltek.sql`):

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

Смена `SESSION_SECRET` **или** `ADMIN_PASSWORD` инвалидирует все выданные
cookie: токен сессии подписывается с привязкой к короткому тегу текущего
мастер-пароля (`sessionKeyTag`), поэтому ротация пароля мгновенно
завершает все активные сессии, не дожидаясь 12-часового TTL.

Защита от брутфорса (GitHub-раннер не ограничен по частоте запросов):

- включите в Cloudflare WAF rate-limit правило для `POST /login`
  (например, 10 запросов/мин на IP);
- то же для `POST /api/ingest` (перебор `INGEST_TOKEN`; сравнение
  токена constant-time, но количество попыток ничем не ограничено).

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

> **Миграции — до деплоя кода, который их читает.** Перед `pnpm web:deploy`
> и `pnpm worker:deploy` убедитесь, что на проде нет незакрытых миграций:
>
> ```bash
> npx wrangler d1 migrations list analytics-db --remote -c apps/web/wrangler.toml
> # ожидание: пустой список (No migrations to apply)
> ```
>
> Деплой кода, читающего колонку ещё не применённой миграции, роняет все
> страницы дашборда (Application error, а за дайджестом — D1_ERROR
> `no such column: ...`) и ночной rollup-cron с тем же INSERT.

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

- `30 3 * * *` — ежедневно 06:30 MSK: freshness по всем активным
  магазинам, diff-stock и **только дневной** rollup (окно пересчёта —
  последние 3 дня), затем ротация `ingest_runs` старше 30 дней.

Weekly-крон и материализация `month` / `quarter` / `year` удалены:
дашборд агрегирует дневные строки за выбранный интервал на лету.

Cron сознательно стоит после финиша ингеста GitHub Actions
(00:10 UTC + несколько часов прогона при 20+ магазинах): хвост прогона
подхватывает окно пересчёта, и день не остаётся битым навсегда.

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

curl "http://127.0.0.1:8787/__scheduled?cron=30%203%20*%20*%20*"  # daily (day-only rollup)
```

## 5. Секреты GitHub Actions

В репозитории: **Settings → Secrets and variables → Actions → New repository secret**.

| Секрет | Обязателен | Значение |
|---|---|---|
| `INGEST_URL` | да | `https://<worker>/api/ingest` |
| `INGEST_TOKEN` | да | тот же токен, что в Cloudflare |
| `PROXY_URL` | нет | HTTP/SOCKS-прокси, если IP GitHub блокируются |

Workflow: `.github/workflows/ingest.yml`.

- Расписание: `10 0 * * *` UTC = **03:10 MSK** — после сброса дневных
  квот D1 в 00:00 UTC (Free: 5M rows read/day).
- Matrix по магазинам: `tastycoffee`, `torrefacto`, `moychay`, `mif`,
  `geltek`.
- Ручной запуск: **Actions → Ingest shops → Run workflow**.
  Поле `shop` — `all` или один магазин; `limit` — тестовый прогон
  (например, `5`); пусто = полный прогон с правом делистинга.
  Флаг `force_full` отключает клиентский дельта-кэш и отправляет все SKU.
- Дельта-кэш: `actions/cache@v4` хранит `.cache/state-<shop>.json.gz`
  (`sku → { h, d }`). Неизменные живые SKU с heartbeat моложе 7 дней
  не отправляются (для `in_stock=false` — 27 дней, чтобы не гонять
  «зомби»-карточки); state обновляется только после `200 OK`. 1-го числа
  каждого месяца `--force-full` включается автоматически.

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

- GitHub Actions шлет чанки по **150 SKU** (`--chunk-size 150`): ниже
  пиковое CPU на один запрос (Free: 10 мс) и компактнее атомарные батчи
  D1. Старты магазинов разведены случайно до 5 минут (меньше конфликтов
  записи в один D1).
- Ингест в steady state тратит ~2 записи D1 на SKU в день (снимок +
  `last_seen_at`): теги пишутся диффом, идентичные снимки не
  переписываются. На ~14 000 SKU трёх магазинов это ~30k rows/day —
  втрое меньше лимита Free (100k).
- `/api/health` не делает `COUNT(*)` (D1 тарифицирует их как rows read) и
  кэшируется на edge (`Cache-Control: max-age=60`).
- Глубина скидки читается из `aggregated_metrics.discount_depth_pct`
  (миграция 0008), а не сканированием `daily_snapshots` за период: на
  годовом периоде старый запрос выжигал весь дневной лимит чтений (5M
  rows read) за один просмотр дашборда.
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
```

CLI работает с локальной D1 (`apps/web/.wrangler/...`) или с файлом `--db`.
В проде rollup выполняется автоматически по cron-расписанию воркера.
Для немедленного пересчёта после миграции можно запустить тот же scheduled
handler с remote-D1 (локальный dev-воркер, прод-база):

```bash
cd apps/worker
npx wrangler dev --remote --test-scheduled --port 8789
# в другом терминале:
curl "http://127.0.0.1:8789/__scheduled?cron=30%203%20*%20*%20*"
```

Либо дождаться ближайшего cron (06:30 MSK). После миграций `0005`–`0008`
пересчитайте всю историю с новыми формулами (пулы отзывов по карточкам,
средневзвешенная цена за кг, discount_depth_pct, diffStock по последнему
доступному снимку):

```bash
pnpm rollup --from <первый день данных> --to <сегодня>   # локальная D1
```

Для прод-базы — тот же scheduled handler с `--remote` (только дневные
сводки):

```bash
curl "http://127.0.0.1:8789/__scheduled?cron=30%203%20*%20*%20*"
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

Правило (аудит приватности): **миграции несут только схему**, данные —
исключительно через `data/legal/*.json` + этот скрипт. Домашние адреса
физлиц (ИП) в публичный репозиторий и базу не пишутся — достаточно города
и ИНН/ОГРНИП. Изменение досье в репо требует `pnpm legal:update:remote`
для синхронизации прод-базы.

## 8. Публичный релиз (после обкатки)

1. В `apps/web/app/robots.ts` заменить `disallow: "/"` на
   `{ userAgent: "*", allow: "/" }` и добавить `sitemap`.
2. В `apps/web/middleware.ts` сузить `PUBLIC_*` до публичных страниц или
   оставить защиту только для `/dashboard` и `/products`.
3. Убрать бейдж «закрытая обкатка» и `/login`-ссылку из публичного layout.
4. Настроить кастомный домен и `NEXT_PUBLIC_SITE_URL` (если понадобится
   для sitemap/OG).
