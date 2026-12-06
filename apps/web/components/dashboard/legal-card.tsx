import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { formatCompactMoney, formatMoney } from "@/lib/format";
import type { LegalEntity, LegalInfo } from "@/lib/legal";

function entityBadges(entity: LegalEntity) {
  const badges: Array<{ label: string; variant: "success" | "warning" | "secondary" | "destructive" }> = [];
  if (entity.status === "Действующее") badges.push({ label: "Действующее", variant: "success" });
  const courts = entity.courts;
  if (courts.active_cases === 0) badges.push({ label: "Активных судов нет", variant: "success" });
  else if (courts.active_cases != null) badges.push({ label: `Судов: ${courts.active_cases}`, variant: "warning" });
  if (entity.fssp.open_proceedings === 0) badges.push({ label: "ФССП: нет", variant: "success" });
  else if (entity.fssp.open_proceedings != null) badges.push({ label: `ФССП: ${entity.fssp.open_proceedings}`, variant: "warning" });
  if (entity.reliability.bankruptcy === false) badges.push({ label: "Банкротство: нет", variant: "secondary" });
  return badges;
}

function EntityCard({ entity }: { entity: LegalEntity }) {
  const maxRevenue = Math.max(
    ...entity.financials.map((item) => item.revenue_rub ?? 0),
    1,
  );
  return (
    <div className="rounded-lg border bg-background p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <div className="text-xs uppercase tracking-wide text-muted-foreground">{entity.role}</div>
          <h3 className="mt-0.5 text-base font-semibold leading-tight">{entity.short_name}</h3>
        </div>
        <div className="flex flex-wrap justify-end gap-1">
          {entityBadges(entity).map((badge) => (
            <Badge key={badge.label} variant={badge.variant}>
              {badge.label}
            </Badge>
          ))}
        </div>
      </div>

      <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-1.5 text-xs sm:grid-cols-3">
        <div>
          <dt className="text-muted-foreground">ИНН</dt>
          <dd className="font-medium tabular-nums">{entity.inn}</dd>
        </div>
        <div>
          <dt className="text-muted-foreground">ОГРН/ОГРНИП</dt>
          <dd className="font-medium tabular-nums">{entity.ogrn}</dd>
        </div>
        <div>
          <dt className="text-muted-foreground">КПП</dt>
          <dd className="font-medium tabular-nums">{entity.kpp}</dd>
        </div>
        <div>
          <dt className="text-muted-foreground">Регистрация</dt>
          <dd className="font-medium">{entity.registered_at}</dd>
        </div>
        <div className="col-span-2">
          <dt className="text-muted-foreground">ОКВЭД</dt>
          <dd className="font-medium">{entity.okved}</dd>
        </div>
        <div className="col-span-2 sm:col-span-3">
          <dt className="text-muted-foreground">Адрес</dt>
          <dd className="font-medium">{entity.address}</dd>
        </div>
        {entity.director ? (
          <div className="col-span-2">
            <dt className="text-muted-foreground">Руководитель</dt>
            <dd className="font-medium">{entity.director}</dd>
          </div>
        ) : null}
        {entity.employees != null ? (
          <div>
            <dt className="text-muted-foreground">Сотрудники</dt>
            <dd className="font-medium">{entity.employees}</dd>
          </div>
        ) : null}
      </dl>

      <div className="mt-4 space-y-2">
        <div className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
          Выручка и чистая прибыль, ГИР БО / ФНС
        </div>
        {entity.financials.map((item) => (
          <div key={item.year} className="text-xs">
            <div className="mb-1 flex items-baseline justify-between gap-2">
              <span className="font-medium">{item.year}</span>
              <span className="tabular-nums text-muted-foreground">
                {formatCompactMoney(item.revenue_rub)}
                {item.net_profit_rub != null ? ` · прибыль ${formatCompactMoney(item.net_profit_rub)}` : ""}
              </span>
            </div>
            <div className="h-1.5 overflow-hidden rounded-full bg-muted">
              <div
                className="h-full rounded-full bg-emerald-500/70"
                style={{ width: `${Math.max(2, ((item.revenue_rub ?? 0) / maxRevenue) * 100)}%` }}
              />
            </div>
          </div>
        ))}
        <p className="text-[11px] leading-relaxed text-muted-foreground">
          {entity.courts.status}. {entity.fssp.status}. Надежность: {entity.reliability.label}
          {entity.reliability.financial_risks !== "н/д" ? `, финансовые риски ${entity.reliability.financial_risks}` : ""}.
        </p>
      </div>
    </div>
  );
}

export function LegalCard({ legal }: { legal: LegalInfo | null }) {
  if (!legal) {
    return (
      <Card>
        <CardHeader>
          <CardTitle>Карточка компании и юрлица</CardTitle>
          <CardDescription>Досье ещё не заполнено. Запустите `pnpm legal:update`.</CardDescription>
        </CardHeader>
      </Card>
    );
  }

  const primaryRevenue = legal.entities[0]?.financials.find((item) => item.revenue_rub != null);
  return (
    <Card>
      <CardHeader className="pb-3">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <CardTitle>Карточка компании и юрлица</CardTitle>
            <CardDescription>
              {legal.brand} · {legal.primary_entity ?? legal.entities[0]?.short_name}
              {primaryRevenue ? ` · выручка ${formatMoney(primaryRevenue.revenue_rub)} за ${primaryRevenue.year}` : ""}
            </CardDescription>
          </div>
          <Badge variant="outline">обновлено {legal.updated_at}</Badge>
        </div>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="grid gap-3 xl:grid-cols-2">
          {legal.entities.map((entity) => (
            <EntityCard key={entity.ogrn} entity={entity} />
          ))}
        </div>
        {legal.brand_note ? (
          <p className="rounded-md bg-muted/60 p-3 text-[11px] leading-relaxed text-muted-foreground">
            {legal.brand_note}
          </p>
        ) : null}
        <p className="text-[11px] leading-relaxed text-muted-foreground">
          Источник: {legal.source}. {legal.source_note}
        </p>
      </CardContent>
    </Card>
  );
}
