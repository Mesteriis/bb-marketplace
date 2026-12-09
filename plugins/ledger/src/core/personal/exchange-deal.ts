// An exchange deal (small slice 18): one or more debits in one currency, one or more credits in another — operations of
// Ledger or expected ones (an account, a sum, the deal's day) that a statement will bring. The rate is for reference over
// every credit, sums of two currencies are never added up. docs/specs/2026-12-09-exchange-deal-design.md.
import { z } from "zod";
import { inWindow, statementWindow } from "../zenmoney/match.ts";
import { exchangeRate } from "./exchange.ts";
import type { PersonalOperation } from "./contract.ts";
import type { Region } from "./summary.ts";

const sum = (values: readonly string[]) => values.reduce((total, value) => total + BigInt(value.replace(/^-/u, "")), 0n);

/** Units sent per unit received over the whole deal, «90,36»; `null` without credits. */
export const dealRate = (debits: readonly string[], credits: readonly string[]) => exchangeRate(sum(debits).toString(), sum(credits).toString());

export type ExpectedPart = { account: string; minor: string; currency: string; on: string };
/** A credit that may close an expected one; `exchange` — «обмен» before the deal, by the owner's label or rule. */
export type CandidateOperation = { account: string; id: string; date: string; minor: string; currency: string; exchange?: boolean };
export type Closing =
  | { kind: "close"; operation: CandidateOperation }
  | { kind: "question"; reason: "one" | "several" | "different" | "missing"; candidates: CandidateOperation[] }
  | { kind: "wait" };

const dayAfter = (day: string, days: number) => new Date(Date.parse(`${day}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

/**
 * The credits that may close an expected one (review of small slice 18, item 1): not a side of a confirmed or suggested
 * transfer (`transfers`, keys «account\u0000id»), not a client's payment, salary (an account of `salary`, the employment
 * settlements) or a Ledger expense, not the owner's other sphere; `exchange` — «обмен» by the owner's label or rule before
 * the deal (only such closes by itself).
 */
export function closingCandidates(rows: readonly PersonalOperation[], held: { transfers: ReadonlySet<string>; salary: ReadonlySet<string> }):
  CandidateOperation[] {
  return rows.filter(row => row.sphere !== "transfer" && row.sphere !== "business" && row.sphere !== "employment" && !row.invoice && !row.expense
    && !held.transfers.has(`${row.account}\u0000${row.id}`) && !held.salary.has(row.account) && !(row.source === "owner" && row.sphere !== "exchange"))
    .map(row => ({ account: row.account, id: row.id, date: row.date, minor: row.minor, currency: row.currency,
      exchange: row.sphere === "exchange" && (row.source === "owner" || row.source === "rule") }));
}

/**
 * A «близкая сумма» for the question «different» (second recheck of small slice 18, item 2): no further than 2 % of the
 * expected credit, both ways (830,00 — from 813,40 to 846,60). A farther credit is another exchange, not this one.
 */
export const closeSum = (minor: string, expected: string) => {
  const diff = BigInt(minor) - BigInt(expected);
  return (diff < 0n ? -diff : diff) * 50n <= BigInt(expected);
};

/**
 * What closes an expected credit (review of small slice 18, item 1): only a credit «обмен» before the deal (the owner's
 * label or rule), the one such of its sum and currency on its account within the deal's day −1…+7, closes by itself.
 * A credit of the sum that is no exchange (a refund, someone else's money) — the owner's question «one» or «several»;
 * several «обмен» of the sum — «several»; only close other sums in the window (`closeSum`) — «different»; nothing
 * while the statement (its last day, `lastStatementDay`) already covers the window — «missing»; otherwise it waits. `operations` are the
 * candidates the caller allows (no transfer, client's payment, salary, Ledger expense, the owner's other sphere);
 * `taken` — keys («account\u0000id») other deals or pairs hold.
 */
export function expectedClosing(expected: ExpectedPart, operations: readonly CandidateOperation[], taken: ReadonlySet<string>,
  lastStatementDay: string | null): Closing {
  const window = operations.filter(row => row.account === expected.account && row.currency === expected.currency && !row.minor.startsWith("-")
    && row.minor !== "0" && inWindow(expected.on, row.date) && !taken.has(`${row.account}\u0000${row.id}`));
  const same = window.filter(row => row.minor === expected.minor);
  const exchange = same.filter(row => row.exchange);
  if (exchange.length === 1) return { kind: "close", operation: exchange[0]! };
  if (exchange.length > 1) return { kind: "question", reason: "several", candidates: exchange };
  if (same.length) return { kind: "question", reason: same.length === 1 ? "one" : "several", candidates: same };
  const near = window.filter(row => closeSum(row.minor, expected.minor));
  if (near.length) return { kind: "question", reason: "different", candidates: near };
  if (lastStatementDay !== null && lastStatementDay > dayAfter(expected.on, statementWindow.after)) return { kind: "question", reason: "missing", candidates: [] };
  return { kind: "wait" };
}

/** The month's expected credits not yet closed, by the region of their account, in that region's currency. */
export function expectedMonth(month: string, rows: readonly { on: string; minor: string; currency: string; region: Region }[]): Record<Region, string> {
  const main: Record<Region, string> = { ES: "EUR", RU: "RUB" };
  const total: Record<Region, bigint> = { ES: 0n, RU: 0n };
  for (const row of rows) if (row.on.startsWith(month) && row.currency === main[row.region]) total[row.region] += BigInt(row.minor);
  return { ES: total.ES.toString(), RU: total.RU.toString() };
}

// The wire contract of the deals (docs/specs/2026-12-09-exchange-deal-design.md, «RPC»).

const key = z.strictObject({ account: z.string().min(1).max(256), id: z.string().min(1).max(256) });
const positiveMinor = z.string().regex(/^[1-9][0-9]{0,15}$/u);
const side = key.extend({ date: z.iso.date(), minor: z.string(), currency: z.string(), description: z.string(), accountTitle: z.string() });
const credit = z.discriminatedUnion("kind", [
  side.extend({ kind: z.literal("operation"), closed: z.boolean() }),
  z.strictObject({ kind: z.literal("expected"), id: z.string(), account: z.string(), accountTitle: z.string(), minor: z.string(), currency: z.string(),
    /** A candidate «обмен» already counts in «пришло»: «ждёт вашего ответа», out of «ожидается» (review of small slice 18, item 2). */
    awaiting: z.boolean() }),
]);
const candidate = key.extend({ date: z.iso.date(), minor: z.string(), currency: z.string(), description: z.string() });
export const exchangeDealView = z.strictObject({
  id: z.string(), on: z.iso.date(), rate: z.string().nullable(), state: z.enum(["expected", "closed"]),
  /** A pair of `personal.linkExchange`, read as a deal of one debit and one credit. */
  pair: z.boolean(),
  debits: side.array(), credits: credit.array(),
  /** «Требует решения» on an expected credit: computed on reading, never stored. */
  questions: z.strictObject({ expected: z.string(), reason: z.enum(["one", "several", "different", "missing"]), candidates: candidate.array() }).array(),
});
export type ExchangeDealView = z.output<typeof exchangeDealView>;
const regionTotals = z.strictObject({ currency: z.string(), outMinor: z.string(), inMinor: z.string(), expectedMinor: z.string(),
  /** Expected credits waiting for the owner's answer: shown apart, in no total. */
  awaitingMinor: z.string() });
const dealInput = z.strictObject({ deal: z.string().min(1).max(128) });

export const exchangeDealRpcSchemas = {
  "personal.exchangeDeals": {
    input: z.strictObject({ month: z.string().regex(/^[0-9]{4}-(0[1-9]|1[0-2])$/u).optional() }),
    output: z.strictObject({ deals: exchangeDealView.array(), month: z.strictObject({ ES: regionTotals, RU: regionTotals }).nullable(),
      /** Expected credits not yet closed, by account: shown beside the account's balance, never added to it. */
      expectedByAccount: z.strictObject({ account: z.string(), minor: z.string(), currency: z.string() }).array(),
      /** The owner's open personal accounts an expected credit may go to. */
      accounts: z.strictObject({ id: z.string(), title: z.string(), currencies: z.string().array() }).array() }),
  },
  "personal.createExchangeDeal": {
    input: z.strictObject({ debits: key.array().min(1).max(20), credits: key.array().max(20),
      expected: z.strictObject({ account: z.string().min(1).max(256), minor: positiveMinor }).array().max(10) }),
    output: exchangeDealView,
  },
  "personal.addExpected": { input: dealInput.extend({ account: z.string().min(1).max(256), minor: positiveMinor }), output: exchangeDealView },
  "personal.removeExpected": { input: dealInput.extend({ expected: z.string().min(1).max(128) }), output: exchangeDealView.nullable() },
  "personal.closeExpected": { input: dealInput.extend({ expected: z.string().min(1).max(128), operation: key }), output: exchangeDealView },
  "personal.cancelExchangeDeal": { input: dealInput, output: z.strictObject({ changed: z.boolean() }) },
  "personal.exchangeCandidates": { input: z.strictObject({ debit: key }), output: z.strictObject({ items: candidate.array() }) },
};
