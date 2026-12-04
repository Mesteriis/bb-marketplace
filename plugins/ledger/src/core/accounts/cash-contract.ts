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
  /** The wallet went below zero after its last count: cash came from a source the owner has not named yet. */
  shortMinor: unsignedMinor, shortSince: z.iso.date().nullable(),
  /** The last count's day when a late confirmation made it stale: «Пересчитать сверку». */
  staleOn: z.iso.date().nullable(),
});
export const cashSuggestionView = z.strictObject({
  operation: operationKey.extend({ date: z.iso.date(), minor: signedMinor, currency: z.string(), description: z.string(), accountTitle: z.string() }),
  /** `null` — no wallet of the region and currency yet: confirming opens one. */
  wallet: accountKey.nullable(), region: z.enum(["ES", "RU"]), currency: z.string(), kind: z.enum(["withdrawal", "deposit"]),
});
const period = { from: z.iso.date().optional(), through: z.iso.date().optional() };
const batchInput = z.strictObject({ region: z.enum(["ES", "RU"]), ...period });
const batchPreview = z.strictObject({
  region: z.enum(["ES", "RU"]), currency: z.string(), wallet: accountKey.nullable(),
  withdrawals: z.strictObject({ count: z.int().nonnegative(), minor: unsignedMinor }),
  deposits: z.strictObject({ count: z.int().nonnegative(), minor: unsignedMinor }),
  /** What the wallet lacks after the batch, from its last count: to be explained by a source of cash. */
  shortMinor: unsignedMinor, shortSince: z.iso.date().nullable(),
  /** Spending by month before and after the batch: a withdrawal stays spent in cash until a count. */
  months: z.strictObject({ month: z.string(), beforeMinor: signedMinor, afterMinor: signedMinor }).array(),
  /** The earliest operation of the batch: inside the last count's period the batch needs `recount`. */
  earliest: z.iso.date().nullable(), token: z.hash("sha256"),
});
const countPreview = z.strictObject({
  wallet: accountKey, on: z.iso.date(), minor: unsignedMinor, currency: z.string(),
  previous: z.strictObject({ on: z.iso.date(), minor: unsignedMinor }).nullable(),
  opening: z.boolean(), inMinor: unsignedMinor, outMinor: unsignedMinor,
  /** Spent in cash over the period; below zero — cash received, to be explained. */
  spentMinor: signedMinor,
  /** ATM operations of the period not confirmed yet: confirm them before the count. */
  pending: z.int().nonnegative(), token: z.hash("sha256"),
  /** The suggestions of the period still waiting: the count is refused until each is confirmed or dismissed. */
  pendingOperations: z.strictObject({ account: accountKey, id: z.string(), date: z.iso.date(), minor: signedMinor, description: z.string() }).array(),
  /** The stale last count counted again: a new version replaces its operations. */
  recount: z.boolean(),
});
const countLine = z.strictObject({ category: categoryId.nullable(), minor: z.string().regex(/^[1-9][0-9]{0,17}$/u) });
const countRecord = countPreview.omit({ pending: true, pendingOperations: true, recount: true }).extend({
  lines: countLine.array(), explanation: z.string().nullable(), operations: z.int().nonnegative(), at: z.iso.datetime(),
  version: z.int().min(1), stale: z.boolean(),
});
export type CashCountRecord = z.output<typeof countRecord>;
const countInput = z.strictObject({ wallet: accountKey, on: z.iso.date(), minor: z.string().regex(/^(0|[1-9][0-9]{0,17})$/u) });

export const cashRpcSchemas = {
  /** Over all the owner's accounts and the whole history, or the period. */
  "accounts.cashSuggestions": { input: z.strictObject(period), output: z.strictObject({ suggestions: cashSuggestionView.array() }) },
  /** The ATM operation becomes a transfer with the wallet (a mirrored operation of the wallet and a confirmed pair); without
   * `wallet` — the region's wallet of the operation's currency, opened if there is none. */
  "accounts.confirmCash": {
    input: z.strictObject({ operation: operationKey, wallet: accountKey.optional(),
      /** The operation is inside the last count's period: confirm it and leave that count to be counted again. */
      recount: z.boolean().optional() }),
    output: z.strictObject({ from: operationKey, to: operationKey, created: z.boolean() }),
  },
  /** «Не наличные»: the operation is no longer suggested. */
  "accounts.dismissCash": { input: z.strictObject({ operation: operationKey }), output: z.strictObject({ changed: z.boolean() }) },
  /** «Все снятия и внесения за период» of a region's main currency: counts, sums and what the wallet would lack. */
  "accounts.previewCashBatch": { input: batchInput, output: batchPreview },
  /** Confirms the previewed batch at once, opening the wallet if needed; a repeat finds nothing left and confirms 0. */
  "accounts.confirmCashBatch": {
    input: batchInput.extend({ confirmation: z.hash("sha256"), recount: z.boolean().optional() }),
    output: z.strictObject({ confirmed: z.int().nonnegative(), wallet: accountKey }),
  },
  /** Cash that came from outside the bank: income by the owner's word, or not income (a debt returned, a gift, his own
   * money from Russia) with a reason. `id` comes with the request: a repeat returns the first. */
  "accounts.addCashSource": {
    input: z.strictObject({ id: z.uuid(), wallet: accountKey, on: z.iso.date(), minor: z.string().regex(/^[1-9][0-9]{0,17}$/u),
      /** `savings` — the owner's own cash savings; `exchange` — euros for his roubles; `income` — with an income category;
       * `not_income` — another reason. «Не знаю» is no source at all: the shortage stays and nothing becomes income. */
      kind: z.enum(["savings", "exchange", "income", "not_income"]), category: categoryId.optional(), reason: z.string().trim().max(200).optional(),
      recount: z.boolean().optional() }),
    output: z.strictObject({ id: z.string(), created: z.boolean() }),
  },
  "accounts.previewCashCount": { input: countInput, output: countPreview },
  "accounts.applyCashCount": {
    input: countInput.extend({ confirmation: z.hash("sha256"), lines: countLine.array().max(20), explanation: z.string().max(200).optional(),
      /** A balance above the expected one: not income by default; `income` — the owner's word. */
      receivedAs: z.enum(["income", "not_income"]).optional() }),
    output: countRecord,
  },
  "accounts.cashCounts": { input: z.strictObject({ wallet: accountKey }), output: z.strictObject({ counts: countRecord.array() }) },
  /** Earlier versions of counts counted again. */
  "accounts.cashCountHistory": { input: z.strictObject({ wallet: accountKey }), output: z.strictObject({ versions: countRecord.array() }) },
};
