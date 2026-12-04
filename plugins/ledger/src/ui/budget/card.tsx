// «Бюджет месяца» on «Обзор»: spent of the budget and mandatory payments left, Spain and Russia apart.
import type { BudgetCardView } from "../../core/budget/contract.ts";
import type { ForecastCardView } from "../../core/forecast/contract.ts";
import { formatDay } from "../kit/dates.ts";
import { Button } from "../kit/button.tsx";
import { monthTitle } from "../kit/dates.ts";
import { amount } from "../kit/money.ts";
import { Notice } from "../kit/notice.tsx";
import { regionTitles } from "./model.ts";
import { goalStateText, monthShort } from "./plan-model.ts";

type Resource<T> = { status: "loading" } | { status: "error"; message: string } | { status: "ready"; value: T };

/** «Цель: Машина — 1 500,00 € из 6 000,00 € к 30.06.2027 · провал с апр 2027: −856,40 €»; empty — nothing to say. */
export function planLine(plan: ForecastCardView[keyof Omit<ForecastCardView, "taxes">]) {
  const parts: string[] = [];
  if (plan.goal) {
    const saved = plan.goal.savedMinor === null ? "нет данных" : amount(plan.goal.savedMinor, plan.currency);
    const target = plan.goal.targetMinor === null ? "" : ` из ${amount(plan.goal.targetMinor, plan.currency)}`;
    parts.push(`цель «${plan.goal.title}»: ${saved}${target}${plan.goal.deadline ? ` к ${formatDay(plan.goal.deadline)}` : ""} · ${goalStateText[plan.goal.state].toLocaleLowerCase("ru")}`);
  }
  if (plan.firstDip) parts.push(`провал с ${monthShort(plan.firstDip.month)}: ${amount(plan.firstDip.endMinor, plan.currency)}`);
  return parts.join(" · ");
}

export function BudgetCard({ data, plan, open }: { data: Resource<BudgetCardView>; plan?: Resource<ForecastCardView>; open(): void }) {
  if (data.status === "loading") return <p role="status" className="ledger-overview-muted">Загрузка бюджета месяца…</p>;
  if (data.status === "error") return <Notice tone="error" label="Бюджет месяца">{data.message}</Notice>;
  const view = data.value;
  return <section className="ledger-overview-card ledger-budget-card" aria-label="Бюджет месяца">
    <h2>Бюджет месяца · {monthTitle(view.month)}</h2>
    <dl className="ledger-overview-list">{(["ES", "RU"] as const).map(region => {
      const own = view[region];
      const spent = own.budgetMinor === "0" ? `потрачено ${amount(own.spentMinor, own.currency)}, лимитов нет`
        : `потрачено ${amount(own.spentMinor, own.currency)} из ${amount(own.budgetMinor, own.currency)}`;
      const exchange = own.exchange.count ? ` · обмен валюты: ${own.exchange.outMinor !== "0" ? `ушло ${amount(own.exchange.outMinor, own.currency)}` : ""}${
        own.exchange.outMinor !== "0" && own.exchange.inMinor !== "0" ? " / " : ""}${own.exchange.inMinor !== "0" ? `пришло ${amount(own.exchange.inMinor, own.currency)}` : ""}` : "";
      return <div key={region}>
        <dt>{regionTitles[region]}</dt>
        <dd>{spent} · обязательных осталось {amount(own.mandatoryLeftMinor, own.currency)}{exchange}</dd>
        {plan?.status === "ready" && planLine(plan.value[region]) && <dd className="ledger-budget-card-plan">{planLine(plan.value[region])}</dd>}
      </div>;
    })}</dl>
    {!view.taxes && <p className="ledger-overview-muted">Налоговые сроки — в «Бюджете»: на карточке они не пересчитываются.</p>}
    <div className="ledger-overview-actions"><Button rank="quiet" onClick={open}>Открыть бюджет</Button></div>
  </section>;
}
