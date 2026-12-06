-- ============================================================
-- 0005_stock_filter.sql — KPI/графики по пулу наличия
--
--  1. aggregated_metrics.stock_filter: 'all' | 'in_stock' | 'out_of_stock'.
--     PK расширяется до (scope_type, scope_ref, stock_filter, period_type,
--     period_key), чтобы один и тот же срез считался для трёх пулов SKU.
--  2. Старые строки переносятся как 'all'; rollupDay/rollupPeriod затем
--     досчитывают in_stock и out_of_stock при ближайшем пересчёте.
-- ============================================================

CREATE TABLE aggregated_metrics_v4 (
  scope_type       TEXT NOT NULL CHECK (scope_type IN ('shop','category','brand','region','caffeine','roast','processing')),
  scope_ref        TEXT NOT NULL,
  stock_filter     TEXT NOT NULL DEFAULT 'all' CHECK (stock_filter IN ('all','in_stock','out_of_stock')),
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
  PRIMARY KEY (scope_type, scope_ref, stock_filter, period_type, period_key)
) WITHOUT ROWID;

INSERT INTO aggregated_metrics_v4 (
  scope_type, scope_ref, stock_filter, period_type, period_key,
  product_count, avg_price, min_price, max_price,
  price_start, price_end, price_change_pct,
  in_stock_pct, discount_sku_pct,
  avg_rating, rating_start, rating_end, rating_delta,
  reviews_total, reviews_delta, sales_estimate, computed_at
)
SELECT
  scope_type, scope_ref, 'all', period_type, period_key,
  product_count, avg_price, min_price, max_price,
  price_start, price_end, price_change_pct,
  in_stock_pct, discount_sku_pct,
  avg_rating, rating_start, rating_end, rating_delta,
  reviews_total, reviews_delta, sales_estimate, computed_at
FROM aggregated_metrics;

DROP TABLE aggregated_metrics;

ALTER TABLE aggregated_metrics_v4 RENAME TO aggregated_metrics;

-- Сравнительные графики читают сразу все значения разреза за период.
CREATE INDEX idx_metrics_period_scope
  ON aggregated_metrics (scope_type, period_type, period_key, stock_filter);
