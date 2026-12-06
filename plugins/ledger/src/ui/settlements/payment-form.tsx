import { useState } from "react";
import { Button } from "../kit/button.tsx";
import { Field, FieldGrid } from "../kit/field.tsx";
import { amount } from "../kit/money.ts";
import { formatDay } from "../kit/dates.ts";
import { parseAmount } from "./model.ts";

export type Receipt = { account: string; id: string; date: string; minor: string; currency: string; description: string };
export type OpenInvoice = { invoiceId: string; number: string; date: string; totalMinor: string; restMinor: string };
export type Allocation = { invoiceId: string; minor: string };
export type PaymentPreview = { allocations: (Allocation & { restAfterMinor: string })[]; advanceMinor: string; token: string; feeMinor: string;
  /** What the owner should know before confirming (a prepayment). */
  warnings?: readonly string[] };

const asText = (minor: string) => `${minor.slice(0, -2) || "0"},${minor.slice(-2).padStart(2, "0")}`;

/**
 * One receipt spread over several invoices: the owner's amounts, or the proposal «по старшим счетам»; what the
 * invoices do not take becomes the client's advance. A preview comes before the link.
 */
export function PaymentForm({ receipts, open, busy, onPropose, onPreview, onApply, onCancel }: {
  receipts: readonly Receipt[]; open: readonly OpenInvoice[]; busy: boolean;
  onPropose(receipt: Receipt, feeMinor: string): Promise<Allocation[]>;
  onPreview(receipt: Receipt, feeMinor: string, allocations: Allocation[]): Promise<PaymentPreview>;
  onApply(receipt: Receipt, preview: PaymentPreview, allocations: Allocation[]): Promise<void>;
  onCancel(): void;
}) {
  const [receiptId, setReceiptId] = useState(receipts[0] ? `${receipts[0].account}\u0000${receipts[0].id}` : "");
  const [fee, setFee] = useState("");
  const [amounts, setAmounts] = useState<Record<string, string>>({});
  const [preview, setPreview] = useState<PaymentPreview>();
  const [error, setError] = useState<string>();
  const receipt = receipts.find(row => `${row.account}\u0000${row.id}` === receiptId);
  if (!receipts.length) return <p className="ledger-settlement-muted">Нет поступлений на счёт договора, не связанных со счетами.</p>;
  if (!open.length) return <p className="ledger-settlement-muted">У договора нет открытых счетов: поступление можно учесть авансом позже.</p>;
  const feeMinor = fee.trim() ? parseAmount(fee) : "0";
  const allocations = (): Allocation[] => open.flatMap(row => {
    const minor = amounts[row.invoiceId]?.trim() ? parseAmount(amounts[row.invoiceId]) : null;
    return minor ? [{ invoiceId: row.invoiceId, minor }] : [];
  });
  const edit = (patch: () => void) => {
    patch();
    setPreview(undefined);
  };
  async function guarded(work: () => Promise<void>) {
    setError(undefined);
    try {
      await work();
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : "Действие не выполнено.");
    }
  }

  return <form className="ledger-settlement-form" aria-label="Привязка поступления к счетам" onSubmit={event => {
    event.preventDefault();
    if (!receipt || feeMinor === null) return;
    void guarded(async () => preview ? onApply(receipt, preview, allocations()) : setPreview(await onPreview(receipt, feeMinor, allocations())));
  }}>
    <fieldset disabled={busy}>
      <FieldGrid>
        <Field label="Поступление" wide>{control => <select {...control} value={receiptId}
          onChange={event => edit(() => setReceiptId(event.target.value))}>
          {receipts.map(row => <option key={`${row.account}\u0000${row.id}`} value={`${row.account}\u0000${row.id}`}>
            {formatDay(row.date)} · {amount(row.minor, row.currency)} · {row.description}</option>)}</select>}</Field>
        <Field label="Комиссия банка" hint="Удержана банком из платежа клиента" error={feeMinor === null ? "Сумма не распознана." : undefined}>
          {control => <input {...control} value={fee} inputMode="decimal" placeholder="0,00" onChange={event => edit(() => setFee(event.target.value))} />}</Field>
      </FieldGrid>
      <div><Button rank="secondary" disabled={!receipt || feeMinor === null} onClick={() => receipt && feeMinor !== null && void guarded(async () => {
        const proposal = await onPropose(receipt, feeMinor);
        edit(() => setAmounts(Object.fromEntries(proposal.map(row => [row.invoiceId, asText(row.minor)]))));
      })}>Предложить по старшим счетам</Button></div>
      <fieldset className="ledger-settlement-lines">
        <legend>Распределение по счетам</legend>
        {open.map(row => <div key={row.invoiceId} className="ledger-settlement-line">
          <Field label={`Счёт № ${row.number} от ${formatDay(row.date)} · остаток ${amount(row.restMinor, receipt?.currency ?? "EUR")}`}>
            {control => <input {...control} value={amounts[row.invoiceId] ?? ""} inputMode="decimal" placeholder="0,00"
              onChange={event => edit(() => setAmounts(current => ({ ...current, [row.invoiceId]: event.target.value })))} />}</Field>
        </div>)}
      </fieldset>
      {preview && receipt && <div className="ledger-settlement-preview" role="status" aria-label="Предпросмотр распределения">
        <ul>{preview.allocations.map(row => <li key={row.invoiceId}>
          Счёт № {open.find(item => item.invoiceId === row.invoiceId)?.number}: {amount(row.minor, receipt.currency)}, останется {amount(row.restAfterMinor, receipt.currency)}
        </li>)}</ul>
        {(preview.warnings ?? []).map(warning => <p key={warning} className="ledger-field-error" role="note">{warning}</p>)}
        {BigInt(preview.advanceMinor) > 0n && <p>Аванс клиента: {amount(preview.advanceMinor, receipt.currency)} — можно зачесть в следующий счёт.</p>}
      </div>}
      {error && <p className="ledger-field-error" role="alert">{error}</p>}
      <div className="ledger-settlement-actions">
        <Button rank="primary" type="submit" disabled={!receipt || feeMinor === null}>{preview ? "Связать поступление" : "Показать распределение"}</Button>
        <Button rank="quiet" onClick={onCancel}>Отменить</Button>
      </div>
    </fieldset>
  </form>;
}
