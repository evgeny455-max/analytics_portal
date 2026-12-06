import type { Dimension } from "./types";

/**
 * SQL-выражения нормализации характеристик для фильтров.
 * Дублируют CASE из packages/db/src/rollup.ts, но работают по строкам
 * products (для таблицы SKU и глубины скидок).
 */
const REGION_RAW = `COALESCE(
  json_extract(p.attributes, '$."Регион"'),
  json_extract(p.attributes, '$."Страна"')
)`;

export const REGION_SQL = `COALESCE(
  json_extract(p.attributes, '$."Регион (норм.)"'),
  lower(trim(replace(replace(replace(
    ${REGION_RAW}, char(160), ' '), '  ', ' '), '  ', ' ')))
)`;

const ROAST_RAW = `json_extract(p.attributes, '$."Степень обжарки"')`;

export const ROAST_SQL = `COALESCE(
  json_extract(p.attributes, '$."Обжарка (норм.)"'),
  CASE
    WHEN ${ROAST_RAW} LIKE '%эспрессо%' THEN 'Эспрессо'
    WHEN ${ROAST_RAW} LIKE '%фильтр%' THEN 'Фильтр'
    WHEN ${ROAST_RAW} LIKE '%средн%' THEN 'Средняя'
    WHEN ${ROAST_RAW} LIKE '%тёмн%' OR ${ROAST_RAW} LIKE '%темн%' THEN 'Тёмная'
    WHEN ${ROAST_RAW} LIKE '%светл%' THEN 'Светлая'
    WHEN ${ROAST_RAW} LIKE '%омни%' THEN 'Омни'
  END
)`;

const PROCESSING_RAW = `json_extract(p.attributes, '$."Способ обработки"')`;

export const PROCESSING_SQL = `COALESCE(
  json_extract(p.attributes, '$."Обработка (норм.)"'),
  CASE
    WHEN ${PROCESSING_RAW} LIKE '%анаэроб%' OR ${PROCESSING_RAW} LIKE '%Анаэроб%'
      OR ${PROCESSING_RAW} LIKE '%anaerob%' THEN 'Анаэробный'
    WHEN ${PROCESSING_RAW} LIKE '%хани%' OR ${PROCESSING_RAW} LIKE '%Хани%'
      OR ${PROCESSING_RAW} LIKE '%honey%' THEN 'Хани'
    WHEN ${PROCESSING_RAW} LIKE '%смес%' OR ${PROCESSING_RAW} LIKE '%Смес%'
      OR ${PROCESSING_RAW} LIKE '%blend%' THEN 'Смесь'
    WHEN ${PROCESSING_RAW} LIKE '%мыт%' OR ${PROCESSING_RAW} LIKE '%Мыт%'
      OR ${PROCESSING_RAW} LIKE '%washed%' THEN 'Мытый'
    WHEN ${PROCESSING_RAW} LIKE '%натурал%' OR ${PROCESSING_RAW} LIKE '%Натурал%'
      OR ${PROCESSING_RAW} LIKE '%natural%' THEN 'Натуральный'
    WHEN ${PROCESSING_RAW} LIKE '%этилацетат%' OR ${PROCESSING_RAW} LIKE '%Этилацетат%'
      OR ${PROCESSING_RAW} LIKE '%ethyl acetate%' THEN 'Без кофеина (EA)'
    WHEN trim(COALESCE(${PROCESSING_RAW}, '')) <> '' THEN trim(${PROCESSING_RAW})
  END
)`;

export const CAFFEINE_SQL = `CAST(replace(replace(
  json_extract(p.attributes, '$."Содержание кофеина"'), ',', '.'), '%', ''
) AS REAL)`;

export const DECAF_SQL = `EXISTS (
  SELECT 1 FROM product_tags dt
   WHERE dt.product_id = p.id AND dt.tag = 'decaf'
)`;

export interface ScopeClause {
  sql: string;
  params: string[];
}

/** Фильтр по выбранному разрезу. Для shop — без дополнительного условия. */
export function scopeClause(dimension: Dimension, value: string): ScopeClause {
  switch (dimension) {
    case "shop":
      return { sql: "1 = 1", params: [] };
    case "category":
      return { sql: "c.slug = ?", params: [value] };
    case "region":
      return { sql: `${REGION_SQL} = ?`, params: [value] };
    case "roast":
      return { sql: `${ROAST_SQL} = ?`, params: [value] };
    case "processing":
      return { sql: `${PROCESSING_SQL} = ?`, params: [value] };
    case "caffeine": {
      if (value === "Decaf (<0.2%)") {
        return { sql: `(${DECAF_SQL} OR ${CAFFEINE_SQL} < 0.2)`, params: [] };
      }
      if (value === "Низкий (до 1.15%)") {
        return { sql: `(${CAFFEINE_SQL} >= 0.2 AND ${CAFFEINE_SQL} < 1.15)`, params: [] };
      }
      if (value === "Средний (1.15–1.4%)") {
        return { sql: `(${CAFFEINE_SQL} >= 1.15 AND ${CAFFEINE_SQL} <= 1.4)`, params: [] };
      }
      return { sql: `(${DECAF_SQL} = 0 AND ${CAFFEINE_SQL} > 1.4)`, params: [] };
    }
  }
}
