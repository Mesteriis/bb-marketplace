// «Сделки обмена» of the month (small slice 18): one debit «обмен» or more, the credits that came and those expected by a
// statement; the rate for reference; the owner's questions with the candidates; cancelling a deal or an expected credit.
// «Оформить обмен» on a debit «обмен»: the credits «обмен» in another currency within −1…+7 days, an expected credit on a
// personal account. Sums of two currencies are never added up.
import { useEffect, useState } from "react";
import { dealRate, type ExchangeDealView } from "../../core/personal/exchange-deal.ts";
import { Button } from "../kit/button.tsx";
import { formatDay } from "../kit/dates.ts";
import { Disclosure } from "../kit/disclosure.tsx";
import { Field, FieldGrid } from "../kit/field.tsx";
import { amount } from "../kit/money.ts";
import { Notice } from "../kit/notice.tsx";
import { parseAmount } from "../settlements/model.ts";

type Key = { account: string; id: string };
type Candidate = Key & { date: string; minor: string; currency: string; description: string };
export type ExchangeDealsData = {
  deals: ExchangeDealView[];
  month: { ES: RegionTotals; RU: RegionTotals } | null;
  expectedByAccount: { account: string; minor: string; currency: string }[];
  accounts: { id: string; title: string; currencies: string[] }[];
};
type RegionTotals = { currency: string; outMinor: string; inMinor: string; expectedMinor: string; awaitingMinor: string };
export interface ExchangeDealActions {
  exchangeCandidates(debit: Key): Promise<Candidate[]>;
  createExchangeDeal(input: { debits: Key[]; credits: Key[]; expected: { account: string; minor: string }[] }): Promise<void>;
  closeExpected(deal: string, expected: string, operation: Key): Promise<void>;
  removeExpected(deal: string, expected: string): Promise<void>;
  cancelExchangeDeal(deal: string): Promise<void>;
}
type Debit = { account: string; id: string; date: string; minor: string; currency: string; description: string; accountTitle: string };

const ref = (row: Key) => `${row.account}\u0000${row.id}`;
const positive = (minor: string) => minor.replace(/^-/u, "");
const reasons = {
  one: "В выписке одна подходящая операция — подтвердите её.",
  several: "В выписке несколько операций этой суммы — выберите, какая пришла по обмену.",
  different: "Операции этой суммы нет, но есть поступления с другой суммой — выберите, если это оно.",
  missing: "Выписка уже покрывает дни сделки, а поступления нет — проверьте выписку или уберите ожидаемое.",
} as const;

/** The deal's credits in one line: what came and what is expected, each in its currency. */
function credits(deal: ExchangeDealView) {
  return deal.credits.map(row => row.kind === "expected"
    ? `${row.awaiting ? "ждёт вашего ответа" : "ожидается"} ${amount(row.minor, row.currency)} (${row.accountTitle})`
    : amount(row.minor, row.currency)).join(" + ");
}

export function ExchangeDeals({ data, debits, actions, act }: {
  data: ExchangeDealsData; debits: readonly Debit[]; actions: ExchangeDealActions; act(run: () => Promise<void>): void;
}) {
  const deals = data.deals.filter(deal => !deal.pair);
  const held = new Set(data.deals.flatMap(deal => [...deal.debits, ...deal.credits.flatMap(row => row.kind === "operation" ? [row] : [])]).map(ref));
  const free = debits.filter(row => row.minor.startsWith("-") && !held.has(ref(row)));
  const totals = data.month ? (["RU", "ES"] as const).map(region => data.month![region])
    .filter(row => row.outMinor !== "0" || row.inMinor !== "0" || row.expectedMinor !== "0" || row.awaitingMinor !== "0") : [];
  if (!deals.length && !free.length) return null;
  return <div className="ledger-budget-exchange-deals">
    {totals.length > 0 && <p className="ledger-overview-muted" aria-label="Обмен месяца">{totals.map(row =>
      // «ждёт вашего ответа» is apart: in no total until the owner answers (review of small slice 18, item 2).
      [["ушло", row.outMinor], ["пришло", row.inMinor], ["ожидается", row.expectedMinor], ["ждёт вашего ответа", row.awaitingMinor]].filter(([, minor]) => minor !== "0")
        .map(([word, minor]) => `${word} ${amount(minor!, row.currency)}`).join(" · ")).join("; ")}</p>}
    {deals.length > 0 && <ul className="ledger-budget-rows" aria-label="Сделки обмена">
      {deals.map(deal => <li key={deal.id} className="ledger-budget-row">
        <div className="ledger-budget-row-main">
          <span className="ledger-budget-row-title">{deal.debits.map(row => amount(positive(row.minor), row.currency)).join(" + ")} → {credits(deal)}</span>
          <small className="ledger-budget-row-detail">{formatDay(deal.on)} · {deal.state === "closed" ? "закрыто" : "ожидается"}{deal.rate ? ` · курс ${deal.rate}` : ""}</small>
          {deal.questions.map(question => <Notice key={question.expected} tone="warning" label="Требует решения">
            {reasons[question.reason]}
            {question.candidates.length > 0 && <span className="ledger-budget-row-actions">{question.candidates.map(candidate =>
              <Button key={ref(candidate)} rank="secondary" onClick={() => act(() => actions.closeExpected(deal.id, question.expected, candidate))}>
                {`Это оно: ${formatDay(candidate.date)} · ${amount(candidate.minor, candidate.currency)}`}</Button>)}</span>}
          </Notice>)}
        </div>
        <div className="ledger-budget-row-actions">
          {deal.credits.flatMap(row => row.kind === "expected" ? [row] : []).map(row =>
            <Button key={row.id} rank="quiet" onClick={() => act(() => actions.removeExpected(deal.id, row.id))}>Убрать ожидаемое</Button>)}
          <Button rank="quiet" onClick={() => act(() => actions.cancelExchangeDeal(deal.id))}>Отменить сделку</Button>
        </div>
      </li>)}
    </ul>}
    {free.length > 0 && <NewDeal debits={free} accounts={data.accounts} actions={actions} act={act} />}
  </div>;
}

/** «Оформить обмен»: a debit, the credits that came, an expected credit; the rate before saving. */
function NewDeal({ debits, accounts, actions, act }: { debits: readonly Debit[]; accounts: ExchangeDealsData["accounts"];
  actions: ExchangeDealActions; act(run: () => Promise<void>): void }) {
  const [debit, setDebit] = useState(ref(debits[0]!));
  const [candidates, setCandidates] = useState<Candidate[]>([]);
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  const [account, setAccount] = useState("");
  const [sum, setSum] = useState("");
  const [error, setError] = useState<string>();
  const from = debits.find(row => ref(row) === debit) ?? debits[0]!;
  useEffect(() => {
    let current = true;
    setChosen(new Set());
    actions.exchangeCandidates(from).then(rows => { if (current) setCandidates(rows); }, () => { if (current) setCandidates([]); });
    return () => { current = false; };
  }, [debit]);
  const targets = accounts.filter(row => row.currencies.some(code => code !== from.currency));
  const expectedMinor = sum.trim() ? parseAmount(sum) : null;
  const picked = candidates.filter(row => chosen.has(ref(row)));
  const rate = dealRate([from.minor], [...picked.map(row => row.minor), ...expectedMinor ? [expectedMinor] : []]);
  const toggle = (key: string) => setChosen(current => { const next = new Set(current); if (next.has(key)) next.delete(key); else next.add(key); return next; });
  function submit() {
    if (sum.trim() && !expectedMinor) return setError("Сумма ожидаемого — число больше нуля, например «830,00».");
    if (expectedMinor && !account) return setError("Выберите счёт, на который ожидается поступление.");
    if (!picked.length && !expectedMinor) return setError("Отметьте пришедшее поступление или добавьте ожидаемое.");
    setError(undefined);
    act(() => actions.createExchangeDeal({ debits: [{ account: from.account, id: from.id }], credits: picked.map(row => ({ account: row.account, id: row.id })),
      expected: expectedMinor ? [{ account, minor: expectedMinor }] : [] }));
  }
  return <Disclosure label="Оформить обмен">
    <FieldGrid>
      <Field label="Списание">{control => <select {...control} value={debit} onChange={event => setDebit(event.currentTarget.value)}>
        {debits.map(row => <option key={ref(row)} value={ref(row)}>{`${formatDay(row.date)} · ${amount(positive(row.minor), row.currency)} · ${row.accountTitle}`}</option>)}</select>}</Field>
    </FieldGrid>
    <fieldset className="ledger-budget-exchange-credits">
      <legend>Пришло за день до и неделю после списания</legend>
      {candidates.length ? candidates.map(row => <label key={ref(row)} className="ledger-budget-check">
        <input type="checkbox" checked={chosen.has(ref(row))} onChange={() => toggle(ref(row))} />
        {` ${formatDay(row.date)} · ${amount(row.minor, row.currency)} · ${row.description}`}</label>)
        : <p className="ledger-overview-muted">Поступлений «обмен» в другой валюте рядом с датой списания нет.</p>}
    </fieldset>
    <FieldGrid>
      <Field label="Ожидается на счёт">{control => <select {...control} value={account} onChange={event => setAccount(event.currentTarget.value)}>
        <option value="">Не ожидается</option>
        {targets.map(row => <option key={row.id} value={row.id}>{row.title}</option>)}</select>}</Field>
      <Field label="Сумма ожидаемого">{control => <input {...control} value={sum} inputMode="decimal" placeholder="0,00" onChange={event => setSum(event.currentTarget.value)} />}</Field>
    </FieldGrid>
    <p className="ledger-overview-muted" aria-live="polite">{rate ? `Курс сделки ${rate} (справочно)` : "Курс появится, когда будет поступление."}</p>
    {error && <Notice tone="error">{error}</Notice>}
    <div className="ledger-budget-actions"><Button rank="secondary" onClick={submit}>Оформить обмен</Button></div>
  </Disclosure>;
}
