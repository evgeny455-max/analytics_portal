-- ============================================================
-- 0003_product_attributes.sql — характеристики товара и новые срезы
--
--  1. products.attributes TEXT — JSON-словарь характеристик из блока
--     «Подробнее» additional_info (регион, обжарка, ростер, высота,
--     кофеин, разновидность, Q-грейдер и т.д.).
--  2. aggregated_metrics.scope_type: CHECK допускает region/caffeine/roast.
--     Таблица пересоздается с переносом данных (агрегаты ни от кого
--     не зависят по FK — пересоздание безопасно).
-- ============================================================

-- ---- 1. Характеристики товара ----

ALTER TABLE products ADD COLUMN attributes TEXT;

-- ---- 2. Новые scope_type для профессиональных срезов ----

CREATE TABLE aggregated_metrics_v2 (
  scope_type       TEXT NOT NULL CHECK (scope_type IN ('shop','category','brand','region','caffeine','roast')),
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

INSERT INTO aggregated_metrics_v2 (
  scope_type, scope_ref, period_type, period_key,
  product_count, avg_price, min_price, max_price,
  price_start, price_end, price_change_pct,
  in_stock_pct, discount_sku_pct,
  avg_rating, rating_start, rating_end, rating_delta,
  reviews_total, reviews_delta, sales_estimate, computed_at
)
SELECT
  scope_type, scope_ref, period_type, period_key,
  product_count, avg_price, min_price, max_price,
  price_start, price_end, price_change_pct,
  in_stock_pct, discount_sku_pct,
  avg_rating, rating_start, rating_end, rating_delta,
  reviews_total, reviews_delta, sales_estimate, computed_at
FROM aggregated_metrics;

DROP TABLE aggregated_metrics;

ALTER TABLE aggregated_metrics_v2 RENAME TO aggregated_metrics;

CREATE INDEX idx_metrics_period ON aggregated_metrics (period_type, period_key);
