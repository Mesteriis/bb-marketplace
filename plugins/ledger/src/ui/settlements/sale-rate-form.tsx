import { useState } from "react";
import { Button } from "../kit/button.tsx";
import { Field, FieldGrid } from "../kit/field.tsx";
import { formatDay } from "../kit/dates.ts";
import { autoRateSource } from "../../core/spain-tax/auto-rate.ts";
import { ecbRateSource } from "../../core/spain-tax/ecb-rate.ts";

export type SaleRateValue = { rate: string; on: string; source: string; direction?: "eur_per_unit" | "units_per_eur" };
/** The ECB's rate offered for the operation's day (ECB rate slice): it fills the fields; the owner saves it. */
export type SaleRateProposal = SaleRateValue & { direction: "units_per_eur"; note: string; euroMinor: string };

/** «0,9050» or «0.9050» as the owner types it → «0.9050»; `null` — not a rate. */
const parseRate = (text: string) => {
  const value = text.trim().replace(",", ".");
  return /^(0|[1-9][0-9]{0,5})(\.[0-9]{1,8})?$/u.test(value) && Number(value) > 0 ? value : null;
};
const euroText = (minor: string) => `${minor.slice(0, -2).replace(/\B(?=(\d{3})+(?!\d))/gu, "\u00a0") || "0"},${minor.slice(-2).padStart(2, "0")}\u00a0€`;

/**
 * The owner's rate of an invoice in another currency at its devengo day (fx income, slice 3): its value, day and source
 * (art. 79.Once LIVA by analogy for a service no sujeta, the accountant's question 77 pending). It gives box 120 of 303 and the income by devengo in
 * EUR; without it the invoice stays «нужна сумма в EUR». Since small slice 15 (the owner's decision of 09.12.2026) Ledger puts
 * the ECB's official rate in by itself, its source saying so; `autoNote` — the invoice waits for it, or why none was put in.
 * «Предложить курс ЕЦБ» (ECB rate slice) asks the network only on the owner's click and only fills the fields: the quote as
 * published, «USD за 1 EUR».
 */
export function SaleRateForm({ currency, devengo, saved, autoNote, busy, onSave, onPropose }: {
  currency: string; devengo: string; saved: SaleRateValue | null; autoNote?: string; busy: boolean; onSave(rate: SaleRateValue): Promise<void>;
  onPropose?(): Promise<SaleRateProposal>;
}) {
  const [rate, setRate] = useState(saved?.rate.replace(".", ",") ?? "");
  const [on, setOn] = useState(saved?.on ?? devengo);
  // No source is put in: the owner names it, or «Предложить курс ЕЦБ» fills it (review 1 of the ECB rate slice, finding 1).
  // A rate Ledger put in offers the official source without its mark: what the owner saves is the owner's (small slice 15).
  const [source, setSource] = useState(saved?.source === autoRateSource ? ecbRateSource : saved?.source ?? "");
  const [direction, setDirection] = useState<"eur_per_unit" | "units_per_eur">(saved?.direction ?? "eur_per_unit");
  const [asking, setAsking] = useState<{ state: "idle" } | { state: "asking" } | { state: "got"; proposal: SaleRateProposal } | { state: "refused"; reason: string }>({ state: "idle" });
  const parsed = parseRate(rate);
  const reads = (value: "eur_per_unit" | "units_per_eur") => value === "units_per_eur" ? `${currency} за 1 EUR` : `EUR за 1 ${currency}`;
  async function propose() {
    if (!onPropose) return;
    setAsking({ state: "asking" });
    try {
      const proposal = await onPropose();
      setRate(proposal.rate.replace(".", ","));
      setOn(proposal.on);
      setSource(proposal.source);
      setDirection(proposal.direction);
      setAsking({ state: "got", proposal });
    } catch (problem) {
      setAsking({ state: "refused", reason: problem instanceof Error ? problem.message : "Курс ЕЦБ не получен." });
    }
  }
  return <form className="ledger-settlement-form" aria-label="Курс счёта" onSubmit={event => {
    event.preventDefault();
    // The owner's typed «EUR за 1 …» is stored as before, without a direction.
    if (parsed && on && source.trim()) void onSave({ rate: parsed, on, source: source.trim(), ...direction === "units_per_eur" ? { direction } : {} });
  }}>
    <p className={saved ? undefined : "ledger-settlement-muted"}>{saved
      ? `Курс для IVA и начисления: ${saved.rate.replace(".", ",")} ${reads(saved.direction ?? "eur_per_unit")} от ${formatDay(saved.on)} (${saved.source}).`
      : `Курс не задан: в 303 и книгах счёт — «нужна сумма в EUR». Официальный курс — справочный курс ЕЦБ на день операции ${formatDay(devengo)} (cambio oficial, ст. 36 Ley 46/1998).`}</p>
    {saved?.source === autoRateSource && <p className="ledger-settlement-muted">Курс подставлен Ledger из официального курса ЕЦБ. Свой курс
      {" "}заменяет его — после этого Ledger курс счёта не трогает.</p>}
    {!saved && autoNote && <p className="ledger-settlement-muted" role="note">{autoNote}</p>}
    {onPropose && <div className="ledger-settlement-actions">
      <Button rank="secondary" disabled={busy || asking.state === "asking"} onClick={() => void propose()}>Предложить курс ЕЦБ</Button>
    </div>}
    {asking.state === "asking" && <p role="status">Запрашиваю курс ЕЦБ на {formatDay(devengo)}…</p>}
    {asking.state === "got" && <p role="status">{asking.proposal.note} Поля заполнены: {asking.proposal.rate.replace(".", ",")} {reads("units_per_eur")}, сумма счёта
      {" "}{euroText(asking.proposal.euroMinor)}. Проверьте и сохраните — сам курс в счёт не записывается.</p>}
    {asking.state === "refused" && <p className="ledger-field-error" role="alert">{asking.reason}</p>}
    <fieldset disabled={busy}>
      <FieldGrid>
        <Field label={`Курс, ${reads(direction)}`} error={rate.trim() && !parsed ? "Курс не распознан." : undefined}>
          {control => <input {...control} value={rate} inputMode="decimal" placeholder={direction === "units_per_eur" ? "1,1172" : "0,9050"} required
            onChange={event => setRate(event.target.value)} />}</Field>
        <Field label="Котировка">{control => <select {...control} value={direction}
          onChange={event => setDirection(event.target.value as "eur_per_unit" | "units_per_eur")}>
          <option value="eur_per_unit">{`EUR за 1 ${currency}`}</option>
          <option value="units_per_eur">{`${currency} за 1 EUR (ЕЦБ)`}</option></select>}</Field>
        <Field label="Дата курса">{control => <input {...control} type="date" value={on} required onChange={event => setOn(event.target.value)} />}</Field>
        <Field label="Источник курса" wide>{control => <input {...control} value={source} maxLength={500} required placeholder="Откуда курс: ЕЦБ, банк, документ" onChange={event => setSource(event.target.value)} />}</Field>
      </FieldGrid>
      <div className="ledger-settlement-actions">
        <Button rank="secondary" type="submit" disabled={!parsed || !on || !source.trim()}>{saved ? "Изменить курс" : "Сохранить курс"}</Button>
      </div>
    </fieldset>
  </form>;
}
