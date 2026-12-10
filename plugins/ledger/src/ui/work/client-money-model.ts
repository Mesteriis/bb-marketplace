// «Клиенты»: the client's money beside its requisites — what it was invoiced in the month, what it paid, its latest
// invoices. Read from the invoices and the settlements register; every sum keeps its currency, nothing is added across.
import type { InvoiceView } from "../../core/invoices/model.ts";
import type { MetricItem } from "../kit/metrics.tsx";
import { amount } from "../kit/money.ts";
import { inMonth } from "../overview/invoices-model.ts";

export type Sum = { currency: string; minor: string };

const byCurrency = (sums: ReadonlyMap<string, bigint>): Sum[] =>
  [...sums].sort(([a], [b]) => a.localeCompare(b)).map(([currency, minor]) => ({ currency, minor: minor.toString() }));

/**
 * The invoices issued in the month («2026-12») by client: neither a draft nor a voided one, each with the rectifying
 * invoices on its parts (they are negative). A client with none is absent.
 */
export function invoicedByClient(invoices: readonly InvoiceView[], month: string): Map<string, Sum[]> {
  const sums = new Map<string, Map<string, bigint>>();
  for (const invoice of invoices) {
    if (invoice.state !== "issued" || !invoice.clientId || !invoice.issuedOn.startsWith(month)) continue;
    const stands = (invoice.rectifications ?? []).reduce((sum, row) => sum + BigInt(row.amountMinor), BigInt(invoice.totalMinor));
    const client = sums.get(invoice.clientId) ?? new Map<string, bigint>();
    client.set(invoice.currency, (client.get(invoice.currency) ?? 0n) + stands);
    sums.set(invoice.clientId, client);
  }
  return new Map([...sums].sort(([a], [b]) => a.localeCompare(b)).map(([client, row]) => [client, byCurrency(row)]));
}

/** The sums side by side, each in its currency; none — a dash. */
export function invoicedText(sums: readonly Sum[] | undefined) {
  return sums?.length ? sums.map(row => amount(row.minor, row.currency)).join(" · ") : "—";
}

/** The client's latest invoices, drafts too: by day, then by number, newest first. */
export function clientInvoices(invoices: readonly InvoiceView[], clientId: string, limit = 5): InvoiceView[] {
  return invoices.filter(row => row.clientId === clientId)
    .sort((a, b) => b.issuedOn.localeCompare(a.issuedOn) || b.number.localeCompare(a.number, "ru", { numeric: true }))
    .slice(0, limit);
}

function figures(id: string, label: string, sums: readonly Sum[], none: string): MetricItem[] {
  if (!sums.length) return [{ id, label, value: "—", note: none }];
  return sums.map(row => ({ id: `${id}:${row.currency}`, label: sums.length > 1 ? `${label} · ${row.currency}` : label, value: amount(row.minor, row.currency) }));
}

/** The card's figures: invoiced and received in the month, a currency each. */
export function moneyFigures(month: string, invoiced: readonly Sum[], received: readonly Sum[]): MetricItem[] {
  const name = inMonth[Number(month.slice(5, 7)) - 1] ?? month;
  return [...figures("invoiced", `Выставлено в ${name}`, invoiced, `Счетов в ${name} не выставлено`),
    ...figures("received", `Получено в ${name}`, received, `Оплат в ${name} не было`)];
}
