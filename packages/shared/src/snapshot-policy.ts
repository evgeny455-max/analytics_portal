/**
 * Политика дельта-снимков и делистинга (аудит бюджета Cloudflare D1,
 * Free tier: 100k rows written/day на 65k+ SKU).
 *
 * Инвариант цепочки: heartbeat (7) <= carry-окно rollup (7 дней,
 * т.е. date(?, '-6 day')) <= делистинг (14 дней, '-13 day').
 * Пока товар жив, у его текущей версии всегда есть снимок не старше
 * heartbeat; rollup добирает «тихие» дни без снимков carry-forward;
 * делистинг срабатывает, только когда снимков нет две недели.
 */

/** Снимок дня пишется не реже раза в N дней, даже если ничего не менялось. */
export const SNAPSHOT_HEARTBEAT_DAYS = 7;

/** rollupDay берет последний снимок в окне [date − N, date] (в днях). */
export const SNAPSHOT_CARRY_WINDOW_DAYS = 6;

/** Делистинг: у активного товара нет снимков последние N+1 дней. */
export const DELIST_AFTER_STALE_DAYS = 13;
