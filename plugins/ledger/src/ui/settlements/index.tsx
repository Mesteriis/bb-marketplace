import { useRef, useState, type ReactNode } from "react";
import type { InvoiceView, ManualInvoiceFields } from "../../core/invoices/model.ts";
import { accessStatus, useScreenAction, type Access, type Resource } from "../billing-archive/controls.ts";
import { Button } from "../kit/button.tsx";
import { DataTable, type TableRow } from "../kit/data-table.tsx";
import { DateField } from "../kit/date-field.tsx";
import { ConfirmDialog } from "../kit/dialog.tsx";
import { EmptyState } from "../kit/empty-state.tsx";
import { Field, FieldGrid } from "../kit/field.tsx";
import { Metrics } from "../kit/metrics.tsx";
import { amount } from "../kit/money.ts";
import { formatDay } from "../kit/dates.ts";
import { Notice } from "../kit/notice.tsx";
import { useOwnWide } from "../shell/pane-width.ts";
import { InvoiceForm, type DueExpense } from "./invoice-form.tsx";

const monthNames = ["Январь", "Февраль", "Март", "Апрель", "Май", "Июнь", "Июль", "Август", "Сентябрь", "Октябрь", "Ноябрь", "Декабрь"];
const monthTitle = (month: string) => `${monthNames[Number(month.slice(5, 7)) - 1]} ${month.slice(0, 4)}`;
import {
  balanceItems, checkText, invoiceNumberText, invoiceState, moveLabel, movesOf, parseAmount, sourceLabel,
  conflictText, type ClientBalance, type NumberConflict, type RegisterCheck, type SettlementMove,
} from "./model.ts";
import { SaleRateForm, type SaleRateProposal, type SaleRateValue } from "./sale-rate-form.tsx";
import { PaymentForm, type Allocation, type OpenInvoice, type PaymentPreview, type Receipt } from "./payment-form.tsx";
import "./settlements.css";
import { rectificationGrounds, type RectificationGround } from "../../core/invoices/model.ts";
import { ledgerDay } from "../../core/settlements/ledger-day.ts";

/** The heading of the note of the client's unallocated money: seen on the screen, not only named (small slice 6). */
const excessTitle = "Деньги клиента не распределены по счетам — вопрос бухгалтеру";

export interface SettlementsData {
  invoices: readonly InvoiceView[];
  /** Each invoice's rest in the register; null for a draft. */
  rests: Readonly<Record<string, string | null>>;
  moves: readonly SettlementMove[];
  balances: readonly ClientBalance[];
  check: RegisterCheck;
  receipts: readonly Receipt[];
  open: readonly OpenInvoice[];
  currency: string;
  /** K1b: the contract's invoice series; `nextReference` — the number the next issue takes (made by the server). */
  series: { code: string | null; lastBefore: Readonly<Record<string, number>>; fixed: boolean; nextReference: string | null };
  /** Documents at each issued invoice with a series number, by invoice id. */
  documents: Readonly<Record<string, readonly InvoiceDocumentRow[]>>;
  /** Closed months no invoice bills yet: «Счёт из закрытого месяца» makes a draft of one. */
  months: readonly { month: string; version: number }[];
  /** Expenses «к компенсации» of the client in the contract's currency, not billed yet. */
  expenses: readonly DueExpense[];
  /** A contract in another currency: the owner's rate of each invoice at its devengo day, by invoice id (fx income). */
  saleRates?: Readonly<Record<string, SaleRateValue>>;
  /** Small slice 15: an invoice without a rate waits for the ECB's official one, or why Ledger put none in, by invoice id. */
  rateNotes?: Readonly<Record<string, string>>;
}
export type InvoiceDocumentRow = { id: string; number: string; kind: "time_report" | "act" | "compensations" | "receipt"; on: string;
  unlinked?: { on: string }; restChanged?: { nowMinor: string; by?: string } };
const documentText: Record<InvoiceDocumentRow["kind"], string> = {
  time_report: "Отчёт о времени", act: "Акт выполненных работ", compensations: "Приложение по компенсациям", receipt: "Квитанция об оплате",
};

export interface SettlementsProps {
  access: Access;
  clientId: string;
  contractId: string;
  data: Resource<SettlementsData>;
  onCreate(fields: ManualInvoiceFields): Promise<void>;
  /** A draft from a closed month (its calculation line); returns the draft's id. */
  onDraftFromMonth(month: string): Promise<string>;
  onUpdate(id: string, revision: number, fields: ManualInvoiceFields): Promise<void>;
  onPreviewIssue(id: string): Promise<{ token: string; warnings: string[] }>;
  /** `acceptSpanishVat` — the owner confirmed the preview's warning (Spanish IVA for an EU business without NIF-IVA). */
  onIssue(id: string, token: string, acceptSpanishVat: boolean): Promise<void>;
  onPreviewVoid(id: string, on: string, reason: string): Promise<string>;
  onVoid(id: string, on: string, reason: string, token: string): Promise<void>;
  onPropose(receipt: Receipt, feeMinor: string, coveredMinor?: string): Promise<Allocation[]>;
  /** The owner's rate of an invoice in another currency (fx income); absent — the screen does not offer it. */
  onSetSaleRate?(invoiceId: string, rate: SaleRateValue): Promise<void>;
  /** The ECB's rate offered for the invoice's operation day (ECB rate slice): network on the owner's click only. */
  onProposeSaleRate?(invoiceId: string): Promise<SaleRateProposal>;
  onPreviewPayment(receipt: Receipt, feeMinor: string, allocations: Allocation[], coveredMinor?: string): Promise<PaymentPreview>;
  onApplyPayment(receipt: Receipt, preview: PaymentPreview, allocations: Allocation[]): Promise<void>;
  onPreviewOffset(invoiceId: string, minor: string, on: string): Promise<{ advanceMinor: string; token: string }>;
  onOffset(invoiceId: string, minor: string, on: string, token: string): Promise<void>;
  onPreviewRepair(on: string): Promise<RepairPreview>;
  onRepair(on: string, token: string): Promise<void>;
  /** The owner's word on two different invoices with one number: its preview (dated today) and the decision. */
  onPreviewNumber(conflict: NumberConflict, choice: NumberChoice): Promise<RepairPreview & { on: string }>;
  onDecideNumber(conflict: NumberConflict, choice: NumberChoice, token: string): Promise<void>;
  /** K1b: a document at an invoice; K1c: a rectifying invoice on a part and the printed PDF of a record. */
  onPreviewRectify(id: string, on: string, reason: string, lines: { index: number; minor: string }[], ground?: RectificationGround): Promise<{ reference: string; amountMinor: string;
    totalAfterMinor: string; token: string }>;
  onRectify(id: string, on: string, reason: string, lines: { index: number; minor: string }[], token: string, ground?: RectificationGround): Promise<void>;
  onPrint(id: string): Promise<void>;
  /** The document as it would be made (number, content), before the owner confirms. */
  onPreviewDocument(invoiceId: string, kind: "time_report" | "act" | "compensations", on: string): Promise<{ number: string; content: unknown; token: string }>;
  onCreateDocument(invoiceId: string, kind: "time_report" | "act" | "compensations", on: string, token: string): Promise<string>;
  /** A payment unlinked from the invoice's card: the reversals it posts, then the unlink. */
  onPreviewUnlink(paymentId: string, on: string, reason: string): Promise<{ moves: { date: string; kind: string; minor: string; currency: string }[]; token: string }>;
  onUnlink(paymentId: string, on: string, reason: string, token: string): Promise<void>;
  /** The wide dashboard, W3b: what the page shows above the settlements (the year's invoices); it stands in the centre. */
  lead?: ReactNode;
  /** The neighbouring sub-pages in a short form: under the opened invoice on a wide page, under the centre on a narrow one. */
  near?: ReactNode;
}
export type NumberChoice = "ledger" | "imported" | "both";
const choiceText: Record<NumberChoice, string> = {
  ledger: "Действует выпущенный в Ledger", imported: "Действует перенесённый", both: "Это два разных счёта — провести оба",
};

export type RepairStep = { base: string; action: "post" | "storno" | "replace";
  before: (SettlementMove & { clientId: string; contractId: string }) | null; after: (SettlementMove & { clientId: string; contractId: string }) | null };
export type RepairPreview = { steps: RepairStep[]; moves: number; token: string };

type Dialog =
  | { kind: "repair"; preview: RepairPreview; on: string; number?: { conflict: NumberConflict; choice: NumberChoice } }
  | { kind: "issue"; invoice: InvoiceView; token: string; warnings: string[] }
  | { kind: "void"; invoice: InvoiceView }
  | { kind: "offset"; invoice: InvoiceView }
  | { kind: "rectify"; invoice: InvoiceView }
  | { kind: "document"; invoice: InvoiceView; document: "time_report" | "act" | "compensations"; on: string; number: string; content: unknown; token: string }
  | { kind: "unlink"; invoice: InvoiceView; paymentId: string; date: string };

const invoiceColumns = [
  { key: "number", label: "Номер" }, { key: "date", label: "Дата" }, { key: "amount", label: "Сумма", align: "end" as const },
  { key: "rest", label: "Остаток", align: "end" as const }, { key: "state", label: "Состояние" }, { key: "source", label: "Источник" },
  { key: "action", label: "Действия", align: "end" as const },
];
const moveColumns = [
  { key: "date", label: "Дата" }, { key: "kind", label: "Движение" }, { key: "document", label: "Документ" },
  { key: "minor", label: "Сумма", align: "end" as const }, { key: "action", label: "", align: "end" as const },
];

/** «Документы и взаиморасчёты» of a contract: the balance, invoices of every source, payments over invoices, the register. */
export function SettlementsScreen(props: SettlementsProps) {
  const { access, data } = props;
  const action = useScreenAction();
  const [form, setForm] = useState<"invoice" | "payment" | "month">();
  const [editing, setEditing] = useState<string>();
  const [month, setMonth] = useState("");
  const [opened, setOpened] = useState<string>();
  const [dialog, setDialog] = useState<Dialog>();
  const [period, setPeriod] = useState({ from: "", through: "", reset: 0 });
  // The wide dashboard: on a wide page the opened invoice's card stands in the right column and the table does not
  // unfold. The card holds forms, so it is written once, here or there. While a draft is being changed the card keeps
  // its place: a resized pane does not throw the typed lines away.
  const [root, measuredWide] = useOwnWide();
  const placed = useRef(measuredWide);
  if (editing === undefined) placed.current = measuredWide;
  const wide = placed.current;
  // One frame in every state: what stands above the settlements and beside them keeps its place (and its own state)
  // while the settlements load or fail.
  const frame = (centre: ReactNode, card?: ReactNode, dialogs?: ReactNode) =>
    <section className="ledger-settlements" aria-label="Документы и взаиморасчёты" ref={root} data-wide={wide || undefined}>
      <div className="ledger-settlement-centre">{props.lead}{centre}</div>
      {(wide && card || props.near) && <div className="ledger-settlement-side">
        {wide && card}
        {props.near && <aside className="ledger-settlement-near" aria-label="Соседние разделы">{props.near}</aside>}
      </div>}
      {dialogs}
    </section>;
  if (access !== "allowed") return frame(accessStatus(access));
  if (action.denied) return frame(accessStatus("denied"));
  if (data.status === "loading") return frame(<p role="status">Загрузка взаиморасчётов…</p>);
  if (data.status === "error") return frame(<Notice tone="error">{data.message}</Notice>);
  const value = data.value;
  const byId = new Map(value.invoices.map(row => [row.id, row]));
  const check = checkText(value.check);
  const numberOf = (id: string | null, kind?: string) => id !== null ? `Счёт № ${(() => { const found = byId.get(id); return found ? invoiceNumberText(found) : "—"; })()}`
    : kind === undefined || kind === "advance" || kind === "offset" ? "Аванс" : "Без счёта";
  const money = (minor: string, currency = value.currency) => amount(minor, currency);

  /** Payments linked by the distribution standing on the invoice (their own moves, not reversed): what the card unlinks. */
  const paymentsOf = (invoiceId: string) => {
    const reversed = new Set(value.moves.flatMap(move => move.reverses ? [move.reverses] : []));
    const seen = new Map<string, { id: string; date: string }>();
    for (const move of value.moves) {
      if (move.invoiceId !== invoiceId || move.kind !== "payment" || move.reverses || reversed.has(move.id) || move.document.startsWith("[")) continue;
      if (!seen.has(move.document)) seen.set(move.document, { id: move.document, date: move.date });
    }
    return [...seen.values()];
  };

  function invoiceDetail(invoice: InvoiceView) {
    if (opened !== invoice.id) return undefined;
    const moves = value.moves.filter(move => move.invoiceId === invoice.id);
    const rest = value.rests[invoice.id];
    return <div className="ledger-settlement-card" aria-label={invoice.state === "draft" ? "Черновик счёта" : `Счёт № ${invoiceNumberText(invoice)}`}>
      <ul className="ledger-settlement-list">{invoice.lines.map((line, index) =>
        <li key={index}><span>{line.description}{line.rate ? ` · IVA ${line.rate} %: ${money(line.vatMinor ?? "0", invoice.currency)}` : ""}</span>
          <span>{money(line.minor, invoice.currency)}</span></li>)}
        {invoice.baseMinor && <li><span>База {money(invoice.baseMinor, invoice.currency)} + IVA</span>
          <strong>{money(invoice.totalMinor, invoice.currency)}</strong></li>}</ul>
      {invoice.note && <p className="ledger-settlement-muted">{invoice.note}</p>}
      {invoice.state === "issued" && invoice.currency !== "EUR" && props.onSetSaleRate && <SaleRateForm currency={invoice.currency}
        devengo={invoice.operationOn ?? invoice.issuedOn} saved={value.saleRates?.[invoice.id] ?? null}
        {...value.rateNotes?.[invoice.id] ? { autoNote: value.rateNotes[invoice.id] } : {}} busy={action.busy}
        {...props.onProposeSaleRate ? { onPropose: () => props.onProposeSaleRate!(invoice.id) } : {}}
        onSave={rate => action.run(async () => {
          await props.onSetSaleRate!(invoice.id, rate);
          return "Курс счёта сохранён: 303 и книги считают счёт в EUR по нему.";
        })} />}
      {invoice.dated === "period_end" && <p className="ledger-settlement-muted">Без даты выпуска: датирован последним днём периода, как в IVA.</p>}
      {invoice.partiesFixed && invoice.partiesFixed.source !== "issue" && <p className="ledger-settlement-muted">
        Реквизиты клиента зафиксированы {invoice.partiesFixed.source === "import" ? "при импорте" : "при обновлении"} {formatDay(invoice.partiesFixed.on)}:
        {" "}303 и 349 читают их, а не нынешнюю карточку.</p>}
      {invoice.voided && <p>Аннулирован {formatDay(invoice.voided.on)}{invoice.voided.reference
        ? ` исправительным счётом ${invoice.voided.reference}${invoice.voided.amountMinor ? ` на ${money(invoice.voided.amountMinor, invoice.currency)}` : ""}` : ""}: {invoice.voided.reason}</p>}
      {moves.length ? <ul className="ledger-settlement-list" aria-label="Движения счёта">{moves.map(move =>
        <li key={move.id}><span>{formatDay(move.date)} · {moveLabel(move)}</span><span>{money(move.minor, move.currency)}</span></li>)}</ul>
        : <p className="ledger-settlement-muted">{invoice.state === "draft" ? "Черновик не проведён: движений нет." : "Движений нет."}</p>}
      {(invoice.rectifications ?? []).length > 0 && <ul className="ledger-settlement-list" aria-label="Исправительные счета">
        {invoice.rectifications!.map(row => <li key={row.id}><span>{row.reference} · исправительный от {formatDay(row.on)}: {row.reason}</span>
          <span>{money(row.amountMinor, invoice.currency)} <Button rank="quiet" aria-label={`Печать ${row.reference}`}
            onClick={() => void action.run(async () => { await props.onPrint(row.id); })}>Печать</Button></span></li>)}</ul>}
      {(value.documents[invoice.id] ?? []).length > 0 && <ul className="ledger-settlement-list" aria-label="Документы при счёте">
        {value.documents[invoice.id].map(row => <li key={row.id}><span>{row.number} · {documentText[row.kind]}</span>
          <span>{formatDay(row.on)}{row.unlinked ? ` · оплата отвязана ${formatDay(row.unlinked.on)}` : ""}
            {row.restChanged ? ` · остаток изменён: теперь ${money(row.restChanged.nowMinor, invoice.currency)}${row.restChanged.by ? ` (${row.restChanged.by})` : ""}` : ""} <Button rank="quiet"
            aria-label={`Печать ${row.number}`} onClick={() => void action.run(async () => { await props.onPrint(row.id); })}>Печать</Button></span></li>)}</ul>}
      {editing === invoice.id && <InvoiceForm clientId={props.clientId} contractId={props.contractId} currency={value.currency} busy={action.busy}
        draft={invoice} expenses={value.expenses} onCancel={() => setEditing(undefined)} onSave={fields => void action.run(async () => {
          await props.onUpdate(invoice.id, invoice.revision, fields);
          setEditing(undefined);
          return "Черновик сохранён: проверьте его и выпустите.";
        })} />}
      <div className="ledger-settlement-actions">
        {invoice.state === "issued" && invoice.reference && (["time_report", "act", "compensations"] as const)
          .filter(kind => kind !== "time_report" || invoice.lines.some(line => line.kind === "calculation"))
          .filter(kind => kind !== "compensations" || invoice.lines.some(line => line.kind === "compensation"))
          .map(kind => <Button key={kind} rank="quiet" disabled={action.busy} onClick={() => void action.run(async () => {
            const on = ledgerDay();
            setDialog({ kind: "document", invoice, document: kind, on, ...await props.onPreviewDocument(invoice.id, kind, on) });
          })}>{documentText[kind]}</Button>)}
        {invoice.state === "issued" && paymentsOf(invoice.id).map(payment => <Button key={payment.id} rank="quiet"
          onClick={() => setDialog({ kind: "unlink", invoice, paymentId: payment.id, date: payment.date })}>
          Отвязать оплату от {formatDay(payment.date)}</Button>)}
        {invoice.state === "draft" && <Button rank="secondary" aria-expanded={editing === invoice.id}
          onClick={() => setEditing(current => current === invoice.id ? undefined : invoice.id)}>Изменить черновик</Button>}
        {invoice.state === "draft" && <Button rank="primary" disabled={action.busy} onClick={() => void action.run(async () => {
          setDialog({ kind: "issue", invoice, ...await props.onPreviewIssue(invoice.id) });
        })}>Выпустить счёт</Button>}
        {invoice.source === "manual" && invoice.state === "issued" && invoice.reference && <Button rank="quiet"
          onClick={() => void action.run(async () => { await props.onPrint(invoice.id); })}>Печать счёта</Button>}
        {invoice.source === "manual" && invoice.state === "issued" && invoice.reference && <Button rank="secondary"
          onClick={() => setDialog({ kind: "rectify", invoice })}>Исправить часть</Button>}
        {invoice.source === "manual" && invoice.state === "issued" && <Button rank="secondary" onClick={() => setDialog({ kind: "void", invoice })}>Аннулировать</Button>}
        {invoice.state === "issued" && rest !== null && BigInt(rest ?? "0") > 0n && value.balances.some(row => BigInt(row.advanceMinor) > 0n) &&
          <Button rank="secondary" onClick={() => setDialog({ kind: "offset", invoice })}>Зачесть аванс</Button>}
      </div>
    </div>;
  }

  const invoiceRows: TableRow[] = value.invoices.map(invoice => ({
    id: invoice.id, muted: invoice.state === "void",
    cells: {
      number: invoiceNumberText(invoice), date: formatDay(invoice.issuedOn), amount: money(invoice.totalMinor, invoice.currency),
      rest: value.rests[invoice.id] === null || value.rests[invoice.id] === undefined ? "—" : money(value.rests[invoice.id]!, invoice.currency),
      state: invoiceState(invoice, value.rests[invoice.id] ?? null), source: sourceLabel(invoice),
      action: <Button rank="quiet" aria-expanded={opened === invoice.id} aria-label={invoice.state === "draft" ? `Карточка черновика от ${formatDay(invoice.issuedOn)}` : `Карточка счёта № ${invoiceNumberText(invoice)}`}
        onClick={() => setOpened(current => current === invoice.id ? undefined : invoice.id)}>{opened === invoice.id ? "Свернуть" : "Карточка"}</Button>,
    },
    detail: wide ? undefined : invoiceDetail(invoice),
  }));
  const chosen = opened === undefined ? undefined : byId.get(opened);
  const moves = movesOf(value.moves, period.from, period.through);
  const moveRows: TableRow[] = moves.map(move => ({
    id: move.id,
    cells: {
      date: formatDay(move.date), kind: moveLabel(move), document: numberOf(move.invoiceId, move.kind), minor: money(move.minor, move.currency),
      action: move.invoiceId && byId.has(move.invoiceId) ? <Button rank="quiet" aria-label={`К документу: ${numberOf(move.invoiceId)}`}
        onClick={() => {
          setOpened(move.invoiceId!);
          document.getElementById("ledger-settlement-documents")?.scrollIntoView({ block: "start" });
        }}>К документу</Button> : null,
    },
  }));

  return frame(<>
    <div className="ledger-settlement-head">
      <Metrics label="Остаток по договору" items={balanceItems(value.balances)} />
      <div className="ledger-settlement-actions">
        {value.months.length > 0 && <Button rank="primary" aria-expanded={form === "month"}
          onClick={() => setForm(current => current === "month" ? undefined : "month")}>Счёт из закрытого месяца</Button>}
        <Button rank={value.months.length ? "secondary" : "primary"} aria-expanded={form === "invoice"}
          onClick={() => setForm(current => current === "invoice" ? undefined : "invoice")}>Новый счёт</Button>
        <Button rank="secondary" aria-expanded={form === "payment"} onClick={() => setForm(current => current === "payment" ? undefined : "payment")}>Привязать поступление</Button>
      </div>
    </div>
    <SeriesPanel series={value.series} />
    {check.ok ? <p className="ledger-settlement-check" data-tone="success" role="status">{check.text}</p>
      : <Notice tone="warning" label="Расхождение регистра"><p>{check.text}</p>
        <div className="ledger-settlement-actions"><Button rank="secondary" disabled={action.busy} onClick={() => void action.run(async () => {
          const on = ledgerDay();
          setDialog({ kind: "repair", preview: await props.onPreviewRepair(on), on });
        })}>Провести исправление</Button></div></Notice>}
    {check.excess && <Notice tone="warning" label={excessTitle}><p><strong>{excessTitle}</strong></p><p>{check.excess}</p></Notice>}
    {(value.check.conflicts ?? []).filter(row => row.choice === null).map(conflict =>
      <Notice key={conflict.imported.id} tone="warning" label={`Конфликт номера ${conflict.number}`}>
        <p>{conflictText(conflict).replace(/^./u, letter => letter.toUpperCase())}. Пока решения нет, в долге только один из них.</p>
        <div className="ledger-settlement-actions">{(["ledger", "imported", "both"] as const).map(choice =>
          <Button key={choice} rank="secondary" disabled={action.busy} onClick={() => void action.run(async () => {
            const preview = await props.onPreviewNumber(conflict, choice);
            setDialog({ kind: "repair", preview, on: preview.on, number: { conflict, choice } });
          })}>{choiceText[choice]}</Button>)}</div>
      </Notice>)}
    {form === "month" && <form className="ledger-settlement-form" aria-label="Счёт из закрытого месяца" onSubmit={event => {
      event.preventDefault();
      const chosen = month || value.months[0]?.month;
      if (!chosen) return;
      void action.run(async () => {
        const id = await props.onDraftFromMonth(chosen);
        setForm(undefined);
        setOpened(id);
        setEditing(id);
        return "Черновик из закрытого месяца создан: добавьте надбавку или компенсации и выпустите.";
      });
    }}>
      <fieldset disabled={action.busy}>
        <FieldGrid>
          <Field label="Закрытый месяц">{control => <select {...control} value={month || value.months[0]?.month} onChange={event => setMonth(event.target.value)}>
            {value.months.map(row => <option key={row.month} value={row.month}>{monthTitle(row.month)} · версия расчёта {row.version}</option>)}</select>}</Field>
        </FieldGrid>
        <div className="ledger-settlement-actions"><Button rank="primary" type="submit">Создать черновик</Button>
          <Button rank="quiet" onClick={() => setForm(undefined)}>Отменить</Button></div>
      </fieldset>
    </form>}
    {form === "invoice" && <InvoiceForm clientId={props.clientId} contractId={props.contractId} currency={value.currency} busy={action.busy}
      expenses={value.expenses}
      onCancel={() => setForm(undefined)} onSave={fields => void action.run(async () => {
        await props.onCreate(fields);
        setForm(undefined);
        return "Черновик счёта сохранён: проверьте его и выпустите.";
      })} />}
    {form === "payment" && <PaymentForm receipts={value.receipts} open={value.open} currency={value.currency} busy={action.busy} onCancel={() => setForm(undefined)}
      onPropose={props.onPropose} onPreview={props.onPreviewPayment}
      onApply={(receipt, preview, allocations) => action.run(async () => {
        await props.onApplyPayment(receipt, preview, allocations);
        setForm(undefined);
        return "Поступление связано со счетами.";
      })} />}
    {action.feedback}
    <div className="ledger-settlement-tables">
    <div>
    <h3 id="ledger-settlement-documents" className="ledger-settlement-title">Счета договора</h3>
    {invoiceRows.length ? <DataTable label="Счета договора" columns={invoiceColumns} groups={[{ id: "invoices", rows: invoiceRows }]} />
      : <EmptyState>Счетов по договору нет. «Новый счёт» заводит счёт на любую сумму.</EmptyState>}
    </div>
    <div>
    <h3 className="ledger-settlement-title">Взаиморасчёты</h3>
    <div className="ledger-settlement-period" key={period.reset}>
      <FieldGrid>
        <Field label="С">{control => <DateField {...control} onChange={from => setPeriod(current => ({ ...current, from: from ?? "" }))} />}</Field>
        <Field label="По">{control => <DateField {...control} onChange={through => setPeriod(current => ({ ...current, through: through ?? "" }))} />}</Field>
      </FieldGrid>
      {(period.from || period.through) && <Button rank="quiet" onClick={() => setPeriod(current => ({ from: "", through: "", reset: current.reset + 1 }))}>Весь срок</Button>}
    </div>
    {moveRows.length ? <DataTable label="Движения взаиморасчётов" columns={moveColumns} groups={[{ id: "moves", rows: moveRows }]} />
      : <EmptyState>{value.moves.length ? "За выбранный период движений нет." : "Движений нет: они появятся после выпуска счёта или оплаты."}</EmptyState>}
    </div>
    </div>
  </>,
    <aside className="ledger-settlement-context" aria-label="Выбранный счёт">
      <section className="ledger-settlement-inspector" aria-label="Карточка выбранного счёта">
        {chosen ? <>
          {/* Opening a card changes this column, not the place of the focus: whose card it is, is said aloud — the head
              only, not the whole card and every change inside it (review of W3a). */}
          <header className="ledger-settlement-inspector-head" aria-live="polite">
            <h3>{chosen.state === "draft" ? `Черновик от ${formatDay(chosen.issuedOn)}` : `Счёт № ${invoiceNumberText(chosen)}`}</h3>
            <Button rank="quiet" onClick={() => setOpened(undefined)}>Закрыть</Button>
          </header>
          <dl className="ledger-settlement-pair">
            <div><dt>Сумма</dt><dd>{money(chosen.totalMinor, chosen.currency)}</dd></div>
            <div><dt>Остаток</dt><dd>{value.rests[chosen.id] === null || value.rests[chosen.id] === undefined ? "—" : money(value.rests[chosen.id]!, chosen.currency)}</dd></div>
            <div><dt>Состояние</dt><dd>{invoiceState(chosen, value.rests[chosen.id] ?? null)}</dd></div>
          </dl>
          {invoiceDetail(chosen)}
        </> : <>
          <h3>Счёт договора</h3>
          <p className="ledger-settlement-muted">Откройте «Карточку» счёта в таблице: здесь встанут его строки, движения, документы и действия.</p>
        </>}
      </section>
    </aside>,
    dialog && <SettlementDialog dialog={dialog} busy={action.busy} props={props} close={() => setDialog(undefined)} run={action.run} />);
}

function SettlementDialog({ dialog, busy, props, close, run }: {
  dialog: Dialog; busy: boolean; props: SettlementsProps; close(): void;
  run(work: () => Promise<string | void>): Promise<void>;
}) {
  // A void is dated today or later: a period behind is never changed after the fact.
  const today = ledgerDay();
  const [on, setOn] = useState(dialog.kind === "repair" ? dialog.on : dialog.kind === "void" ? today : dialog.invoice.issuedOn);
  const [text, setText] = useState("");
  const [accepted, setAccepted] = useState(false);
  if (dialog.kind === "repair") return <RepairDialog dialog={dialog} busy={busy} props={props} close={close} run={run} />;
  const { invoice } = dialog;
  if (dialog.kind === "issue") return <ConfirmDialog title="Выпустить счёт?" confirm="Выпустить" busy={busy}
    canConfirm={!dialog.warnings.length || accepted}
    onCancel={close} onConfirm={() => void run(async () => {
      await props.onIssue(invoice.id, dialog.token, accepted);
      close();
      return "Счёт выпущен с номером серии договора и проведён.";
    })}>
    <p>{formatDay(invoice.issuedOn)} · {amount(invoice.totalMinor, invoice.currency)}. После выпуска реквизиты, строки и итог не меняются;
      исправление — только аннулированием.</p>
    {dialog.warnings.map(warning => <Notice key={warning} tone="warning">{warning}</Notice>)}
    {dialog.warnings.length > 0 && <label className="ledger-check"><input type="checkbox" checked={accepted}
      onChange={event => setAccepted(event.target.checked)} /> Выпустить с учётом предупреждений</label>}
  </ConfirmDialog>;
  if (dialog.kind === "rectify") return <RectifyDialog invoice={invoice} busy={busy} props={props} close={close} run={run} />;
  if (dialog.kind === "document") {
    const content = (dialog.content ?? {}) as { totalMinor?: string; lines?: { description: string; minor: string }[]; month?: string; version?: number };
    return <ConfirmDialog title={`Создать ${documentText[dialog.document].toLowerCase()} № ${dialog.number}?`} confirm="Создать" busy={busy}
      onCancel={close} onConfirm={() => void run(async () => {
        await props.onCreateDocument(invoice.id, dialog.document, dialog.on, dialog.token);
        close();
        return `${documentText[dialog.document]} ${dialog.number} создан.`;
      })}>
      <p>Номер {dialog.number}, дата {formatDay(dialog.on)}, к счёту № {invoiceNumberText(invoice)}. Документ с номером не удаляется и не меняется.</p>
      {content.lines && <ul className="ledger-settlement-list" aria-label="Содержание документа">{content.lines.map((line, index) =>
        <li key={index}><span>{line.description}</span><span>{amount(line.minor, invoice.currency)}</span></li>)}</ul>}
      {content.totalMinor && <p>Итого: {amount(content.totalMinor, invoice.currency)}</p>}
      {content.month && <p>Расчёт месяца {content.month} · версия {content.version}</p>}
    </ConfirmDialog>;
  }
  if (dialog.kind === "unlink") return <UnlinkDialog dialog={dialog} busy={busy} props={props} close={close} run={run} />;
  if (dialog.kind === "void") return <ConfirmDialog title={`Аннулировать счёт № ${invoiceNumberText(invoice)}?`} confirm="Аннулировать" danger busy={busy}
    canConfirm={Boolean(on && text.trim())} onCancel={close} onConfirm={() => void run(async () => {
      const token = await props.onPreviewVoid(invoice.id, on, text);
      await props.onVoid(invoice.id, on, text, token);
      close();
      return `Счёт № ${invoiceNumberText(invoice)} аннулирован: исходный документ сохранён, в регистре сторно.`;
    })}>
    <FieldGrid>
      <Field label="Дата аннулирования">{control => <DateField {...control} defaultValue={today} min={today > invoice.issuedOn ? today : invoice.issuedOn} onChange={day => setOn(day ?? "")} />}</Field>
      <Field label="Причина" wide>{control => <input {...control} value={text} maxLength={2000} onChange={event => setText(event.target.value)} />}</Field>
    </FieldGrid>
  </ConfirmDialog>;
  const minor = parseAmount(text);
  return <ConfirmDialog title={`Зачесть аванс в счёт № ${invoiceNumberText(invoice)}`} confirm="Зачесть" busy={busy} canConfirm={Boolean(minor && on)}
    onCancel={close} onConfirm={() => void run(async () => {
      const { token } = await props.onPreviewOffset(invoice.id, minor!, on);
      await props.onOffset(invoice.id, minor!, on, token);
      close();
      return "Аванс зачтён.";
    })}>
    <FieldGrid>
      <Field label="Сумма зачёта">{control => <input {...control} value={text} inputMode="decimal" placeholder="0,00" onChange={event => setText(event.target.value)} />}</Field>
      <Field label="Дата зачёта">{control => <DateField {...control} defaultValue={invoice.issuedOn} min={invoice.issuedOn} onChange={day => setOn(day ?? "")} />}</Field>
    </FieldGrid>
  </ConfirmDialog>;
}

const actionText: Record<RepairStep["action"], string> = { post: "Провести", storno: "Сторнировать", replace: "Сторно и заново" };

/** The correction a discrepancy needs, «было → станет», confirmed by the owner; nothing written before changes. */
function RepairDialog({ dialog, busy, props, close, run }: {
  dialog: Extract<Dialog, { kind: "repair" }>; busy: boolean; props: SettlementsProps; close(): void;
  run(work: () => Promise<string | void>): Promise<void>;
}) {
  const side = (move: RepairStep["before"]) => move ? `${move.contractId} · ${formatDay(move.date)} · ${amount(move.minor, move.currency)}` : "—";
  const number = dialog.number;
  return <ConfirmDialog title={number ? `${choiceText[number.choice]}?` : "Провести исправление регистра?"}
    confirm={number ? `Подтвердить: движений ${dialog.preview.moves}` : `Провести: движений ${dialog.preview.moves}`} busy={busy}
    canConfirm={Boolean(number) || dialog.preview.moves > 0} onCancel={close} onConfirm={() => void run(async () => {
      if (number) await props.onDecideNumber(number.conflict, number.choice, dialog.preview.token);
      else await props.onRepair(dialog.on, dialog.preview.token);
      close();
      return number ? `Решение по номеру ${number.conflict.number} сохранено: записано движений ${dialog.preview.moves}.`
        : `Регистр исправлен: записано движений ${dialog.preview.moves}, прежние сохранены.`;
    })}>
    <p>Сторно — датой {formatDay(dialog.on)}; новые движения — датой документа. Прежние строки регистра не меняются.</p>
    <ul className="ledger-settlement-list" aria-label="Было → станет">{dialog.preview.steps.map(step =>
      <li key={step.base}><span>{actionText[step.action]}: {moveLabel(step.after ?? step.before!)}</span>
        <span>{side(step.before)} → {side(step.after)}</span></li>)}</ul>
  </ConfirmDialog>;
}

/** K1b/K1c: the contract's invoice series in short; the code and the last number before Ledger are set in the contract's card. */
function SeriesPanel({ series }: { series: SettlementsData["series"] }) {
  return <p className="ledger-settlement-muted" aria-label="Серия счетов договора">{series.code
    ? `Серия счетов: ${series.code}${series.nextReference ? ` · следующий номер ${series.nextReference}` : " · серия года не начата"}`
    : "Код серии не задан"} · код и последний номер до Ledger — в карточке договора («Клиенты» → договор).</p>;
}

/** A rectifying invoice on a part of a line (K1c): the line, the sum taken off, the reason; its number and the total after it in the preview. */
const groundLabels: Record<RectificationGround, string> = {
  price_change: "Скидка или изменение цены после операции (ст. 80.Dos, R1)", return: "Возврат или расторжение (ст. 80.Dos, R1)",
  insolvency: "Конкурс клиента (ст. 80.Tres, R2)", uncollectible: "Безнадёжный долг (ст. 80.Cuatro, R3)", error: "Ошибка в счёте (ст. 89, R4)",
};

function RectifyDialog({ invoice, busy, props, close, run }: { invoice: InvoiceView; busy: boolean; props: SettlementsProps; close(): void;
  run(work: () => Promise<string | void>): Promise<void> }) {
  const today = ledgerDay();
  const [line, setLine] = useState("0");
  const [text, setText] = useState("");
  const [reason, setReason] = useState("");
  const [ground, setGround] = useState<RectificationGround | "">("");
  const [preview, setPreview] = useState<{ reference: string; amountMinor: string; totalAfterMinor: string; token: string }>();
  const minor = parseAmount(text);
  const lines = minor ? [{ index: Number(line), minor: `-${minor}` }] : [];
  return <ConfirmDialog title={`Исправительный счёт к № ${invoice.reference ?? invoice.number}`}
    confirm={preview ? `Выпустить ${preview.reference}` : "Показать исправление"}
    busy={busy} canConfirm={Boolean(minor && reason.trim())} onCancel={close} onConfirm={() => void run(async () => {
      if (!preview) {
        setPreview(await props.onPreviewRectify(invoice.id, today, reason, lines, ground || undefined));
        return;
      }
      await props.onRectify(invoice.id, today, reason, lines, preview.token, ground || undefined);
      close();
      return `Исправительный счёт ${preview.reference} выпущен.`;
    })}>
    <FieldGrid>
      <Field label="Строка счёта">{control => <select {...control} value={line} onChange={event => { setLine(event.target.value); setPreview(undefined); }}>
        {invoice.lines.map((row, index) => <option key={index} value={index}>{row.description} · {amount(row.minor, invoice.currency)}</option>)}</select>}</Field>
      <Field label="Уменьшить на">{control => <input {...control} value={text} inputMode="decimal" placeholder="0,00"
        onChange={event => { setText(event.target.value); setPreview(undefined); }} />}</Field>
      <Field label="Причина" wide>{control => <input {...control} value={reason} maxLength={2000}
        onChange={event => { setReason(event.target.value); setPreview(undefined); }} />}</Field>
      <Field label="Основание" hint="Вид исправления R1–R4 для книг и VeriFactu">{control => <select {...control} value={ground}
        onChange={event => { setGround(event.target.value as RectificationGround | ""); setPreview(undefined); }}>
        <option value="">Не задано</option>
        {rectificationGrounds.map(value => <option key={value} value={value}>{groundLabels[value]}</option>)}</select>}</Field>
    </FieldGrid>
    {preview && <p role="status">{preview.reference}: {amount(preview.amountMinor, invoice.currency)}, итог счёта после исправления —
      {" "}{amount(preview.totalAfterMinor, invoice.currency)}. Дата — сегодня.</p>}
  </ConfirmDialog>;
}

/** Unlinking a payment from the invoice's card: the reason, the reversals it posts, then the owner's confirmation. */
function UnlinkDialog({ dialog, busy, props, close, run }: {
  dialog: Extract<Dialog, { kind: "unlink" }>; busy: boolean; props: SettlementsProps; close(): void;
  run(work: () => Promise<string | void>): Promise<void>;
}) {
  // An unlink is dated today, never before the payment it undoes.
  const now = ledgerDay();
  const today = now < dialog.date ? dialog.date : now;
  const [reason, setReason] = useState("");
  const [preview, setPreview] = useState<{ moves: { date: string; kind: string; minor: string; currency: string }[]; token: string }>();
  return <ConfirmDialog title={`Отвязать оплату от ${formatDay(dialog.date)}?`} confirm={preview ? "Отвязать" : "Показать сторно"} danger busy={busy}
    canConfirm={Boolean(reason.trim())} onCancel={close} onConfirm={() => void run(async () => {
      if (!preview) {
        setPreview(await props.onPreviewUnlink(dialog.paymentId, today, reason));
        return;
      }
      await props.onUnlink(dialog.paymentId, today, reason, preview.token);
      close();
      return "Оплата отвязана: доли сторнированы, поступление можно распределить заново.";
    })}>
    <Field label="Причина">{control => <input {...control} value={reason} maxLength={2000} onChange={event => { setReason(event.target.value); setPreview(undefined); }} />}</Field>
    {preview && <ul className="ledger-settlement-list" aria-label="Сторно отвязки">{preview.moves.map((move, index) =>
      <li key={index}><span>{formatDay(move.date)} · {move.kind}</span><span>{amount(move.minor, move.currency)}</span></li>)}</ul>}
    <p>Квитанции остаются с отметкой об отвязке.</p>
  </ConfirmDialog>;
}
