import type { Actor } from "../../../core/registry/model.ts";
import { legacyStandingSql } from "../settlements/legacy.ts";
import { settlementPaymentRows } from "../settlements/export-rows.ts";
import { expectedInvoice, issuedInvoice, quarterReadiness, quarterWindow, type QuarterScope, type BillingExportPort, type ExportOriginal, type QuarterRequest } from "../../../core/export/model.ts";
import { nonInvoiceReceipt } from "../../../core/reconciliation/non-invoice.ts";
import type { ArchiveKind, ArchiveRecord } from "../../../core/tax-archive/model.ts";
import type { openExpenseStore } from "../expenses/store.ts";
import type { ImportDatabase } from "../import.ts";
import type { createReconciliation } from "../reconciliation/service.ts";
import type { createTaxArchiveStore } from "../tax-archive/store.ts";
import { receiptJson, warnMalformedReceipts } from "../reconciliation/receipt-json.ts";

export type QuarterSources = {
  expenses: Pick<ReturnType<typeof openExpenseStore>, "list" | "readOriginals">;
  taxArchive: Pick<ReturnType<typeof createTaxArchiveStore>, "list" | "get" | "file">;
  reconciliation: Pick<ReturnType<typeof createReconciliation>, "unmatched">;
  billing: BillingExportPort;
};

function dated(from: string, until: string) {
  return (value: string) => value >= from && value < until;
}

function taxPayments(archive: QuarterSources["taxArchive"], actor: Actor, taxpayerId: string, inWindow: (date: string) => boolean) {
  function requireRecord<K extends ArchiveKind>(id: string, kind: K): Extract<ArchiveRecord, { kind: K }> {
    const record = archive.get(actor, id);
    if (!record || record.kind !== kind) throw new Error("Связанная запись архива AEAT недоступна.");
    return record as Extract<ArchiveRecord, { kind: K }>;
  }

  const payments = [];
  let after = 0;
  for (;;) {
    const page = archive.list(actor, { kind: "payment", after, limit: 100 });
    for (const payment of page.items) {
      if (payment.kind !== "payment" || !inWindow(payment.paidOn)) continue;
      const period = requireRecord(payment.periodId, "period");
      if (period.taxpayerId !== taxpayerId) continue;
      const declaration = requireRecord(payment.declarationId, "declaration");
      const document = requireRecord(payment.documentId, "document");
      if (declaration.periodId !== period.id || document.periodId !== period.id) {
        throw new Error("Связанные записи платежа AEAT относятся к разным налоговым периодам.");
      }
      const original: ExportOriginal = { id: document.id, name: document.name, mediaType: document.contentType,
        sha256: document.sha256, bytes: Buffer.from(archive.file(actor, document.id).contentBase64, "base64") };
      payments.push({ payment, declaration, period, document, original });
    }
    if (page.next === null) break;
    after = page.next;
  }
  return payments;
}

export function quarterBilling(billing: BillingExportPort, scope: QuarterScope) {
  const { projectId } = scope;
  const { from, until } = quarterWindow(scope);
  const query = { projectId, from, until };
  const inWindow = dated(from, until);
  const issued = [...billing.readIssued(query)]
    .map(row => issuedInvoice.parse(row))
    .filter(row => row.projectId === projectId && inWindow(row.operationOn))
    .sort((a, b) => a.operationOn.localeCompare(b.operationOn) || a.id.localeCompare(b.id));
  const invoicesById = new Set(issued.map(row => row.id));
  if (invoicesById.size !== issued.length) throw new Error("Источник вернул повторяющиеся версии выставленного счёта.");
  const expected = [...billing.readExpected(query)].map(row => expectedInvoice.parse(row))
    .filter(row => inWindow(`${row.month}-01`) && !invoicesById.has(row.id));
  const difference = billing.check?.(query) ?? null;
  const readiness = quarterReadiness.parse({
    ready: issued.length > 0 && expected.length === 0 && difference === null,
    invoices: [
      ...issued.map(({ id, number, documentOn }) => ({ status: "issued", id, number, issuedOn: documentOn })),
      ...expected.map(row => ({ status: "expected", ...row })),
    ],
  });
  return { issued, readiness, difference };
}

export function quarterSnapshot(db: ImportDatabase, sources: QuarterSources, actor: Actor, request: QuarterRequest,
  invoices: ReturnType<typeof quarterBilling>["issued"]) {
  const { projectId, taxpayerId, accounts } = request;
  const { from, until } = quarterWindow(request);
  const inWindow = dated(from, until);

  const expenses = [];
  let cursor = "";
  for (;;) {
    const page = sources.expenses.list(projectId, cursor);
    if (!page.length) break;
    expenses.push(...page.filter(row => inWindow(row.date)));
    cursor = page[page.length - 1].id;
  }
  const expenseIds = new Set(expenses.map(expense => expense.id));
  const originals = new Map<string, ExportOriginal[]>();
  if (expenseIds.size) {
    for (const row of sources.expenses.readOriginals(projectId, [...expenseIds])) {
      if (row.projectId !== projectId || !expenseIds.has(row.expenseId)) {
        throw new Error("Нарушена целостность привязки оригинала расхода.");
      }
      const items = originals.get(row.expenseId) ?? [];
      items.push({ id: row.id, name: row.name, mediaType: row.format, sha256: row.sha256, bytes: row.bytes });
      originals.set(row.expenseId, items);
    }
  }

  // The accepted reconciliation service exposes unmatched operations. Read its committed links
  // in the same SQLite snapshot, with no second payment ledger or re-matching heuristics.
  const confirmedPayments = db.prepare(`
    SELECT b.account, b.id, b.date, b.currency, b.description, p.net_minor, p.fee_minor, p.archive, p.year, p.number
    FROM ledger_bank_payments p JOIN ledger_bank_operations b USING (account, id)
    WHERE b.account=? AND b.date>=? AND b.date<? AND ${legacyStandingSql(db, "p")} ORDER BY b.date, b.id
  `);
  // A client may pay a contract's invoice into an account the owner added (e.g. a personal one): its confirmed payment
  // counts for the package of the contract whose settlement account is in the request.
  const ownAccounts = db.prepare("SELECT 1 FROM main.sqlite_schema WHERE type='table' AND name='ledger_owner_accounts'").get()
    && db.prepare("SELECT 1 FROM main.sqlite_schema WHERE type='table' AND name='ledger_registry_records'").get();
  if (ownAccounts) warnMalformedReceipts(db, "ledger_bank_payments");
  const elsewhere = ownAccounts ? db.prepare(`
    SELECT b.account, b.id, b.date, b.currency, b.description, p.net_minor, p.fee_minor, p.archive, p.year, p.number
    FROM ledger_bank_payments p JOIN ledger_bank_operations b USING (account, id)
    JOIN ledger_owner_accounts a ON a.id=b.account AND a.origin='owner'
    WHERE b.date>=? AND b.date<? AND ${legacyStandingSql(db, "p")} AND EXISTS (SELECT 1 FROM ledger_registry_records s WHERE s.kind='settlement'
      AND json_extract(s.body, '$.clientId')=json_extract(${receiptJson("p")}, '$.selection.clientId')
      AND json_extract(s.body, '$.contractId')=json_extract(${receiptJson("p")}, '$.selection.contractId')
      AND json_extract(s.body, '$.accountId')=?)
    ORDER BY b.date, b.account, b.id
  `) : null;
  const confirmed = accounts.flatMap(account => [...confirmedPayments.all(account, from, until),
    ...(elsewhere?.all(from, until, account) ?? []), ...settlementPaymentRows(db, account, from, until)]);
  const unmatched = accounts.flatMap(account => sources.reconciliation.unmatched(account)
    .filter(row => inWindow(row.date)));
  const classifiedReceipts = db.prepare(`
    SELECT b.account, b.id, b.date, b.currency, b.minor, b.description, n.receipt
    FROM ledger_bank_non_invoice n JOIN ledger_bank_operations b USING (account, id)
    WHERE b.account=? AND b.date>=? AND b.date<? ORDER BY b.date, b.id
  `);
  const classified = accounts.flatMap(account => classifiedReceipts.all(account, from, until).map(row => {
    const { operation, reason } = nonInvoiceReceipt.parse(JSON.parse(String(row.receipt)));
    if (operation.account !== row.account || operation.id !== row.id) {
      throw new Error("Нарушена целостность привязки поступления без счёта.");
    }
    return { ...operation, date: String(row.date), currency: String(row.currency), minor: String(row.minor),
      description: String(row.description), reason };
  }));
  return { invoices, expenses, originals, tax: taxPayments(sources.taxArchive, actor, taxpayerId, inWindow), confirmed, unmatched, classified };
}
