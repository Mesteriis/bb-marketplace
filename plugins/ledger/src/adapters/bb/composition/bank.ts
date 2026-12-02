import { issuedInvoiceSource, reconciliationInvoiceKey } from "../../../core/reconciliation/invoice.ts";
import { defineRpcContract, experimental_PluginRpcRefusal, type BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { ReconciliationError, reconciliationReasons } from "../../../core/reconciliation/payment.ts";
import { nonInvoiceReason, nonInvoiceReceipt } from "../../../core/reconciliation/non-invoice.ts";
import { settlementForContract, type Actor } from "../../../core/registry/model.ts";
import { validateBankKey } from "../../../core/reconciliation/csv.ts";
import type { createReconciliation } from "../reconciliation/service.ts";

const key = z.string().refine(value => {
  try {
    validateBankKey(value);
    return true;
  } catch {
    return false;
  }
});
const invoice = reconciliationInvoiceKey;
const statement = z.strictObject({ account: key, csv: z.string().min(1).max(40_000_000) });
const confirmation = z.hash("sha256");
const payment = z.strictObject({
  invoice, operation: z.strictObject({ account: key, id: key }), feeMinor: z.string().regex(/^(0|[1-9][0-9]{0,19})$/),
});

const context = { clientId: settlementForContract.shape.clientId.optional(), contractId: settlementForContract.shape.contractId.optional() };
function selection({ clientId, contractId }: { clientId?: string; contractId?: string }) {
  if (clientId === undefined && contractId === undefined) return undefined;
  if (clientId === undefined || contractId === undefined) throw new ReconciliationError("Выберите клиента и договор.");
  return { clientId, contractId };
}

const signedMinor = z.string().regex(/^-?(0|[1-9][0-9]*)$/);
const bankCurrency = z.string().regex(/^(EUR|RUB|USD|GBP|CHF)$/);
const operation = payment.shape.operation.extend({
  date: z.iso.date(), minor: signedMinor, currency: bankCurrency, description: z.string().max(4096),
});
const balance = z.strictObject({
  currency: z.string().regex(/^[A-Z]{3}$/), totalMinor: signedMinor, paidMinor: signedMinor, netMinor: signedMinor,
  feeMinor: signedMinor, remainingMinor: signedMinor,
});
const importPreview = z.strictObject({
  counts: z.strictObject({ insert: z.int().nonnegative(), same: z.int().nonnegative(), conflict: z.int().nonnegative() }),
  conflicts: z.array(key), token: confirmation,
});
const proposal = z.strictObject({
  operation, invoice, payment: z.strictObject({ netMinor: signedMinor, feeMinor: signedMinor }),
  balance, token: confirmation, selection: settlementForContract.optional(), issued: issuedInvoiceSource.optional(),
});
const reason = z.enum(reconciliationReasons).nullable();
export const bankRpcContract = defineRpcContract({
  "bank.previewImport": { input: statement.extend(context), output: importPreview },
  "bank.applyImport": { input: statement.extend({ confirmation, ...context }), output: importPreview },
  "bank.unmatched": { input: statement.pick({ account: true }).extend(context), output: operation.array() },
  "bank.accountNonInvoice": {
    input: z.strictObject({ operation: payment.shape.operation, reason: nonInvoiceReason, ...context }),
    output: nonInvoiceReceipt,
  },
  "bank.balance": { input: invoice.extend(context), output: balance },
  "bank.propose": { input: payment.extend(context), output: proposal },
  "bank.confirm": { input: payment.extend({ ...context, confirmation, reason }), output: proposal.extend({ reason }) },
});

export function registerBank(bb: BbPluginApi, bank: ReturnType<typeof createReconciliation>, resolveActor: () => Actor) {
  function run<T>(action: () => T) {
    try {
      return action();
    } catch (error) {
      if (!(error instanceof ReconciliationError)) throw error;
      throw new experimental_PluginRpcRefusal({ code: "invalid", message: error.message });
    }
  }
  bb.rpc.register(bankRpcContract, {
    "bank.previewImport": ({ account, csv, ...scope }) => run(() => bank.previewImport(account, csv, selection(scope))),
    "bank.applyImport": ({ account, csv, confirmation, ...scope }) => run(() => bank.applyImport(account, csv, confirmation, selection(scope))),
    "bank.unmatched": ({ account, ...scope }) => run(() => bank.unmatched(account, selection(scope))),
    "bank.accountNonInvoice": ({ operation, reason, ...scope }) =>
      run(() => bank.accountNonInvoice(operation, reason, resolveActor().id, selection(scope))),
    "bank.balance": ({ archive, year, number, ...scope }) => run(() => bank.balance({ archive, year, number }, selection(scope))),
    "bank.propose": ({ operation, invoice, feeMinor, ...scope }) => run(() => bank.propose(operation, invoice, feeMinor, selection(scope))),
    "bank.confirm": ({ operation, invoice, feeMinor, confirmation, reason, ...scope }) =>
      run(() => bank.confirm(operation, invoice, feeMinor, confirmation, reason, selection(scope))),
  });
}
