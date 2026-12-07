# Гельтек (geltek.ru) — заметки парсера

## Discovery

`sitemap-iblock-25.xml` — товарный sitemap раздела «Косметика»
(~380 карточек `/catalog/product/*`); листинг битрикса не обходится.
Фильтр: тот же хост, путь `/catalog/product/<slug>/`, отсутствие
query-параметров, затем `loadRobotsRules` / `robotsAllowsUrl`.

## robots.txt (проверено 2026-12-07)

Группа `User-agent: *` (правила длинные, типовой Bitrix):

- `Disallow: /*?` — любые URL с query. Карточки sitemap без query,
  так что прогон фильтром — страховка (например, от случайных
  `?action=ADD2BASKET` ссылок);
- запрещены `/eng/`, `*/filter/`, `*/horeca/`, `/karta/`, `/promo/`
  и служебные bitrix-пути — с карточками не пересекаются;
- недоступность robots.txt — fail-open с записью в лог.

## Карточка

Два источника, оба в статическом HTML:

1. **JSON-LD `ProductGroup`** — название, картинки, бренд, категория,
   `additionalProperty` («Экологичность товара» и т.п.),
   `hasVariant[].offers` (цена/доступность фасовки) и
   `aggregateRating` (рейтинг и число отзывов продукта).
2. **Bitrix inline JS `var JS_OFFER_ELEMENT = {'OFFERS': {...}}`** —
   торговые предложения (фасовки из `detail__options`, каждая кнопка
   «100 мл / 50 мл / 5 мл» ссылается сюда по `data-offer_id`):
   `ID`, `NAME`, артикул `CML2_ARTICLE` (EAN), `ITEM_PRICES`
   (`PRICE` — цена со скидкой, `BASE_PRICE` — до скидки → `old_price`),
   числовой остаток **`MAX_QUANTITY`** и `CAN_BUY`.

Правила записи:

- **SKU = `geltek:<slug>:<фасовка>`** (объем из названия оффера:
  «100 мл»; при коллизии — суффикс id оффера), `external_id =
  geltek:<slug>` общий на карточку;
- `stock = MAX_QUANTITY` (числовой остаток оффера), `in_stock =
  CAN_BUY && stock > 0`; `stock_level` — «закончился» (0) /
  «почти закончился» (≤ 5) / null;
- офферы с ценой 0 (пробники «для skin») пропускаются — нулевые
  цены отравляли бы `avg_price`;
- `merchant_sku` = EAN-артикул `CML2_ARTICLE`, он же дублируется в
  `attributes["Артикул"]`;
- `weight_g = null` — фасовки объемные (мл), а не весовые: в
  средневзвешенной цене за кг они не участвуют, объем живет в
  `attributes["Объем"]`;
- fallback: если inline-офферов нет, фасовки берутся из JSON-LD
  `hasVariant` (цена/availability), `stock = null`.

## Отступление от первичной разведки: рейтинг

Разведка предлагала рейтинг и число отзывов из верстки
(`detail__common-rating`). Проверка живых страниц показала, что это
**скрытая заглушка** (`display:none` со значениями 4.8 / «125 отзывов»,
одинаковыми на всех карточках), а виджет `product-rating` в статике —
тоже заглушка (0 / «0 отзывов», заполняется клиентом). Реальные
продуктовые значения лежат в JSON-LD `aggregateRating`
(например, 4.95 / 377) — парсер берет их оттуда.

Потолки: ответ ≤ 10 МБ (`PoliteFetcher.MAX_RESPONSE_BYTES`), теги ≤ 30.
