// The client's parties of invoices not issued by the new path (review of the K1 audit, 2–3). The new path keeps them in
// the invoice (`parties`); an invoice issued the earlier way (`billing.attach`), carried over from MacTower or issued
// before the parties were kept gets them here — fixed at issue or import, or taken from the card once at the update,
// marked with the date. The IVA forms read them instead of today's card; nothing here is ever rewritten.
import { partySnapshot, type PartySnapshot } from "../../../core/invoices/model.ts";
import type { ImportDatabase } from "../import.ts";
import { parseBody } from "../parsed-body.ts";
import { importedInvoiceId, issuedInvoiceId, manualInvoiceId } from "./catalog.ts";
import { invoicePartiesTable, invoicesTable } from "./schema.ts";

const tableExists = (db: ImportDatabase, name: string) =>
  Boolean(db.prepare("SELECT 1 FROM main.sqlite_schema WHERE type='table' AND name=?").get(name));
const text = (value: unknown) => typeof value === "string" && value ? value : undefined;
const taxKinds = new Set(["es_business", "es_individual", "eu_business", "eu_individual", "non_eu_business"]);

function record(db: ImportDatabase, kind: string, id: string | undefined) {
  if (!id || !tableExists(db, "ledger_registry_records")) return null;
  const row = db.prepare("SELECT body FROM ledger_registry_records WHERE kind=? AND id=?").get(kind, id);
  return row ? JSON.parse(String(row.body)) as Record<string, unknown> : null;
}

/** The contract's client as the card says now; null when the contract or the client is gone. */
function clientOf(db: ImportDatabase, contractId: string): PartySnapshot["client"] {
  const clientId = text(record(db, "contract", contractId)?.clientId);
  const client = record(db, "client", clientId);
  if (!clientId || !client) return null;
  const taxKind = text(client.taxKind);
  return { id: clientId, name: text(client.legalName) ?? text(client.name) ?? clientId, ...text(client.country) ? { country: text(client.country) } : {},
    ...text(client.taxId) ? { taxId: text(client.taxId) } : {}, ...taxKind && taxKinds.has(taxKind) ? { taxKind: taxKind as never } : {} };
}

/** Fixes the parties of one invoice once (an existing snapshot stays); `invoiceId` — the catalog's id. */
export function fixParties(db: ImportDatabase, invoiceId: string, contractId: string, source: PartySnapshot["source"], on: string) {
  const body = partySnapshot.parse({ client: clientOf(db, contractId), fixedOn: on, source });
  const result = db.prepare(`INSERT OR IGNORE INTO ${invoicePartiesTable} (invoice_id, body) VALUES (?, ?)`).run(invoiceId, JSON.stringify(body)) as { changes?: number | bigint };
  return Number(result.changes ?? 0);
}

/**
 * Every invoice without parties gets them from today's card (the update, a restored copy, an import): issued the
 * earlier way, carried over from a contract's archive, issued by the new path before parties were kept. Returns how
 * many were fixed; a second run fixes none.
 */
export function fixMissingParties(db: ImportDatabase, on: string, source: PartySnapshot["source"] = "upgrade") {
  if (!tableExists(db, invoicePartiesTable)) return 0;
  let fixed = 0;
  if (tableExists(db, "ledger_billing_documents")) {
    for (const row of db.prepare(`SELECT DISTINCT contract_id, month, version FROM ledger_billing_documents WHERE json_extract(body, '$.kind')='issued'`).all()) {
      const contractId = String(row.contract_id);
      fixed += fixParties(db, issuedInvoiceId({ contractId, month: String(row.month), version: Number(row.version) }), contractId, source, on);
    }
  }
  if (tableExists(db, "imported_invoices") && tableExists(db, "ledger_registry_records")) {
    for (const contract of db.prepare("SELECT id, json_extract(body, '$.importedArchive') AS archive FROM ledger_registry_records WHERE kind='contract'").all()) {
      if (!contract.archive) continue;
      for (const row of db.prepare("SELECT year, number FROM imported_invoices WHERE archive=?").all(String(contract.archive))) {
        fixed += fixParties(db, importedInvoiceId({ archive: String(contract.archive), year: Number(row.year), number: String(row.number) }),
          String(contract.id), source, on);
      }
    }
  }
  if (tableExists(db, invoicesTable)) {
    for (const row of db.prepare(`SELECT body FROM ${invoicesTable} WHERE state='issued'`).all()) {
      const invoice = JSON.parse(String(row.body)) as { id: string; parties?: unknown; fields: { contractId: string } };
      if (!invoice.parties) fixed += fixParties(db, manualInvoiceId(invoice.id), invoice.fields.contractId, source, on);
    }
  }
  return fixed;
}

/** The fixed parties by catalog id. */
export function partySnapshots(db: ImportDatabase): ReadonlyMap<string, PartySnapshot> {
  if (!tableExists(db, invoicePartiesTable)) return new Map();
  return new Map(db.prepare(`SELECT invoice_id, body FROM ${invoicePartiesTable}`).all()
    .map(row => [String(row.invoice_id), parseBody(partySnapshot, row.body)]));
}
