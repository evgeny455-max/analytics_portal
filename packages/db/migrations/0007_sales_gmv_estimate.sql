-- ============================================================
-- 0007_sales_gmv_estimate.sql — денежная оценка реальных продаж
--
--  sales_estimate     — расход остатков в единицах (г или шт).
--  sales_gmv_estimate — тот же расход в рублях по цене дня:
--                       для весовых SKU price / weight_g * граммы,
--                       для штучных — price * штуки.
-- ============================================================

ALTER TABLE aggregated_metrics ADD COLUMN sales_gmv_estimate REAL;
