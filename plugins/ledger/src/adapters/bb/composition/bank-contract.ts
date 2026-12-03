import { issuedInvoiceSource, reconciliationInvoiceKey } from "../../../core/reconciliation/invoice.ts";
import { z } from "zod";
import { reconciliationReasons } from "../../../core/reconciliation/payment.ts";
import { nonInvoiceReason, nonInvoiceReceipt } from "../../../core/reconciliation/non-invoice.ts";
import { settlementForContract } from "../../../core/registry/model.ts";
import { validateBankKey } from "../../../core/reconciliation/csv.ts";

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
  counts: z.strictObject({ insert: z.int().nonnegative(), same: z.int().nonnegative(), conflict: z.int().nonnegative(),
    /** Rows waiting for the owner's decision on a ZenMoney operation; present when there are any. */
    pending: z.int().nonnegative().optional() }),
  conflicts: z.array(key), token: confirmation,
});
const proposal = z.strictObject({
  operation, invoice, payment: z.strictObject({ netMinor: signedMinor, feeMinor: signedMinor }),
  balance, token: confirmation, selection: settlementForContract.optional(), issued: issuedInvoiceSource.optional(),
});
const reason = z.enum(reconciliationReasons).nullable();
export const bankRpcContract = {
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
};
