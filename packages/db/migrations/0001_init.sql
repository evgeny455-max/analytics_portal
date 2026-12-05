-- ============================================================
-- 0001_init.sql — analytics_portal, Cloudflare D1 (SQLite)
-- Даты: ISO-8601 TEXT (UTC). Булевы: INTEGER 0/1.
-- ============================================================

PRAGMA foreign_keys = ON;

-- ---- Измерение: магазины -----------------------------------
CREATE TABLE shops (
  id          INTEGER PRIMARY KEY,
  slug        TEXT NOT NULL UNIQUE,
  name        TEXT NOT NULL,
  base_url    TEXT NOT NULL,
  parser      TEXT NOT NULL,
  is_active   INTEGER NOT NULL DEFAULT 1,
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at  TEXT NOT NULL DEFAULT (datetime('now'))
);

-- ---- Измерение: категории (верхний уровень) ----------------
CREATE TABLE categories (
  id          INTEGER PRIMARY KEY,
  shop_id     INTEGER NOT NULL REFERENCES shops(id),
  slug        TEXT NOT NULL,
  name        TEXT NOT NULL,
  url         TEXT,
  sort_order  INTEGER NOT NULL DEFAULT 0,
  UNIQUE (shop_id, slug)
);

-- ---- Измерение: товары (SCD Type 2, 1 строка = 1 фасовка) ---
CREATE TABLE products (
  id            INTEGER PRIMARY KEY,
  shop_id       INTEGER NOT NULL REFERENCES shops(id),
  category_id   INTEGER NOT NULL REFERENCES categories(id),
  sku           TEXT NOT NULL,
  external_id   TEXT NOT NULL,
  name          TEXT NOT NULL,
  brand         TEXT NOT NULL,
  url           TEXT NOT NULL,
  weight_g      INTEGER,
  image_url     TEXT,
  -- SCD-2: версия измерения. MVP: одна открытая версия.
  valid_from    TEXT NOT NULL,
  valid_to      TEXT,
  is_current    INTEGER NOT NULL DEFAULT 1,
  first_seen_at TEXT NOT NULL,
  last_seen_at  TEXT NOT NULL,
  is_active     INTEGER NOT NULL DEFAULT 1,
  created_at    TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at    TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Актуальная версия SKU уникальна; закрытые версии (SCD-2) хранятся с is_current = 0.
CREATE UNIQUE INDEX idx_products_current_sku ON products (shop_id, sku) WHERE is_current = 1;
CREATE INDEX idx_products_category ON products (category_id, is_current);
CREATE INDEX idx_products_brand    ON products (brand, is_current);
CREATE INDEX idx_products_external ON products (shop_id, external_id);
CREATE INDEX idx_products_name     ON products (name);

-- ---- Теги товара («Микролот», «Для фильтра», «Новинка»...) --
CREATE TABLE product_tags (
  product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  tag        TEXT NOT NULL,
  tag_label  TEXT NOT NULL,
  PRIMARY KEY (product_id, tag)
) WITHOUT ROWID;

CREATE INDEX idx_product_tags_tag ON product_tags (tag);

-- ---- Факты: ежедневные снимки (ядро истории) ---------------
CREATE TABLE daily_snapshots (
  product_id    INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  date          TEXT NOT NULL,
  price         REAL NOT NULL,
  old_price     REAL,
  stock         INTEGER,
  in_stock      INTEGER NOT NULL,
  rating        REAL,
  reviews_count INTEGER,
  PRIMARY KEY (product_id, date)
) WITHOUT ROWID;

CREATE INDEX idx_snapshots_date ON daily_snapshots (date);

-- ---- Движения остатков (для оценки продаж) -----------------
CREATE TABLE stock_movements (
  product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  date        TEXT NOT NULL,
  quantity    INTEGER NOT NULL,
  PRIMARY KEY (product_id, date)
) WITHOUT ROWID;

-- ---- Предагрегация: сводные метрики по периодам ------------
CREATE TABLE aggregated_metrics (
  scope_type       TEXT NOT NULL CHECK (scope_type IN ('shop','category','brand')),
  scope_ref        TEXT NOT NULL,
  period_type      TEXT NOT NULL CHECK (period_type IN ('day','month','quarter','year')),
  period_key       TEXT NOT NULL,
  product_count    INTEGER NOT NULL,
  avg_price        REAL,
  min_price        REAL,
  max_price        REAL,
  price_start      REAL,
  price_end        REAL,
  price_change_pct REAL,
  in_stock_pct     REAL,
  discount_sku_pct REAL,
  avg_rating       REAL,
  rating_start     REAL,
  rating_end       REAL,
  rating_delta     REAL,
  reviews_total    INTEGER,
  reviews_delta    INTEGER,
  sales_estimate   INTEGER,
  computed_at      TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (scope_type, scope_ref, period_type, period_key)
) WITHOUT ROWID;

CREATE INDEX idx_metrics_period ON aggregated_metrics (period_type, period_key);

-- ---- Авторизация без ПДн -----------------------------------
CREATE TABLE accounts (
  id            TEXT PRIMARY KEY,
  token_hash    TEXT UNIQUE,
  note          TEXT,
  created_at    TEXT NOT NULL DEFAULT (datetime('now')),
  last_login_at TEXT
);

CREATE INDEX idx_accounts_token ON accounts (token_hash);

-- WebAuthn / Passkeys (схема готова, включается на этапе 5)
CREATE TABLE credentials (
  credential_id TEXT PRIMARY KEY,
  account_id    TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  public_key    BLOB NOT NULL,
  algorithm     INTEGER NOT NULL,
  transports    TEXT,
  sign_count    INTEGER NOT NULL DEFAULT 0,
  created_at    TEXT NOT NULL DEFAULT (datetime('now')),
  last_used_at  TEXT
);

CREATE INDEX idx_credentials_account ON credentials (account_id);

CREATE TABLE challenges (
  challenge   TEXT PRIMARY KEY,
  account_id  TEXT,
  purpose     TEXT NOT NULL CHECK (purpose IN ('register','login')),
  expires_at  TEXT NOT NULL
);

-- ---- Наблюдаемость пайплайна --------------------------------
CREATE TABLE ingest_runs (
  id                 INTEGER PRIMARY KEY,
  shop_id            INTEGER NOT NULL REFERENCES shops(id),
  source             TEXT NOT NULL,
  status             TEXT NOT NULL,
  started_at         TEXT NOT NULL,
  finished_at        TEXT,
  pages_fetched      INTEGER,
  products_seen      INTEGER,
  products_created   INTEGER,
  products_updated   INTEGER,
  snapshots_upserted INTEGER,
  errors             TEXT,
  payload_hash       TEXT
);

CREATE INDEX idx_ingest_runs_time ON ingest_runs (shop_id, started_at DESC);

-- Букkeeping фоновых задач (последний успешный день rollup и т.п.)
CREATE TABLE job_state (
  key        TEXT PRIMARY KEY,
  value      TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- ---- Сид первого пилота ------------------------------------
INSERT OR IGNORE INTO shops (slug, name, base_url, parser)
VALUES ('tastycoffee', 'Tasty Coffee', 'https://shop.tastycoffee.ru', 'tastycoffee');

INSERT OR IGNORE INTO categories (shop_id, slug, name, url, sort_order)
SELECT id, 'coffee', 'Кофе', 'https://shop.tastycoffee.ru/coffee', 10 FROM shops WHERE slug = 'tastycoffee'
UNION ALL
SELECT id, 'tea', 'Чай', 'https://shop.tastycoffee.ru/tea', 20 FROM shops WHERE slug = 'tastycoffee'
UNION ALL
SELECT id, 'accessories', 'Аксессуары', 'https://shop.tastycoffee.ru/accessories', 30 FROM shops WHERE slug = 'tastycoffee';
