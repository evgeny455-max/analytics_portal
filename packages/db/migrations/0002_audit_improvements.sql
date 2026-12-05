-- ============================================================
-- 0002_audit_improvements.sql — правки по техаудиту (C1–C6, H1–H3, M6)
--
--  1. products: brand становится NULL (аксессуары без бренда) + новые
--     справочные поля merchant_sku, rating_q, sourness, saturation,
--     description_short (image_url уже была). SQLite не умеет менять
--     NOT NULL → пересоздание таблиц с переносом данных (безопасно:
--     данные копируются ДО удаления старых таблиц).
--  2. daily_snapshots: + stock_level (статусы остатков "закончился" и т.п.).
--  3. Индекс stock_movements(date) (C3).
--  4. Сид категорий chocolate / giftbox (C4).
--  5. Удаление избыточного idx_accounts_token (M6).
-- ============================================================

-- ---- 1. Новые версии таблиц ----
-- ВАЖНО: дети ссылаются на products_v2 ПО ИМЕНИ. При последующем
-- ALTER TABLE ... RENAME SQLite сам перепишет их FK на "products".
-- Если бы дети сразу ссылались на "products", DROP старой таблицы
-- запустил бы ON DELETE CASCADE и стер бы уже скопированные строки
-- (именно так миграция теряла snapshots/tags в первой версии).

CREATE TABLE products_v2 (
  id            INTEGER PRIMARY KEY,
  shop_id       INTEGER NOT NULL REFERENCES shops(id),
  category_id   INTEGER NOT NULL REFERENCES categories(id),
  sku           TEXT NOT NULL,
  external_id   TEXT NOT NULL,
  name          TEXT NOT NULL,
  brand         TEXT,
  url           TEXT NOT NULL,
  weight_g      INTEGER,
  image_url     TEXT,
  merchant_sku  TEXT,
  rating_q      INTEGER,
  sourness      INTEGER,
  saturation    INTEGER,
  description_short TEXT,
  valid_from    TEXT NOT NULL,
  valid_to      TEXT,
  is_current    INTEGER NOT NULL DEFAULT 1,
  first_seen_at TEXT NOT NULL,
  last_seen_at  TEXT NOT NULL,
  is_active     INTEGER NOT NULL DEFAULT 1,
  created_at    TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at    TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE product_tags_v2 (
  product_id INTEGER NOT NULL REFERENCES products_v2(id) ON DELETE CASCADE,
  tag        TEXT NOT NULL,
  tag_label  TEXT NOT NULL,
  PRIMARY KEY (product_id, tag)
) WITHOUT ROWID;

CREATE TABLE daily_snapshots_v2 (
  product_id    INTEGER NOT NULL REFERENCES products_v2(id) ON DELETE CASCADE,
  date          TEXT NOT NULL,
  price         REAL NOT NULL,
  old_price     REAL,
  stock         INTEGER,
  stock_level   TEXT,
  in_stock      INTEGER NOT NULL,
  rating        REAL,
  reviews_count INTEGER,
  PRIMARY KEY (product_id, date)
) WITHOUT ROWID;

CREATE TABLE stock_movements_v2 (
  product_id INTEGER NOT NULL REFERENCES products_v2(id) ON DELETE CASCADE,
  date        TEXT NOT NULL,
  quantity    INTEGER NOT NULL,
  PRIMARY KEY (product_id, date)
) WITHOUT ROWID;

-- ---- 2. Перенос данных (products_v2 уже заполнен, FK детей валидны) ----

INSERT INTO products_v2 (
  id, shop_id, category_id, sku, external_id, name, brand, url, weight_g,
  image_url, merchant_sku, rating_q, sourness, saturation, description_short,
  valid_from, valid_to, is_current, first_seen_at, last_seen_at, is_active,
  created_at, updated_at
)
SELECT
  id, shop_id, category_id, sku, external_id, name, brand, url, weight_g,
  image_url, NULL, NULL, NULL, NULL, NULL,
  valid_from, valid_to, is_current, first_seen_at, last_seen_at, is_active,
  created_at, updated_at
FROM products;

INSERT INTO product_tags_v2 (product_id, tag, tag_label)
SELECT product_id, tag, tag_label FROM product_tags;

INSERT INTO daily_snapshots_v2 (
  product_id, date, price, old_price, stock, stock_level,
  in_stock, rating, reviews_count
)
SELECT
  product_id, date, price, old_price, stock, NULL,
  in_stock, rating, reviews_count
FROM daily_snapshots;

INSERT INTO stock_movements_v2 (product_id, date, quantity)
SELECT product_id, date, quantity FROM stock_movements;

-- ---- 3. Удаление старых таблиц ----
-- Implicit DELETE FROM products каскадно чистит ТОЛЬКО старых детей:
-- v2-дети ссылаются на products_v2 и не затрагиваются.

DROP TABLE products;
DROP TABLE product_tags;
DROP TABLE daily_snapshots;
DROP TABLE stock_movements;

-- ---- 4. Переименование: SQLite переписывает FK детей
--         с "products_v2" на "products" ----

ALTER TABLE products_v2 RENAME TO products;
ALTER TABLE product_tags_v2 RENAME TO product_tags;
ALTER TABLE daily_snapshots_v2 RENAME TO daily_snapshots;
ALTER TABLE stock_movements_v2 RENAME TO stock_movements;

-- ---- 5. Индексы (создаются заново после пересоздания таблиц) ----

CREATE UNIQUE INDEX idx_products_current_sku ON products (shop_id, sku) WHERE is_current = 1;
CREATE INDEX idx_products_category ON products (category_id, is_current);
CREATE INDEX idx_products_brand    ON products (brand, is_current);
CREATE INDEX idx_products_external ON products (shop_id, external_id);
CREATE INDEX idx_products_name     ON products (name);
CREATE INDEX idx_snapshots_date ON daily_snapshots (date);

-- C3: ежедневный diff-stock делает DELETE/SELECT по date
CREATE INDEX idx_stock_movements_date ON stock_movements (date);

-- ---- 6. M6: избыточный индекс (дубликат UNIQUE(token_hash)) ----

DROP INDEX idx_accounts_token;

-- ---- 7. C4: категории chocolate / giftbox ----

INSERT OR IGNORE INTO categories (shop_id, slug, name, url, sort_order)
SELECT id, 'chocolate', 'Шоколад', 'https://shop.tastycoffee.ru/chocolate', 40 FROM shops WHERE slug = 'tastycoffee'
UNION ALL
SELECT id, 'giftbox', 'Подарочные наборы', 'https://shop.tastycoffee.ru/giftbox', 50 FROM shops WHERE slug = 'tastycoffee';
