import { useState, type FormEvent } from "react";
import type { z } from "zod";
import { issuanceChannel } from "../../core/billing/calculation.ts";
import { billingSchemas, type ImportedInvoice } from "../../core/billing/contracts.ts";
import { maxOriginalBytes } from "../../core/expenses/contracts.ts";
import { InvoiceDisclosure } from "../disclosure/index.ts";
import { Button } from "../kit/button.tsx";
import { DataTable, type TableRow } from "../kit/data-table.tsx";
import { DateField } from "../kit/date-field.tsx";
import { EmptyState } from "../kit/empty-state.tsx";
import { Field, FieldGrid } from "../kit/field.tsx";
import { FileField } from "../kit/file-field.tsx";
import { Notice } from "../kit/notice.tsx";
import { YearSwitcher } from "../kit/year-switcher.tsx";
import { accessStatus, readBase64, useScreenAction, type Access, type Resource } from "./controls.ts";
import { invoiceRows, yearTotals, type Balance, type InvoiceRow, type LedgerInvoice, type Outgoing } from "./invoice-year.ts";
import "./invoices.css";

type Document = z.infer<(typeof billingSchemas)["billing.documents"]["output"]>[number];
type VersionKey = z.infer<(typeof billingSchemas)["billing.preparePdf"]["input"]>;
type DocumentKey = z.infer<(typeof billingSchemas)["billing.file"]["input"]>;
type Upload = z.input<(typeof billingSchemas)["billing.attach"]["input"]>;

export interface InvoiceYearData {
  outgoing: readonly Outgoing[];
  imported: readonly ImportedInvoice[];
  balances: ReadonlyMap<string, Balance>;
  issuedArchive: string;
  /** Invoices issued in Ledger (K1 audit). */
  ledger?: readonly LedgerInvoice[];
  /** Why a part of the year could not be read, e.g. the MacTower archive. */
  problems?: readonly string[];
}

export interface InvoiceYearProps {
  access: Access;
  year: number;
  onYear(year: number): void;
  data: Resource<InvoiceYearData>;
  /** Outgoing invoices need a chosen autónomo contract; without one this explains why there are none. */
  outgoingNote?: string;
  onAttach?: (input: Upload) => Promise<void>;
  onOpenDraft: (input: VersionKey) => Promise<void>;
  onOpenOriginal: (input: DocumentKey) => Promise<void>;
  onOpenImported: (invoice: ImportedInvoice) => Promise<void>;
  /** The printed PDF of an invoice issued in Ledger. */
  onOpenLedger?: (id: string) => Promise<void>;
}

const columns = [
  { key: "period", label: "Период" }, { key: "number", label: "Номер" }, { key: "date", label: "Дата" },
  { key: "amount", label: "Сумма", align: "end" as const }, { key: "state", label: "Состояние" },
  { key: "source", label: "Источник" }, { key: "action", label: "Действия", align: "end" as const },
];

/** «Счета»: one table for a year — outgoing invoices of closed calculations and the MacTower archive. */
export function InvoiceYear({ access, year, onYear, data, outgoingNote, ...actions }: InvoiceYearProps) {
  const action = useScreenAction();
  const [open, setOpen] = useState<{ id: string; what: "documents" | "attach" }>();
  if (access !== "allowed") return accessStatus(access);
  if (action.denied) return accessStatus("denied");
  const toggle = (id: string, what: "documents" | "attach") =>
    setOpen(current => current?.id === id && current.what === what ? undefined : { id, what });

  function openRow(row: InvoiceRow) {
    const target = row.open;
    void action.run(async () => target.kind === "original" ? actions.onOpenOriginal(target.key)
      : target.kind === "draft" ? actions.onOpenDraft(target.key) : target.kind === "ledger" ? actions.onOpenLedger?.(target.id)
        : actions.onOpenImported(target.invoice));
  }

  function detail(row: InvoiceRow) {
    if (open?.id !== row.id || !row.outgoing) return undefined;
    const { close, documents } = row.outgoing;
    const key = { contractId: close.contractId, month: close.month, version: close.version };
    const docs = documents.status === "ready" ? documents.value : [];
    if (open.what === "documents") return <ul className="ledger-invoice-documents" aria-label={`Документы счёта · ${row.period}`}>
      <li><span>Черновик · версия расчёта {close.version}</span>
        <Button rank="quiet" disabled={action.busy} onClick={() => void action.run(() => actions.onOpenDraft(key))}>Открыть черновик</Button></li>
      {docs.map(document => <li key={document.revision} className="ledger-invoice-document">
        <InvoiceDisclosure document={document} />
        <Button rank="quiet" disabled={action.busy} onClick={() => void action.run(() => actions.onOpenOriginal({ ...key, revision: document.revision }))}>
          {document.kind === "signed" ? "Открыть подписанный оригинал" : "Открыть выпущенный оригинал"}</Button></li>)}
    </ul>;
    if (!actions.onAttach) return undefined;
    const issued = docs.find(item => item.kind === "issued");
    return <InvoiceAttachment version={key} channel={issuanceChannel(close.calculation)} issued={issued} busy={action.busy}
      cancel={() => setOpen(undefined)} submit={makeUpload => void action.run(async () => {
        await actions.onAttach!(await makeUpload());
        setOpen(undefined);
        return issued ? "Подписанный оригинал сохранён." : "Выставленный счёт сохранён.";
      })} />;
  }

  const body = (() => {
    if (data.status === "loading") return <p role="status">Загрузка счетов…</p>;
    if (data.status === "error") return <Notice tone="error">{data.message}</Notice>;
    const rows = invoiceRows({ year, ...data.value });
    const totals = yearTotals(rows);
    const tableRows: TableRow[] = rows.map(row => ({
      id: row.id,
      cells: {
        period: row.period, number: row.number, date: row.date, amount: row.amount, state: row.state, source: row.source,
        action: <span className="ledger-cell-actions">
          <Button rank="quiet" disabled={action.busy} aria-label={`Открыть: ${row.period}, ${row.source}${row.number !== "—" ? `, № ${row.number}` : ""}`}
            onClick={() => openRow(row)}>Открыть</Button>
          {row.outgoing && <Button rank="quiet" aria-expanded={open?.id === row.id && open.what === "documents"}
            onClick={() => toggle(row.id, "documents")}>Все документы</Button>}
          {row.attach && actions.onAttach && <Button rank="secondary" aria-expanded={open?.id === row.id && open.what === "attach"}
            onClick={() => toggle(row.id, "attach")}>{row.attach === "issue" ? "Выставить счёт" : "Приложить подписанный PDF"}</Button>}
        </span>,
      },
      detail: detail(row),
    }));
    return <>
      {data.value.problems?.map(problem => <Notice key={problem} tone="warning">{problem}</Notice>)}
      {rows.length ? <DataTable label={`Счета за ${year} год`} columns={columns} groups={[
        { id: "rows", rows: tableRows },
        { id: "total", rows: [{ id: "total", cells: {
          period: <strong>Итого за {year} год</strong>, amount: <strong>{totals.map(total => <span key={total} className="ledger-invoice-total">{total}</span>)}</strong>,
          state: totals.length ? "выставленные и архивные" : "",
        } }] },
      ]} /> : <EmptyState>За {year} год счетов нет.</EmptyState>}
    </>;
  })();

  return <section className="ledger-invoice-year" aria-label="Счета за год">
    <div className="ledger-invoice-head">
      <YearSwitcher label="Год счетов" year={year} onChange={onYear} />
      {outgoingNote && <p className="ledger-invoice-note">{outgoingNote}</p>}
    </div>
    {body}
    {action.feedback}
  </section>;
}

function InvoiceAttachment({ version, channel, issued, busy, cancel, submit }: {
  version: VersionKey; channel: string; issued?: Document; busy: boolean;
  cancel(): void; submit(makeUpload: () => Promise<Upload>): void;
}) {
  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    submit(async () => {
      const file = fields.get("file");
      if (!(file instanceof File) || !file.size || file.size > maxOriginalBytes) {
        throw new Error("Выберите непустой PDF размером до 5 МиБ.");
      }
      const parsed = billingSchemas["billing.attach"].input.safeParse({
        ...version, channel, kind: issued ? "signed" : "issued",
        // An empty number: Ledger gives it from the contract's series code (K1c).
        number: issued?.number ?? (String(fields.get("number") ?? "").trim() || undefined), issuedOn: issued?.issuedOn ?? fields.get("issuedOn"),
        reference: issued?.reference ?? fields.get("reference"), name: file.name, contentBase64: await readBase64(file),
      });
      if (!parsed.success) throw new Error("Проверьте реквизиты счёта и имя PDF.");
      return parsed.data;
    });
  }

  return <form className="ledger-invoice-form" aria-label={issued ? "Подписанный оригинал" : "Регистрация выставленного счёта"} onSubmit={save}>
    <fieldset disabled={busy}>
      <p>Канал выпуска по договору — {channel}</p>
      {!issued && <p>Приложите PDF, выданный в канале выпуска по договору.</p>}
      <FieldGrid>
        {!issued && <Field label="Номер счёта" hint="Пусто — номер выдаст серия договора; вручную — только пока у договора нет кода серии">
          {control => <input {...control} name="number" maxLength={2000} />}</Field>}
        {!issued && <Field label="Дата выставления">{control => <DateField {...control} name="issuedOn" required />}</Field>}
        {!issued && <Field label="Подтверждение выпуска" wide>{control => <input {...control} name="reference" required maxLength={2000} />}</Field>}
        <Field label="Оригинал счёта PDF" wide>{control => <FileField {...control} name="file" accept="application/pdf,.pdf" required />}</Field>
      </FieldGrid>
      <div className="ledger-invoice-actions">
        <Button rank="primary" type="submit">{issued ? "Сохранить подписанный оригинал" : "Сохранить выставленный счёт"}</Button>
        <Button rank="quiet" onClick={cancel}>Отменить</Button>
      </div>
    </fieldset>
  </form>;
}
