/**
 * Политика дельта-снимков и делистинга (аудит бюджета Cloudflare D1,
 * Free tier: 100k rows written/day на 65k+ SKU).
 *
 * Инвариант цепочки: heartbeat (7) <= carry-окно rollup (13 дней,
 * т.е. date(?, '-13 day')) == делистинг (14 дней, '-13 day').
 * Пока товар жив, у его текущей версии всегда есть снимок не старше
 * heartbeat; rollup добирает «тихие» дни без снимков carry-forward;
 * делистинг срабатывает, только когда снимков нет две недели.
 *
 * Carry-окно сознательно шире heartbeat: клиентский дельта-кэш
 * (scripts/ingest-state.ts) шлёт неизменный SKU раз в 7 дней, а
 * carry-запас в 13 дней переживает ещё и сбои парсера/прогона до 6 дней.
 */
export const SNAPSHOT_HEARTBEAT_DAYS = 7;

/** rollupDay берет последний снимок в окне [date − N, date] (в днях). */
export const SNAPSHOT_CARRY_WINDOW_DAYS = 13;

/** Делистинг: у активного товара нет снимков последние N+1 дней. */
export const DELIST_AFTER_STALE_DAYS = 13;
