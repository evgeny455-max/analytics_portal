-- ============================================================
-- 0010_ingest_runs_payload_date.sql — watermark пересчета rollup
--
--  payload_date — дата collected_at чанка (YYYY-MM-DD). Cron-воркер
--  хранит в job_state ключ `day:<date>` со временем последнего
--  обработанного MAX(finished_at) для этой payload-даты и пропускает
--  пересчет дней, по которым не было новых успешных чанков (аудит
--  бюджета D1: окно из 3 дней раньше пересчитывалось целиком каждый
--  день — ~2/3 записей и чтений rollup тратились впустую).
--
--  Дата payload, а не finished_at: хвостовые чанки ингеста, дописанные
--  после запуска daily-задачи, остаются видимы для watermark (окно
--  пересчета сохраняет смысл из apps/worker/src/index.ts).
-- ============================================================

ALTER TABLE ingest_runs ADD COLUMN payload_date TEXT;

CREATE INDEX idx_ingest_runs_payload_date ON ingest_runs (payload_date, status);
