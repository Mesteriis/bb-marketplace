// «Требует сверки» of a tax in «Бюджет»: the owner says which bank debits paid it, or that it was paid otherwise, or that
// it is not paid; a word said can be taken back. Only the payment changes: filed and closed periods keep their figures.
import { useState } from "react";
import type { TaxLinkInput } from "../../core/budget/contract.ts";
import { Button } from "../kit/button.tsx";
import { amount } from "../kit/money.ts";
import { formatDay } from "../kit/dates.ts";

export type TaxWordActions = { link(input: TaxLinkInput): void; unlink(obligation: string): void };
type Reconcile = { obligation: string; candidates: { account: string; id: string; date: string; minor: string }[];
  owner: "debits" | "paid_elsewhere" | "unpaid" | null };

const ownerText = { debits: "выбраны списания", paid_elsewhere: "оплачено иначе", unpaid: "не оплачено" } as const;

export function TaxWord({ title, reconcile, actions }: { title: string; reconcile: Reconcile; actions: TaxWordActions }) {
  const [chosen, setChosen] = useState<string[]>([]);
  if (reconcile.owner) {
    return <div className="ledger-budget-tax-word" role="group" aria-label={`Слово владельца: ${title}`}>
      <small className="ledger-budget-row-detail">Ваше решение: {ownerText[reconcile.owner]}.</small>
      <Button rank="quiet" onClick={() => actions.unlink(reconcile.obligation)}>Отменить решение</Button>
    </div>;
  }
  const key = (row: Reconcile["candidates"][number]) => `${row.account}\u0000${row.id}`;
  return <fieldset className="ledger-budget-tax-word" aria-label={`Что оплатило: ${title}`}>
    <legend>Что оплатило этот налог?</legend>
    {reconcile.candidates.map(row => <label key={key(row)} className="ledger-budget-tax-candidate">
      <input type="checkbox" checked={chosen.includes(key(row))}
        onChange={event => setChosen(current => event.target.checked ? [...current, key(row)] : current.filter(item => item !== key(row)))} />
      Списание {amount(row.minor, "EUR")} от {formatDay(row.date)}
    </label>)}
    <div className="ledger-budget-row-actions">
      {reconcile.candidates.length > 0 && <Button rank="secondary" disabled={!chosen.length} onClick={() => actions.link({ obligation: reconcile.obligation,
        debits: reconcile.candidates.filter(row => chosen.includes(key(row))).map(row => ({ account: row.account, id: row.id })) })}>Это оплата</Button>}
      <Button rank="quiet" onClick={() => actions.link({ obligation: reconcile.obligation, mark: "paid_elsewhere" })}>Оплачено иначе</Button>
      <Button rank="quiet" onClick={() => actions.link({ obligation: reconcile.obligation, mark: "unpaid" })}>Не оплачено</Button>
    </div>
  </fieldset>;
}
