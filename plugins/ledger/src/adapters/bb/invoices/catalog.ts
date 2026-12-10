// The invoice document read in one view over its three sources: issued from a month's calculation
// (`ledger_billing_documents`), carried over from MacTower (`imported_invoices`) and manual (`ledger_invoices`). Read
// only; a missing table is no data.
import { calculationTotal } from "../../../core/billing/calculation.ts";
import {
  invoiceRectification, invoiceVoid, manualInvoice, manualView, partySnapshot, periodEnd, type InvoiceRectification, type InvoiceView, type ManualInvoice,
} from "../../../core/invoices/model.ts";
import { openBillingStore } from "../billing/store.ts";
import { readClientTerritories } from "../spain-tax/client-territory.ts";
import { clientTreatment, type VatClient } from "../../../core/spain-tax/clients.ts";
import type { ImportDatabase } from "../import.ts";
import { dataVersion } from "../data-version.ts";
import { invoiceFilesTable, invoicePartiesTable, invoiceRectificationsTable, invoiceSeriesTable, invoicesTable, invoiceVoidsTable } from "./schema.ts";
import { formatInvoiceNumber } from "../../../core/invoices/numbering.ts";
import { parseBody } from "../parsed-body.ts";
/** Invoice numbers in their natural order (2 before 10); one collator, not one per comparison. */
const byNumber = new Intl.Collator("ru", { numeric: true }).compare;

const tableExists = (db: ImportDatabase, name: string) =>
  Boolean(db.prepare("SELECT 1 FROM main.sqlite_schema WHERE type='table' AND name=?").get(name));
const monthText = (month: string) => `${month.slice(5, 7)}.${month.slice(0, 4)}`;

export const issuedInvoiceId = (key: { contractId: string; month: string; version: number }) => `ledger:${key.contractId}:${key.month}:${key.version}`;
export const importedInvoiceId = (key: { archive: string; year: number; number: number | string }) => `imported:${key.archive}:${key.year}:${key.number}`;
export const manualInvoiceId = (id: string) => `manual:${id}`;

/** Whether a client is Spanish for IVA (domestic treatment by its type in the registry). */
export function domesticClients(db: ImportDatabase) {
  if (!tableExists(db, "ledger_registry_records")) return () => false;
  const marked = readClientTerritories(db);
  const clients = new Map(db.prepare("SELECT id, body FROM ledger_registry_records WHERE kind='client'").all().map(row => {
    const body = JSON.parse(String(row.body)) as Record<string, unknown>;
    const text = (value: unknown) => typeof value === "string" && value ? value : undefined;
    return [String(row.id), clientTreatment({ id: String(row.id), name: "", country: text(body.country), taxId: text(body.taxId),
      taxKind: text(body.taxKind) as VatClient["taxKind"], ...marked.has(String(row.id)) ? { territory: marked.get(String(row.id))! } : {} }).kind === "domestic"];
  }));
  return (clientId: string) => clients.get(clientId) ?? false;
}

/** Contracts of the registry: their client and the MacTower archive each claims. */
function contracts(db: ImportDatabase) {
  if (!tableExists(db, "ledger_registry_records")) return { clientOf: () => null, byArchive: () => null };
  const rows = db.prepare(`SELECT id, json_extract(body, '$.clientId') AS client, json_extract(body, '$.importedArchive') AS archive
    FROM ledger_registry_records WHERE kind='contract' ORDER BY id`).all();
  const clients = new Map(rows.map(row => [String(row.id), typeof row.client === "string" ? row.client : null]));
  const archives = new Map<string, string[]>();
  for (const row of rows) if (typeof row.archive === "string") archives.set(row.archive, [...archives.get(row.archive) ?? [], String(row.id)]);
  return {
    clientOf: (contractId: string) => clients.get(contractId) ?? null,
    /** The one contract claiming an archive; two claimants leave its invoices unassigned. */
    byArchive: (archive: string) => {
      const claimants = archives.get(archive) ?? [];
      return claimants.length === 1 ? claimants[0] : null;
    },
  };
}

export type InvoiceCatalog = {
  invoices: InvoiceView[];
  /** Manual invoices as stored, by view id: their lines name compensations. */
  manual: Map<string, ManualInvoice>;
};

const remembered = new WeakMap<object, { version: string; catalog: InvoiceCatalog }>();

/**
 * Every invoice of the profile as one catalog. Reads never write: the catalog is kept per database version (this
 * connection's writes and those of another connection, data-version.ts) and read again only after a change
 * (tech audit 23). Consumers never change it.
 */
export function readInvoiceCatalog(db: ImportDatabase): InvoiceCatalog {
  const version = dataVersion(db);
  const memo = remembered.get(db);
  if (memo && memo.version === version) return memo.catalog;
  const catalog = buildInvoiceCatalog(db);
  remembered.set(db, { version, catalog });
  return catalog;
}

function buildInvoiceCatalog(db: ImportDatabase): InvoiceCatalog {
  const registry = contracts(db);
  const invoices: InvoiceView[] = [];
  // K1b: each contract's series code; a whole number of the contract and year reads as `<code>/<year>/<n>`.
  const codes = new Map(tableExists(db, invoiceSeriesTable)
    ? db.prepare(`SELECT contract_id, code FROM ${invoiceSeriesTable}`).all().map(row => [String(row.contract_id), String(row.code)]) : []);
  // K1c: where each contract's series stands by year — started (the owner's start, or numbers given) and the start.
  const starts = new Map<string, Map<number, number>>();
  const startAt = (contractId: string, year: number, n: number) => {
    const years = starts.get(contractId) ?? new Map<number, number>();
    years.set(year, Math.min(years.get(year) ?? n, n));
    starts.set(contractId, years);
  };
  if (tableExists(db, invoiceSeriesTable)) {
    for (const row of db.prepare(`SELECT contract_id, body FROM ${invoiceSeriesTable}`).all()) {
      const body = JSON.parse(String(row.body)) as { lastBefore?: Record<string, number>; issued?: Record<string, number> };
      for (const [year, n] of Object.entries(body.lastBefore ?? {})) startAt(String(row.contract_id), Number(year), n);
      for (const year of Object.keys(body.issued ?? {})) if (body.lastBefore?.[year] === undefined) startAt(String(row.contract_id), Number(year), 0);
    }
  }
  if (tableExists(db, invoicesTable)) {
    for (const row of db.prepare(`SELECT json_extract(body, '$.fields.contractId') AS contract, json_extract(body, '$.number.year') AS year
      FROM ${invoicesTable} WHERE json_extract(body, '$.number') IS NOT NULL`).all()) {
      if (starts.get(String(row.contract))?.get(Number(row.year)) === undefined) startAt(String(row.contract), Number(row.year), 0);
    }
  }
  if (tableExists(db, "ledger_billing_documents")) {
    for (const row of db.prepare(`SELECT contract_id, substr(json_extract(body, '$.issuedOn'), 1, 4) AS year FROM ledger_billing_documents
      WHERE json_extract(body, '$.numbered')='series'`).all()) {
      if (starts.get(String(row.contract_id))?.get(Number(row.year)) === undefined) startAt(String(row.contract_id), Number(row.year), 0);
    }
  }
  /** A carried-over number above the started year's start is outside the series: it keeps its earlier number. */
  const outOfSeries = (contractId: string | null, year: number, number: string) => {
    const start = contractId ? starts.get(contractId)?.get(year) : undefined;
    return start !== undefined && Number(number) > start;
  };
  const referenceOf = (contractId: string | null, year: number, number: string) => {
    const code = contractId ? codes.get(contractId) : undefined;
    return code && /^[1-9][0-9]{0,5}$/u.test(number) ? { reference: formatInvoiceNumber({ code, year, n: Number(number) }) } : {};
  };
  if (tableExists(db, "ledger_billing_documents")) {
    const billing = openBillingStore(db);
    const files = new Map<string, number>();
    const issued = new Map<string, { contractId: string; month: string; version: number; body: Record<string, unknown> }>();
    for (const row of db.prepare(`SELECT contract_id, month, version, revision, body FROM ledger_billing_documents
      ORDER BY contract_id, month, version, revision`).all()) {
      const key = { contractId: String(row.contract_id), month: String(row.month), version: Number(row.version) };
      const id = issuedInvoiceId(key);
      files.set(id, (files.get(id) ?? 0) + 1);
      const body = JSON.parse(String(row.body)) as Record<string, unknown>;
      if (body.kind === "issued" && !issued.has(id)) issued.set(id, { ...key, body });
    }
    // One debt per month: an invoice issued for a newer version of the month's calculation replaces the earlier one.
    const rows = [...issued].sort(([, a], [, b]) => a.contractId.localeCompare(b.contractId) || a.month.localeCompare(b.month) || a.version - b.version);
    for (const [index, [id, { contractId, month, version, body }]] of rows.entries()) {
      const saved = billing.version({ contractId, month, version });
      const issuedOn = typeof body.issuedOn === "string" ? body.issuedOn : null;
      if (!saved || !issuedOn) continue;
      const total = calculationTotal(saved.calculation);
      const next = rows[index + 1];
      const replacement = next && next[1].contractId === contractId && next[1].month === month && typeof next[1].body.issuedOn === "string"
        ? { id: next[0], on: next[1].body.issuedOn < issuedOn ? issuedOn : next[1].body.issuedOn,
          reason: `Заменён счётом № ${String(next[1].body.number ?? "")} по версии ${next[1].version}` } : null;
      // The invoice of a month's calculation is its calculation's total, as its PDF says (no IVA added in K1).
      invoices.push({ id, source: "issued", clientId: registry.clientOf(contractId), contractId, number: String(body.number ?? ""),
        // The earlier way reads in the series' format only when the series gave the number (K1c).
        ...body.numbered === "series" ? referenceOf(contractId, Number(issuedOn.slice(0, 4)), String(body.number ?? "")) : {},
        year: Number(issuedOn.slice(0, 4)), issuedOn, dated: "issued", period: month, currency: total.currency, totalMinor: total.minor,
        state: replacement ? "void" : "issued", voided: replacement,
        // K1b: the earlier way gives the same document — an invoice of one line, the month's calculation.
        lines: [{ kind: "calculation", description: `Расчёт за ${monthText(month)}`, minor: total.minor, vat: "client", calculation: { month, version } }],
        note: null, files: files.get(id) ?? 0, revision: version, ...replacement ? { replacedBy: replacement.id } : {} });
    }
  }
  if (tableExists(db, "imported_invoices")) {
    for (const row of db.prepare("SELECT archive, year, number, period, currency, minor FROM imported_invoices ORDER BY archive, year, number").all()) {
      const contractId = registry.byArchive(String(row.archive));
      const period = String(row.period);
      invoices.push({ id: importedInvoiceId({ archive: String(row.archive), year: Number(row.year), number: Number(row.number) }),
        source: "imported", clientId: contractId && registry.clientOf(contractId), contractId, number: String(row.number), year: Number(row.year),
        ...outOfSeries(contractId, Number(row.year), String(row.number)) ? { outOfSeries: true as const }
          : referenceOf(contractId, Number(row.year), String(row.number)),
        issuedOn: periodEnd(period), dated: "period_end", period, currency: String(row.currency), totalMinor: String(row.minor), state: "issued",
        voided: null, lines: [{ description: `Счёт MacTower за ${monthText(period)}`, minor: String(row.minor), vat: "client" }],
        note: null, files: 1, revision: 0 });
    }
  }
  const manual = new Map<string, ManualInvoice>();
  const domestic = domesticClients(db);
  if (tableExists(db, invoicesTable)) {
    const voids = new Map(db.prepare(`SELECT invoice_id, body FROM ${invoiceVoidsTable}`).all()
      .map(row => [String(row.invoice_id), parseBody(invoiceVoid, row.body)]));
    const files = new Map(db.prepare(`SELECT invoice_id, count(*) AS n FROM ${invoiceFilesTable} GROUP BY invoice_id`).all()
      .map(row => [String(row.invoice_id), Number(row.n)]));
    const corrections = new Map<string, InvoiceRectification[]>();
    if (tableExists(db, invoiceRectificationsTable)) {
      for (const row of db.prepare(`SELECT body FROM ${invoiceRectificationsTable} ORDER BY rowid`).all()) {
        const record = parseBody(invoiceRectification, row.body);
        corrections.set(record.invoiceId, [...corrections.get(record.invoiceId) ?? [], record]);
      }
    }
    for (const row of db.prepare(`SELECT id, body FROM ${invoicesTable} ORDER BY id`).all()) {
      const invoice = parseBody(manualInvoice, row.body);
      manual.set(manualInvoiceId(invoice.id), invoice);
      invoices.push(manualView(invoice, voids.get(invoice.id) ?? null, files.get(invoice.id) ?? 0, domestic(invoice.fields.clientId),
        codes.get(invoice.fields.contractId) ?? null, corrections.get(invoice.id) ?? []));
    }
  }
  invoices.sort((a, b) => b.issuedOn.localeCompare(a.issuedOn) || byNumber(b.number, a.number) || a.id.localeCompare(b.id));
  // When the client's parties were fixed for an invoice not issued by the new path (review of the K1 audit, 3): the card says so.
  if (tableExists(db, invoicePartiesTable)) {
    const fixed = new Map(db.prepare(`SELECT invoice_id, body FROM ${invoicePartiesTable}`).all()
      .map(row => [String(row.invoice_id), parseBody(partySnapshot, row.body)]));
    for (const [index, invoice] of invoices.entries()) {
      const snapshot = fixed.get(invoice.id);
      if (snapshot) invoices[index] = { ...invoice, partiesFixed: { on: snapshot.fixedOn, source: snapshot.source } };
    }
  }
  return { invoices, manual };
}
