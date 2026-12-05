import { useState, type FormEvent } from "react";
import { invoiceCurrencies, invoiceVat, vatRates, type ManualInvoiceFields, type VatRate } from "../../core/invoices/model.ts";
import { Button } from "../kit/button.tsx";
import { DateField } from "../kit/date-field.tsx";
import { Field, FieldGrid } from "../kit/field.tsx";
import { parseAmount } from "./model.ts";

const vatLabels: Record<(typeof invoiceVat.options)[number], string> = {
  client: "По типу клиента", domestic: "IVA (Испания)", eu_b2b: "ЕС B2B, 349 «S»", non_eu: "No sujeta (ст. 69)",
};
type Line = { key: number; kind: "markup" | "other"; description: string; amount: string; vat: ManualInvoiceFields["lines"][number]["vat"]; rate: VatRate };
/** Kinds the form adds by hand; the month's calculation comes from «Выставить счёт из месяца», compensations from expenses. */
const kindLabels: Record<Line["kind"], string> = { markup: "Надбавка по согласованию с клиентом", other: "Прочее" };

/** «Новый счёт»: a manual invoice on any amount for the chosen contract; saved as a draft, issued separately. */
export function InvoiceForm({ clientId, contractId, currency, busy, onSave, onCancel }: {
  clientId: string; contractId: string; currency: string; busy: boolean;
  onSave(fields: ManualInvoiceFields): void; onCancel(): void;
}) {
  const [lines, setLines] = useState<Line[]>([{ key: 1, kind: "other", description: "", amount: "", vat: "client", rate: "21" }]);
  const [error, setError] = useState<string>();
  const change = (key: number, patch: Partial<Line>) => setLines(rows => rows.map(row => row.key === key ? { ...row, ...patch } : row));

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const parsed = lines.map(line => ({ kind: line.kind, description: line.description.trim(), minor: parseAmount(line.amount), vat: line.vat, rate: line.rate }));
    if (parsed.some(line => !line.description || !line.minor)) {
      setError("У каждой строки нужны описание и сумма больше нуля.");
      return;
    }
    setError(undefined);
    const period = String(form.get("period") ?? "");
    onSave({ clientId, contractId, issuedOn: String(form.get("issuedOn") ?? ""),
      period: period || null, currency: String(form.get("currency")) as ManualInvoiceFields["currency"], note: String(form.get("note") ?? "").trim(),
      lines: parsed.map(line => ({ kind: line.kind, description: line.description, minor: line.minor!, vat: line.vat,
        ...line.vat === "domestic" ? { rate: line.rate } : {} })) });
  }

  return <form className="ledger-settlement-form" aria-label="Новый счёт" onSubmit={submit}>
    <fieldset disabled={busy}>
      <FieldGrid>
        <Field label="Номер счёта">{control => <output {...control}>будет присвоен при выпуске</output>}</Field>
        <Field label="Дата выпуска">{control => <DateField {...control} name="issuedOn" required />}</Field>
        <Field label="Период" hint="Необязателен, месяц работ">{control => <input {...control} name="period" type="month" />}</Field>
        <Field label="Валюта">{control => <select {...control} name="currency" defaultValue={currency}>
          {invoiceCurrencies.map(code => <option key={code} value={code}>{code}</option>)}</select>}</Field>
      </FieldGrid>
      <fieldset className="ledger-settlement-lines">
        <legend>Строки счёта</legend>
        {lines.map((line, index) => <div key={line.key} className="ledger-settlement-line">
          <Field label={`Вид строки ${index + 1}`}>{control => <select {...control} value={line.kind}
            onChange={event => change(line.key, { kind: event.target.value as Line["kind"] })}>
            {(["other", "markup"] as const).map(kind => <option key={kind} value={kind}>{kindLabels[kind]}</option>)}</select>}</Field>
          <Field label={`Описание строки ${index + 1}`}>{control => <input {...control} value={line.description} maxLength={2000} required
            onChange={event => change(line.key, { description: event.target.value })} />}</Field>
          <Field label="Сумма">{control => <input {...control} value={line.amount} inputMode="decimal" required placeholder="0,00"
            onChange={event => change(line.key, { amount: event.target.value })} />}</Field>
          <Field label="IVA">{control => <select {...control} value={line.vat}
            onChange={event => change(line.key, { vat: event.target.value as Line["vat"] })}>
            {invoiceVat.options.map(vat => <option key={vat} value={vat}>{vatLabels[vat]}</option>)}</select>}</Field>
          {line.vat === "domestic" && <Field label="Ставка IVA">{control => <select {...control} value={line.rate}
            onChange={event => change(line.key, { rate: event.target.value as VatRate })}>
            {vatRates.map(rate => <option key={rate} value={rate}>{rate} %</option>)}</select>}</Field>}
          {lines.length > 1 && <Button rank="quiet" aria-label={`Убрать строку ${index + 1}`}
            onClick={() => setLines(rows => rows.filter(row => row.key !== line.key))}>Убрать</Button>}
        </div>)}
        {lines.length < 100 && <div><Button rank="quiet"
          onClick={() => setLines(rows => [...rows, { key: Math.max(...rows.map(row => row.key)) + 1, kind: "other", description: "", amount: "", vat: "client", rate: "21" }])}>
          Добавить строку</Button></div>}
      </fieldset>
      <Field label="Примечание" wide>{control => <textarea {...control} name="note" maxLength={2000} rows={2} />}</Field>
      {error && <p className="ledger-field-error" role="alert">{error}</p>}
      <div className="ledger-settlement-actions">
        <Button rank="primary" type="submit">Сохранить черновик</Button>
        <Button rank="quiet" onClick={onCancel}>Отменить</Button>
      </div>
    </fieldset>
  </form>;
}
