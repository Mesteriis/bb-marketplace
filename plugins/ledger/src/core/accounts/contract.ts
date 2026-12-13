// Wire contract of the owner's accounts.
import { z } from "zod";
import { maxDocumentBytes } from "../documents/model.ts";
import { accountCurrency, accountKey, accountView, requisites } from "./model.ts";

const operationKey = z.strictObject({ account: accountKey, id: z.string().min(1).max(256) });
const signedMinor = z.string().regex(/^-?(0|[1-9][0-9]*)$/);
const minor = z.string().regex(/^(0|[1-9][0-9]*)$/);
const balanceRow = z.strictObject({
  currency: accountCurrency, product: z.string(), on: z.iso.date(), minor: signedMinor, debtMinor: minor.nullable(),
});
/** The current balance of an account and currency (owner's decision of 11.12.2026): `core/accounts/current.ts`. */
const currentRow = z.strictObject({
  currency: accountCurrency, source: z.enum(["statement", "zenmoney"]), minor: signedMinor,
  statement: z.strictObject({ on: z.iso.date(), minor: signedMinor }).nullable(),
  after: z.strictObject({ count: z.int().nonnegative(), minor: signedMinor, lastOn: z.iso.date().nullable(), doubted: z.int().nonnegative() }),
  zenmoney: z.strictObject({ minor: signedMinor, diffMinor: signedMinor, syncedAt: z.iso.datetime().nullable(), hold: z.int().nonnegative(),
    lastOn: z.iso.date().nullable() }).nullable(),
  debtMinor: minor.nullable(),
});
export const countryBalances = z.strictObject({
  country: z.string(), accounts: z.array(z.strictObject({ id: accountKey, rows: balanceRow.array(), current: currentRow.array() })),
});
/** A ZenMoney account bound to no owner account: shown apart, never in Ledger's totals. */
const zenmoneyOnly = z.strictObject({ zmAccount: z.string(), title: z.string(), type: z.string(), currency: z.string().nullable(), minor: signedMinor.nullable() });
const operation = operationKey.extend({ date: z.iso.date(), minor: signedMinor, currency: accountCurrency, description: z.string() });
/** One side of a proposed transfer as «Разбор» shows it: where, when and the bank's own words. */
const queuedOperation = z.strictObject({ account: accountKey, id: z.string().min(1).max(256), date: z.iso.date(), description: z.string() });
export const queuedTransfer = z.strictObject({
  from: queuedOperation, to: queuedOperation, minor, currency: accountCurrency,
  /** Why the ZenMoney sync leaves this pair to the owner. */
  held: z.string().max(200).optional(),
  /** The owner returned it to the proposals: a decision on it taken back returns it again. */
  returned: z.literal(true).optional(),
});
export type QueuedTransfer = z.output<typeof queuedTransfer>;
export const transferSuggestion = z.strictObject({
  from: operationKey, to: operationKey, minor, currency: accountCurrency, fromDate: z.iso.date(), toDate: z.iso.date(),
  /** Why the ZenMoney sync leaves this pair of one ZenMoney transfer to the owner (small slice 16.1). */
  held: z.string().max(200).optional(),
  /** The owner returned it to the proposals: a decision on it taken back returns it again (U6 review). */
  returned: z.literal(true).optional(),
});
const transferRecord = z.strictObject({
  from: operationKey, to: operationKey, state: z.enum(["confirmed", "rejected"]), manual: z.boolean(), at: z.iso.datetime(),
  /** Confirmed by the ZenMoney sync: both sides of one ZenMoney transfer (small slice 16). */
  automatic: z.literal(true).optional(),
});
export const statementFormat = z.enum(["csv", "xlsx", "bbva-xlsx", "santander-xlsx", "revolut-csv", "tbank-pdf"]);
export type StatementFormat = z.output<typeof statementFormat>;
const statement = z.strictObject({
  id: accountKey, format: statementFormat,
  /** CSV as text; XLSX and PDF as base64. */
  content: z.string().min(1).max(Math.max(20_000_000, 4 * Math.ceil(maxDocumentBytes / 3))),
});
const importPreview = z.strictObject({
  counts: z.strictObject({ insert: z.int().nonnegative(), same: z.int().nonnegative(), conflict: z.int().nonnegative(),
    /** Rows waiting for the owner's decision on a ZenMoney operation; present when there are any. */
    pending: z.int().nonnegative().optional() }),
  conflicts: z.array(z.string()), token: z.hash("sha256"),
  /** The format the file was read as: an XLSX statement sent as `xlsx` names its bank here. */
  format: statementFormat, operations: z.int().nonnegative(),
  balances: z.array(z.strictObject({ currency: accountCurrency, product: z.string(), on: z.iso.date(), minor: signedMinor })),
  skipped: z.record(z.string(), z.int().nonnegative()),
});
/** An account as entered; on update without `requisites` the stored ones are kept (`keepRequisites`). */
const accountFields = {
  bank: z.string(), holder: z.string().optional(), country: z.string(), purpose: z.string(), businessId: z.string().optional(),
  openedOn: z.string().optional(), closedOn: z.string().optional(), kind: z.string(), currencies: z.array(z.string()),
  requisites: z.unknown().optional(), credit: z.unknown().optional(),
};
const settlementRef = z.strictObject({ clientId: z.string(), contractId: z.string(), contour: z.enum(["autonomo", "employment"]) });

export const accountsRpcSchemas = {
  "accounts.list": {
    input: z.strictObject({}),
    output: z.strictObject({ accounts: accountView.array(), balances: countryBalances.array(), problems: z.array(z.string()),
      zenmoneyOnly: zenmoneyOnly.array(),
      /** Accounts the ZenMoney sync made: «создан из ZenMoney, проверьте карточку». */
      fromZenmoney: z.strictObject({ account: accountKey, since: z.iso.date().nullable() }).array() }),
  },
  "accounts.get": {
    input: z.strictObject({ id: accountKey }),
    output: z.strictObject({
      account: accountView, balances: balanceRow.array(), current: currentRow.array(), settlements: settlementRef.array(),
      operations: operation.array(), more: z.boolean(), transfers: transferSuggestion.array(), decided: transferRecord.array(),
    }),
  },
  "accounts.create": { input: z.strictObject(accountFields), output: accountView },
  "accounts.update": {
    input: z.strictObject({ ...accountFields, id: accountKey, keepRequisites: z.boolean().optional() }), output: accountView,
  },
  "accounts.close": { input: z.strictObject({ id: accountKey, closedOn: z.iso.date() }), output: accountView },
  "accounts.reveal": {
    input: z.strictObject({ id: accountKey, currency: accountCurrency.optional() }),
    output: z.strictObject({ requisites, credit: z.unknown().nullable(), transferText: z.string() }),
  },
  "accounts.previewImport": { input: statement, output: importPreview },
  "accounts.applyImport": { input: statement.extend({ confirmation: z.hash("sha256") }), output: importPreview },
  "accounts.transfers": {
    input: z.strictObject({}),
    output: z.strictObject({ suggested: transferSuggestion.array(), decided: transferRecord.array() }),
  },
  /** «Разбор»: every proposed pair with both operations' descriptions, in the order they are proposed. Reads only. */
  "accounts.transferQueue": { input: z.strictObject({}), output: z.strictObject({ pairs: queuedTransfer.array() }) },
  /** A decision of «Разбор» taken back exactly: the owner's confirmation or refusal goes, the pair is a plain proposal again. */
  "accounts.withdrawDecision": {
    /** `returned` — the pair was returned to the proposals before the decision: it is returned again, as it was. */
    input: z.strictObject({ from: operationKey, to: operationKey, returned: z.literal(true).optional() }), output: z.strictObject({ withdrawn: z.literal(true) }),
  },
  "accounts.confirmTransfer": {
    input: z.strictObject({ from: operationKey, to: operationKey, manual: z.boolean().optional() }), output: transferRecord,
  },
  "accounts.rejectTransfer": { input: z.strictObject({ from: operationKey, to: operationKey }), output: transferRecord },
  /** A confirmed transfer (the owner's or the ZenMoney sync's) back to the proposals; the sync does not confirm it again. */
  "accounts.returnTransfer": { input: z.strictObject({ from: operationKey, to: operationKey }), output: z.strictObject({ returned: z.literal(true) }) },
  /** A pair the owner links by hand: a currency exchange (same account, another currency) or an unsuggested transfer. */
  "accounts.linkTransfer": { input: z.strictObject({ from: operationKey, to: operationKey }), output: transferRecord },
};
