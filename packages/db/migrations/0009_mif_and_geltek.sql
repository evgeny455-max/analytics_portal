-- ============================================================
-- 0009_mif_and_geltek.sql — Издательство МИФ (книги) и Гельтек (косметика)
--
--  1. Новые магазины в shops: mif (mann-ivanov-ferber.ru) и
--     geltek (geltek.ru), оба с числовыми остатками
--     (has_stock_data = 1: MAX_QUANTITY/stock в данных карточки).
--  2. Открытые реквизиты юрлиц в legal_info (ЕГРЮЛ / сайт магазина).
--  3. aggregated_metrics: снят устаревший CHECK на scope_type —
--     состав срезов держит код (packages/db/src/rollup.ts), и каждое
--     расширение списка больше не требует пересоздания таблицы.
--     Пересоздание переносит все строки (как в 0004/0005).
-- ============================================================

-- ---- 1. Магазины ------------------------------------------------------

INSERT OR IGNORE INTO shops (slug, name, base_url, parser, has_stock_data)
VALUES ('mif', 'Издательство МИФ', 'https://mann-ivanov-ferber.ru', 'mif', 1);

INSERT OR IGNORE INTO shops (slug, name, base_url, parser, has_stock_data)
VALUES ('geltek', 'Гельтек', 'https://geltek.ru', 'geltek', 1);

UPDATE shops
SET legal_info = '{
  "brand": "Издательство МИФ",
  "updated_at": "2026-12-07",
  "source": "ЕГРЮЛ / ГИР БО ФНС, открытые агрегаторы (checko.ru, rusprofile.ru), сайт издательства",
  "source_note": "Справочные открытые данные. Перед юридически значимым использованием проверьте актуальную выписку ЕГРЮЛ и отчетность ФНС.",
  "brand_note": "МИФ — издательство деловой и научно-популярной литературы (основано в 2005 году), входит в издательскую группу «Эксмо-АСТ». Оператор бренда и интернет-магазина — ООО «Манн, Иванов и Фербер». Историческое ООО «Издательство Манн, Иванов и Фербер» (ИНН 7706732136) ликвидировано в 2016 году и к текущей операционной компании отношения не имеет.",
  "primary_entity": "ООО «Манн, Иванов и Фербер»",
  "entities": [
    {
      "role": "Оператор бренда и интернет-магазина",
      "name": "Общество с ограниченной ответственностью «Манн, Иванов и Фербер»",
      "short_name": "ООО «Манн, Иванов и Фербер»",
      "status": "Действующее",
      "inn": "7703809969",
      "ogrn": "1147746441963",
      "kpp": null,
      "registered_at": "2014",
      "okved": "58.11 — Издание книг",
      "address": "123104, г. Москва, Б. Козихинский пер., д. 7, стр. 2",
      "director": "Утробин Дмитрий Александрович",
      "financials": [
        {"year": 2024, "revenue_rub": 2200000000, "net_profit_rub": 278000000, "revenue_growth_pct": null, "profit_growth_pct": null, "source": "оценка по открытым данным ГИР БО (округлено)"}
      ],
      "courts": {"total_cases": null, "active_cases": null, "status": "Проверяется по картотеке арбитражных дел"},
      "fssp": {"open_proceedings": null, "status": "Проверяется по банку данных ФССП"},
      "reliability": {"score": null, "label": "н/д", "financial_risks": "н/д", "tax_debt": "н/д", "bank_accounts_blocked": null, "bankruptcy": null}
    }
  ]
}',
    updated_at = datetime('now')
WHERE slug = 'mif';

UPDATE shops
SET legal_info = '{
  "brand": "Гельтек",
  "updated_at": "2026-12-07",
  "source": "ЕГРЮЛ / ГИР БО ФНС, открытые агрегаторы (spark-interfax.ru, kontur.ru, rusprofile.ru), JSON-LD сайта geltek.ru",
  "source_note": "Справочные открытые данные. Перед юридически значимым использованием проверьте актуальную выписку ЕГРЮЛ и отчетность ФНС.",
  "brand_note": "Гельтек — бренд профессиональной и домашней косметики (Geltek, The U, Блефарогель и др.). Производитель и продавец — ООО «Гельтек-Медика»; реквизиты ИНН/ОГРН и адрес опубликованы самим магазином в structured data сайта.",
  "primary_entity": "ООО «Гельтек-Медика»",
  "entities": [
    {
      "role": "Производитель и продавец бренда",
      "name": "Общество с ограниченной ответственностью «Гельтек-Медика»",
      "short_name": "ООО «Гельтек-Медика»",
      "status": "Действующее",
      "inn": "7729523682",
      "ogrn": "1057746615904",
      "kpp": "772401001",
      "okpo": "76063983",
      "registered_at": "2005-04-08",
      "okved": "20.42 — Производство парфюмерных и косметических средств",
      "okved_extra": ["46.46.2 — Торговля оптовая изделиями, применяемыми в медицинских целях", "21.20.2 — Производство материалов, применяемых в медицинских целях"],
      "address": "115201, г. Москва, 1-й Варшавский пр-д, д. 2, стр. 8, офис 411",
      "director": "Шанин Дмитрий Олегович",
      "financials": [
        {"year": 2025, "revenue_rub": 5100000000, "net_profit_rub": null, "revenue_growth_pct": null, "profit_growth_pct": null, "source": "Контур.Фокус / ГИР БО (округлено)"}
      ],
      "courts": {"total_cases": null, "active_cases": null, "status": "Проверяется по картотеке арбитражных дел"},
      "fssp": {"open_proceedings": null, "status": "Проверяется по банку данных ФССП"},
      "reliability": {"score": null, "label": "ruBBB (Эксперт РА, 09.2026)", "financial_risks": "н/д", "tax_debt": "н/д", "bank_accounts_blocked": null, "bankruptcy": null}
    }
  ]
}',
    updated_at = datetime('now')
WHERE slug = 'geltek';

-- ---- 2. aggregated_metrics без CHECK на scope_type -------------------
-- Состав срезов фиксирует код rollup.ts (shop/category/region/roast/
-- processing/caffeine); новых значений схема не ограничивает.

CREATE TABLE aggregated_metrics_v5 (
  scope_type       TEXT NOT NULL,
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
  avg_price_per_kg REAL,
  sales_gmv_estimate REAL,
  discount_depth_pct REAL,
  PRIMARY KEY (scope_type, scope_ref, stock_filter, period_type, period_key)
) WITHOUT ROWID;

INSERT INTO aggregated_metrics_v5 (
  scope_type, scope_ref, stock_filter, period_type, period_key,
  product_count, avg_price, min_price, max_price,
  price_start, price_end, price_change_pct,
  in_stock_pct, discount_sku_pct,
  avg_rating, rating_start, rating_end, rating_delta,
  reviews_total, reviews_delta, sales_estimate, computed_at,
  avg_price_per_kg, sales_gmv_estimate, discount_depth_pct
)
SELECT
  scope_type, scope_ref, stock_filter, period_type, period_key,
  product_count, avg_price, min_price, max_price,
  price_start, price_end, price_change_pct,
  in_stock_pct, discount_sku_pct,
  avg_rating, rating_start, rating_end, rating_delta,
  reviews_total, reviews_delta, sales_estimate, computed_at,
  avg_price_per_kg, sales_gmv_estimate, discount_depth_pct
FROM aggregated_metrics;

DROP TABLE aggregated_metrics;

ALTER TABLE aggregated_metrics_v5 RENAME TO aggregated_metrics;

CREATE INDEX idx_metrics_period ON aggregated_metrics (period_type, period_key);

-- Сравнительные графики читают сразу все значения разреза за период.
CREATE INDEX idx_metrics_period_scope
  ON aggregated_metrics (scope_type, period_type, period_key, stock_filter);
