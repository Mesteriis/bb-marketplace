// Spanish IVA in the total of an invoice of a month's calculation (K1): an invoice issued after K1 to a Spanish client
// gets its IVA fixed once, at the first posting after its issue (the calculation's total is the base, 21 %). Invoices
// issued earlier and those carried over are never recalculated: the check names them «выпущен без IVA в итоге».
import { billingVat, vatOf } from "../../../core/invoices/model.ts";
import type { ImportDatabase } from "../import.ts";
import { domesticClients, type InvoiceCatalog } from "./catalog.ts";
import { invoiceVatTable, settlementMetaTable } from "./schema.ts";

const tableExists = (db: ImportDatabase, name: string) =>
  Boolean(db.prepare("SELECT 1 FROM main.sqlite_schema WHERE type='table' AND name=?").get(name));

/** Since when issued invoices carry IVA in their total: set once, on the first posting with this rule. */
export function vatSince(db: ImportDatabase, now: string) {
  const row = db.prepare(`SELECT value FROM ${settlementMetaTable} WHERE key='vatSince'`).get();
  if (row) return String(row.value);
  db.prepare(`INSERT INTO ${settlementMetaTable} (key, value) VALUES ('vatSince', ?)`).run(now);
  return now;
}

/** Issued invoices of a month's calculation for a Spanish client, with the moment they were recorded. */
function issuedAt(db: ImportDatabase) {
  if (!tableExists(db, "ledger_billing_documents")) return new Map<string, string>();
  return new Map(db.prepare(`SELECT contract_id, month, version, min(json_extract(body, '$.recordedAt')) AS at FROM ledger_billing_documents
    WHERE json_extract(body, '$.kind')='issued' GROUP BY contract_id, month, version`).all()
    .map(row => [`ledger:${row.contract_id}:${row.month}:${row.version}`, String(row.at)]));
}

/** Fixes the IVA of invoices issued since the rule to Spanish clients; never touches one already fixed. */
export function fixBillingVat(db: ImportDatabase, catalog: InvoiceCatalog, now: string) {
  const since = vatSince(db, now);
  const domestic = domesticClients(db);
  const recorded = issuedAt(db);
  const fixed = new Set(db.prepare(`SELECT invoice_id FROM ${invoiceVatTable}`).all().map(row => String(row.invoice_id)));
  let written = 0;
  for (const invoice of catalog.invoices) {
    if (invoice.source !== "issued" || fixed.has(invoice.id) || !invoice.clientId || !domestic(invoice.clientId)) continue;
    const at = recorded.get(invoice.id);
    if (!at || at < since || invoice.baseMinor !== undefined) continue;
    const record = billingVat.parse({ invoiceId: invoice.id, rate: "21", baseMinor: invoice.totalMinor, vatMinor: vatOf(invoice.totalMinor, "21"),
      recordedAt: now });
    db.prepare(`INSERT INTO ${invoiceVatTable} (invoice_id, body) VALUES (?, ?)`).run(record.invoiceId, JSON.stringify(record));
    written++;
  }
  return written;
}

/** Invoices to Spanish clients whose total has no IVA: issued before the rule or carried over from MacTower. */
export function withoutVat(db: ImportDatabase, catalog: InvoiceCatalog) {
  const domestic = domesticClients(db);
  return catalog.invoices.filter(row => (row.source === "issued" || row.source === "imported") && row.state !== "draft"
    && row.clientId !== null && domestic(row.clientId) && row.baseMinor === undefined).map(row => row.id);
}
