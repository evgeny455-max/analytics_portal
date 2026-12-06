-- ============================================================
-- 0004_processing_and_legal.sql — досье юрлица и срез «Способ обработки»
--
--  1. shops.legal_info TEXT — JSON-досье юрлица (открытые данные ЕГРЮЛ /
--     ГИР БО / ФНС). Заполняется для пилотного магазина tastycoffee.
--  2. aggregated_metrics.scope_type: CHECK допускает 'processing'.
--     Таблица пересоздается с переносом данных (как в 0003): агрегаты
--     не зависят по FK, поэтому пересоздание безопасно.
--
--  Данные в legal_info носят справочный характер и собраны из открытых
--  источников на 2026-12-06. Обновление — scripts/update-legal-info.ts
--  (читает data/legal/tastycoffee.json), чтобы не править миграцию.
-- ============================================================

-- ---- 1. Досье юрлица -------------------------------------------------

ALTER TABLE shops ADD COLUMN legal_info TEXT;

UPDATE shops
SET legal_info = '{
  "brand": "Tasty Coffee",
  "updated_at": "2026-12-06",
  "source": "ЕГРЮЛ / ГИР БО ФНС, открытые агрегаторы (checko.ru, rusprofile.ru, biziq.ru)",
  "source_note": "Справочные открытые данные. Перед юридически значимым использованием проверьте актуальную выписку ЕГРЮЛ и отчетность ФНС.",
  "brand_note": "Tasty Coffee — розничный бренд группы компаний из Ижевска. В публичной оферте интернет-магазина продавцом указано ООО «Кофе с доставкой»; производство и товарные знаки — ООО «Тэйсти Кофе». Юрлицо «Смарт Роастерс» в открытых реестрах как действующий оператор бренда не подтверждено.",
  "primary_entity": "ООО «Тэйсти Кофе»",
  "entities": [
    {
      "role": "Производитель и владелец бренда",
      "name": "Общество с ограниченной ответственностью «Тэйсти Кофе»",
      "short_name": "ООО «Тэйсти Кофе»",
      "status": "Действующее",
      "inn": "1831139275",
      "ogrn": "1101831000633",
      "kpp": "183201001",
      "okpo": "62388842",
      "registered_at": "2010-02-05",
      "okved": "10.83 — Производство чая и кофе",
      "okved_extra": ["46.37 — Торговля оптовая кофе, чаем, какао и пряностями", "93.29 — Деятельность по организации отдыха и развлечений прочая"],
      "address": "426006, Удмуртская Республика, г. Ижевск, ул. Баранова, д. 26, офис 102",
      "director": "Шаров Михаил Николаевич",
      "employees": 100,
      "financials": [
        {"year": 2025, "revenue_rub": 6900000000, "net_profit_rub": 632000000, "revenue_growth_pct": 67, "profit_growth_pct": 56, "source": "ГИР БО / ФНС"},
        {"year": 2024, "revenue_rub": 4130000000, "net_profit_rub": 405000000, "revenue_growth_pct": null, "profit_growth_pct": null, "source": "оценка по темпам роста ГИР БО"}
      ],
      "courts": {
        "total_cases": 2,
        "active_cases": 0,
        "as_plaintiff": 1,
        "as_defendant": 1,
        "last_case": "А71-7588/2018",
        "last_case_date": "2018-05-21",
        "status": "Существенных активных споров нет"
      },
      "fssp": {"open_proceedings": 0, "status": "Открытых исполнительных производств нет"},
      "reliability": {
        "score": 33,
        "label": "Высокая",
        "financial_risks": "не выявлены",
        "tax_debt": "нет сведений о задолженности",
        "bank_accounts_blocked": false,
        "bankruptcy": false
      }
    },
    {
      "role": "Продавец интернет-магазина (публичная оферта)",
      "name": "Общество с ограниченной ответственностью «Кофе с доставкой»",
      "short_name": "ООО «Кофе с доставкой»",
      "status": "Действующее",
      "inn": "1832131543",
      "ogrn": "1151832009196",
      "kpp": "183201001",
      "registered_at": "2015-06-11",
      "okved": "47.91.2 — Торговля розничная через Интернет",
      "address": "426006, Удмуртская Республика, г. Ижевск, ул. Баранова, д. 26, офис 307",
      "director": "Шаров Артем Николаевич",
      "financials": [
        {"year": 2025, "revenue_rub": 3082877000, "net_profit_rub": 83326000, "revenue_growth_pct": 57.6, "profit_growth_pct": null, "source": "Росстат / открытые данные"},
        {"year": 2024, "revenue_rub": 1893323000, "net_profit_rub": null, "revenue_growth_pct": null, "profit_growth_pct": null, "source": "ГИР БО / ФНС"}
      ],
      "courts": {"total_cases": null, "active_cases": null, "status": "Проверяется по картотеке арбитражных дел"},
      "fssp": {"open_proceedings": null, "status": "Проверяется по банку данных ФССП"},
      "reliability": {"score": null, "label": "н/д", "financial_risks": "н/д", "tax_debt": "н/д", "bank_accounts_blocked": null, "bankruptcy": null}
    }
  ]
}',
    updated_at = datetime('now')
WHERE slug = 'tastycoffee';

-- ---- 2. Новый scope_type 'processing' --------------------------------

CREATE TABLE aggregated_metrics_v3 (
  scope_type       TEXT NOT NULL CHECK (scope_type IN ('shop','category','brand','region','caffeine','roast','processing')),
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

INSERT INTO aggregated_metrics_v3 (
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

ALTER TABLE aggregated_metrics_v3 RENAME TO aggregated_metrics;

CREATE INDEX idx_metrics_period ON aggregated_metrics (period_type, period_key);
