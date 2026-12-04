// Wire contract of the cash wallets: ATM suggestions and the owner's counts of the balance.
import { z } from "zod";
import { categoryId } from "../personal/categories.ts";
import { accountKey } from "./model.ts";

const signedMinor = z.string().regex(/^(0|-?[1-9][0-9]{0,29})$/u);
const unsignedMinor = z.string().regex(/^(0|[1-9][0-9]{0,29})$/u);
const operationKey = z.strictObject({ account: accountKey, id: z.string().min(1).max(256) });

export const walletLine = z.strictObject({
  id: accountKey, title: z.string(), currency: z.string(),
  /** The last count; `null` — not counted yet. */
  minor: signedMinor.nullable(), on: z.iso.date().nullable(),
});
export const cashSuggestionView = z.strictObject({
  operation: operationKey.extend({ date: z.iso.date(), minor: signedMinor, currency: z.string(), description: z.string(), accountTitle: z.string() }),
  wallet: accountKey, kind: z.enum(["withdrawal", "deposit"]),
});
const countPreview = z.strictObject({
  wallet: accountKey, on: z.iso.date(), minor: unsignedMinor, currency: z.string(),
  previous: z.strictObject({ on: z.iso.date(), minor: unsignedMinor }).nullable(),
  opening: z.boolean(), inMinor: unsignedMinor, outMinor: unsignedMinor,
  /** Spent in cash over the period; below zero — cash received, to be explained. */
  spentMinor: signedMinor,
  /** ATM operations of the period not confirmed yet: confirm them before the count. */
  pending: z.int().nonnegative(), token: z.hash("sha256"),
});
const countLine = z.strictObject({ category: categoryId.nullable(), minor: z.string().regex(/^[1-9][0-9]{0,17}$/u) });
const countRecord = countPreview.omit({ pending: true }).extend({
  lines: countLine.array(), explanation: z.string().nullable(), operations: z.int().nonnegative(), at: z.iso.datetime(),
});
export type CashCountRecord = z.output<typeof countRecord>;
const countInput = z.strictObject({ wallet: accountKey, on: z.iso.date(), minor: z.string().regex(/^(0|[1-9][0-9]{0,17})$/u) });

export const cashRpcSchemas = {
  "accounts.cashSuggestions": { input: z.strictObject({}), output: z.strictObject({ suggestions: cashSuggestionView.array() }) },
  /** The ATM operation becomes a transfer with the wallet (a mirrored operation of the wallet and a confirmed pair). */
  "accounts.confirmCash": {
    input: z.strictObject({ operation: operationKey, wallet: accountKey }),
    output: z.strictObject({ from: operationKey, to: operationKey, created: z.boolean() }),
  },
  /** «Не наличные»: the operation is no longer suggested. */
  "accounts.dismissCash": { input: z.strictObject({ operation: operationKey }), output: z.strictObject({ changed: z.boolean() }) },
  "accounts.previewCashCount": { input: countInput, output: countPreview },
  "accounts.applyCashCount": {
    input: countInput.extend({ confirmation: z.hash("sha256"), lines: countLine.array().max(20), explanation: z.string().max(200).optional() }),
    output: countRecord,
  },
  "accounts.cashCounts": { input: z.strictObject({ wallet: accountKey }), output: z.strictObject({ counts: countRecord.array() }) },
};
