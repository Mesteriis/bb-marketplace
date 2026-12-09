// The owner's RPC of the invoice document and the settlements register (`invoices.*`, `settlements.*`). Reads never
// write; every write is idempotent by the request's id and takes its preview's token.
import { noteGate } from "../periods/dry.ts";
import { settlementRepairsTable } from "./schema.ts";
import { defineRpcContract, experimental_PluginRpcRefusal, type BbPluginApi } from "@get-bb/plugin-sdk";
import { advanceOf, balancesOf, invoiceRestOf, turnoverOf } from "../../../core/settlements/balance.ts";
import { settlementSchemas } from "../../../core/settlements/contract.ts";
import { SettlementError } from "../../../core/settlements/payment.ts";
import type { Move } from "../../../core/settlements/posting.ts";
import type { ImportDatabase } from "../import.ts";
import { readInvoiceCatalog } from "../invoices/catalog.ts";
import type { openInvoiceStore } from "../invoices/store.ts";
import type { openSettlementPayments } from "./payments.ts";
import { monthStates } from "../billing/month-state.ts";
import { openExpenseMarks } from "../expenses/marks.ts";
import { manualInvoiceClaim } from "../invoices/claims.ts";
import { ledgerDay } from "../../../core/settlements/ledger-day.ts";
import { registryTransaction } from "../registry/migration.ts";
import { pendingCount, warningText } from "./pending.ts";
import { openInvoiceDocuments } from "../invoices/documents.ts";
import {
  applyNumberDecision, applyRepair, checkSettlements, previewNumberDecision, previewRepair, requireRepairDay, storedMoves,
} from "./register.ts";

/** Today's date of the posting clock (UTC, as every `postedAt`). */
// «Today» of K1 in Ledger's time zone (tech audit 13).
const today = () => ledgerDay();

type Actor = { id: string };
/** A move as the wire shows it: the base is the register's own bookkeeping. */
const plain = <T extends Move & { base?: string }>({ base: _base, ...move }: T): Move => move;

export function registerSettlementRpc(bb: BbPluginApi, deps: {
  db: ImportDatabase; invoices: ReturnType<typeof openInvoiceStore>; payments: ReturnType<typeof openSettlementPayments>;
  resolveActor(): Actor;
}) {
  const { db, invoices, payments, resolveActor } = deps;
  function run<T>(action: () => T): T {
    try {
      return action();
    } catch (error) {
      if (error instanceof SettlementError) throw new experimental_PluginRpcRefusal({ code: error.code, message: error.message });
      throw error;
    }
  }
  const documents = openInvoiceDocuments(db, () => new Date().toISOString());
  const manualId = (id: string) => id.startsWith("manual:") ? id.slice("manual:".length) : null;

  bb.rpc.register(defineRpcContract(settlementSchemas), {
    "invoices.list": ({ clientId, contractId }) => readInvoiceCatalog(db).invoices
      .filter(row => (clientId === undefined || row.clientId === clientId) && (contractId === undefined || row.contractId === contractId)),
    "invoices.get": ({ id }) => run(() => {
      const invoice = readInvoiceCatalog(db).invoices.find(row => row.id === id);
      if (!invoice) throw new SettlementError("not_found", "Счёт не найден.");
      const moves = storedMoves(db, { invoiceId: id }).map(plain);
      return { invoice, restMinor: invoice.state === "draft" ? null : invoiceRestOf(moves, id).toString(), moves };
    }),
    "invoices.createDraft": ({ requestId, fields }) => run(() => invoices.createDraft(resolveActor(), requestId, fields)),
    "invoices.updateDraft": ({ id, expectedRevision, fields }) => run(() => invoices.updateDraft(id, expectedRevision, fields)),
    "invoices.previewIssue": ({ id }) => run(() => invoices.previewIssue(id)),
    "invoices.issue": ({ id, confirmation, acceptSpanishVat }) => run(() => invoices.issue(resolveActor(), id, confirmation, acceptSpanishVat === true)),
    "invoices.previewVoid": ({ id, on, reason }) => run(() => invoices.previewVoid(id, on, reason)),
    "invoices.void": ({ requestId, id, on, reason, confirmation }) => run(() => invoices.void(resolveActor(), requestId, id, on, reason, confirmation)),
    "invoices.attachFile": ({ id, name, contentBase64 }) => run(() => invoices.attachFile(resolveActor(), id, name, Buffer.from(contentBase64, "base64"))),
    "invoices.file": ({ id, revision }) => run(() => invoices.readFile(id, revision)),
    "invoices.previewRectify": ({ id, on, reason, lines, ground }) => run(() => invoices.previewRectify(id, on, reason, lines, ground)),
    "invoices.rectify": ({ requestId, id, on, reason, lines, confirmation, ground }) =>
      run(() => invoices.rectify(resolveActor(), requestId, id, on, reason, lines, confirmation, ground)),
    "invoices.series": ({ contractId }) => invoices.series.view(contractId, today()),
    "invoices.previewSeries": change => run(() => invoices.series.preview(change)),
    "invoices.setSeries": ({ confirmation, ...change }) => run(() => registryTransaction(db, () => invoices.series.apply(resolveActor(), change, confirmation))),
    "invoices.monthsToInvoice": ({ contractId }) => run(() => monthStates(db, contractId).filter(row => row.state === "closed")
      .map(row => ({ month: row.month, version: row.version }))),
    "invoices.dueExpenses": ({ clientId, currency }) => run(() => {
      const marks = openExpenseMarks(db).reader();
      return db.prepare("SELECT project_id, id, details FROM ledger_expenses ORDER BY id").all().flatMap(row => {
        const key = { projectId: String(row.project_id), expenseId: String(row.id) };
        const view = marks.view(key);
        const details = JSON.parse(String(row.details)) as { supplier: string; date: string; minor: string; currency: string };
        return view.compensation.state === "due" && view.compensation.clientId === clientId && details.currency === currency
          && !manualInvoiceClaim(db, key) ? [{ ...key, supplier: details.supplier, date: details.date, minor: details.minor }] : [];
      });
    }),
    "invoices.draftFromMonth": ({ requestId, contractId, month, version }) =>
      run(() => invoices.draftFromMonth(resolveActor(), requestId, contractId, month, version)),
    "invoices.print": ({ id }) => run(() => registryTransaction(db, () => invoices.prints.print(id))),
    "invoices.refreshCalculation": ({ id }) => run(() => invoices.refreshCalculation(id)),
    "invoices.documents": ({ invoiceId }) => run(() => documents.list(invoiceId)),
    "invoices.previewDocument": ({ invoiceId, kind, on }) => run(() => documents.preview(invoiceId, kind, on)),
    "invoices.createDocument": ({ requestId, invoiceId, kind, on, confirmation }) =>
      run(() => registryTransaction(db, () => documents.create(resolveActor(), requestId, invoiceId, kind, on, confirmation))),
    "settlements.balances": ({ clientId }) => {
      const moves = storedMoves(db, { clientId });
      return balancesOf(moves).map(row => ({ ...row, advanceMinor: (() => {
        const advance = advanceOf(moves, row);
        return (advance > 0n ? advance : 0n).toString();
      })() }));
    },
    "settlements.moves": ({ clientId, contractId, currency, from, through }) => {
      const all = storedMoves(db, { clientId, contractId, currency }).map(plain);
      const start = from ?? "0000-01-01";
      const end = through ?? "9999-12-31";
      return { moves: all.filter(move => move.date >= start && move.date <= end), turnover: turnoverOf(all, start, end) };
    },
    "settlements.openInvoices": scope => run(() => payments.openInvoices(scope)),
    "settlements.proposeAllocation": ({ operation, feeMinor, coveredMinor, ...scope }) => run(() => payments.proposeAllocation(operation, scope, feeMinor, coveredMinor)),
    "settlements.previewPayment": ({ operation, feeMinor, coveredMinor, allocations, ...scope }) =>
      run(() => payments.previewPayment(operation, scope, feeMinor, allocations, coveredMinor)),
    "settlements.applyPayment": ({ requestId, operation, feeMinor, coveredMinor, allocations, confirmation, ...scope }) =>
      run(() => payments.applyPayment(resolveActor(), requestId, operation, scope, feeMinor, allocations, confirmation, coveredMinor)),
    "settlements.previewUnlink": ({ paymentId, on, reason }) => run(() => payments.previewUnlink(paymentId, on, reason)),
    "settlements.unlink": ({ requestId, paymentId, on, reason, confirmation }) =>
      run(() => payments.unlink(resolveActor(), requestId, paymentId, on, reason, confirmation)),
    "settlements.previewOffset": ({ invoiceId, minor, on, ...scope }) => run(() => payments.previewOffset(scope, invoiceId, minor, on)),
    "settlements.offset": ({ requestId, invoiceId, minor, on, confirmation, ...scope }) =>
      run(() => payments.offset(resolveActor(), requestId, scope, invoiceId, minor, on, confirmation)),
    "settlements.check": () => checkSettlements(db),
    "settlements.status": () => {
      const pending = pendingCount(db);
      return { pending, warning: pending ? warningText(pending) : null };
    },
    "settlements.previewBankUnlink": ({ account, operationId, on, reason }) => run(() => payments.previewBankUnlink(account, operationId, on, reason)),
    "settlements.unlinkBank": ({ requestId, account, operationId, on, reason, confirmation }) =>
      run(() => payments.unlinkBank(resolveActor(), requestId, account, operationId, on, reason, confirmation)),
    "settlements.previewRepair": ({ on }) => run(() => {
      requireRepairDay(on, today());
      const preview = previewRepair(db, on);
      return { ...preview, steps: preview.steps.map(step => ({ ...step, before: step.before && plain(step.before), after: step.after && plain(step.after) })) };
    }),
    "settlements.repair": ({ requestId, on, confirmation }) => run(() => {
      requireRepairDay(on, today());
      return registryTransaction(db, () => {
        // K3c-1, dry mode: a correction dated in a closed period, in the correction's transaction — once: a repeat of the
        // request returns the correction already made and writes nothing.
        const repeat = Boolean(db.prepare(`SELECT 1 FROM ${settlementRepairsTable} WHERE id=?`).get(requestId));
        const result = applyRepair(db, { requestId, on, token: confirmation, actor: resolveActor().id, at: new Date().toISOString() });
        if (!repeat) noteGate(db, "payment.date", `repair:${requestId}`, [on]);
        return result;
      });
    }),
    "settlements.previewNumber": input => run(() => {
      const on = today();
      const preview = previewNumberDecision(db, input, on);
      return { conflict: preview.conflict, on, steps: preview.steps.map(step => ({ ...step, before: step.before && plain(step.before),
        after: step.after && plain(step.after) })), moves: preview.moves.length, token: preview.token };
    }),
    "settlements.decideNumber": ({ requestId, confirmation, ...input }) => run(() => registryTransaction(db, () =>
      applyNumberDecision(db, { requestId, ...input, on: today(), token: confirmation, actor: resolveActor().id, at: new Date().toISOString() }))),
  });
  return { manualId };
}
