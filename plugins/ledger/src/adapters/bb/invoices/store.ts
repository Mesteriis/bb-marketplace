// Manual invoices: a draft the owner edits, issued once with a preview token, voided only by a separate voiding
// document. Issuing and voiding post the settlements register in the same transaction.
import { isDeepStrictEqual } from "node:util";
import {
  invoiceVoid, lineVatOf, manualInvoice, manualInvoiceFields, manualView, type InvoiceView, type ManualInvoice, type ManualInvoiceFields,
} from "../../../core/invoices/model.ts";
import { reconciliationInvoiceNumber } from "../../../core/reconciliation/invoice.ts";
import { SettlementError } from "../../../core/settlements/payment.ts";
import { annualInvoiceNumberTaken } from "../billing/number-series.ts";
import { calculationClaim } from "../billing/compensations.ts";
import type { ImportDatabase } from "../import.ts";
import { sha256 } from "../mactower-snapshot.ts";
import { registryTransaction } from "../registry/migration.ts";
import { postSettlements, openSettlementTables, storedMoves } from "../settlements/register.ts";
import { manualInvoiceClaim } from "./claims.ts";
import { domesticClients, manualInvoiceId } from "./catalog.ts";
import { invoiceFilesTable, invoicesTable, invoiceVoidsTable } from "./schema.ts";
import { archiveDeclarations } from "../cashflow/source.ts";

const dayText = (day: string) => day.split("-").reverse().join(".");
/** The last day of a quarter. */
const quarterEnd = (year: number, quarter: number) => new Date(Date.UTC(year, quarter * 3, 0)).toISOString().slice(0, 10);
const nextDay = (day: string) => new Date(Date.parse(`${day}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);

type Actor = { id: string };
const maxFileBytes = 10 * 1024 * 1024;

export function openInvoiceStore(db: ImportDatabase, now: () => string) {
  openSettlementTables(db);
  const read = db.prepare(`SELECT body FROM ${invoicesTable} WHERE id=?`);
  const insert = db.prepare(`INSERT INTO ${invoicesTable} (id, state, body) VALUES (?, ?, ?)`);
  // Only drafts are rewritten: the WHERE keeps an issued invoice out of reach.
  const rewrite = db.prepare(`UPDATE ${invoicesTable} SET state=?, body=? WHERE id=? AND state='draft'`);
  const readVoid = db.prepare(`SELECT body FROM ${invoiceVoidsTable} WHERE invoice_id=?`);
  const readVoidById = db.prepare(`SELECT body FROM ${invoiceVoidsTable} WHERE id=?`);
  const insertVoid = db.prepare(`INSERT INTO ${invoiceVoidsTable} (id, invoice_id, body) VALUES (?, ?, ?)`);
  const files = db.prepare(`SELECT revision, body FROM ${invoiceFilesTable} WHERE invoice_id=? ORDER BY revision`);
  const readFileRow = db.prepare(`SELECT body, pdf FROM ${invoiceFilesTable} WHERE invoice_id=? AND revision=?`);
  const insertFile = db.prepare(`INSERT INTO ${invoiceFilesTable} (invoice_id, revision, body, pdf) VALUES (?, ?, ?, ?)`);

  function find(id: string): ManualInvoice | null {
    const row = read.get(id);
    return row ? manualInvoice.parse(JSON.parse(String(row.body))) : null;
  }
  function voidOf(id: string) {
    const row = readVoid.get(id);
    return row ? invoiceVoid.parse(JSON.parse(String(row.body))) : null;
  }
  function view(invoice: ManualInvoice): InvoiceView {
    return manualView(invoice, voidOf(invoice.id), files.all(invoice.id).length, domesticClients(db)(invoice.fields.clientId));
  }
  function required(id: string) {
    const invoice = find(id);
    if (!invoice) throw new SettlementError("not_found", "Счёт не найден.");
    return invoice;
  }

  /** The registry's word on the client and contract, the year's number series and the billed expenses. */
  function validate(fields: ManualInvoiceFields, self: string) {
    const contract = db.prepare(`SELECT json_extract(body, '$.clientId') AS client FROM ledger_registry_records WHERE kind='contract' AND id=?`)
      .get(fields.contractId);
    if (!contract) throw new SettlementError("not_found", "Договор не найден.");
    if (contract.client !== fields.clientId) throw new SettlementError("invalid", "Договор не относится к выбранному клиенту.");
    const settlement = db.prepare(`SELECT json_extract(body, '$.currency') AS currency FROM ledger_registry_records
      WHERE kind='settlement' AND json_extract(body, '$.contractId')=? AND json_extract(body, '$.clientId')=?`).get(fields.contractId, fields.clientId);
    if (settlement && settlement.currency !== fields.currency) throw new SettlementError("invalid", "Валюта счёта отличается от валюты расчётов договора.");
    const key = { year: Number(fields.issuedOn.slice(0, 4)), number: reconciliationInvoiceNumber(fields.number) };
    if (annualInvoiceNumberTaken(db, key, { manual: self })) {
      throw new SettlementError("conflict", "Счёт с таким номером за этот год уже зарегистрирован.");
    }
    for (const line of fields.lines) {
      if (!line.compensation) continue;
      if (!db.prepare("SELECT 1 FROM ledger_expenses WHERE project_id=? AND id=?").get(line.compensation.projectId, line.compensation.expenseId)) {
        throw new SettlementError("not_found", "Расход к компенсации не найден.");
      }
      const billed = manualInvoiceClaim(db, line.compensation, self)
        || (db.prepare("SELECT 1 FROM main.sqlite_schema WHERE type='table' AND name='ledger_billing_versions'").get()
          && calculationClaim(db, { contractId: "\u0000manual", month: "0000-00" }, line.compensation) !== "free");
      if (billed) throw new SettlementError("conflict", "Расход уже включён в другой расчёт или счёт.");
    }
  }

  // The token covers what the preview showed, including the IVA the client's type gives.
  const issueToken = (invoice: ManualInvoice) => sha256(JSON.stringify(["invoice-issue-v2", invoice.id, invoice.revision, invoice.fields,
    lineVatOf(invoice, domesticClients(db)(invoice.fields.clientId))]));
  const voidToken = (invoice: ManualInvoice, on: string, reason: string) =>
    sha256(JSON.stringify(["invoice-void-v1", invoice.id, invoice.revision, on, reason.trim()]));

  /** Payments, fees and offsets still standing on the invoice: a voided invoice must have none. */
  function standingPayments(id: string) {
    return storedMoves(db, { invoiceId: manualInvoiceId(id) }).filter(move => move.kind === "payment" || move.kind === "fee" || move.kind === "offset")
      .reduce((sum, move) => sum + BigInt(move.minor), 0n);
  }

  /**
   * A void never changes a period behind it: it is dated today or later, and after the last filed quarter (303 or 349
   * in the AEAT archive) that holds the invoice's date or comes after it — the filed one is corrected in the void's.
   */
  function requireVoidDay(issuedOn: string, on: string) {
    const today = now().slice(0, 10);
    if (on < today) throw new SettlementError("invalid", `Дата аннулирования раньше сегодняшнего дня (${dayText(today)}): прошедший период задним числом не меняется.`);
    const filed = archiveDeclarations(db).filter(row => (row.model === "303" || row.model === "349") && row.quarter !== null)
      .map(row => ({ ...row, end: quarterEnd(row.year, row.quarter!) })).filter(row => row.end >= issuedOn)
      .sort((a, b) => a.end.localeCompare(b.end) || a.model.localeCompare(b.model));
    const last = filed.at(-1);
    if (!last || on > last.end) return;
    const models = [...new Set(filed.filter(row => row.end === last.end).map(row => row.model))].join(" и ");
    throw new SettlementError("invalid", `${["I", "II", "III", "IV"][last.quarter! - 1]} квартал ${last.year} подан (${models}): аннулирование — `
      + `датой не раньше ${dayText(nextDay(last.end))}, правкой в квартале аннулирования.`);
  }

  function planVoid(invoice: ManualInvoice, on: string) {
    if (invoice.state !== "issued") throw new SettlementError("conflict", "Аннулировать можно только выпущенный счёт.");
    if (voidOf(invoice.id)) throw new SettlementError("conflict", "Счёт уже аннулирован.");
    if (on < invoice.fields.issuedOn) throw new SettlementError("invalid", "Дата аннулирования раньше даты счёта.");
    requireVoidDay(invoice.fields.issuedOn, on);
    if (standingPayments(invoice.id) !== 0n) throw new SettlementError("conflict", "Счёт оплачен: сначала отвяжите оплату.");
  }

  return {
    find, view, voidOf,
    get(id: string) {
      const invoice = find(id);
      return invoice && view(invoice);
    },
    createDraft(actor: Actor, requestId: string, input: ManualInvoiceFields) {
      const fields = manualInvoiceFields.parse(input);
      return registryTransaction(db, () => {
        const existing = find(requestId);
        if (existing) {
          if (existing.revision === 1 && isDeepStrictEqual(existing.fields, fields)) return view(existing);
          throw new SettlementError("conflict", "Этот запрос уже создал другой счёт.");
        }
        validate(fields, requestId);
        const invoice = manualInvoice.parse({ id: requestId, state: "draft", revision: 1, fields, createdAt: now(), createdBy: actor.id,
          issuedAt: null, issuedBy: null });
        insert.run(invoice.id, invoice.state, JSON.stringify(invoice));
        return view(invoice);
      });
    },
    updateDraft(id: string, expectedRevision: number, input: ManualInvoiceFields) {
      const fields = manualInvoiceFields.parse(input);
      return registryTransaction(db, () => {
        const invoice = required(id);
        if (invoice.state !== "draft") throw new SettlementError("conflict", "Выпущенный счёт не меняется.");
        if (invoice.revision === expectedRevision + 1 && isDeepStrictEqual(invoice.fields, fields)) return view(invoice);
        if (invoice.revision !== expectedRevision) throw new SettlementError("conflict", "Черновик изменился: откройте его снова.");
        validate(fields, id);
        const next = manualInvoice.parse({ ...invoice, revision: invoice.revision + 1, fields });
        rewrite.run(next.state, JSON.stringify(next), id);
        return view(next);
      });
    },
    previewIssue(id: string) {
      const invoice = required(id);
      if (invoice.state !== "draft") throw new SettlementError("conflict", "Счёт уже выпущен.");
      validate(invoice.fields, id);
      return { invoice: view(invoice), token: issueToken(invoice) };
    },
    issue(actor: Actor, id: string, token: string) {
      return registryTransaction(db, () => {
        const invoice = required(id);
        if (issueToken(invoice) !== token) throw new SettlementError("conflict", "Предпросмотр выпуска устарел: посмотрите его снова.");
        if (invoice.state === "issued") return view(invoice);
        validate(invoice.fields, id);
        // The IVA of each line is fixed now: a later change of the client's type does not touch an issued invoice.
        const issued = manualInvoice.parse({ ...invoice, state: "issued", issuedAt: now(), issuedBy: actor.id,
          vat: lineVatOf(invoice, domesticClients(db)(invoice.fields.clientId)) });
        rewrite.run(issued.state, JSON.stringify(issued), id);
        postSettlements(db, now());
        return view(issued);
      });
    },
    previewVoid(id: string, on: string, reason: string) {
      const invoice = required(id);
      planVoid(invoice, on);
      return { invoice: view(invoice), token: voidToken(invoice, on, reason) };
    },
    void(actor: Actor, requestId: string, id: string, on: string, reason: string, token: string) {
      return registryTransaction(db, () => {
        const invoice = required(id);
        const done = readVoidById.get(requestId);
        if (done) {
          const saved = invoiceVoid.parse(JSON.parse(String(done.body)));
          if (saved.invoiceId === id && saved.on === on && saved.reason === reason.trim()) return view(invoice);
          throw new SettlementError("conflict", "Этот запрос уже аннулировал другой счёт.");
        }
        if (voidToken(invoice, on, reason) !== token) throw new SettlementError("conflict", "Предпросмотр аннулирования устарел.");
        planVoid(invoice, on);
        const record = invoiceVoid.parse({ id: requestId, invoiceId: id, on, reason: reason.trim(), recordedAt: now(), recordedBy: actor.id });
        insertVoid.run(record.id, record.invoiceId, JSON.stringify(record));
        postSettlements(db, now());
        return view(invoice);
      });
    },
    /** An original PDF: a new revision; the same file again is the same revision. It never changes the invoice. */
    attachFile(actor: Actor, id: string, name: string, bytes: Uint8Array) {
      if (!bytes.length || bytes.length > maxFileBytes) throw new SettlementError("invalid", "Файл пустой или больше 10 МБ.");
      if (!Buffer.from(bytes.subarray(0, 5)).equals(Buffer.from("%PDF-"))) throw new SettlementError("invalid", "Нужен PDF.");
      return registryTransaction(db, () => {
        const invoice = required(id);
        const sha = sha256(bytes);
        const history = files.all(id).map(row => JSON.parse(String(row.body)) as { revision: number; sha256: string; name: string });
        if (!history.some(row => row.sha256 === sha && row.name === name.trim())) {
          const revision = (history.at(-1)?.revision ?? 0) + 1;
          insertFile.run(id, revision, JSON.stringify({ revision, name: name.trim(), sha256: sha, bytes: bytes.length,
            recordedAt: now(), recordedBy: actor.id }), bytes);
        }
        return view(invoice);
      });
    },
    readFile(id: string, revision: number) {
      const row = readFileRow.get(id, revision);
      if (!row) throw new SettlementError("not_found", "Файл счёта не найден.");
      const body = JSON.parse(String(row.body)) as { name: string; sha256: string };
      if (!(row.pdf instanceof Uint8Array) || sha256(row.pdf) !== body.sha256) throw new SettlementError("conflict", "Файл счёта не прошёл проверку целостности.");
      return { name: body.name, contentBase64: Buffer.from(row.pdf).toString("base64"), sha256: body.sha256 };
    },
  };
}
