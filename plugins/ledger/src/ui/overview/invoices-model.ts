// «Обзор», «Счета и поступления»: the latest invoices with what is left to pay, what the clients paid this month and
// what is expected. Every sum keeps its own currency: only euros make «Получено», another currency stands beside.
import type { InvoiceView } from "../../core/invoices/model.ts";
import { formatDay } from "../kit/dates.ts";
import { amount } from "../kit/money.ts";

export interface InvoiceRow {
  id: string; title: string; reference: string; day: string;
  state: { text: string; tone: "success" | "warning" | "neutral" };
  sum: string;
}

const inMonth = ["январе", "феврале", "марте", "апреле", "мае", "июне", "июле", "августе", "сентябре", "октябре", "ноябре", "декабре"];

/** The latest invoices that are not drafts: by day, then by number, newest first. */
export function latestInvoices(list: readonly InvoiceView[], limit = 3): InvoiceView[] {
  return list.filter(row => row.state !== "draft")
    .sort((a, b) => b.issuedOn.localeCompare(a.issuedOn) || b.number.localeCompare(a.number, "ru", { numeric: true }))
    .slice(0, limit);
}

/** What is left to pay says the state; no rest in the register is «нет данных», never «оплачен». */
function stateOf(invoice: InvoiceView, restMinor: string | null): InvoiceRow["state"] {
  if (invoice.state === "void") return { text: "Аннулирован", tone: "neutral" };
  if (restMinor === null) return { text: "нет данных об оплате", tone: "neutral" };
  const rest = BigInt(restMinor);
  if (rest <= 0n) return { text: "Оплачен", tone: "success" };
  return { text: rest < BigInt(invoice.totalMinor) ? "Оплачен частично" : "Ждёт оплаты", tone: "warning" };
}

export function invoiceRows(items: readonly { invoice: InvoiceView; restMinor: string | null }[], clients: ReadonlyMap<string, string>): InvoiceRow[] {
  return items.map(({ invoice, restMinor }) => ({
    id: invoice.id, title: (invoice.clientId && clients.get(invoice.clientId)) || "Клиент не указан",
    reference: invoice.reference ?? `№ ${invoice.number}`, day: formatDay(invoice.issuedOn),
    state: stateOf(invoice, restMinor), sum: amount(invoice.totalMinor, invoice.currency),
  }));
}

/** The payments of the month by currency: euros are the figure, the rest is listed beside in its own currency. */
export function receivedLine(paid: readonly { currency: string; minor: string }[], month: string) {
  const sums = new Map<string, bigint>();
  for (const row of paid) sums.set(row.currency, (sums.get(row.currency) ?? 0n) + BigInt(row.minor));
  const other = [...sums].filter(([currency, minor]) => currency !== "EUR" && minor !== 0n).sort(([a], [b]) => a.localeCompare(b))
    .map(([currency, minor]) => amount(minor.toString(), currency));
  return { label: `Получено в ${inMonth[Number(month.slice(5, 7)) - 1] ?? month}`, value: amount((sums.get("EUR") ?? 0n).toString(), "EUR"),
    other: other.length ? `и ${other.join(", ")}` : "" };
}
