// «Обмен валюты» of the month: the owner's own money changed between roubles and euros. Pairs show the deal's rate for
// reference; the sums of two currencies are never added.
import { useState } from "react";
import type { BudgetMonthView } from "../../core/budget/contract.ts";
import { Button } from "../kit/button.tsx";
import { formatDay } from "../kit/dates.ts";
import { Disclosure } from "../kit/disclosure.tsx";
import { Field, FieldGrid } from "../kit/field.tsx";
import { amount } from "../kit/money.ts";
import { ExchangeDeals, type ExchangeDealActions, type ExchangeDealsData } from "./exchange-deals.tsx";

type Key = { account: string; id: string };
export interface ExchangeActions extends ExchangeDealActions {
  linkExchange(from: Key, to: Key): Promise<void>;
  unlinkExchange(from: Key, to: Key): Promise<void>;
}
type Operation = BudgetMonthView["exchangeOperations"][number];
const ref = (row: Key) => `${row.account}\u0000${row.id}`;
const label = (row: Operation) => `${formatDay(row.date)} · ${amount(row.minor.replace(/^-/u, ""), row.currency)} · ${row.description}`;

export function ExchangePanel({ view, deals, actions, act }: { view: BudgetMonthView; deals?: ExchangeDealsData | null; actions: ExchangeActions;
  act(run: () => Promise<void>): void }) {
  const paired = new Set(view.exchangePairs.flatMap(pair => [ref(pair.from), ref(pair.to)]));
  const free = view.exchangeOperations.filter(row => !paired.has(ref(row)));
  const debits = free.filter(row => row.minor.startsWith("-"));
  const credits = free.filter(row => !row.minor.startsWith("-"));
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  if (!view.exchangeOperations.length) return null;
  const find = (key: string) => free.find(row => ref(row) === key);
  const chosenFrom = find(from) ?? debits[0];
  const chosenTo = find(to) ?? credits.find(row => row.currency !== chosenFrom?.currency);
  return <section className="ledger-budget-region" aria-label="Обмен валюты">
    <header className="ledger-budget-head">
      <h2>Обмен валюты</h2>
      <span className="ledger-overview-muted">свои деньги · не доход и не расход · курс справочно</span>
    </header>
    {view.exchangePairs.length > 0 && <ul className="ledger-budget-rows" aria-label="Связанные обмены">
      {view.exchangePairs.map(pair => <li key={ref(pair.from)} className="ledger-budget-row">
        <div className="ledger-budget-row-main">
          <span className="ledger-budget-row-title">{amount(pair.from.minor.replace(/^-/u, ""), pair.from.currency)} → {amount(pair.to.minor, pair.to.currency)}</span>
          <small className="ledger-budget-row-detail">{formatDay(pair.from.date)} → {formatDay(pair.to.date)}</small>
        </div>
        <strong className="ledger-budget-sum">{pair.rate ? `курс ${pair.rate}` : "—"}</strong>
        <div className="ledger-budget-row-actions">
          <Button rank="quiet" onClick={() => act(() => actions.unlinkExchange(pair.from, pair.to))}>Развязать</Button>
        </div>
      </li>)}
    </ul>}
    {/* Deals (small slice 18): «Оформить обмен» makes a deal of one debit and its credits, expected ones included; the
        earlier pairs stay listed above and can be unlinked. */}
    {deals ? <ExchangeDeals data={deals} debits={view.exchangeOperations} actions={actions} act={act} />
      : debits.length > 0 && credits.length > 0 && <Disclosure label="Связать обмен и увидеть курс">
      <FieldGrid>
        <Field label="Ушло">{control => <select {...control} value={chosenFrom ? ref(chosenFrom) : ""} onChange={event => setFrom(event.currentTarget.value)}>
          {debits.map(row => <option key={ref(row)} value={ref(row)}>{label(row)}</option>)}</select>}</Field>
        <Field label="Пришло">{control => <select {...control} value={chosenTo ? ref(chosenTo) : ""} onChange={event => setTo(event.currentTarget.value)}>
          {credits.map(row => <option key={ref(row)} value={ref(row)}>{label(row)}</option>)}</select>}</Field>
      </FieldGrid>
      <div className="ledger-budget-actions">
        <Button rank="secondary" disabled={!chosenFrom || !chosenTo || chosenFrom.currency === chosenTo.currency}
          onClick={() => chosenFrom && chosenTo && act(() => actions.linkExchange(chosenFrom, chosenTo))}>Связать</Button>
      </div>
    </Disclosure>}
  </section>;
}
