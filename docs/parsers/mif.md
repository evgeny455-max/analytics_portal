# Издательство МИФ (mann-ivanov-ferber.ru) — заметки парсера

## Discovery

`sitemap.xml` (~5 МБ, ~6,5 тыс. карточек `/catalog/product/*`):

1. Главная страница → `__NEXT_DATA__` → `buildId` (меняется с каждым
   деплоем сайта) и `locale`.
2. `sitemap.xml` → слаги `/catalog/product/<slug>/` того же хоста.
3. Фильтр robots.txt (см. ниже), затем слаги превращаются в data-URL:
   `/_next/data/<buildId>/<locale>/catalog/product/<slug>.json`.

Именно data-URL (не страницы) возвращаются из `discover()`: HTML карточки
представляет собой SSG-fallback оболочку «Минуточку, сейчас все
загрузится» (8 КБ, `isFallback: true`, пустые `pageProps`) — реальных
данных в верстке нет, браузер догружает их именно из `_next/data`.

Канонический хост — `www.mann-ivanov-ferber.ru` (apex-домен отвечает
301 на www за DDoS-Guard; `shops.base_url` хранит apex, парсер ходит
по www, чтобы не ловить редирект на каждый запрос).

## robots.txt (проверено 2026-12-07)

- `Disallow: *?` — карточки без query-параметров разрешены; URL с
  query из sitemap отбрасываются.
- Прочие запреты (`/b2b/`, `/kvest*/`, `/black-friday-week/`,
  `/children-books-new/` и т.п.) не пересекаются с `/catalog/product/*`,
  но слаги всё равно прогоняются через `loadRobotsRules` /
  `robotsAllowsUrl` (RFC 9309). Недоступность robots.txt — fail-open
  с записью в лог.

## Карточка (`_next/data` → `pageProps.storeSnapshot`)

Источник — `productCardStore.product`:

- `baseData` — название, обложка, категория, авторы, числовой `id`;
- `baseData.types` — форматы издания: `paperbook` / `ebook` /
  `audiobook` (плюс любые будущие), каждый со своим `priceBase`
  (`final` → `price`, `base > final` → `old_price`) и остатком;
- `releaseParameters` (HTML) — ISBN, объем в страницах, переплет;
- `tags.items` — жанры/серии.

Правила записи:

- **SKU = `mif:<slug>:<формат>`**, все форматы книги — отдельные SKU
  (`external_id = mif:<slug>` общий).
- **Числовой `stock` — только для `paperbook`.** У электронных и аудио
  форматов store отдает заглушку `stock: 1`: она писалась бы в
  `stock_movements` через `diffStock` и показывала бы «расход» там, где
  склада нет. Поэтому у цифровых форматов `stock: null`,
  `in_stock = isAvailable`.
- `in_stock` бумажной книги = `isAvailable && stock > 0`;
  `stock_level` — «закончился» (0) / «почти закончился» (< 3) /
  «в наличии».
- Формат без цены (`final = 0`, снятые с продажи переиздания) не
  записывается вовсе — нулевые цены отравляли бы `avg_price` витрины.
- `attributes`: Автор, ISBN, Количество страниц, Переплет, Категория
  и Форматы файлов (`pdf, epub, mobi, fb2` — из `files.items` формата).
- `tags`: человекочитаемый формат («Бумажная книга», «Электронная
  книга», «Аудиокнига») + жанры + категория; `rating` / `reviews_count`
  — null (виджет отзывов подгружается клиентом, в статике пуст).
- 404-карточки в sitemap отвечают `{"notFound":true}` — это
  `ParseProductError`, CLI молча пропускает страницу-не-товар.

Потолки: ответ ≤ 10 МБ (`PoliteFetcher.MAX_RESPONSE_BYTES`), теги ≤ 30.

## Отступление от первичной разведки

Разведка предлагала читать данные из `__NEXT_DATA__` страницы. В
реальности сайт отдает fallback-оболочку, а данные лежат в
`_next/data/*.json` (тот же store-снапшот `productCardStore.product`);
`parseProduct` принимает оба варианта на случай, если сайт начнет
отдавать полные SSR-страницы.
