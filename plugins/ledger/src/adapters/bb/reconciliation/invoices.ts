import { calculationTotal } from "../../../core/billing/calculation.ts";
import { document } from "../../../core/billing/contracts.ts";
import { reconciliationInvoiceNumber, type InvoiceKey, type IssuedInvoiceSource } from "../../../core/reconciliation/invoice.ts";
import { ReconciliationError, type InvoiceAmount } from "../../../core/reconciliation/payment.ts";
import { annualInvoiceNumberTaken } from "../billing/number-series.ts";
import { openBillingStore } from "../billing/store.ts";
import type { ImportDatabase } from "../import.ts";

export type InvoiceSource = InvoiceAmount & { issued?: IssuedInvoiceSource };

function tableExists(db: ImportDatabase, table: string) {
  return Boolean(db.prepare("SELECT 1 FROM main.sqlite_schema WHERE name=? AND type='table'").get(table));
}

export function importedInvoice(db: ImportDatabase, key: InvoiceKey): InvoiceSource | null {
  if (typeof key.number !== "number" || !tableExists(db, "imported_invoices")) return null;
  const row = db.prepare("SELECT currency, minor FROM main.imported_invoices WHERE archive=? AND year=? AND number=?")
    .get(key.archive, key.year, key.number);
  return row ? { currency: String(row.currency), minor: String(row.minor) } : null;
}

function identity(metadata: ReturnType<typeof document.parse>) {
  return { year: Number(metadata.issuedOn.slice(0, 4)), number: reconciliationInvoiceNumber(metadata.number) };
}

function issuedOriginals(db: ImportDatabase, contractId: string, key?: InvoiceKey) {
  if (!tableExists(db, "ledger_billing_documents")) return [];
  const originals = db.prepare(`SELECT d.contract_id, d.month, d.version, d.revision, d.body FROM main.ledger_billing_documents d WHERE d.contract_id=?
    AND json_extract(d.body, '$.kind')='issued'
    AND (? IS NULL OR (substr(json_extract(d.body, '$.issuedOn'),1,4)=? AND json_extract(d.body, '$.number')=?))
    AND d.revision=(SELECT min(r.revision) FROM main.ledger_billing_documents r
      WHERE r.contract_id=d.contract_id AND r.month=d.month AND r.version=d.version AND json_extract(r.body, '$.kind')='issued')`)
    .all(contractId, key ? String(key.year).padStart(4, "0") : null,
      key ? String(key.year).padStart(4, "0") : null, key ? String(key.number) : null);
  return originals.map(row => {
    const metadata = document.parse(JSON.parse(String(row.body)));
    if (metadata.contractId !== row.contract_id || metadata.month !== row.month ||
        metadata.version !== row.version || metadata.revision !== row.revision) {
      throw new ReconciliationError("Реквизиты выданного счёта не совпадают с оригиналом.");
    }
    return metadata;
  });
}

export function resolvedIssuedInvoice(db: ImportDatabase, key: InvoiceKey, issued: IssuedInvoiceSource): InvoiceSource | null {
  if (!tableExists(db, "ledger_billing_documents")) return null;
  const billing = openBillingStore(db);
  const original = billing.readFile(issued);
  if (!original) return null;
  const { metadata, bytes } = original;
  bytes.fill(0);
  const actual = identity(metadata);
  if (metadata.kind !== "issued" || metadata.sha256 !== issued.sha256 ||
      actual.year !== key.year || actual.number !== key.number) return null;
  const close = billing.version(issued);
  return close ? { ...calculationTotal(close.calculation), issued } : null;
}

export function resolveInvoice(db: ImportDatabase, key: InvoiceKey, allowImported: boolean, contractId?: string): InvoiceSource | null {
  const imported = allowImported ? importedInvoice(db, key) : null;
  const originals = contractId ? issuedOriginals(db, contractId, key) : [];
  if (originals.length + Number(!!imported) > 1) {
    throw new ReconciliationError("Номер счёта неоднозначен: одному архиву, году и номеру соответствуют несколько счетов.");
  }
  if (contractId && originals.length && annualInvoiceNumberTaken(db, contractId, key.year, key.number)) {
    throw new ReconciliationError("Номер счёта неоднозначен: за этот год зарегистрировано несколько счетов.");
  }
  if (imported || !originals.length) return imported;
  const { contractId: issuedContract, month, version, revision, sha256 } = originals[0];
  return resolvedIssuedInvoice(db, key, { contractId: issuedContract, month, version, revision, sha256 });
}

function issuedCatalogEntries(db: ImportDatabase, archive: string, contractId: string) {
  const originals = issuedOriginals(db, contractId);
  if (!originals.length) return [];
  const billing = openBillingStore(db);
  return originals.map(original => {
    const close = billing.version(original);
    if (!close) throw new ReconciliationError("Версия расчёта выпущенного счёта не найдена.");
    const { currency } = calculationTotal(close.calculation);
    const key = identity(original);
    return { archive, ...key, currency, numberTaken: annualInvoiceNumberTaken(db, contractId, key.year, key.number) };
  });
}

export function reconciliationInvoiceCatalog(db: ImportDatabase, options: {
  importedArchive?: string | null;
  excludedArchives?: readonly string[];
  currency?: string;
  issued?: { archive: string; contractId: string };
}) {
  const { importedArchive, excludedArchives = [], currency, issued } = options;
  const imported = importedArchive !== null && tableExists(db, "imported_invoices")
    ? db.prepare(`SELECT archive, year, number, currency FROM main.imported_invoices
        WHERE (? IS NULL OR archive=?) AND archive NOT IN (SELECT value FROM json_each(?))`)
      .all(importedArchive ?? null, importedArchive ?? null, JSON.stringify(excludedArchives))
      .map(row => ({ archive: String(row.archive), year: Number(row.year), number: Number(row.number),
        currency: String(row.currency), numberTaken: false }))
    : [];
  const originals = issued ? issuedCatalogEntries(db, issued.archive, issued.contractId) : [];
  const byKey = new Map<string, { key: InvoiceKey; count: number; visible: boolean; numberTaken: boolean }>();
  for (const { currency: actualCurrency, numberTaken, ...key } of [...imported, ...originals]) {
    const id = JSON.stringify([key.archive, key.year, key.number]);
    const entry = byKey.get(id) ?? { key, count: 0, visible: false, numberTaken: false };
    entry.count++;
    entry.numberTaken ||= numberTaken;
    entry.visible ||= currency === undefined || currency === actualCurrency;
    byKey.set(id, entry);
  }
  const visible = [...byKey.values()].filter(entry => entry.visible).sort(({ key: a }, { key: b }) =>
    b.year - a.year || String(b.number).localeCompare(String(a.number), "ru", { numeric: true }) ||
    String(a.number).localeCompare(String(b.number), "ru") || a.archive.localeCompare(b.archive));
  return {
    invoices: visible.filter(entry => entry.count === 1 && !entry.numberTaken).map(entry => entry.key),
    conflicts: visible.filter(entry => entry.count > 1 || entry.numberTaken).map(entry => entry.key),
  };
}
