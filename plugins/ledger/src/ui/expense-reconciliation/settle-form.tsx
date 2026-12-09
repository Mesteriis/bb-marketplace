// «Компенсировано» (small slice 19): the owner names how the client reimbursed the expense — in an invoice to the
// client (which one) or by a separate payment (the day and, optionally, the incoming operation). Nothing is chosen
// by default; each way says what it means for the tax.
import { useEffect, useState } from "react";
import type { CompensationWay, InvoiceLink, BankLink } from "../../core/expenses/compensation.ts";
import { reductionOf, suggestInvoice } from "../../core/expenses/compensation-way.ts";
import type { CompensationInvoice, CompensationReceipt, ExpenseLedgerRow } from "../../core/expenses/marks-contract.ts";
import { Button } from "../kit/button.tsx";
import { DateField } from "../kit/date-field.tsx";
import { Field, FieldGrid } from "../kit/field.tsx";
import { amount } from "../kit/money.ts";
import { Notice } from "../kit/notice.tsx";
import { invoiceKey, invoiceLabel, receiptsNear } from "./settle-model.ts";

export type SettleInput = { way: CompensationWay; on: string; invoice?: InvoiceLink; receipt?: BankLink };
export type SettleChoices = { invoices: readonly CompensationInvoice[]; receipts: readonly CompensationReceipt[] };

export function SettleForm(props: {
  row: ExpenseLedgerRow; today: string; busy: boolean;
  loadChoices(): Promise<SettleChoices>;
  submit(input: SettleInput): void;
  onCancel(): void;
}) {
  const { row } = props;
  const expense = row.expense;
  const [way, setWay] = useState<CompensationWay>();
  const [on, setOn] = useState<string | undefined>(props.today);
  const [picked, setPicked] = useState<string>();
  const [receipt, setReceipt] = useState("");
  const [choices, setChoices] = useState<{ status: "loading" } | { status: "error" } | ({ status: "ready" } & SettleChoices)>({ status: "loading" });
  const { loadChoices } = props;
  useEffect(() => {
    let live = true;
    loadChoices().then(value => { if (live) setChoices({ status: "ready", ...value }); }, () => { if (live) setChoices({ status: "error" }); });
    return () => { live = false; };
  }, [loadChoices]);
  const invoices = choices.status === "ready" ? choices.invoices : [];
  // The invoice already holding the expense (a confirmed calculation) is the only one.
  const held = row.compensation.state === "invoiced" ? row.compensation.invoice : null;
  const suggested = held ?? (on ? suggestInvoice(invoices.map(item => ({ ...item })), on, expense.date) : null);
  const invoice = picked ?? (suggested ? invoiceKey(suggested) : "");
  const near = choices.status === "ready" && on ? receiptsNear(choices.receipts, on) : [];
  const money = (minor: string) => amount(minor, expense.currency);
  const name = `way-${expense.projectId}-${expense.id}`;

  return <form className="ledger-expense-check" aria-label={`Компенсировано: ${expense.supplier}`} onSubmit={event => {
    event.preventDefault();
    const day = new FormData(event.currentTarget).get("on");
    if (!way || typeof day !== "string" || !day) return;
    if (way === "invoice") {
      const chosen = invoices.find(item => invoiceKey(item) === invoice) ?? (held ? { ...held } : undefined);
      if (!chosen) return;
      props.submit({ way, on: day, invoice: { contractId: chosen.contractId, month: chosen.month } });
    } else {
      const operation = near.find(item => JSON.stringify([item.account, item.operationId]) === receipt);
      props.submit({ way, on: day, ...operation ? { receipt: { account: operation.account, operationId: operation.operationId } } : {} });
    }
  }}>
    <fieldset disabled={props.busy}>
      <fieldset className="ledger-expense-way">
        <legend>Как клиент возместил трату</legend>
        <label><input type="radio" name={name} value="invoice" required checked={way === "invoice"} onChange={() => setWay("invoice")} />
          <span><strong>В составе счёта клиенту</strong>
            <small>Расход вычитается полностью, возмещение — доход в оплате счёта.</small></span></label>
        <label><input type="radio" name={name} value="separate" required checked={way === "separate"} disabled={held !== null}
          onChange={() => setWay("separate")} />
          <span><strong>Отдельным платежом</strong>
            <small>{held ? "Трата уже в счёте клиенту: только в составе счёта."
              : `Расход уменьшится в день возмещения на ${money(reductionOf(expense))}.`}</small></span></label>
      </fieldset>
      <FieldGrid>
        <Field label="Дата возмещения">{control => <DateField {...control} name="on" required defaultValue={props.today} onChange={setOn} />}</Field>
        {way === "invoice" && (choices.status === "loading" ? <p role="status">Загрузка счетов…</p>
          : choices.status === "error" ? <Notice tone="error">Не удалось загрузить счета клиента.</Notice>
            : invoices.length || held ? <Field label="Счёт клиенту" hint="Предложен счёт, оплаченный в день возмещения, иначе последний не раньше месяца траты.">
              {control => <select {...control} name="invoice" required value={invoice} disabled={held !== null}
                onChange={event => setPicked(event.currentTarget.value)}>
                {!invoice && <option value="">Выберите счёт</option>}
                {invoices.map(item => <option key={invoiceKey(item)} value={invoiceKey(item)}>{invoiceLabel(item)}</option>)}
              </select>}</Field>
              : <Notice tone="warning">У клиента нет счетов договора: отметьте «Отдельным платежом» или сначала выставьте счёт.</Notice>)}
        {way === "separate" && choices.status === "ready" && <Field label="Входящая операция банка (необязательно)"
          hint={near.length ? "Поступления в неделю от даты возмещения." : "Поступлений в неделю от даты возмещения нет."}>
          {control => <select {...control} name="receipt" value={receipt} onChange={event => setReceipt(event.currentTarget.value)}>
            <option value="">Без операции</option>
            {near.map(item => <option key={`${item.account}:${item.operationId}`} value={JSON.stringify([item.account, item.operationId])}>
              {`${item.date.split("-").reverse().join(".")} · ${amount(item.minor, item.currency)} · ${item.description}`}</option>)}
          </select>}</Field>}
      </FieldGrid>
      <div className="ledger-expense-actions">
        <Button rank="secondary" type="submit" disabled={way === "invoice" && !invoice}>Отметить компенсированной</Button>
        <Button rank="quiet" onClick={props.onCancel}>Отменить</Button>
      </div>
    </fieldset>
  </form>;
}
