// «Бюджет месяца» on «Обзор»: spent of the budget and mandatory payments left, Spain and Russia apart.
import type { BudgetCardView } from "../../core/budget/contract.ts";
import { Button } from "../kit/button.tsx";
import { monthTitle } from "../kit/dates.ts";
import { amount } from "../kit/money.ts";
import { Notice } from "../kit/notice.tsx";
import { regionTitles } from "./model.ts";

type Resource<T> = { status: "loading" } | { status: "error"; message: string } | { status: "ready"; value: T };

export function BudgetCard({ data, open }: { data: Resource<BudgetCardView>; open(): void }) {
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
      </div>;
    })}</dl>
    {!view.taxes && <p className="ledger-overview-muted">Налоговые сроки — в «Бюджете»: на карточке они не пересчитываются.</p>}
    <div className="ledger-overview-actions"><Button rank="quiet" onClick={open}>Открыть бюджет</Button></div>
  </section>;
}
