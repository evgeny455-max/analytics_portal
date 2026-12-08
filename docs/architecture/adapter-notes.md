# Адаптер Cloudflare для Next.js: от next-on-pages к OpenNext

Дата обновления: 2026-12-07 (аудит после Этапа 4).

## Роадмап: масштабирование на магазины из других ниш (аудит, раздел 4)

Выполнено в этом проходе: freshness по всем магазинам, дефолтный магазин
без хардкода, robots-фильтр как общая утилита парсеров. Остались
осознанно отложенные изменения — они требуют миграции схемы и затрагивают
shared-контракт, поэтому делать их стоит отдельным этапом перед 4-м
магазином:

1. **Реестр срезов вместо кофейных констант.** Сейчас логика нормализации
   характеристик существует в 4 копиях: SQL в `packages/db/src/rollup.ts`
   (`region/caffeine/roast/processing` прибиты к `c.slug = 'coffee'` и
   русским ключам атрибутов), SQL в `apps/web/lib/queries/scope-sql.ts`,
   JS в `apps/web/lib/queries/shared.ts` и `apps/web/lib/product-attrs.ts`.
   Целевое состояние: `scope_definitions(scope_type, category_slug,
   attribute_key, normalize)` — единый источник, из которого rollup и
   витрина строят выражения; парсеры пишут предвычисленные ключи
   `«... (норм.)»` (паттерн уже есть для региона/обжарки/обработки —
   довести до всех срезов и удалить runtime-CASE).
2. **Категории per-shop.** `CATEGORY_SLUGS` в
   `packages/shared/src/product-record.ts` — глобальный enum из 5 ниш;
   для косметики/книг/спортпита нужны свободные slug'и с allowlist на
   стороне магазина (названия уже хранятся в `categories.name`).
3. **CHECK-констрейнт `scope_type`** (миграция 0005) — новый разрез
   потребует пересоздания `aggregated_metrics`; при рефакторинге
   валифицировать значения в коде и убрать CHECK.
4. **Только дневной rollup.** Материализация `month`/`quarter`/`year`
   удалена: дашборд читает ≤365 day-строк и агрегирует их в JS
   (`packages/shared/src/range.ts`). При 20+ магазинах следующий шаг —
   шардировать `rollupDay(executor, date, shopId?)`, чтобы не сканировать
   снимки всех магазинов за один вызов.

## Итог

`apps/web` переведён с `@cloudflare/next-on-pages` на
**`@opennextjs/cloudflare` 1.20.20**:

- Next.js 15.5.29, React 19.1.0;
- Cloudflare Workers + Static Assets (Pages для новых проектов — legacy);
- D1 через `getCloudflareContext().env.DB`;
- middleware, server actions, динамический App Router/RSC работают;
- деплой: `opennextjs-cloudflare build && opennextjs-cloudflare deploy`;
- локальный runtime: `pnpm web:preview` → `wrangler dev` на `http://localhost:8787`.

## Почему пришлось мигрировать

Старый `next-on-pages@1.13.16` на динамическом App Router Next 15 падал в
собранном Pages-воркере:

```
Error: Could not find the module "NNNN" in the React Server Consumer Manifest
```

Ошибка не зависела от содержимого страницы и воспроизводилась в разных
комбинациях Next/React/Vercel CLI (см. историю ниже).
`next-on-pages` находится в maintenance; OpenNext — актуальный путь.

## Windows-особенности

1. **Symlink EPERM.** Next standalone копирует зависимости симлинками.
   Без Developer Mode Windows выдаёт `EPERM`. Решение:
   `scripts/opennext.mjs` подключает `scripts/windows-symlink-shim.cjs`,
   который заменяет symlink'и junction'ами/копиями.
2. **pnpm isolated node_modules.** В `.next/standalone` терялись
   транзитивные пакеты (`@swc/helpers`, `styled-jsx`, `client-only`), и
   esbuild падал на этапе бандлинга. Решение: `nodeLinker: hoisted` в
   `pnpm-workspace.yaml` — реальные каталоги вместо симлинков.
3. OpenNext предупреждает, что Windows не является полностью
   поддерживаемой платформой. Для CI рекомендуется Linux; локальная
   сборка на Windows проверена и работает.

## Что осталось от старого подхода

- `scripts/windows-symlink-shim.cjs` — общий shim, теперь используется
  OpenNext-сборкой.
- `scripts/build-web.mjs` и зависимость `vercel` удалены.
- `next.config.mjs` использует `initOpenNextCloudflareForDev()` для
  локальных bindings в `next dev`.

## Историческая таблица (next-on-pages, этап 2–3)

| Вариант | Результат |
|---|---|
| Next 15.5.2 + React 19.1.0 + Vercel 47.0.4 | RSC manifest error |
| Next 15.5.2 + React 19.3.1 | RSC manifest error |
| Next 15.3.5 + React 19.1.0 / 19.3.1 | RSC manifest error |
| Vercel CLI 68.6.0 вместо 47.0.4 | RSC manifest error |
| Симлинки → junction'ы / полное копирование | RSC manifest error |
| `--disableChunksDedup`, `nodejs_compat` | RSC manifest error |

Ошибка возникала в runtime RSC самого Pages-воркера, а не в коде страниц.
