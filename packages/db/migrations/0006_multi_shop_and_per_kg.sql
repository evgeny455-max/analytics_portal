-- ============================================================
-- 0006_multi_shop_and_per_kg.sql — Torrefacto, Мойчай и цена за 1 кг
--
--  1. Новые магазины в shops + открытые реквизиты юрлиц.
--  2. shops.has_stock_data — у магазина есть числовые остатки
--     (для реального расхода/GMV по stock_movements).
--  3. aggregated_metrics.avg_price_per_kg — приведенная цена весовых SKU.
-- ============================================================

-- ---- 0. Новые колонки -----------------------------------------------

ALTER TABLE shops ADD COLUMN has_stock_data INTEGER NOT NULL DEFAULT 0;

-- ---- 1. Магазины -----------------------------------------------------

INSERT OR IGNORE INTO shops (slug, name, base_url, parser, has_stock_data)
VALUES ('torrefacto', 'Torrefacto', 'https://torrefacto.ru', 'torrefacto', 0);

INSERT OR IGNORE INTO shops (slug, name, base_url, parser, has_stock_data)
VALUES ('moychay', 'Мойчай', 'https://moychay.ru', 'moychay', 1);

UPDATE shops
SET legal_info = '{
  "brand": "Torrefacto",
  "updated_at": "2026-12-07",
  "source": "ЕГРЮЛ / ГИР БО ФНС, открытые агрегаторы (reabiz.ru, kontragent.vbr.ru, companies.rbc.ru)",
  "source_note": "Справочные открытые данные. Перед юридически значимым использованием проверьте актуальную выписку ЕГРЮЛ/ЕГРИП и отчетность ФНС.",
  "brand_note": "Torrefacto — бренд свежеобжаренного кофе, чая и шоколада. В открытых реестрах бренд связан с ООО «Торрефакто» (адрес на 2-й Энтузиастов) и производственной компанией ООО «Кофе ТФ» (Домодедово, Шишкино).",
  "primary_entity": "ООО «Торрефакто»",
  "entities": [
    {
      "role": "Юридическое лицо бренда (розничная торговля)",
      "name": "Общество с ограниченной ответственностью «Торрефакто»",
      "short_name": "ООО «Торрефакто»",
      "status": "Действующее",
      "inn": "7729467999",
      "ogrn": "1157746649830",
      "kpp": "772001001",
      "registered_at": "2015-07-16",
      "okved": "47.11 — Торговля розничная преимущественно пищевыми продуктами, включая напитки, и табачными изделиями",
      "address": "111024, г. Москва, ул. 2-я Энтузиастов, д. 5, эт. 3, пом. VII, ком. 6",
      "financials": [
        {"year": 2025, "revenue_rub": 5000, "net_profit_rub": null, "revenue_growth_pct": null, "profit_growth_pct": null, "source": "ГИР БО / ФНС (открытые данные)"}
      ],
      "courts": {"total_cases": null, "active_cases": null, "status": "Проверяется по картотеке арбитражных дел"},
      "fssp": {"open_proceedings": null, "status": "Проверяется по банку данных ФССП"},
      "reliability": {"score": null, "label": "н/д", "financial_risks": "н/д", "tax_debt": "н/д", "bank_accounts_blocked": null, "bankruptcy": null}
    },
    {
      "role": "Производство и интернет-магазин (операционная компания)",
      "name": "Общество с ограниченной ответственностью «Кофе ТФ»",
      "short_name": "ООО «Кофе ТФ»",
      "status": "Действующее",
      "inn": "5027242856",
      "ogrn": "1165027056996",
      "kpp": "500901001",
      "registered_at": "2016-07-18",
      "okved": "47.91 — Торговля розничная по почте или по информационно-коммуникационной сети Интернет",
      "address": "142062, Московская обл., г. Домодедово, с. Шишкино, д. 49, эт. 1, пом. I",
      "director": "Савинов Илья Андреевич",
      "financials": [
        {"year": 2025, "revenue_rub": 1434826000, "net_profit_rub": 78936000, "revenue_growth_pct": null, "profit_growth_pct": null, "source": "ГИР БО / ФНС"},
        {"year": 2024, "revenue_rub": 436903000, "net_profit_rub": null, "revenue_growth_pct": null, "profit_growth_pct": null, "source": "ГИР БО / ФНС"}
      ],
      "courts": {"total_cases": null, "active_cases": null, "status": "Проверяется по картотеке арбитражных дел"},
      "fssp": {"open_proceedings": null, "status": "Проверяется по банку данных ФССП"},
      "reliability": {"score": null, "label": "н/д", "financial_risks": "н/д", "tax_debt": "н/д", "bank_accounts_blocked": null, "bankruptcy": null}
    }
  ]
}'
WHERE slug = 'torrefacto';

UPDATE shops
SET legal_info = '{
  "brand": "Мойчай",
  "updated_at": "2026-12-07",
  "source": "ЕГРИП / открытые данные moychay.ru (раздел «О компании»)",
  "source_note": "Справочные открытые данные. Перед юридически значимым использованием проверьте актуальные реквизиты и выписку ЕГРИП.",
  "brand_note": "Мойчай.ру — сеть чайных клубов и интернет-магазин китайского чая. Продавец по публичным реквизитам — ИП Ястребова Марина Александровна; товарный знак «МОЙЧАЙ.РУ» зарегистрирован на ООО «Бодхи» (по данным Роспатента).",
  "primary_entity": "ИП Ястребова Марина Александровна",
  "entities": [
    {
      "role": "Продавец и владелец бренда",
      "name": "Индивидуальный предприниматель Ястребова Марина Александровна",
      "short_name": "ИП Ястребова М. А.",
      "status": "Действующий",
      "inn": "772034192509",
      "ogrn": "311774607300490",
      "kpp": "—",
      "registered_at": "2011",
      "okved": "47.29.35 — Торговля розничная чаем, кофе, какао в специализированных магазинах",
      "address": "г. Москва (полный адрес регистрации ИП не публикуется — персональные данные физлица)",
      "director": "Ястребова Марина Александровна",
      "financials": [],
      "courts": {"total_cases": null, "active_cases": null, "status": "Проверяется по картотеке арбитражных дел"},
      "fssp": {"open_proceedings": null, "status": "Проверяется по банку данных ФССП"},
      "reliability": {"score": null, "label": "н/д", "financial_risks": "н/д", "tax_debt": "н/д", "bank_accounts_blocked": null, "bankruptcy": null}
    }
  ]
}'
WHERE slug = 'moychay';

-- ---- 2. Признак числовых остатков ------------------------------------

UPDATE shops SET has_stock_data = 1 WHERE slug = 'moychay';

-- ---- 3. Приведенная цена за 1 кг --------------------------------------

ALTER TABLE aggregated_metrics ADD COLUMN avg_price_per_kg REAL;
