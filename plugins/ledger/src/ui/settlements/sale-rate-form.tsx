import { useState } from "react";
import { Button } from "../kit/button.tsx";
import { Field, FieldGrid } from "../kit/field.tsx";
import { formatDay } from "../kit/dates.ts";

export type SaleRateValue = { rate: string; on: string; source: string };

/** «0,9050» or «0.9050» as the owner types it → «0.9050»; `null` — not a rate. */
const parseRate = (text: string) => {
  const value = text.trim().replace(",", ".");
  return /^(0|[1-9][0-9]{0,5})(\.[0-9]{1,8})?$/u.test(value) && Number(value) > 0 ? value : null;
};

/**
 * The owner's rate of an invoice in another currency at its devengo day (fx income, slice 3): EUR for one unit, its day
 * and source (art. 79.Once LIVA by analogy for a service no sujeta, PBA 77 pending). It gives box 120 of 303 and the income by devengo in
 * EUR; without it the invoice stays «нужна сумма в EUR» — Ledger puts in no rate by itself.
 */
export function SaleRateForm({ currency, devengo, saved, busy, onSave }: {
  currency: string; devengo: string; saved: SaleRateValue | null; busy: boolean; onSave(rate: SaleRateValue): Promise<void>;
}) {
  const [rate, setRate] = useState(saved?.rate.replace(".", ",") ?? "");
  const [on, setOn] = useState(saved?.on ?? devengo);
  const [source, setSource] = useState(saved?.source ?? "Banco de España, tipo vendedor");
  const parsed = parseRate(rate);
  return <form className="ledger-settlement-form" aria-label="Курс счёта" onSubmit={event => {
    event.preventDefault();
    if (parsed && on && source.trim()) void onSave({ rate: parsed, on, source: source.trim() });
  }}>
    <p className={saved ? undefined : "ledger-settlement-muted"}>{saved
      ? `Курс для IVA и начисления: ${saved.rate.replace(".", ",")} EUR за 1 ${currency} от ${formatDay(saved.on)} (${saved.source}).`
      : `Курс не задан: в 303 и книгах счёт — «нужна сумма в EUR». Курс Banco de España (tipo vendedor) на день операции ${formatDay(devengo)}.`}</p>
    <fieldset disabled={busy}>
      <FieldGrid>
        <Field label={`Курс, EUR за 1 ${currency}`} error={rate.trim() && !parsed ? "Курс не распознан." : undefined}>
          {control => <input {...control} value={rate} inputMode="decimal" placeholder="0,9050" required onChange={event => setRate(event.target.value)} />}</Field>
        <Field label="Дата курса">{control => <input {...control} type="date" value={on} required onChange={event => setOn(event.target.value)} />}</Field>
        <Field label="Источник курса" wide>{control => <input {...control} value={source} maxLength={500} required onChange={event => setSource(event.target.value)} />}</Field>
      </FieldGrid>
      <div className="ledger-settlement-actions">
        <Button rank="secondary" type="submit" disabled={!parsed || !on || !source.trim()}>{saved ? "Изменить курс" : "Сохранить курс"}</Button>
      </div>
    </fieldset>
  </form>;
}
