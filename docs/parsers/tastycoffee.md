# Парсер Tasty Coffee (`shop.tastycoffee.ru`)

## Источники данных

| Источник | Что дает | Статус |
|---|---|---|
| `sitemap.xml` | ~3861 URL, из них карточек: coffee ≈ 2050, tea ≈ 214, accessories ≈ 592 | Основной список URL |
| SSR HTML (Nuxt 4) | `<script id="__NUXT_DATA__">` с полным объектом товара | Основной источник полей |
| JSON-LD `Product` | offers по фасовкам: цена, наличие, URL варианта, вес | Кросс-проверка и фолбэк |
| `uml-feed.xml` | YML-фид для маркетплейсов | Сейчас отдает пустой шаблон — не используем |
| `/api/v2/...` | внутреннее API витрины | `robots.txt` содержит `Disallow: /api` — не используем |

## Что лежит в `__NUXT_DATA__`

Формат — flattened-представление (devalue): JSON-массив, где вложенные
объекты хранят числа-индексы ссылок на элементы массива. Обертки
`["ShallowReactive", N]` / `["Ref", N]` разворачиваются в значение.
Реализация: `packages/parsers/src/tastycoffee/nuxt-payload.ts`.

Ключ страницы товара в payload: `catalog-data-<category>-<slug>-`.
Объект товара (`page.data`) содержит:

- `id`, `name`, `slug`, `main_category`, `used_for`
- `rating` (например, 4.7), `reviews_count` (например, 6982)
- `price` — базовая цена (для первой/единственной фасовки)
- `discount`, `without`, `is_archive`, `available_at`
- `measurable_option` — фасовки: `{ option: { title: "Выберите объем" }, values: [{ title: "250 г", price: 0, price_without_discount: 739, discount_percent: 0 }, { title: "1000 г", price: 1770, price_without_discount: 2956, discount_percent: 15 }] }`
- `selectable_options` — помол и прочие модификаторы (не отдельные SKU)
- `special_flags` — бейджи, например `[{ value: "Популярный", parameter: "type" }]`
- `leftovers` — остаток, если магазин его отдает (иначе `null`)

## Формулы

- Итоговая цена фасовки: `product.price + value.price`
  (проверено: 739 + 0 = 739 ₽; 739 + 1770 = 2509 ₽ — совпадает с JSON-LD).
- Старая цена: `value.price_without_discount`, если `value.discount_percent > 0`.
- Наличие: из JSON-LD `offers[].availability` (сопоставление по весу),
  фолбэк — `!product.is_archive`.
- Теги: `special_flags` + `used_for`, словарь в `tags.ts`
  («Популярный» → `popular`, «Для эспрессо» → `espresso`, «Микролот» → `microlot`).

## SKU

- `brazil-cerrado_250g`, `brazil-cerrado_1000g` — фасовки по весу.
- Для нестандартных опций (шт/мл) суффикс — транслит названия: `capsules_10-sht`.
- Товар без фасовок: `external-id_std`.

## Проверенный пример (2026-12-04)

`https://shop.tastycoffee.ru/coffee/brazil-cerrado`:

- 2 SKU: 250 г = 739 ₽; 1000 г = 2509 ₽ (без скидки 2956 ₽, −15%).
- rating 4.7, reviews_count 6982.
- Теги: `popular`, `espresso`.

## Запуск

```bash
pnpm install
pnpm db:migrate:local                 # применить схему к локальной D1
pnpm parse:tastycoffee --limit 8      # живой прогон 8 карточек
pnpm parse:tastycoffee --category coffee --limit 10 --out out/coffee.json
```

Офлайн-отладка на сохраненной странице:

```bash
pnpm parse:tastycoffee --save-html --limit 1
pnpm parse:tastycoffee --file out/html/brazil-cerrado.html \
  --url https://shop.tastycoffee.ru/coffee/brazil-cerrado
```

`PROXY_URL` в окружении включает HTTP/SOCKS-прокси (undici ProxyAgent) —
предназначен для запуска с GitHub Actions/VPS, в Cloudflare Workers не работает.

## Проверенные прогоны (2026-12-05)

| Прогон | Результат |
|---|---|
| sitemap | 2855 URL карточек (coffee/tea/accessories) |
| 8 карточек accessories | 8 товаров, 8 SKU, 0 ошибок |
| `brazil-cerrado` | 2 SKU: 250 г = 739 ₽, 1000 г = 2509 ₽ (старая 2956 ₽), rating 4.7 / 6982, теги `popular, espresso` |
| 4 классических кофе | по 2 SKU, скидки на 1 кг, 0 ошибок |
| 4 чая | 5 SKU, 100 г / 250 г, 0 ошибок |
| офлайн-фикстура | результат идентичен живому прогону |

Полный список полей, которые реально отдаются:

- `rating` — есть у большинства товаров (0 → `null`).
- `reviews_count` — есть.
- `stock` — как правило `null`: остатки магазин не публикует.
- `in_stock` — из JSON-LD `availability` (по каждой фасовке).
- `old_price` — из `price_without_discount`, только при `discount_percent > 0`.

## Характеристики «Подробнее» и профессиональные срезы (миграция 0003)

- `additional_info` карточки → `products.attributes` (JSON, русские ключи:
  «Регион», «Степень обжарки», «Ростер для обжарки», «Высота произрастания»,
  «Содержание кофеина», «Разновидность», «Оценка Q-грейдера» и др.).
- Производные ключи `"Регион (норм.)"` (lowercase, схлопнутые пробелы) и
  `"Обжарка (норм.)"` (Эспрессо/Фильтр/Средняя/Тёмная/Светлая/Омни) —
  нормализация в JS, потому что SQLite `lower()` не умеет кириллицу.
- Rollup срезы: `region`, `caffeine` (Decaf <0.2, до 1.15, 1.15–1.4, >1.4),
  `roast` — только для категории coffee; читаются из `aggregated_metrics`.
- В D1 не более 5 terms в compound SELECT: дневная агрегация — два запроса
  (5 веток + roast отдельно), а не один UNION ALL из 6.

## Ограничения и сопровождение

- `discover()` берет только 2-сегментные URL из sitemap; страницы коллекций
  (`/coffee/v-zernah` и т.п.) и служебные страницы пропускаются при парсинге.
- Коллекции в прогоне считаются «пропущено», а не ошибкой — это нормально.
- При изменении верстки/формата Nuxt сработает фолбэк на JSON-LD
  (цена/наличие/вес), но `rating`, `reviews_count` и бейджи обнулятся —
  сигнал проверить `nuxt-payload.ts`.
- Новые бейджи попадают в теги как транслит-слаг; пополняйте словарь `tags.ts`.
