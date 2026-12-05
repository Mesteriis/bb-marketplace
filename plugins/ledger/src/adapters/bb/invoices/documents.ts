// Documents at an invoice (K1b), numbered `<invoice>/<k>`: a time report (the month's calculation of the invoice's
// calculation line), an act of work done, a compensation annex (the expenses billed), a payment receipt (one per
// payment linked, written by itself). Each is a record written once with what its print shows; `k` runs without gaps
// within the invoice and is given when the document is written. An unlinked payment keeps its receipt, read as unlinked.
import { invoiceDocument, type InvoiceDocument, type InvoiceView } from "../../../core/invoices/model.ts";
import { formatInvoiceNumber, parseInvoiceNumber } from "../../../core/invoices/numbering.ts";
import { SettlementError } from "../../../core/settlements/payment.ts";
import { openBillingStore } from "../billing/store.ts";
import type { ImportDatabase } from "../import.ts";
import { sha256 } from "../mactower-snapshot.ts";
import { legacyUnlinksTable, paymentUnlinksTable, settlementPaymentsTable } from "../settlements/schema.ts";
import { readInvoiceCatalog } from "./catalog.ts";
import { storedMoves } from "../settlements/register.ts";
import { invoiceDocumentsTable, invoiceSeriesTable } from "./schema.ts";
import { openInvoicePrints } from "./prints.ts";

type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };
export type ManualDocumentKind = "time_report" | "act" | "compensations";

const tableExists = (db: ImportDatabase, name: string) =>
  Boolean(db.prepare("SELECT 1 FROM main.sqlite_schema WHERE type='table' AND name=?").get(name));

export function openInvoiceDocuments(db: ImportDatabase, now: () => string) {
  const prints = openInvoicePrints(db, now);
  function invoiceOf(invoiceId: string) {
    const invoice = readInvoiceCatalog(db).invoices.find(row => row.id === invoiceId);
    if (!invoice) throw new SettlementError("not_found", "Счёт не найден.");
    const number = invoice.reference ? parseInvoiceNumber(invoice.reference) : null;
    if (!number || invoice.state === "draft") throw new SettlementError("invalid", "Документы при счёте — только у выпущенного счёта с номером серии договора.");
    return { invoice, number };
  }
  function stored(invoiceId: string): InvoiceDocument[] {
    if (!tableExists(db, invoiceDocumentsTable)) return [];
    return db.prepare(`SELECT body FROM ${invoiceDocumentsTable} WHERE invoice_id=? ORDER BY k`).all(invoiceId)
      .map(row => invoiceDocument.parse(JSON.parse(String(row.body))));
  }
  /** The invoice's rest in the register on a day: every move dated that day or before. */
  const restAt = (invoiceId: string, day: string) =>
    storedMoves(db, { invoiceId }).filter(move => move.date <= day).reduce((sum, move) => sum + BigInt(move.minor), 0n).toString();
  const nextK = (invoiceId: string) => Math.max(0, ...stored(invoiceId).map(row => row.k)) + 1;

  /** What a document of a kind shows, from the invoice as it is now: each line's rest after the rectifying invoices. */
  function contentOf(invoice: InvoiceView, kind: ManualDocumentKind) {
    const left = (index: number, minor: string) => (BigInt(minor) + (invoice.rectifications ?? []).flatMap(row => row.lines ?? [])
      .filter(row => row.index === index).reduce((sum, row) => sum + BigInt(row.minor), 0n)).toString();
    const lines = invoice.lines.map((line, index) => ({ ...line, minor: left(index, line.minor) })).filter(line => line.minor !== "0");
    const total = (BigInt(invoice.totalMinor) + (invoice.rectifications ?? []).reduce((sum, row) => sum + BigInt(row.amountMinor), 0n)).toString();
    if (kind === "act") {
      return { invoice: invoice.reference, period: invoice.period, currency: invoice.currency, totalMinor: total,
        lines: lines.map(line => ({ description: line.description, minor: line.minor })) };
    }
    if (kind === "compensations") {
      const rows = lines.filter(line => line.kind === "compensation").map(line => ({ description: line.description, minor: line.minor }));
      if (!rows.length) throw new SettlementError("invalid", "В счёте нет строк компенсации расходов.");
      return { invoice: invoice.reference, currency: invoice.currency, lines: rows,
        totalMinor: rows.reduce((sum, line) => sum + BigInt(line.minor), 0n).toString() };
    }
    const line = invoice.lines.find(row => row.kind === "calculation" && row.calculation);
    if (!line?.calculation || !invoice.contractId) throw new SettlementError("invalid", "В счёте нет строки расчёта месяца: отчёта о времени нет.");
    const saved = openBillingStore(db).version({ contractId: invoice.contractId, month: line.calculation.month, version: line.calculation.version });
    if (!saved) throw new SettlementError("not_found", "Расчёт месяца не найден.");
    // The confirmed time of the month as the calculation took it, line by line.
    return { invoice: invoice.reference, month: saved.month, version: saved.version, calculation: JSON.parse(JSON.stringify(saved.calculation)) };
  }

  function write(invoiceId: string, kind: InvoiceDocument["kind"], on: string, content: unknown, actor: { id: string }, id: string) {
    const k = nextK(invoiceId);
    const record = invoiceDocument.parse({ id, invoiceId, k, kind, on, content, recordedAt: now(), recordedBy: actor.id });
    db.prepare(`INSERT INTO ${invoiceDocumentsTable} (id, invoice_id, k, body) VALUES (?, ?, ?, ?)`).run(record.id, invoiceId, k, JSON.stringify(record));
    // K1c: its print is made now and kept with its checksum.
    prints.keep(record.id);
    return record;
  }

  /** Unlinked payments: a receipt of one reads as «оплата отвязана» with the unlink (the reversal's document). */
  function legacyUnlinkOf(account: string, id: string) {
    if (!tableExists(db, legacyUnlinksTable)) return undefined;
    const row = db.prepare(`SELECT json_extract(body, '$.on') AS "on", json_extract(body, '$.id') AS id FROM ${legacyUnlinksTable} WHERE account=? AND id=?`)
      .get(account, id);
    return row ? { on: String(row.on), id: String(row.id) } : undefined;
  }
  function unlinks() {
    if (!tableExists(db, paymentUnlinksTable)) return new Map<string, { on: string; id: string }>();
    return new Map(db.prepare(`SELECT payment_id, json_extract(body, '$.on') AS "on", id FROM ${paymentUnlinksTable}`).all()
      .map(row => [String(row.payment_id), { on: String(row.on), id: String(row.id) }]));
  }

  return {
    /** The invoice's documents with their numbers; a receipt of an unlinked payment is marked. */
    list(invoiceId: string) {
      const { number } = invoiceOf(invoiceId);
      const unlinked = unlinks();
      const rows = stored(invoiceId);
      const numberOf = (k: number) => formatInvoiceNumber({ ...number, document: k });
      return rows.map(row => {
        const content = row.content as { paymentId?: string; date?: string; restAfterMinor?: string; legacy?: boolean;
          operation?: { account: string; id: string } };
        const paymentId = row.kind === "receipt" ? content.paymentId : undefined;
        // A link of the earlier reconciliation unlinked: its receipt is marked as well (K1 audit).
        const legacyMark = row.kind === "receipt" && content.legacy && content.operation ? legacyUnlinkOf(content.operation.account, content.operation.id) : undefined;
        const mark = paymentId ? unlinked.get(paymentId) : legacyMark;
        // A receipt never changes; when a payment of an earlier date was entered after it, its rest on its date is no
        // longer what it says: marked, with the receipt that changed it (K1 audit).
        const now = row.kind === "receipt" && content.date && content.restAfterMinor !== undefined ? restAt(invoiceId, content.date) : null;
        const by = now !== null && now !== content.restAfterMinor ? rows.filter(other => other.kind === "receipt" && other.k > row.k
          && String((other.content as { date?: string }).date ?? "") <= String(content.date)).at(-1) : undefined;
        return { ...row, number: numberOf(row.k), ...mark ? { unlinked: mark } : {},
          ...now !== null && now !== content.restAfterMinor ? { restChanged: { nowMinor: now, ...by ? { by: numberOf(by.k) } : {} } } : {} };
      });
    },
    preview(invoiceId: string, kind: ManualDocumentKind, on: string) {
      const { invoice, number } = invoiceOf(invoiceId);
      // A voided (wholly rectified) invoice gets no new act, time report or annex; its receipts stay.
      if (invoice.state === "void") throw new SettlementError("conflict", "Счёт аннулирован: новых документов при нём нет, квитанции остаются.");
      // As JSON: what the record stores is exactly what the preview showed.
      const content = JSON.parse(JSON.stringify(contentOf(invoice, kind))) as JsonValue;
      const k = nextK(invoiceId);
      return { number: formatInvoiceNumber({ ...number, document: k }), content,
        token: sha256(JSON.stringify(["invoice-document-v1", invoiceId, kind, on, k, content])) };
    },
    create(actor: { id: string }, requestId: string, invoiceId: string, kind: ManualDocumentKind, on: string, token: string) {
      const done = tableExists(db, invoiceDocumentsTable) ? db.prepare(`SELECT body FROM ${invoiceDocumentsTable} WHERE id=?`).get(requestId) : undefined;
      if (done) {
        const saved = invoiceDocument.parse(JSON.parse(String(done.body)));
        if (saved.invoiceId === invoiceId && saved.kind === kind && saved.on === on) return saved;
        throw new SettlementError("conflict", "Этот запрос уже создал другой документ.");
      }
      const planned = this.preview(invoiceId, kind, on);
      if (planned.token !== token) throw new SettlementError("conflict", "Предпросмотр документа устарел: посмотрите его снова.");
      return write(invoiceId, kind, on, planned.content, actor, requestId);
    },
    /**
     * Receipts of the earlier bank reconciliation's links (K1c): each link standing on an invoice with a series number
     * gets one, in the order of the payments' dates, once — a document already written keeps its number. The rest
     * after it is the invoice's rest in the register by that date.
     */
    legacyReceipts(actor: { id: string }, moves: () => readonly { invoiceId: string | null; date: string; minor: string; document?: string; kind?: string }[],
      newId: () => string) {
      if (!tableExists(db, "ledger_bank_payments") || !tableExists(db, "ledger_bank_operations")) return [];
      // No contract has a series: no invoice carries a series number, so no receipt is due and the catalog is not read.
      if (!tableExists(db, invoiceSeriesTable) || !db.prepare(`SELECT 1 FROM ${invoiceSeriesTable} LIMIT 1`).get()) return [];
      const written = new Set(tableExists(db, invoiceDocumentsTable) ? db.prepare(`SELECT json_extract(body, '$.content.operation.account') AS account,
          json_extract(body, '$.content.operation.id') AS id FROM ${invoiceDocumentsTable} WHERE json_extract(body, '$.kind')='receipt'
          AND json_extract(body, '$.content.legacy')=1`).all().map(row => `${String(row.account)}\u0000${String(row.id)}`) : []);
      const catalog = readInvoiceCatalog(db);
      const byKey = new Map(catalog.invoices.map(row => [row.id, row]));
      const created: InvoiceDocument[] = [];
      let all: readonly { invoiceId: string | null; date: string; minor: string; document?: string; kind?: string }[] | null = null;
      for (const row of db.prepare(`SELECT p.account, p.id, p.archive, p.year, p.number, p.net_minor, p.fee_minor, p.receipt, b.date, b.currency
        FROM ledger_bank_payments p JOIN ledger_bank_operations b USING (account, id) ORDER BY b.date, p.account, p.id`).all()) {
        const key = `${String(row.account)}\u0000${String(row.id)}`;
        if (written.has(key)) continue;
        let issued: { contractId: string; month: string; version: number } | undefined;
        try {
          issued = (JSON.parse(String(row.receipt)) as { issued?: typeof issued }).issued;
        } catch {
          issued = undefined;
        }
        const invoiceId = issued ? `ledger:${issued.contractId}:${issued.month}:${issued.version}` : `imported:${String(row.archive)}:${Number(row.year)}:${String(row.number)}`;
        const invoice = byKey.get(invoiceId);
        if (!invoice?.reference || !parseInvoiceNumber(invoice.reference)) continue;
        all ??= moves();
        const date = String(row.date);
        const rest = all.filter(move => move.invoiceId === invoiceId && move.date <= date).reduce((sum, move) => sum + BigInt(move.minor), 0n);
        // What the link put on this invoice (its payment and fee moves), not the whole receipt (K1 audit).
        const document = JSON.stringify(["bank", String(row.account), String(row.id)]);
        const minor = (-all.filter(move => move.invoiceId === invoiceId && move.document === document && (move.kind === "payment" || move.kind === "fee")).reduce((sum, move) => sum + BigInt(move.minor), 0n)).toString();
        created.push(write(invoiceId, "receipt", date, { legacy: true, operation: { account: String(row.account), id: String(row.id) }, date,
          currency: String(row.currency), minor, restAfterMinor: rest.toString() }, actor, newId()));
      }
      return created;
    },
    /**
     * Receipts of a payment just linked: one per invoice it pays that has a series number — the date, the sum, the
     * invoice's rest after it. Invoices without a series number get none.
     */
    receipts(actor: { id: string }, paymentId: string, restOf: (invoiceId: string) => string, newId: () => string) {
      if (!tableExists(db, settlementPaymentsTable)) return [];
      const row = db.prepare(`SELECT body FROM ${settlementPaymentsTable} WHERE id=?`).get(paymentId);
      if (!row) return [];
      const payment = JSON.parse(String(row.body)) as { date: string; currency: string; account: string; operationId: string;
        allocations: { invoiceId: string; minor: string }[] };
      const catalog = readInvoiceCatalog(db);
      return payment.allocations.flatMap(allocation => {
        const invoice = catalog.invoices.find(item => item.id === allocation.invoiceId);
        if (!invoice?.reference || !parseInvoiceNumber(invoice.reference)) return [];
        // The rest after the payment on the payment's date (K1 audit), not after everything entered so far.
        void restOf;
        return [write(allocation.invoiceId, "receipt", payment.date, { paymentId, operation: { account: payment.account, id: payment.operationId },
          date: payment.date, currency: payment.currency, minor: allocation.minor, restAfterMinor: restAt(allocation.invoiceId, payment.date) }, actor, newId())];
      });
    },
  };
}
