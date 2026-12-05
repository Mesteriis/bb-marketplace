// The printed PDF of an issued invoice, a rectifying invoice and a document at an invoice (K1c): made once, when the
// record is written (or on the first print of a record written before), kept with its checksum; a print again gives the
// same file. Forms: core/invoices/forms.ts; the PDF: billing/pdf.ts with the embedded DejaVu Sans subset.
import { documentForm, invoiceForm, rectificationForm, type FormParties, type Party } from "../../../core/invoices/forms.ts";
import { invoiceDocument, invoiceRectification, invoiceVoid, type InvoiceView } from "../../../core/invoices/model.ts";
import { formatInvoiceNumber, parseInvoiceNumber } from "../../../core/invoices/numbering.ts";
import { SettlementError } from "../../../core/settlements/payment.ts";
import { documentPdf, UnprintableError } from "../billing/pdf.ts";
import type { ImportDatabase } from "../import.ts";
import { sha256 } from "../mactower-snapshot.ts";
import { readInvoiceCatalog } from "./catalog.ts";
import { invoiceDocumentsTable, invoicePrintsTable, invoiceRectificationsTable, invoiceVoidsTable } from "./schema.ts";

const tableExists = (db: ImportDatabase, name: string) =>
  Boolean(db.prepare("SELECT 1 FROM main.sqlite_schema WHERE type='table' AND name=?").get(name));

export function openInvoicePrints(db: ImportDatabase, now: () => string) {
  function record(kind: "business" | "client", id: string | null) {
    if (!id) return null;
    const row = db.prepare("SELECT body FROM ledger_registry_records WHERE kind=? AND id=?").get(kind, id);
    return row ? JSON.parse(String(row.body)) as Record<string, unknown> : null;
  }
  const text = (value: unknown) => typeof value === "string" && value ? value : null;
  function parties(invoice: InvoiceView): FormParties {
    const client = record("client", invoice.clientId);
    const business = record("business", text(client?.businessId));
    const party = (body: Record<string, unknown> | null, fallback: string): Party => ({ name: text(body?.legalName) ?? text(body?.name) ?? fallback,
      taxId: text(body?.taxId), address: text(body?.address), country: text(body?.country) });
    return { issuer: party(business, "—"), recipient: party(client, "—") };
  }

  /** The lines of the record's form and the file's name; null when the id names no printable record. */
  function form(id: string): { lines: string[]; name: string } | null {
    const catalog = readInvoiceCatalog(db);
    const invoiceOf = (invoiceId: string) => {
      const found = catalog.invoices.find(row => row.id === invoiceId);
      if (!found) throw new SettlementError("not_found", "Счёт не найден.");
      return found;
    };
    const file = (number: string) => `${number.replaceAll("/", "-")}.pdf`;
    const invoice = catalog.invoices.find(row => row.id === id && row.source === "manual");
    if (invoice) {
      if (invoice.state === "draft" || !invoice.reference) throw new SettlementError("invalid", "Печатается только выпущенный счёт с номером серии.");
      return { lines: invoiceForm(invoice, parties(invoice)), name: file(invoice.reference) };
    }
    const rectification = tableExists(db, invoiceRectificationsTable) ? db.prepare(`SELECT body FROM ${invoiceRectificationsTable} WHERE id=?`).get(id) : undefined;
    if (rectification) {
      const row = invoiceRectification.parse(JSON.parse(String(rectification.body)));
      const target = invoiceOf(`manual:${row.invoiceId}`);
      const reference = formatInvoiceNumber({ ...row.number, rectification: true });
      return { lines: rectificationForm(target, { reference, on: row.on, reason: row.reason, amountMinor: row.amountMinor, lines: row.lines }, parties(target)),
        name: file(reference) };
    }
    const voided = tableExists(db, invoiceVoidsTable) ? db.prepare(`SELECT body FROM ${invoiceVoidsTable} WHERE id=?`).get(id) : undefined;
    if (voided) {
      const row = invoiceVoid.parse(JSON.parse(String(voided.body)));
      if (!row.number || !row.amountMinor) throw new SettlementError("invalid", "Аннулирование без номера серии не печатается.");
      const target = invoiceOf(`manual:${row.invoiceId}`);
      const reference = formatInvoiceNumber({ ...row.number, rectification: true });
      return { lines: rectificationForm(target, { reference, on: row.on, reason: row.reason, amountMinor: row.amountMinor, lines: null }, parties(target)),
        name: file(reference) };
    }
    const document = tableExists(db, invoiceDocumentsTable) ? db.prepare(`SELECT body FROM ${invoiceDocumentsTable} WHERE id=?`).get(id) : undefined;
    if (document) {
      const row = invoiceDocument.parse(JSON.parse(String(document.body)));
      const target = invoiceOf(row.invoiceId);
      const base = target.reference ? parseInvoiceNumber(target.reference) : null;
      if (!base) throw new SettlementError("invalid", "У счёта нет номера серии.");
      const number = formatInvoiceNumber({ ...base, document: row.k });
      return { lines: documentForm(target, { number, kind: row.kind, on: row.on, content: row.content }, parties(target)), name: file(number) };
    }
    return null;
  }

  function stored(id: string) {
    if (!tableExists(db, invoicePrintsTable)) return null;
    const row = db.prepare(`SELECT body, pdf FROM ${invoicePrintsTable} WHERE id=?`).get(id);
    if (!row) return null;
    const body = JSON.parse(String(row.body)) as { name: string; sha256: string };
    const bytes = Buffer.from(row.pdf as Uint8Array);
    if (sha256(bytes) !== body.sha256) throw new Error("Печатная форма не прошла проверку целостности.");
    return { name: body.name, sha256: body.sha256, bytes };
  }

  /** Makes and keeps the record's PDF unless it is kept already; the same file every time after. */
  function ensure(id: string) {
    const kept = stored(id);
    if (kept) return kept;
    const made = form(id);
    if (!made) throw new SettlementError("not_found", "Документ для печати не найден.");
    let bytes: Buffer;
    try {
      bytes = documentPdf(made.lines);
    } catch (error) {
      if (error instanceof UnprintableError) throw new SettlementError("invalid", error.message);
      throw error;
    }
    const body = { id, name: made.name, sha256: sha256(bytes), bytes: bytes.length, printedAt: now() };
    db.prepare(`INSERT INTO ${invoicePrintsTable} (id, body, pdf) VALUES (?, ?, ?)`).run(id, JSON.stringify(body), bytes);
    return { name: made.name, sha256: body.sha256, bytes };
  }

  return {
    ensure,
    /** Keeps the PDF when the record is printable (a series number); otherwise writes nothing. */
    keep(id: string) {
      try {
        ensure(id);
      } catch (error) {
        if (!(error instanceof SettlementError)) throw error;
      }
    },
    print(id: string) {
      const file = ensure(id);
      return { name: file.name, sha256: file.sha256, contentBase64: file.bytes.toString("base64") };
    },
  };
}
