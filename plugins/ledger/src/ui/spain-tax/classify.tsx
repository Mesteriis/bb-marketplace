import { useState } from "react";
import type { InvoiceView, SupplierView } from "../../core/spain-tax/contract.ts";
import { invoiceRegime, type InvoiceDecision, type InvoiceRegime } from "../../core/spain-tax/invoices.ts";
import { supplierPlace, type SupplierDecision, type SupplierPlace } from "../../core/spain-tax/suppliers.ts";
import { useAction } from "../expense-reconciliation/controls.ts";
import { Button } from "../kit/button.tsx";
import { DataTable } from "../kit/data-table.tsx";
import { formatDay } from "../kit/dates.ts";
import { EmptyState } from "../kit/empty-state.tsx";
import { Field, FieldGrid } from "../kit/field.tsx";
import { amount } from "../kit/money.ts";
import { Notice } from "../kit/notice.tsx";
import type { SpainTaxScreenProps } from "./index.tsx";
import { placeLabels, regimeLabels } from "./model.ts";

const upper = (value: string) => value.trim().toUpperCase();
const orNull = (value: string) => upper(value) || null;

/** «Счета поставщиков»: the IVA regime of each Ledger expense behind an autónomo debit; the invoice decides. */
export function InvoicesBlock({ invoices, classifyInvoice }: SpainTaxScreenProps) {
  const [open, setOpen] = useState<string>();
  return <section className="ledger-spain-tax-block" aria-label="Счета поставщиков">
    <h2>Счета поставщиков</h2>
    <p className="ledger-spain-tax-muted">Режим IVA определяет счёт, а не страна: у одного поставщика он может меняться от
      месяца к месяцу. Подсказка взята из полей расхода — проверьте и подтвердите.</p>
    {invoices.status === "loading" && <p role="status">Загрузка счетов…</p>}
    {invoices.status === "error" && <Notice tone="error">{invoices.message}</Notice>}
    {invoices.status === "ready" && (invoices.value.length ? <DataTable label="Счета поставщиков" columns={[
      { key: "date", label: "Дата" }, { key: "supplier", label: "Поставщик" }, { key: "amount", label: "Сумма", align: "end" },
      { key: "regime", label: "Режим IVA" }, { key: "action", label: "Действия", align: "end" },
    ]} groups={[{ id: "invoices", rows: invoices.value.map(row => {
      const id = `${row.projectId}:${row.expenseId}`;
      return {
        id,
        cells: {
          date: formatDay(row.date),
          supplier: <span className="ledger-spain-tax-lines"><span>{row.decision?.supplierName ?? row.supplier}</span>
            {row.decision && <span className="ledger-spain-tax-muted">{[row.decision.country, row.decision.vatNumber, row.decision.reference]
              .filter(Boolean).join(" · ")}</span>}</span>,
          amount: <span className="ledger-spain-tax-lines ledger-spain-tax-end">
            <span className="ledger-spain-tax-amount">{amount(row.minor, row.currency)}</span>
            {row.vat && row.vat.vatMinor !== "0" && <span className="ledger-spain-tax-muted">IVA {amount(row.vat.vatMinor, row.currency)}</span>}</span>,
          regime: row.decision
            ? <span>{regimeLabels[row.decision.regime]}</span>
            : <span className="ledger-spain-tax-lines"><span className="ledger-spain-tax-check">
              {row.hint.regime ? `${regimeLabels[row.hint.regime]} — проверьте` : "Не определён"}</span>
              <span className="ledger-spain-tax-muted">{row.hint.reason}</span></span>,
          action: <Button rank="quiet" aria-expanded={open === id} aria-label={`${row.decision ? "Изменить" : "Подтвердить"} режим: ${row.supplier}`}
            onClick={() => setOpen(current => current === id ? undefined : id)}>{open === id ? "Свернуть" : row.decision ? "Изменить" : "Подтвердить"}</Button>,
        },
        detail: open === id ? <InvoiceForm row={row} save={async decision => {
          await classifyInvoice(decision);
          setOpen(undefined);
        }} /> : undefined,
      };
    }) }]} /> : <EmptyState>За год нет расходов Ledger со счетами поставщиков.</EmptyState>)}
  </section>;
}

function InvoiceForm({ row, save }: { row: InvoiceView; save(decision: InvoiceDecision): Promise<void> }) {
  const action = useAction();
  const [regime, setRegime] = useState<InvoiceRegime>(row.decision?.regime ?? row.hint.regime ?? "no_invoice");
  const [name, setName] = useState(row.decision?.supplierName ?? row.supplier);
  const [country, setCountry] = useState(row.decision?.country ?? row.hint.country ?? "");
  const [vatNumber, setVatNumber] = useState(row.decision?.vatNumber ?? "");
  const [reference, setReference] = useState(row.decision?.reference ?? row.originals[0] ?? "");
  return <form className="ledger-spain-tax-form" aria-label={`Режим IVA счёта: ${row.supplier}`} onSubmit={event => {
    event.preventDefault();
    void action.run(() => save({ projectId: row.projectId, expenseId: row.expenseId, regime, supplierName: name.trim(),
      country: orNull(country), vatNumber: orNull(vatNumber), reference: reference.trim() }));
  }}>
    <FieldGrid>
      <Field label="Режим IVA счёта" wide hint="Услуги от продавца из ЕС — режим 2 (inversión ЕС, 349 clave I); режим 4 — товары и продавцы, не установленные в Испании (в т. ч. из ЕС с испанским номером), не в 349.">{control => <select {...control} value={regime}
        onChange={event => setRegime(event.target.value as InvoiceRegime)}>
        {invoiceRegime.options.map(value => <option key={value} value={value}>{regimeLabels[value]}</option>)}
      </select>}</Field>
      <Field label="Юр. лицо поставщика">{control => <input {...control} value={name} required maxLength={255}
        onChange={event => setName(event.target.value)} />}</Field>
      <Field label="Страна" hint="Код ISO: IE, LU, HK">{control => <input {...control} value={country} maxLength={2}
        onChange={event => setCountry(event.target.value)} />}</Field>
      <Field label="Номер НДС поставщика" hint="Из счёта, если есть">{control => <input {...control} value={vatNumber} maxLength={15}
        onChange={event => setVatNumber(event.target.value)} />}</Field>
      <Field label="Счёт или оригинал">{control => <input {...control} value={reference} required maxLength={255}
        onChange={event => setReference(event.target.value)} />}</Field>
    </FieldGrid>
    <div className="ledger-spain-tax-actions">
      <Button rank="primary" type="submit" disabled={action.busy}>Сохранить режим</Button>
    </div>
    {action.feedback}
  </form>;
}

/** «Поставщики без счёта»: where the supplier is, for debits no invoice decides (subscriptions). */
export function SuppliersBlock({ suppliers, classify }: SpainTaxScreenProps) {
  const [open, setOpen] = useState<string>();
  return <section className="ledger-spain-tax-block" aria-label="Поставщики без счёта">
    <h2>Поставщики без счёта</h2>
    <p className="ledger-spain-tax-muted">Для списаний без расхода Ledger режим берётся по месту поставщика — это оценка:
      квартал остаётся неполным, пока нет счёта.</p>
    {suppliers.status === "loading" && <p role="status">Загрузка поставщиков…</p>}
    {suppliers.status === "error" && <Notice tone="error">{suppliers.message}</Notice>}
    {suppliers.status === "ready" && (suppliers.value.length ? <DataTable label="Поставщики без счёта" columns={[
      { key: "title", label: "Поставщик" }, { key: "total", label: "Списано за год", align: "end" },
      { key: "place", label: "Где поставщик" }, { key: "action", label: "Действия", align: "end" },
    ]} groups={[{ id: "suppliers", rows: suppliers.value.map(row => ({
      id: row.key,
      cells: {
        title: <span className="ledger-spain-tax-lines"><span>{row.title}</span>
          <span className="ledger-spain-tax-muted">списаний: {row.count}, последнее {formatDay(row.lastDate)}</span></span>,
        total: <span className="ledger-spain-tax-amount">{amount(row.totalMinor, "EUR")}</span>,
        place: row.decision && row.decision.place !== "unknown"
          ? [placeLabels[row.decision.place], row.decision.country, row.decision.vatNumber].filter(Boolean).join(" · ")
          : <span className="ledger-spain-tax-lines"><span className="ledger-spain-tax-check">
            {row.decision ? "Не знаю" : "Не классифицирован"}</span>
            {row.hint && <span className="ledger-spain-tax-muted">Подсказка: {placeLabels[row.hint.place]}{row.hint.country ? ` ${row.hint.country}` : ""}. {row.hint.reason}</span>}</span>,
        action: <Button rank="quiet" aria-expanded={open === row.key} aria-label={`Указать место: ${row.title}`}
          onClick={() => setOpen(current => current === row.key ? undefined : row.key)}>{open === row.key ? "Свернуть" : "Указать"}</Button>,
      },
      detail: open === row.key ? <SupplierForm row={row} save={async decision => {
        await classify(decision);
        setOpen(undefined);
      }} /> : undefined,
    })) }]} /> : <EmptyState>Все деловые списания года подкреплены счетами.</EmptyState>)}
  </section>;
}

function SupplierForm({ row, save }: { row: SupplierView; save(decision: SupplierDecision): Promise<void> }) {
  const action = useAction();
  const [place, setPlace] = useState<SupplierPlace>(row.decision?.place ?? row.hint?.place ?? "unknown");
  const [country, setCountry] = useState(row.decision?.country ?? row.hint?.country ?? "");
  const [vatNumber, setVatNumber] = useState(row.decision?.vatNumber ?? "");
  const located = place === "eu" || place === "non_eu";
  return <form className="ledger-spain-tax-form" aria-label={`Место поставщика: ${row.title}`} onSubmit={event => {
    event.preventDefault();
    void action.run(() => save({ key: row.key, place, country: located ? orNull(country) : null,
      vatNumber: place === "eu" ? orNull(vatNumber) : null }));
  }}>
    <FieldGrid>
      <Field label="Где поставщик">{control => <select {...control} value={place} onChange={event => setPlace(event.target.value as SupplierPlace)}>
        {supplierPlace.options.map(value => <option key={value} value={value}>{placeLabels[value]}</option>)}
      </select>}</Field>
      {located && <Field label="Страна" hint="Код ISO: IE, US">{control => <input {...control} value={country} maxLength={2}
        onChange={event => setCountry(event.target.value)} />}</Field>}
      {place === "eu" && <Field label="Номер НДС" hint="Если известен">{control => <input {...control} value={vatNumber} maxLength={15}
        onChange={event => setVatNumber(event.target.value)} />}</Field>}
    </FieldGrid>
    <div className="ledger-spain-tax-actions">
      <Button rank="primary" type="submit" disabled={action.busy}>Сохранить</Button>
    </div>
    {action.feedback}
  </form>;
}
