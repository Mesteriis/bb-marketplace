// What the way of a client's reimbursement needs from the data (small slice 19): the client's contract invoices by month
// with the day each was paid in full — issued in Ledger, manual or carried over from the archive alike, from the one
// invoice catalog — and the days of the client's incoming payments other than payments of its invoices. Reads only.
import type { InvoiceLink } from "../../../core/expenses/compensation.ts";
import { separateWarning, type WayInvoice } from "../../../core/expenses/compensation-way.ts";
import type { Expense } from "../../../core/expenses/contracts.ts";
import type { ImportDatabase } from "../import.ts";
import { readInvoiceCatalog } from "../invoices/catalog.ts";
import { receiptJson } from "../reconciliation/receipt-json.ts";
import { openExpenseMarks } from "./marks.ts";

const tableExists = (db: ImportDatabase, name: string) =>
  Boolean(db.prepare("SELECT 1 FROM main.sqlite_schema WHERE type='table' AND name=?").get(name));

/**
 * Read once per request: the invoices of every client and the client payments outside invoices. `lenient` — for the
 * expenses table: an invoice catalog that cannot be read leaves the rows without invoice numbers (said in the log), never
 * without the table; the choice of an invoice reads it strictly.
 */
export function compensationWayContext(db: ImportDatabase, lenient = false, warn: (message: string) => void = message => console.warn(message)) {
  const paid = new Map<string, string>();
  if (tableExists(db, "ledger_settlement_moves")) {
    // Paid in full: the invoice's rest in the settlements register is 0, on the day of its last payment, fee or offset.
    for (const row of db.prepare(`SELECT invoice_id, sum(CAST(minor AS INTEGER)) AS rest, sum(kind='void') AS voided,
        max(CASE WHEN kind IN ('payment', 'fee', 'offset') THEN date END) AS date
      FROM ledger_settlement_moves WHERE invoice_id IS NOT NULL GROUP BY invoice_id`).all()) {
      if (row.date !== null && !Number(row.voided) && Number(row.rest) <= 0) paid.set(String(row.invoice_id), String(row.date));
    }
  }
  const invoices = new Map<string, WayInvoice[]>();
  /** The earliest day an invoice of the client, contract and month was issued (review of small slice 19: it cannot hold an earlier reimbursement). */
  const issued = new Map<string, string>();
  let catalog: ReturnType<typeof readInvoiceCatalog>["invoices"] = [];
  try {
    catalog = readInvoiceCatalog(db).invoices;
  } catch (error) {
    if (!lenient) throw error;
    warn(`Ledger: каталог счетов не прочитан, номера счетов в расходах не показаны: ${error instanceof Error ? error.message : String(error)}`);
  }
  for (const invoice of catalog) {
    if (!invoice.clientId || !invoice.contractId || invoice.state !== "issued" || invoice.voided || invoice.replacedBy) continue;
    const row: WayInvoice = { contractId: invoice.contractId, month: invoice.period ?? invoice.issuedOn.slice(0, 7),
      number: invoice.reference ?? invoice.number, source: invoice.source, paidOn: paid.get(invoice.id) ?? null };
    invoices.set(invoice.clientId, [...invoices.get(invoice.clientId) ?? [], row]);
    // Several invoices of one month (review of money pass 2): the earliest one — the reimbursement may sit in it.
    const at = JSON.stringify([invoice.clientId, row.contractId, row.month]);
    const known = issued.get(at);
    if (!known || invoice.issuedOn < known) issued.set(at, invoice.issuedOn);
  }
  const payments = new Map<string, string[]>();
  const add = (client: unknown, day: unknown) => {
    if (typeof client !== "string" || typeof day !== "string") return;
    payments.set(client, [...payments.get(client) ?? [], day]);
  };
  if (tableExists(db, "ledger_settlement_moves")) {
    // Money of the client beyond its invoices: an advance not reversed since.
    for (const row of db.prepare(`SELECT client_id, date FROM ledger_settlement_moves m WHERE kind='advance' AND reverses IS NULL
        AND NOT EXISTS (SELECT 1 FROM ledger_settlement_moves r WHERE r.reverses=m.id)`).all()) add(row.client_id, row.date);
  }
  if (tableExists(db, "ledger_bank_non_invoice")) {
    // A receipt the owner recorded as the client's money not for an invoice.
    for (const row of db.prepare(`SELECT json_extract(${receiptJson("n")}, '$.selection.clientId') AS client, b.date
        FROM ledger_bank_non_invoice n JOIN ledger_bank_operations b USING (account, id)`).all()) add(row.client, row.date);
  }
  return {
    /** The client's contract invoices, oldest month first. */
    invoicesOf: (clientId: string) => [...invoices.get(clientId) ?? []]
      .sort((a, b) => a.month.localeCompare(b.month) || a.contractId.localeCompare(b.contractId) || a.number.localeCompare(b.number)),
    /** The invoice's number as the owner reads it; `null` — no such invoice in the catalog. */
    numberOf(clientId: string, link: InvoiceLink) {
      return (invoices.get(clientId) ?? []).find(row => row.contractId === link.contractId && row.month === link.month)?.number ?? null;
    },
    /** The day the invoice was issued; `null` — no such invoice in the catalog. */
    issuedOn: (clientId: string, link: InvoiceLink) => issued.get(JSON.stringify([clientId, link.contractId, link.month])) ?? null,
    /** The days of the client's incoming payments other than payments of its invoices. */
    paymentsOf: (clientId: string) => payments.get(clientId) ?? [],
  };
}
export type CompensationWayContext = ReturnType<typeof compensationWayContext>;

/**
 * The quarter's findings for «Налоги Испании» (small slice 19): each expense reimbursed «отдельным платежом» in the
 * quarter with no incoming operation named and no incoming payment of the client in sight. Reads only.
 */
export function separateFindings(db: ImportDatabase, expenses: readonly Expense[], year: number, quarter: number): string[] {
  const read = openExpenseMarks(db).reader();
  const way = compensationWayContext(db, true);
  const [from, to] = [`${year}-${String(quarter * 3 - 2).padStart(2, "0")}-01`, `${year}-${String(quarter * 3).padStart(2, "0")}-31`];
  const day = (value: string) => value.split("-").reverse().join(".");
  return [...expenses].sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id)).flatMap(expense => {
    const mark = read.view({ projectId: expense.projectId, expenseId: expense.id }).compensation;
    if (mark.state !== "settled" || mark.settledOn < from || mark.settledOn > to) return [];
    const warning = separateWarning(mark, way.paymentsOf(mark.clientId));
    return warning ? [`Трата ${expense.supplier} от ${day(expense.date)} возмещена отдельным платежом ${day(mark.settledOn)}: ${warning}.`] : [];
  });
}
