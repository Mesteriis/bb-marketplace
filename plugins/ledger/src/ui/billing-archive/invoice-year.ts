import type { z } from "zod";
import { calculationTotal } from "../../core/billing/calculation.ts";
import type { billingSchemas, ImportedInvoice } from "../../core/billing/contracts.ts";
import { currencyPlaces } from "../../core/money.ts";
import { reconciliationInvoiceNumber } from "../../core/reconciliation/invoice.ts";
import { formatDay, monthTitle } from "../kit/dates.ts";
import { amount } from "../kit/money.ts";
import type { Resource } from "./controls.ts";
/** Invoice numbers in their natural order (2 before 10); one collator, not one per comparison. */
const byNumber = new Intl.Collator("ru", { numeric: true }).compare;

type Saved = z.infer<(typeof billingSchemas)["billing.version"]["output"]>;
type Document = z.infer<(typeof billingSchemas)["billing.documents"]["output"]>[number];
type VersionKey = z.infer<(typeof billingSchemas)["billing.preparePdf"]["input"]>;
type DocumentKey = z.infer<(typeof billingSchemas)["billing.file"]["input"]>;
export type Balance = { paidMinor: string; remainingMinor: string };
export type Outgoing = { close: Saved; documents: Resource<readonly Document[]> };

export type InvoiceOpen = { kind: "original"; key: DocumentKey } | { kind: "draft"; key: VersionKey } | { kind: "imported"; invoice: ImportedInvoice }
  | { kind: "ledger"; id: string };
/**
 * An invoice issued in Ledger (K1 audit), as «Документы и взаиморасчёты» shows it: its series number, its total after
 * the rectifying invoices, the months whose calculation it bills and its payment state.
 */
export type LedgerInvoice = { id: string; reference: string; issuedOn: string; period: string | null; months: readonly string[];
  totalMinor: string; currency: string; state: string };

export interface InvoiceRow {
  id: string;
  source: "Ledger" | "MacTower";
  month: string;
  period: string;
  number: string;
  date: string;
  minor: string;
  currency: string;
  amount: string;
  state: string;
  /** Counted in the year's total: issued and archived invoices, not unissued calculations. */
  invoice: boolean;
  open: InvoiceOpen;
  /** What the row still allows: issue the invoice or attach the signed original. */
  attach?: "issue" | "sign";
  /** For outgoing rows: the close version and its documents. */
  outgoing?: Outgoing;
}

/** The reconciliation key of an invoice, as the bank catalog writes it. */
export function invoiceKeyId(archive: string, year: number, number: string | number) {
  return JSON.stringify([archive, year, reconciliationInvoiceNumber(String(number))]);
}

function paymentState(balance: Balance | undefined, fallback: string) {
  if (!balance) return fallback;
  if (BigInt(balance.remainingMinor) <= 0n) return "Оплачен";
  return BigInt(balance.paidMinor) > 0n ? "Оплачен частично" : fallback;
}

/**
 * One year of invoices: the outgoing invoices of closed calculations (the latest version of each month, and older
 * versions with an issued original) and the MacTower archive, newest month first. Payment states come from the
 * bank reconciliation when the invoice is linked to it.
 */
export function invoiceRows({ year, outgoing, imported, balances, issuedArchive, ledger = [] }: {
  year: number;
  outgoing: readonly Outgoing[];
  imported: readonly ImportedInvoice[];
  balances: ReadonlyMap<string, Balance>;
  issuedArchive: string;
  ledger?: readonly LedgerInvoice[];
}): InvoiceRow[] {
  // A month a Ledger invoice bills is not «Не выставлен».
  const billed = new Set(ledger.flatMap(invoice => invoice.months));
  const latest = new Map<string, number>();
  for (const { close } of outgoing) latest.set(close.month, Math.max(latest.get(close.month) ?? 0, close.version));
  const rows: InvoiceRow[] = [];
  for (const entry of outgoing) {
    const { close, documents } = entry;
    if (!close.month.startsWith(`${year}-`)) continue;
    const docs = documents.status === "ready" ? documents.value : [];
    const issued = docs.find(item => item.kind === "issued");
    const signed = docs.find(item => item.kind === "signed");
    const newest = latest.get(close.month) === close.version;
    if (!newest && !issued) continue;
    if (!issued && billed.has(close.month)) continue;
    const { contractId, month, version } = close;
    const { minor, currency } = calculationTotal(close.calculation);
    const original = signed ?? issued;
    rows.push({
      id: `ledger:${month}:${version}`, source: "Ledger", month, period: monthTitle(month),
      number: issued?.number ?? "—", date: issued ? formatDay(issued.issuedOn) : "—",
      minor, currency, amount: amount(minor, currency, currencyPlaces(currency)),
      state: issued ? paymentState(balances.get(invoiceKeyId(issuedArchive, Number(issued.issuedOn.slice(0, 4)), issued.number)), "Выставлен") : "Не выставлен",
      invoice: !!issued,
      open: original ? { kind: "original", key: { contractId, month, version, revision: original.revision } }
        : { kind: "draft", key: { contractId, month, version } },
      ...documents.status === "ready" && !issued && newest ? { attach: "issue" as const } : {},
      ...issued ? { attach: "sign" as const } : {},
      outgoing: entry,
    });
  }
  for (const invoice of ledger) {
    const month = invoice.period ?? invoice.issuedOn.slice(0, 7);
    if (!invoice.issuedOn.startsWith(`${year}-`)) continue;
    rows.push({ id: invoice.id, source: "Ledger", month, period: monthTitle(month), number: invoice.reference, date: formatDay(invoice.issuedOn),
      minor: invoice.totalMinor, currency: invoice.currency, amount: amount(invoice.totalMinor, invoice.currency, currencyPlaces(invoice.currency)),
      state: invoice.state, invoice: invoice.state !== "Аннулирован", open: { kind: "ledger", id: invoice.id } });
  }
  for (const invoice of imported) {
    if (!invoice.period.startsWith(`${year}-`)) continue;
    rows.push({
      id: `mactower:${invoice.archive}:${invoice.year}:${invoice.number}`, source: "MacTower", month: invoice.period,
      period: monthTitle(invoice.period), number: String(invoice.number), date: "—",
      minor: invoice.minor, currency: invoice.currency, amount: amount(invoice.minor, invoice.currency, currencyPlaces(invoice.currency)),
      state: paymentState(balances.get(invoiceKeyId(invoice.archive, invoice.year, invoice.number)), "Архив MacTower"),
      invoice: true, open: { kind: "imported", invoice },
    });
  }
  return rows.sort((a, b) => b.month.localeCompare(a.month) || byNumber(b.number, a.number));
}

/** The year's total of invoices, one figure per currency, the currency with the larger sum first. */
export function yearTotals(rows: readonly InvoiceRow[]) {
  const sums = new Map<string, bigint>();
  for (const row of rows) if (row.invoice) sums.set(row.currency, (sums.get(row.currency) ?? 0n) + BigInt(row.minor));
  return [...sums].sort(([, a], [, b]) => (b > a ? 1 : b < a ? -1 : 0))
    .map(([currency, minor]) => amount(minor.toString(), currency, currencyPlaces(currency)));
}
