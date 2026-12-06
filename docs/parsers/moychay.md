# Мойчай (moychay.ru) — заметки парсера

## Discovery

Sitemap магазина нерабочий, поэтому обход идёт по дереву категорий из
Inertia-пропса `site_info.categories` главной страницы:

1. Главная → `data-page` → список категорий `/catalog/<slug>`.
2. Каждая категория листается через `catalog.paging.next` c `?per=100`.
3. URL карточек — из `catalog.products[].url` каждой страницы листинга;
   с главной дополнительно берутся `popularItems` / `hitItems` /
   `newItems` / `faveItems`.

## robots.txt (проверено 2026-12-07)

- `User-Agent: Scrapy` (и отдельные версии) — `Disallow: /`. Парсер — не
  Scrapy и идёт с браузерным User-Agent, но соблюдает правила группы
  `User-agent: *`.
- Запрещены: `/catalog/*/page_*` (path-пагинация), `/catalog/max_amount`,
  `/catalog/special-projects`, `/catalog/promo-10`, `/catalog/archive`,
  `*?sort=`, `*?currency=`, `/?`, а также ~700 конкретных карточек
  (посуда, сувениры, special-tea-club и др.).
- `discover()` прогоняет через `loadRobotsRules` / `robotsAllowsUrl`
  (RFC 9309: `*`, `$`, побеждает самое длинное правило, при равенстве —
  Allow) и листинговые страницы, и карточки: явно запрещённые URL не
  запрашиваются вовсе. Недоступность robots.txt — fail-open с записью
  в лог.

## Решение по `?per=100`

robots.txt запрещает path-пагинацию (`/catalog/*/page_*`), но не
запросную (`?page=N&per=100`) — она используется как разрешённая по
букве правил и экономит количество запросов листинга. Это осознанное
решение; при возражениях магазина — снизить `per` до дефолта сайта и
увеличить задержки (`--min-delay` / `--max-delay` в `pnpm ingest`).

## Карточка

Данные из Inertia `data-page` (`catalog.product`):

- фасовки — `variations` (скрытые пропускаются); SKU = `<slug>_<вес>g`
  или `<slug>_var<id>` для штучных;
- остаток — сумма `stock[].amount` (кг → граммы, шт → штуки), общий на
  ВСЕ фасовки карточки: `in_stock` тоже присваивается карточке целиком
  (поэтому в витрине карточка мигрирует между пулами наличия одна);
- `reviews_count` / `avgRate` — на уровне карточки, копируются на все
  фасовки (дедупликация по `external_id` в rollup);
- `available: false` — карточка недоступна целиком.

Потолки: ответ ≤ 10 МБ (`PoliteFetcher.MAX_RESPONSE_BYTES`), теги ≤ 30,
описание ≤ 500 символов.
