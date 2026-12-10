// «Клиенты», the client's money (the prototype's `06-client.png`): what the client was invoiced and paid in the month,
// its latest invoices and the ways on — «Договоры», «Создать счёт», «Все счета клиента». Reads only.
import { useEffect, useState, type ReactNode } from "react";
import type { InvoiceView } from "../../core/invoices/model.ts";
import { Button } from "../kit/button.tsx";
import { DataTable } from "../kit/data-table.tsx";
import { EmptyState } from "../kit/empty-state.tsx";
import { Metrics } from "../kit/metrics.tsx";
import { invoiceRows } from "../overview/invoices-model.ts";
import { moneyFigures, type Sum } from "./client-money-model.ts";

/** What the card reads of one client: Ledger's month, its sums and the latest invoices with what is left to pay. */
export interface ClientMoneyData {
  month: string; invoiced: readonly Sum[]; received: readonly Sum[];
  items: readonly { invoice: InvoiceView; restMinor: string | null }[];
}
export interface ClientMoneyPort {
  /** Every invoice and Ledger's month: the list's sums. */
  list(signal: AbortSignal): Promise<{ month: string; invoices: readonly InvoiceView[] }>;
  card(clientId: string, signal: AbortSignal): Promise<ClientMoneyData>;
}
export interface ClientMoneyProps {
  clientId: string; clientName: string;
  read: ClientMoneyPort["card"];
  onContracts?(): void;
  /** Absent when the session may not issue invoices. */
  onNewInvoice?(): void;
  onAllInvoices?(): void;
  /** The balance by the register: it stands with the month's figures whatever the invoices' read says. */
  children?: ReactNode;
}

export function ClientMoney({ clientId, clientName, read, onContracts, onNewInvoice, onAllInvoices, children }: ClientMoneyProps) {
  const [state, setState] = useState<{ status: "loading" } | { status: "ready"; value: ClientMoneyData } | { status: "error" }>({ status: "loading" });
  useEffect(() => {
    const controller = new AbortController();
    setState({ status: "loading" });
    read(clientId, controller.signal).then(value => { if (!controller.signal.aborted) setState({ status: "ready", value }); },
      () => { if (!controller.signal.aborted) setState({ status: "error" }); });
    return () => controller.abort();
  }, [clientId, read]);
  const actions = (onContracts || onNewInvoice) && <div className="ledger-client-money-actions">
    {onContracts && <Button rank="secondary" onClick={onContracts}>Договоры</Button>}
    {onNewInvoice && <Button rank="secondary" onClick={onNewInvoice}>Создать счёт</Button>}
  </div>;
  if (state.status === "loading") return <><p role="status">Загрузка счетов клиента…</p>{children}{actions}</>;
  if (state.status === "error") return <><p role="alert">Счета клиента недоступны.</p>{children}{actions}</>;
  const { month, invoiced, received, items } = state.value;
  const rows = invoiceRows(items, new Map([[clientId, clientName]]));
  return <>
    <Metrics label="Деньги клиента за месяц" items={moneyFigures(month, invoiced, received)} />
    {children}
    {actions}
    <div className="ledger-contract-head">
      <h3>Счета клиента</h3>
      {onAllInvoices && <Button rank="quiet" onClick={onAllInvoices}>Все счета клиента</Button>}
    </div>
    {rows.length ? <DataTable label="Счета клиента" columns={[
      { key: "reference", label: "Счёт" }, { key: "day", label: "Дата" }, { key: "state", label: "Состояние" }, { key: "sum", label: "Сумма", align: "end" },
    ]} groups={[{ id: "invoices", rows: rows.map(row => ({ id: row.id, cells: { reference: row.reference, day: row.day,
      state: <span className="ledger-badge" data-tone={row.state.tone === "neutral" ? undefined : row.state.tone}>{row.state.text}</span>, sum: row.sum } })) }]} />
      : <EmptyState>У клиента пока нет счетов.</EmptyState>}
  </>;
}
