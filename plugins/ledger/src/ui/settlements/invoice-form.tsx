import { useState, type FormEvent } from "react";
import { invoiceCurrencies, invoiceVat, vatRates, type InvoiceView, type ManualInvoiceFields, type VatRate } from "../../core/invoices/model.ts";
import { Button } from "../kit/button.tsx";
import { DateField } from "../kit/date-field.tsx";
import { Field, FieldGrid } from "../kit/field.tsx";
import { parseAmount } from "./model.ts";

const vatLabels: Record<(typeof invoiceVat.options)[number], string> = {
  client: "По типу клиента", domestic: "IVA (Испания)", eu_b2b: "ЕС B2B, 349 «S»", non_eu: "No sujeta (ст. 69)",
};
type Line = { key: number; kind: "markup" | "other" | "calculation" | "compensation"; description: string; amount: string;
  vat: ManualInvoiceFields["lines"][number]["vat"]; rate: VatRate;
  /** A line of the month's calculation keeps its month and version (the sum is the calculation's, not typed). */
  calculation?: { month: string; version: number };
  /** A compensation line names the expense; its sum is the expense's. */
  compensation?: { projectId: string; expenseId: string };
  /** A suplido (in the client's name, out of the IVA base) or a rebilled cost; "" — not set. */
  compensationKind?: "suplido" | "rebilled" | "";
  /** Optional, together (form 2): «7,5 h» — the number and its unit; the unit price without tax, «45,50». */
  quantity?: string; unitPrice?: string };
/** Kinds the form adds by hand; the month's calculation comes from «Счёт из закрытого месяца», compensations from expenses. */
const kindLabels: Record<"markup" | "other", string> = { markup: "Надбавка по согласованию с клиентом", other: "Прочее" };
export type DueExpense = { projectId: string; expenseId: string; supplier: string; date: string; minor: string };

/** «7,5 h» → { value: "7.5", unit: "h" }; null when it is not a number (up to 3 decimals) with an optional unit. */
function readQuantity(text: string) {
  const found = /^(\d{1,9}(?:[.,]\d{1,3})?)(?:\s+(\S.{0,19}))?$/u.exec(text.trim());
  if (!found || !/[1-9]/u.test(found[1]!)) return null;
  return { value: found[1]!.replace(",", ".").replace(/^0+(?=\d)/u, ""), ...found[2] ? { unit: found[2].trim() } : {} };
}
/** «45,50» → "45.50"; null unless a number with up to 4 decimals. */
const readPrice = (text: string) => /^\d{1,12}(?:[.,]\d{1,4})?$/u.test(text.trim()) ? text.trim().replace(",", ".").replace(/^0+(?=\d)/u, "") : null;

const amountText = (minor: string) => {
  const digits = minor.padStart(3, "0");
  return `${digits.slice(0, -2)},${digits.slice(-2)}`;
};

/**
 * «Новый счёт» or a draft being edited: lines of kinds (the month's calculation as it came, a markup, other, a
 * compensation of an expense «к компенсации» of this client); saved as a draft, issued separately.
 */
export function InvoiceForm({ clientId, contractId, currency, busy, onSave, onCancel, draft, expenses = [], submitLabel = "Сохранить черновик", cancelLabel = "Отменить", today }: {
  clientId: string; contractId: string; currency: string; busy: boolean;
  /** The sheet «Новый счёт» previews what it saves: its submit reads «Предпросмотр». */
  submitLabel?: string; cancelLabel?: string;
  /** The day a new invoice is dated by default (the sheet); absent — the owner types it, as in «Счета». */
  today?: string;
  onSave(fields: ManualInvoiceFields): void; onCancel(): void;
  /** The draft to edit; absent — a new invoice. */
  draft?: InvoiceView;
  expenses?: readonly DueExpense[];
}) {
  const [lines, setLines] = useState<Line[]>(() => draft ? draft.lines.map((line, index) => ({ key: index + 1,
    kind: line.kind === "calculation" || line.kind === "compensation" || line.kind === "markup" ? line.kind : "other",
    description: line.description, amount: amountText(line.minor), vat: line.vat, rate: (line.rate ?? "21") as VatRate,
    ...line.calculation ? { calculation: line.calculation } : {},
    ...line.compensation ? { compensation: line.compensation, compensationKind: line.compensationKind ?? "" } : {},
    ...line.quantity ? { quantity: `${line.quantity.value.replace(".", ",")}${line.quantity.unit ? ` ${line.quantity.unit}` : ""}` } : {},
    ...line.unitPrice !== undefined ? { unitPrice: line.unitPrice.replace(".", ",") } : {} }))
    : [{ key: 1, kind: "other", description: "", amount: "", vat: "client", rate: "21" }]);
  const [expense, setExpense] = useState("");
  const taken = new Set(lines.flatMap(line => line.compensation ? [`${line.compensation.projectId}\u0000${line.compensation.expenseId}`] : []));
  const free = expenses.filter(row => !taken.has(`${row.projectId}\u0000${row.expenseId}`));
  const nextKey = () => Math.max(0, ...lines.map(row => row.key)) + 1;
  const [error, setError] = useState<string>();
  const change = (key: number, patch: Partial<Line>) => setLines(rows => rows.map(row => row.key === key ? { ...row, ...patch } : row));

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const parsed = lines.map(line => ({ kind: line.kind, description: line.description.trim(), minor: parseAmount(line.amount), vat: line.vat, rate: line.rate,
      calculation: line.calculation, compensation: line.compensation, compensationKind: line.compensationKind }));
    if (parsed.some(line => !line.description || !line.minor)) {
      setError("У каждой строки нужны описание и сумма больше нуля.");
      return;
    }
    // Quantity and unit price: read here, checked against the sum by the server (one rule, line-quantity.ts).
    const extras: { quantity?: { value: string; unit?: string }; unitPrice?: string }[] = [];
    for (const [index, line] of lines.entries()) {
      const quantity = line.quantity?.trim() ? readQuantity(line.quantity) : undefined;
      const price = line.unitPrice?.trim() ? readPrice(line.unitPrice) : undefined;
      if (quantity === null) return setError(`Количество строки ${index + 1}: число (до трёх знаков после запятой) и, если нужно, единица — например «7,5 h».`);
      if (price === null) return setError(`Цена за единицу строки ${index + 1}: число до четырёх знаков после запятой — например «45,50».`);
      extras.push({ ...quantity ? { quantity } : {}, ...price ? { unitPrice: price } : {} });
    }
    setError(undefined);
    const period = String(form.get("period") ?? "");
    const operationOn = String(form.get("operationOn") ?? "");
    onSave({ clientId, contractId, issuedOn: String(form.get("issuedOn") ?? ""), operationOn: operationOn || null,
      period: period || null, currency: String(form.get("currency")) as ManualInvoiceFields["currency"], note: String(form.get("note") ?? "").trim(),
      lines: parsed.map(line => ({ kind: line.kind, description: line.description, minor: line.minor!, vat: line.vat,
        ...line.vat === "domestic" ? { rate: line.rate } : {}, ...line.calculation ? { calculation: line.calculation } : {},
        ...line.compensation ? { compensation: line.compensation } : {},
        ...line.compensation && line.compensationKind ? { compensationKind: line.compensationKind } : {} }))
        .map((line, index) => ({ ...line, ...extras[index] })) });
  }

  return <form className="ledger-settlement-form" aria-label={draft ? "Черновик счёта" : "Новый счёт"} onSubmit={submit}>
    <fieldset disabled={busy}>
      <FieldGrid>
        <Field label="Номер счёта">{control => <output {...control}>будет присвоен при выпуске</output>}</Field>
        <Field label="Дата выпуска">{control => <DateField {...control} name="issuedOn" required defaultValue={draft?.issuedOn ?? today} />}</Field>
        <Field label="Дата операции" hint="Если не совпадает с датой выпуска: по ней 303 и 349">{control =>
          <DateField {...control} name="operationOn" defaultValue={draft?.operationOn} />}</Field>
        <Field label="Период" hint="Необязателен, месяц работ">{control => <input {...control} name="period" type="month" defaultValue={draft?.period ?? undefined} />}</Field>
        <Field label="Валюта">{control => <select {...control} name="currency" defaultValue={draft?.currency ?? currency}>
          {invoiceCurrencies.map(code => <option key={code} value={code}>{code}</option>)}</select>}</Field>
      </FieldGrid>
      <fieldset className="ledger-settlement-lines">
        <legend>Строки счёта</legend>
        <p className="ledger-settlement-muted">Количество (например, «7,5 h») и цена за единицу без налога необязательны и задаются вместе: количество × цена = сумма строки.</p>
        {lines.map((line, index) => <div key={line.key} className="ledger-settlement-line">
          {line.kind === "calculation" || line.kind === "compensation"
            ? <Field label={`Вид строки ${index + 1}`}>{control => <output {...control}>{line.kind === "calculation"
              ? `Расчёт месяца ${line.calculation?.month ?? ""} · версия ${line.calculation?.version ?? ""}` : "Компенсация расхода"}</output>}</Field>
            : <Field label={`Вид строки ${index + 1}`}>{control => <select {...control} value={line.kind}
              onChange={event => change(line.key, { kind: event.target.value as Line["kind"] })}>
              {(["other", "markup"] as const).map(kind => <option key={kind} value={kind}>{kindLabels[kind]}</option>)}</select>}</Field>}
          <Field label={`Описание строки ${index + 1}`}>{control => <input {...control} value={line.description} maxLength={2000} required
            onChange={event => change(line.key, { description: event.target.value })} />}</Field>
          <Field label="Сумма">{control => <input {...control} value={line.amount} inputMode="decimal" required placeholder="0,00"
            readOnly={line.kind === "calculation" || line.kind === "compensation"}
            onChange={event => change(line.key, { amount: event.target.value })} />}</Field>
          {line.kind !== "calculation" && <Field label="Количество">{control =>
            <input {...control} value={line.quantity ?? ""} maxLength={40} onChange={event => change(line.key, { quantity: event.target.value })} />}</Field>}
          {line.kind !== "calculation" && <Field label="Цена за единицу">{control =>
            <input {...control} value={line.unitPrice ?? ""} inputMode="decimal" placeholder="0,00" maxLength={20}
              onChange={event => change(line.key, { unitPrice: event.target.value })} />}</Field>}
          <Field label="IVA">{control => <select {...control} value={line.vat}
            onChange={event => change(line.key, { vat: event.target.value as Line["vat"] })}>
            {invoiceVat.options.map(vat => <option key={vat} value={vat}>{vatLabels[vat]}</option>)}</select>}</Field>
          {line.kind === "compensation" && <Field label="Вид компенсации" hint="Suplido — оплачено от имени и по поручению клиента: вне базы IVA">
            {control => <select {...control} value={line.compensationKind ?? ""}
              onChange={event => change(line.key, { compensationKind: event.target.value as Line["compensationKind"] })}>
              <option value="">Не задано</option>
              <option value="suplido">Suplido (от имени клиента)</option>
              <option value="rebilled">Перевыставляемая затрата</option>
            </select>}</Field>}
          {line.vat === "domestic" && <Field label="Ставка IVA">{control => <select {...control} value={line.rate}
            onChange={event => change(line.key, { rate: event.target.value as VatRate })}>
            {vatRates.map(rate => <option key={rate} value={rate}>{rate} %</option>)}</select>}</Field>}
          {lines.length > 1 && <Button rank="quiet" aria-label={`Убрать строку ${index + 1}`}
            onClick={() => setLines(rows => rows.filter(row => row.key !== line.key))}>Убрать</Button>}
        </div>)}
        {lines.length < 100 && <div><Button rank="quiet"
          onClick={() => setLines(rows => [...rows, { key: nextKey(), kind: "other", description: "", amount: "", vat: "client", rate: "21" }])}>
          Добавить строку</Button></div>}
        {lines.length < 100 && free.length > 0 && <div className="ledger-settlement-line">
          <Field label="Расход к компенсации">{control => <select {...control} value={expense} onChange={event => setExpense(event.target.value)}>
            <option value="">Выберите расход</option>
            {free.map(row => <option key={`${row.projectId}:${row.expenseId}`} value={`${row.projectId}\u0000${row.expenseId}`}>
              {row.supplier} · {row.date} · {amountText(row.minor)} {currency}</option>)}</select>}</Field>
          <Button rank="quiet" disabled={!expense} onClick={() => {
            const chosen = free.find(row => `${row.projectId}\u0000${row.expenseId}` === expense);
            if (!chosen) return;
            setLines(rows => [...rows, { key: nextKey(), kind: "compensation", description: `Компенсация: ${chosen.supplier}`, amount: amountText(chosen.minor),
              vat: "client", rate: "21", compensation: { projectId: chosen.projectId, expenseId: chosen.expenseId }, compensationKind: "" }]);
            setExpense("");
          }}>Добавить компенсацию</Button>
        </div>}
      </fieldset>
      <Field label="Примечание" wide>{control => <textarea {...control} name="note" maxLength={2000} rows={2} defaultValue={draft?.note ?? undefined} />}</Field>
      {error && <p className="ledger-field-error" role="alert">{error}</p>}
      <div className="ledger-settlement-actions">
        <Button rank="primary" type="submit">{submitLabel}</Button>
        <Button rank="quiet" onClick={onCancel}>{cancelLabel}</Button>
      </div>
    </fieldset>
  </form>;
}
