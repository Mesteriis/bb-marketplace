import { useState } from "react";
import type { PayrollAction, PayrollView } from "../../core/payroll/contract.ts";
import { useAction } from "../expense-reconciliation/controls.ts";
import { Button } from "../kit/button.tsx";
import { DataTable, type TableRow } from "../kit/data-table.tsx";
import { formatDay, monthTitle } from "../kit/dates.ts";
import { EmptyState } from "../kit/empty-state.tsx";
import { Field, FieldGrid } from "../kit/field.tsx";
import { FileField } from "../kit/file-field.tsx";
import { MonthSwitcher } from "../kit/month-switcher.tsx";
import { Notice } from "../kit/notice.tsx";
import { amount } from "../kit/money.ts";
import { forMonth, linkChoices, monthLabel, paymentState, receiptMark, type PayrollPayment, type PayrollReceipt } from "./model.ts";
import "./payroll.css";

export type PayrollPreview = { counts: { insert: number; same: number; conflict: number }; conflicts: readonly string[]; token: string; operations: number };
export type PayrollStatement = { format: "pdf" | "csv"; content: string };

export interface PayrollReconciliationProps {
  account: string;
  currency: string;
  /** The month of the context bar: the screen shows its payslip and receipts unless «Все месяцы» is on. */
  month: string;
  view: { status: "loading" } | { status: "error"; message: string } | { status: "ready"; value: PayrollView };
  readFile(file: File): Promise<PayrollStatement>;
  previewImport(statement: PayrollStatement): Promise<PayrollPreview>;
  applyImport(statement: PayrollStatement, token: string): Promise<void>;
  mark(operation: string, action: PayrollAction): Promise<void>;
}

const paymentColumns = [
  { key: "sheet", label: "Ведомость" }, { key: "date", label: "Дата" }, { key: "amount", label: "Сумма", align: "end" as const },
  { key: "received", label: "Получено" }, { key: "state", label: "Состояние" }, { key: "action", label: "Действия", align: "end" as const },
];
const receiptColumns = [
  { key: "date", label: "Дата" }, { key: "description", label: "Описание" }, { key: "amount", label: "Сумма", align: "end" as const },
  { key: "mark", label: "Отметка" }, { key: "action", label: "Действия", align: "end" as const },
];

/** «Банковская сверка» of an employment contract: payslip payments against the account's statement. */
export function PayrollReconciliation(props: PayrollReconciliationProps) {
  const [importing, setImporting] = useState(false);
  const { view } = props;
  return <section className="ledger-bank ledger-payroll" aria-label="Сверка зарплаты">
    <div className="ledger-bank-toolbar ledger-payroll-toolbar">
      <p className="ledger-bank-note">Справка Т-Банка о движении средств (PDF) или выписка CSV по счёту {props.account}.</p>
      <div className="ledger-bank-actions">
        <Button rank="primary" aria-expanded={importing} onClick={() => setImporting(value => !value)}>Загрузить выписку</Button>
      </div>
    </div>
    {importing && <StatementImport {...props} done={() => setImporting(false)} />}
    {view.status === "loading" && <p role="status">Загрузка сверки…</p>}
    {view.status === "error" && <Notice tone="error">{view.message}</Notice>}
    {view.status === "ready" && <Reconciliation {...props} value={view.value} />}
  </section>;
}

function StatementImport({ readFile, previewImport, applyImport, done }: PayrollReconciliationProps & { done(): void }) {
  const action = useAction();
  const [file, setFile] = useState<File>();
  const [preview, setPreview] = useState<{ statement: PayrollStatement; result: PayrollPreview }>();
  return <form className="ledger-bank-import" aria-label="Загрузка выписки" onSubmit={event => {
    event.preventDefault();
    if (!file) return;
    setPreview(undefined);
    void action.run(async () => {
      const statement = await readFile(file);
      setPreview({ statement, result: await previewImport(statement) });
    });
  }}>
    <fieldset disabled={action.busy}>
      <FieldGrid>
        <Field label="Справка Т-Банка PDF или выписка CSV" wide>{control => <FileField {...control} accept=".pdf,.csv,application/pdf,text/csv" required
          onChange={event => { setFile(event.currentTarget.files?.[0]); setPreview(undefined); action.clear(); }} />}</Field>
      </FieldGrid>
      <div className="ledger-bank-actions">
        <Button rank="secondary" type="submit" disabled={!file}>Просмотреть выписку</Button>
        <Button rank="quiet" onClick={done}>Закрыть</Button>
      </div>
    </fieldset>
    {preview && <div className="ledger-bank-preview">
      <p role="status">Операций: {preview.result.operations} · Новые: {preview.result.counts.insert} · Повторы: {preview.result.counts.same}</p>
      {preview.result.counts.conflict > 0 && <Notice tone="error">Конфликт идентификаторов: {preview.result.conflicts.join(", ")}</Notice>}
      <div><Button rank="secondary" disabled={action.busy || preview.result.counts.conflict > 0}
        onClick={() => void action.run(async () => {
          await applyImport(preview.statement, preview.result.token);
          setPreview(undefined);
          return preview.result.counts.insert ? `Выписка импортирована: новых операций ${preview.result.counts.insert}.` : "Новых операций нет.";
        })}>Импортировать выписку</Button></div>
    </div>}
    {action.busy && <p role="status">Выполняется запрос…</p>}
    {action.feedback}
  </form>;
}

function Reconciliation({ value, currency, mark, month: chosen }: PayrollReconciliationProps & { value: PayrollView }) {
  const action = useAction();
  const [open, setOpen] = useState<string>();
  const [everything, setEverything] = useState(false);
  const shown = forMonth(value, everything ? null : chosen);
  const period = everything ? "" : ` · ${monthTitle(chosen)}`;
  const run = (operation: string, next: PayrollAction, message: string) => void action.run(async () => {
    await mark(operation, next);
    setOpen(undefined);
    return message;
  });
  const toggle = (id: string) => { action.clear(); setOpen(current => current === id ? undefined : id); };

  const groups = shown.months.map(month => ({
    id: `${month.month}:${month.document ?? "none"}`,
    label: monthLabel(month),
    rows: month.payments.map((payment): TableRow => {
      const state = paymentState(payment);
      const id = `payment:${payment.key}`;
      return {
        id,
        cells: {
          sheet: `№ ${payment.number}`, date: formatDay(payment.date), amount: amount(payment.minor, currency),
          received: payment.operation ? formatDay(payment.operation.date) : "—",
          state: <span className="ledger-badge" data-tone={state.tone}>{state.text}</span>,
          action: payment.operation
            ? <Button rank="quiet" disabled={action.busy} aria-label={`Отвязать поступление от ведомости № ${payment.number}`}
              onClick={() => run(payment.operation!.id, { kind: "unlink", payment: payment.key }, "Поступление отвязано от выплаты.")}>Отвязать</Button>
            : <Button rank="quiet" aria-expanded={open === id} disabled={!value.unmatched.length}
              aria-label={`Привязать поступление к ведомости № ${payment.number}`} onClick={() => toggle(id)}>Привязать</Button>,
        },
        detail: open === id ? <LinkForm payment={payment} unmatched={value.unmatched} currency={currency} busy={action.busy}
          link={operation => run(operation, { kind: "link", payment: payment.key }, "Поступление привязано к выплате.")}
          cancel={() => setOpen(undefined)} /> : undefined,
      };
    }),
  }));

  const known = new Set(value.months.flatMap(row => row.payments.map(payment => payment.key)));
  const receipts = shown.unmatched.map((row): TableRow => {
    const id = `receipt:${row.id}`;
    return {
      id,
      muted: row.mark?.kind === "notSalary",
      cells: {
        date: formatDay(row.date), description: row.description, amount: amount(row.minor, currency),
        mark: <ReceiptMark row={row} payments={known} />,
        action: row.mark
          ? <Button rank="quiet" disabled={action.busy} aria-label={`Снять отметку с поступления ${formatDay(row.date)}`}
            onClick={() => run(row.id, { kind: "clear" }, "Отметка снята.")}>Снять отметку</Button>
          : <span className="ledger-bank-actions ledger-payroll-actions">
            <Button rank="quiet" aria-expanded={open === id} aria-label={`Отметить поступление ${formatDay(row.date)} как зарплату`}
              onClick={() => toggle(id)}>Зарплата за месяц</Button>
            <Button rank="quiet" disabled={action.busy} aria-label={`Поступление ${formatDay(row.date)} не зарплата`}
              onClick={() => run(row.id, { kind: "notSalary" }, "Отмечено: не зарплата.")}>Не зарплата</Button>
          </span>,
      },
      detail: open === id ? <SalaryMonth initial={row.date.slice(0, 7)} busy={action.busy}
        save={month => run(row.id, { kind: "salary", month }, `Отмечено: зарплата за ${monthTitle(month).toLowerCase()}.`)}
        cancel={() => setOpen(undefined)} /> : undefined,
    };
  });

  return <>
    {value.missingPayslips.length > 0 && <Notice tone="warning" label="Месяцы без листка">
      Нет расчётного листка: {value.missingPayslips.map(month => monthTitle(month).toLowerCase()).join(", ")}. Загрузите листки в разделе «Договоры».
    </Notice>}
    {action.feedback}
    <div className="ledger-bank-actions ledger-payroll-scope">
      <Button rank="quiet" aria-pressed={everything} onClick={() => { setOpen(undefined); setEverything(value => !value); }}>Все месяцы</Button>
    </div>
    <h2 className="ledger-payroll-title">Выплаты по расчётным листкам{period}</h2>
    {groups.length
      ? <DataTable label="Выплаты по расчётным листкам" columns={paymentColumns} groups={groups} />
      : <EmptyState>{everything ? "Расчётных листков нет. Загрузите их в разделе «Договоры»."
        : `Расчётного листка за ${monthTitle(chosen).toLowerCase()} нет.`}</EmptyState>}
    <h2 className="ledger-payroll-title">Поступления без листка{period}</h2>
    {receipts.length
      ? <DataTable label="Поступления без листка" columns={receiptColumns} groups={[{ id: "receipts", rows: receipts }]} />
      : <EmptyState>{everything ? "Все поступления сопоставлены с выплатами."
        : `Поступлений без листка за ${monthTitle(chosen).toLowerCase()} нет.`}</EmptyState>}
  </>;
}

function ReceiptMark({ row, payments }: { row: PayrollReceipt; payments: ReadonlySet<string> }) {
  const mark = receiptMark(row, payments);
  return mark ? <span className="ledger-badge" data-tone={mark.tone}>{mark.text}</span> : <>—</>;
}

function LinkForm({ payment, unmatched, currency, busy, link, cancel }: {
  payment: PayrollPayment; unmatched: readonly PayrollReceipt[]; currency: string; busy: boolean; link(operation: string): void; cancel(): void;
}) {
  const choices = linkChoices(unmatched, payment, currency);
  const [chosen, setChosen] = useState(choices[0]?.id ?? "");
  return <form className="ledger-bank-match" aria-label={`Привязка к ведомости № ${payment.number}`} onSubmit={event => {
    event.preventDefault();
    if (chosen) link(chosen);
  }}>
    <fieldset disabled={busy}>
      <FieldGrid>
        <Field label="Поступление" wide>{control => <select {...control} value={chosen} required onChange={event => setChosen(event.currentTarget.value)}>
          {choices.map(choice => <option key={choice.id} value={choice.id}>{choice.label}</option>)}
        </select>}</Field>
      </FieldGrid>
      <div className="ledger-bank-actions">
        <Button rank="secondary" type="submit" disabled={!chosen}>Привязать</Button>
        <Button rank="quiet" onClick={cancel}>Отменить</Button>
      </div>
    </fieldset>
  </form>;
}

function SalaryMonth({ initial, busy, save, cancel }: { initial: string; busy: boolean; save(month: string): void; cancel(): void }) {
  const [month, setMonth] = useState(initial);
  return <div className="ledger-bank-match" role="group" aria-label="Зарплата за месяц">
    <MonthSwitcher label="Месяц зарплаты" month={month} onChange={setMonth} disabled={busy} />
    <div className="ledger-bank-actions">
      <Button rank="secondary" disabled={busy} onClick={() => save(month)}>Отметить</Button>
      <Button rank="quiet" onClick={cancel}>Отменить</Button>
    </div>
  </div>;
}
