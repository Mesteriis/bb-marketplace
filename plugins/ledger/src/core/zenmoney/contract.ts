// Wire contract of the ZenMoney screen. Secrets go one way only — into `zenmoney.saveApp` and `zenmoney.connectToken`;
// no answer carries them.
import { z } from "zod";

const signedMinor = z.string().regex(/^-?(0|[1-9][0-9]*)$/u);
const counts = z.strictObject({
  created: z.int().nonnegative(), linked: z.int().nonnegative(), updated: z.int().nonnegative(), deleted: z.int().nonnegative(),
  decisions: z.int().nonnegative(), problems: z.int().nonnegative(), hold: z.int().nonnegative(),
  /** A sync's answer: transfers between own accounts it confirmed (small slice 16). */
  transfers: z.int().nonnegative().optional(),
  /** A sync's answer: the ZenMoney accounts it took over as Ledger accounts (the owner's word of 11.12.2026), by title. */
  accounts: z.array(z.string()).optional(),
});
const operation = z.strictObject({ id: z.string(), date: z.iso.date(), minor: signedMinor, currency: z.string(), description: z.string() });

export const zenmoneyView = z.strictObject({
  status: z.strictObject({
    configured: z.boolean(), connected: z.boolean(), needsReconnect: z.boolean(), running: z.boolean(),
    /** How Ledger is connected: through the owner's application (OAuth) or a ready personal access token. */
    method: z.enum(["oauth", "token"]).nullable(),
    /** The return address ZenMoney sends the browser to (as registered); `callbackUri` — Ledger's own route behind it. */
    redirectUri: z.string(), callbackUri: z.string(), redirectCustom: z.boolean(), lastSyncAt: z.iso.datetime().nullable(), lastError: z.string().nullable(), synced: z.boolean(),
    hold: z.int().nonnegative(),
    /** Transfers between own accounts the last sync confirmed (small slice 16). */
    lastTransfers: z.int().nonnegative(),
    /** The last sync could not confirm its transfers (all or none): the reason, for the owner. */
    transfersFailed: z.string().nullable(),
    /** Records ZenMoney sent that did not pass the checks, with the reason («операция <id>: дата 2026-02-30»). */
    problems: z.array(z.string()),
  }),
  accounts: z.array(z.strictObject({
    id: z.string(), title: z.string(), type: z.string(), currency: z.string().nullable(), digits: z.array(z.string()),
    balanceMinor: signedMinor.nullable(), archive: z.boolean(), removed: z.boolean(),
    mapped: z.string().nullable(), suggestion: z.string().nullable(), operations: z.int().nonnegative(),
    /** Small slice 20: the owner's answer on an account not bound in Ledger — own money outside Ledger, or a foreign one. */
    outside: z.enum(["own", "foreign"]).nullable(),
    /** The earlier operations the answer does not cover yet (review of money pass 1, item 4): applied only by a preview. */
    outsideWaiting: z.number().int().nonnegative(),
  })),
  ledgerAccounts: z.array(z.strictObject({ id: z.string(), title: z.string(), currencies: z.array(z.string()), closed: z.boolean() })),
  decisions: z.array(z.strictObject({
    /** `outside` (small slice 20): money came from or went to an own ZenMoney account not bound in Ledger — whose is it? */
    key: z.string(), kind: z.enum(["duplicate", "changed", "deleted", "problem", "missing", "outside"]), account: z.string().nullable(),
    accountTitle: z.string().nullable(),
    /** Why Ledger did not take a `problem` over. */
    reason: z.string().nullable(),
    /** What ZenMoney says now (absent for a deletion). */
    planned: operation.nullable(),
    /** The Ledger operation concerned (a change or deletion), or the statement rows that may be it (a duplicate). */
    current: operation.nullable(), candidates: z.array(operation),
  })),
  tags: z.array(z.strictObject({
    id: z.string(), title: z.string(), parent: z.string().nullable(), category: z.string().nullable(), source: z.enum(["owner", "name"]),
  })),
  categories: z.array(z.strictObject({ id: z.string(), name: z.string(), type: z.enum(["expense", "income"]) })),
});
export type ZenmoneyView = z.output<typeof zenmoneyView>;

export const zenmoneyRpcSchemas = {
  "zenmoney.view": { input: z.strictObject({}), output: zenmoneyView },
  "zenmoney.saveApp": {
    input: z.strictObject({ consumerKey: z.string().trim().min(1).max(256), consumerSecret: z.string().trim().min(1).max(512) }),
    output: z.strictObject({ configured: z.literal(true) }),
  },
  /** `null` returns to Ledger's own callback route. */
  "zenmoney.setRedirect": {
    input: z.strictObject({ redirectUri: z.string().max(600).nullable() }), output: z.strictObject({ redirectUri: z.string() }),
  },
  "zenmoney.connect": { input: z.strictObject({}), output: z.strictObject({ url: z.url() }) },
  /** A ready personal access token (no application of the owner's own): checked once, kept in the Vault only. */
  "zenmoney.connectToken": {
    input: z.strictObject({ accessToken: z.string().trim().min(1).max(4096).regex(/^\S+$/u) }), output: z.strictObject({ connected: z.literal(true) }),
  },
  "zenmoney.disconnect": { input: z.strictObject({}), output: z.strictObject({ connected: z.literal(false) }) },
  "zenmoney.sync": { input: z.strictObject({}), output: counts },
  /** How many operations already taken over would move with a new mapping, and how many stay (reconciled, in a transfer). */
  "zenmoney.previewMove": {
    input: z.strictObject({ zmAccount: z.string().min(1).max(64), account: z.string().min(1).max(256) }),
    /** `waiting`: movable operations with statement rows waiting on them — decide those first. */
    output: z.strictObject({ movable: z.int().nonnegative(), kept: z.int().nonnegative(), waiting: z.int().nonnegative(),
      token: z.hash("sha256") }),
  },
  /** `move`: the token of `zenmoney.previewMove` — the operations taken over move to the new account too. */
  "zenmoney.map": {
    input: z.strictObject({ zmAccount: z.string().min(1).max(64), account: z.string().min(1).max(256).nullable(),
      move: z.hash("sha256").optional() }), output: counts,
  },
  "zenmoney.resolve": {
    input: z.strictObject({ key: z.string().min(1).max(80), action: z.enum(["link", "separate", "dismiss"]),
      candidate: z.string().min(1).max(256).optional() }),
    output: z.strictObject({ resolved: z.literal(true) }),
  },
  /** Small slice 20: the answer on a ZenMoney account not bound in Ledger; it can change; earlier operations stay. */
  "zenmoney.answerOutside": {
    input: z.strictObject({ zmAccount: z.string().min(1).max(64), answer: z.enum(["own", "foreign"]) }),
    output: z.strictObject({ zmAccount: z.string(), answer: z.enum(["own", "foreign"]) }),
  },
  /** What the answer changes in the operations that came earlier: their count and sums by month and currency. */
  "zenmoney.previewOutside": {
    input: z.strictObject({ zmAccount: z.string().min(1).max(64) }),
    output: z.strictObject({ operations: z.int().nonnegative(), months: z.array(z.strictObject({ month: z.string(), currency: z.string(),
      count: z.int().positive(), inMinor: z.string(), outMinor: z.string() })), token: z.hash("sha256") }),
  },
  "zenmoney.applyOutside": {
    input: z.strictObject({ zmAccount: z.string().min(1).max(64), confirmation: z.hash("sha256") }),
    output: z.strictObject({ changed: z.int().nonnegative() }),
  },
  "zenmoney.mapTag": {
    input: z.strictObject({ tag: z.string().min(1).max(64), category: z.string().min(1).max(64).nullable() }),
    output: z.strictObject({ tag: z.string(), category: z.string().nullable() }),
  },
};
