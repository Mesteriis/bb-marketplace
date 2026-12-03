import { useEffect, useState } from "react";
import { validateBankKey, type BankOperation, type OperationKey } from "../../core/reconciliation/csv.ts";
import type { invoiceBalance, InvoiceAmount, InvoiceKey, Payment } from "../../core/reconciliation/payment.ts";
import { PaymentDisclosure } from "../disclosure/index.ts";
import { Button } from "../kit/button.tsx";
import { DataTable, type TableRow } from "../kit/data-table.tsx";
import { monthTitle } from "../kit/dates.ts";
import { EmptyState } from "../kit/empty-state.tsx";
import { Field, FieldGrid } from "../kit/field.tsx";
import { FileField } from "../kit/file-field.tsx";
import { Notice } from "../kit/notice.tsx";
import { bankPeriods, bankRows, type BankRow } from "./bank-rows.ts";
import { minorUnits, money, rows, useAction, type Rows } from "./controls.ts";

export type BankImportPreview = {
  counts: { insert: number; same: number; conflict: number };
  conflicts: readonly string[];
  token: string;
};

export type PaymentProposal = {
  operation: BankOperation;
  invoice: InvoiceKey;
  payment: Payment;
  balance: ReturnType<typeof invoiceBalance>;
  token: string;
};

export type ReconciliationReason = "bank_fee" | "partial_payment" | "partial_payment_with_fee";

const reasonLabels: Record<ReconciliationReason, string> = {
  bank_fee: "Комиссия банка",
  partial_payment: "Частичная оплата",
  partial_payment_with_fee: "Частичная оплата и комиссия банка",
};

export type ReconciliationInvoice = InvoiceKey & InvoiceAmount & { label: string };

export interface BankReconciliationProps {
  /** The accounts this screen may reconcile; one is shown as a value, several as a choice. */
  accounts: readonly string[];
  /** The month of the context bar: the operations table opens on it when it has operations. */
  month?: string;
  invoices: Rows<ReconciliationInvoice>;
  operations: Rows<BankOperation>;
  loadOperations: (account: string) => Promise<void>;
  previewImport: (account: string, csv: string) => Promise<BankImportPreview>;
  applyImport: (account: string, csv: string, token: string) => Promise<BankImportPreview>;
  propose: (operation: OperationKey, invoice: InvoiceKey, feeMinor: string) => Promise<PaymentProposal>;
  accountNonInvoice?: (operation: OperationKey, reason: string) => Promise<void>;
  confirm: (
    operation: OperationKey,
    invoice: InvoiceKey,
    feeMinor: string,
    token: string,
    reason: ReconciliationReason | null,
  ) => Promise<PaymentProposal>;
}

const columns = [
  { key: "date", label: "Дата" }, { key: "description", label: "Описание" }, { key: "amount", label: "Сумма", align: "end" as const },
  { key: "invoice", label: "Предложенный счёт" }, { key: "fee", label: "Комиссия", align: "end" as const },
  { key: "action", label: "Действия", align: "end" as const },
];

/** «Банковская сверка»: the account and period on top, the statement upload behind a button, the operations below. */
export function BankReconciliation(props: BankReconciliationProps) {
  const [chosen, setChosen] = useState("");
  const account = props.accounts.includes(chosen) ? chosen : props.accounts.length === 1 ? props.accounts[0] : "";
  return <section className="ledger-bank" aria-label="Банковская сверка">
    <div className="ledger-bank-scope">
      {props.accounts.length > 1
        ? <Field label="Счёт">{control => <select {...control} value={account} onChange={event => setChosen(event.currentTarget.value)}>
          <option value="">Выберите счёт</option>
          {props.accounts.map(item => <option key={item} value={item}>{item}</option>)}
        </select>}</Field>
        : account && <dl className="ledger-bank-account"><dt>Счёт</dt><dd>{account}</dd></dl>}
    </div>
    {account ? <AccountReconciliation key={account} {...props} account={account} />
      : <EmptyState>{props.accounts.length ? "Выберите счёт для сверки." : "Нет счёта для сверки."}</EmptyState>}
  </section>;
}

function AccountReconciliation({ account, month, invoices, operations, loadOperations, previewImport, applyImport, propose, confirm, accountNonInvoice }:
  BankReconciliationProps & { account: string }) {
  const load = useAction();
  const [importing, setImporting] = useState(false);
  const [period, setPeriod] = useState<string>();
  const [open, setOpen] = useState<string>();
  const [fees, setFees] = useState<Record<string, string>>({});
  // A finished match closes its row; what it did stays said here.
  const [notice, setNotice] = useState<string>();
  const reload = () => void load.run(async () => {
    validateBankKey(account);
    await loadOperations(account);
  });
  useEffect(reload, [account]);
  const all = rows(operations);
  const periods = bankPeriods(account, all);
  const shownPeriod = period ?? (month && periods.includes(month) ? month : "");
  const choices = rows(invoices);
  const table = bankRows({ account, period: shownPeriod, operations: all, invoices: choices });
  const tableRows: TableRow[] = table.map(row => ({
    id: row.id,
    muted: !row.incoming,
    cells: {
      date: row.date, description: row.description, amount: row.amount,
      invoice: row.incoming ? row.suggested?.label ?? "—" : <span className="ledger-badge">Списание · без счёта</span>,
      fee: fees[row.id] ? money(fees[row.id], row.operation.currency) : "—",
      action: row.incoming ? <Button rank="quiet" aria-expanded={open === row.id} aria-label={`Сопоставить операцию ${row.date}, ${row.amount}`}
        onClick={() => { setNotice(undefined); setOpen(current => current === row.id ? undefined : row.id); }}>Сопоставить</Button> : "",
    },
    detail: open === row.id && row.incoming
      ? <PaymentMatch row={row} account={account} invoices={choices.filter(item => item.currency === row.operation.currency)}
        propose={propose} confirm={confirm} accountNonInvoice={accountNonInvoice}
        onFee={fee => setFees(current => ({ ...current, [row.id]: fee }))}
        done={message => { setOpen(undefined); setNotice(message); }} />
      : undefined,
  }));

  return <>
    <div className="ledger-bank-toolbar">
      {periods.length > 0 && <Field label="Период">{control => <select {...control} value={shownPeriod} onChange={event => setPeriod(event.currentTarget.value)}>
        <option value="">Все периоды</option>
        {periods.map(item => <option key={item} value={item}>{monthTitle(item)}</option>)}
      </select>}</Field>}
      <div className="ledger-bank-actions">
        <Button rank="quiet" disabled={load.busy} onClick={reload}>Обновить операции</Button>
        <Button rank="primary" aria-expanded={importing} onClick={() => setImporting(value => !value)}>Загрузить выписку</Button>
      </div>
    </div>
    {importing && <StatementImport account={account} previewImport={previewImport} applyImport={applyImport} done={() => setImporting(false)} />}
    {operations.status === "loading" && <p role="status">Загрузка операций…</p>}
    {operations.status === "error" && <Notice tone="error">{operations.message}</Notice>}
    {invoices.status === "error" && <Notice tone="warning">{invoices.message}</Notice>}
    {operations.status === "ready" && (table.length
      ? <DataTable label="Операции к сверке" columns={columns} groups={[{ id: "operations", rows: tableRows }]} />
      : <EmptyState>{shownPeriod ? `За ${monthTitle(shownPeriod).toLowerCase()} несверенных операций нет.` : "Несверенных операций по счёту нет."}</EmptyState>)}
    {notice && <p role="status" className="ledger-feedback">{notice}</p>}
    {load.feedback}
  </>;
}

function StatementImport({ account, previewImport, applyImport, done }: Pick<BankReconciliationProps, "previewImport" | "applyImport"> & {
  account: string; done(): void;
}) {
  const action = useAction();
  const [file, setFile] = useState<File>();
  const [preview, setPreview] = useState<{ csv: string; result: BankImportPreview }>();
  return <form className="ledger-bank-import" aria-label="Загрузка выписки" onSubmit={event => {
    event.preventDefault();
    if (!file) return;
    setPreview(undefined);
    void action.run(async () => {
      validateBankKey(account);
      if (!file.size || file.size > 40_000_000) throw new Error("Проверьте размер CSV.");
      const csv = await file.text();
      setPreview({ csv, result: await previewImport(account, csv) });
    });
  }}>
    <fieldset disabled={action.busy}>
      <FieldGrid>
        <Field label="Выписка CSV" wide>{control => <FileField {...control} accept=".csv,text/csv" required
          onChange={event => { setFile(event.currentTarget.files?.[0]); setPreview(undefined); action.clear(); }} />}</Field>
      </FieldGrid>
      <div className="ledger-bank-actions">
        <Button rank="secondary" type="submit" disabled={!file}>Просмотреть выписку</Button>
        <Button rank="quiet" onClick={done}>Закрыть</Button>
      </div>
    </fieldset>
    {preview && <div className="ledger-bank-preview">
      <p role="status">Новые: {preview.result.counts.insert} · Повторы: {preview.result.counts.same}</p>
      {preview.result.counts.conflict > 0 && <Notice tone="error">Конфликт идентификаторов: {preview.result.conflicts.join(", ")}</Notice>}
      <div><Button rank="secondary" disabled={action.busy || preview.result.counts.conflict > 0 || !preview.result.counts.insert}
        onClick={() => void action.run(async () => {
          await applyImport(account, preview.csv, preview.result.token);
          setPreview(undefined);
          return "Выписка импортирована.";
        })}>Импортировать выписку</Button></div>
    </div>}
    {action.busy && <p role="status">Выполняется запрос…</p>}
    {action.feedback}
  </form>;
}

function invoiceKey({ archive, year, number }: InvoiceKey): InvoiceKey {
  return { archive, year, number };
}

/** Matching one incoming operation in place: the invoice (the suggested one first), the bank fee, the proposal. */
function PaymentMatch({ row, account, invoices, propose, confirm, accountNonInvoice, onFee, done }:
  Pick<BankReconciliationProps, "propose" | "confirm" | "accountNonInvoice"> & {
    row: BankRow; account: string; invoices: readonly ReconciliationInvoice[]; onFee(fee: string): void; done(message?: string): void;
  }) {
  const action = useAction();
  const operation = row.operation;
  const [selected, setSelected] = useState(row.suggested ? JSON.stringify(invoiceKey(row.suggested)) : "");
  const [fee, setFee] = useState("0");
  const [explanation, setExplanation] = useState("");
  const [proposal, setProposal] = useState<PaymentProposal>();
  const [reason, setReason] = useState<ReconciliationReason | null>(null);
  const invoice = invoices.find(item => JSON.stringify(invoiceKey(item)) === selected);
  const feeMinor = BigInt(proposal?.payment.feeMinor ?? "0");
  const remainingMinor = BigInt(proposal?.balance.remainingMinor ?? "0");
  const difference = feeMinor + remainingMinor;
  const matchingReason = remainingMinor > 0n
    ? (feeMinor > 0n ? "partial_payment_with_fee" : "partial_payment")
    : (feeMinor > 0n ? "bank_fee" : null);
  const canConfirm = matchingReason === null || reason === matchingReason;
  function reset() {
    setProposal(undefined);
    setReason(null);
    action.clear();
  }

  return <div className="ledger-bank-match" role="group" aria-label={`Сопоставление · ${row.date} · ${row.amount}`}>
    <form onSubmit={event => {
      event.preventDefault();
      if (!invoice) return;
      reset();
      void action.run(async () => {
        const minor = minorUnits(fee, 2, 20);
        const result = await propose({ account, id: operation.id }, invoiceKey(invoice), minor);
        onFee(minor);
        setProposal(result);
      });
    }}>
      <fieldset disabled={action.busy}>
        <FieldGrid>
          <Field label="Счёт к оплате">{control => <select {...control} value={invoice ? selected : ""} required disabled={!invoices.length}
            onChange={event => { setSelected(event.currentTarget.value); reset(); }}>
            <option value="">Выберите счёт</option>
            {invoices.map(item => <option key={JSON.stringify(invoiceKey(item))} value={JSON.stringify(invoiceKey(item))}>{item.label}</option>)}
          </select>}</Field>
          <Field label="Комиссия банка">{control => <input {...control} value={fee} inputMode="decimal" required maxLength={24}
            onChange={event => { setFee(event.currentTarget.value); reset(); }} />}</Field>
        </FieldGrid>
        {!invoices.length && <p className="ledger-bank-note">Нет счетов в валюте поступления.</p>}
        <div className="ledger-bank-actions">
          <Button rank="secondary" type="submit" disabled={!invoice}>Просмотреть связь</Button>
          <Button rank="quiet" onClick={() => done()}>Отменить</Button>
        </div>
      </fieldset>
    </form>
    {proposal && <div className="ledger-bank-proposal">
      <strong>{proposal.balance.remainingMinor === "0" ? "Полная оплата" : "Частичная оплата"}</strong>
      <PaymentDisclosure proposal={proposal} />
      {matchingReason && <>
        <Notice tone="warning">Расхождение: {money(difference.toString(), proposal.balance.currency)}</Notice>
        <Field label="Причина расхождения">{control => <select {...control} value={reason ?? ""} disabled={action.busy} required
          onChange={event => setReason(event.currentTarget.value === matchingReason ? matchingReason : null)}>
          <option value="">Выберите причину</option>
          <option value={matchingReason}>{reasonLabels[matchingReason]}</option>
        </select>}</Field>
      </>}
      <div><Button rank="secondary" disabled={action.busy || !canConfirm} onClick={() => {
        if (!canConfirm) return;
        void action.run(async () => {
          const { operation: { account, id }, invoice, payment, token } = proposal;
          await confirm({ account, id }, invoice, payment.feeMinor, token, reason);
          done("Операция сверена.");
        });
      }}>Подтвердить связь</Button></div>
    </div>}
    {accountNonInvoice && <form className="ledger-bank-non-invoice" onSubmit={event => {
      event.preventDefault();
      if (!explanation.trim()) return;
      void action.run(async () => {
        await accountNonInvoice({ account, id: operation.id }, explanation.trim());
        done("Поступление учтено без выставленного счёта.");
      });
    }}>
      <fieldset disabled={action.busy}>
        <FieldGrid>
          <Field label="Причина учёта без счёта" wide>{control => <input {...control} required maxLength={500} value={explanation}
            onChange={event => { setExplanation(event.currentTarget.value); action.clear(); }} />}</Field>
        </FieldGrid>
        <div><Button rank="quiet" type="submit" disabled={!explanation.trim()}>Учесть без выставленного счёта</Button></div>
      </fieldset>
    </form>}
    {action.busy && <p role="status">Выполняется запрос…</p>}
    {action.feedback}
  </div>;
}
