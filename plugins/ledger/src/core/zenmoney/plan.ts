// What one ZenMoney transaction becomes in the bank ledger: operations on the owner's mapped accounts.
import { maskCards } from "../accounts/statement.ts";
import type { ZmTransaction } from "./api.ts";
import { decimalOf, minorOf } from "./money.ts";

export type PlanContext = {
  /** Instrument id → currency code. */
  instruments: ReadonlyMap<number, string>;
  accounts: ReadonlyMap<string, { type: string; instrument: number | null }>;
  /** ZenMoney account id → owner account id. */
  mapping: ReadonlyMap<string, string>;
  /**
   * ZenMoney account id → the day the sync bound it by itself (review of the current-balance slice): an operation of an
   * earlier day stays in ZenMoney, as on an account bound nowhere.
   */
  since?: ReadonlyMap<string, string>;
};
export type PlannedOperation = {
  /** The transaction id, or `<id>:out` / `<id>:in` for a transfer's sides. */
  key: string; account: string; id: string; date: string; minor: string; currency: string; description: string; tags: string[];
  /** The ZenMoney account of this side: a later mapping change leaves operations already taken over where they are. */
  zmAccount: string;
  /** Words ZenMoney names the operation by (payee, original payee, comment), compared with statement descriptions. */
  match: string;
};
/** `hold`: waits for confirmation, nothing changes; `problem`: Ledger cannot take it over as it is, the owner sees why. */
export type Plan = { kind: "ops"; ops: PlannedOperation[] } | { kind: "hold" } | { kind: "problem"; reason: string };

const maxDescription = 4096;

function describe(tx: ZmTransaction, transfer: boolean, original: { amount: number | null; instrument: number | null; currency: string },
  instruments: PlanContext["instruments"]) {
  const parts = [tx.payee?.trim() || tx.originalPayee?.trim() || (transfer ? "Перевод ZenMoney" : ""), tx.comment?.trim() ?? ""];
  const foreign = original.instrument === null ? undefined : instruments.get(original.instrument);
  if (original.amount !== null && foreign && foreign !== original.currency) {
    parts.push(`${decimalOf(minorOf(original.amount, foreign), foreign)} ${foreign}`);
  }
  const text = maskCards(parts.filter(Boolean).join(" · ") || "Операция ZenMoney", true);
  return text.slice(0, maxDescription);
}

/** The owner account a ZenMoney account's operation of `date` goes to: none when unbound or before the sync's binding. */
export function boundAccount(context: PlanContext, zmAccount: string, date: string) {
  const day = context.since?.get(zmAccount);
  return day !== undefined && date < day ? undefined : context.mapping.get(zmAccount);
}

export function planTransaction(tx: ZmTransaction, context: PlanContext): Plan {
  if (tx.deleted) return { kind: "ops", ops: [] };
  if (tx.hold === true) return { kind: "hold" };
  const income = context.instruments.get(tx.incomeInstrument);
  const outcome = context.instruments.get(tx.outcomeInstrument);
  const tags = tx.tag ?? [];
  // Everything ZenMoney names the operation by (small slice 13): payee, original payee and comment.
  const match = [tx.payee, tx.originalPayee, tx.comment].map(value => value?.trim() ?? "").filter(Boolean).join(" · ");
  const operation = (key: string, zmAccount: string, account: string, minor: string, currency: string, description: string): PlannedOperation =>
    ({ key, account, id: `zm:${key}`, date: tx.date, minor, currency, description, tags, zmAccount, match });
  const bound = (zmAccount: string) => boundAccount(context, zmAccount, tx.date);
  const unknown = (): Plan => ({ kind: "problem",
    reason: `операция ${tx.id}: неизвестная валюта ZenMoney ${!income ? tx.incomeInstrument : tx.outcomeInstrument}` });
  if (tx.incomeAccount === tx.outcomeAccount) {
    const account = bound(tx.incomeAccount);
    if (!account) return { kind: "ops", ops: [] };
    if (!income || !outcome) return unknown();
    if (tx.income > 0 && tx.outcome > 0 && income !== outcome) {
      return { kind: "problem", reason: `операция ${tx.id}: доход и расход в разных валютах на одном счёте` };
    }
    const minor = BigInt(minorOf(tx.income, income)) - BigInt(minorOf(tx.outcome, outcome));
    if (minor === 0n) return { kind: "ops", ops: [] };
    const original = tx.outcome > 0 ? { amount: tx.opOutcome, instrument: tx.opOutcomeInstrument, currency: outcome }
      : { amount: tx.opIncome, instrument: tx.opIncomeInstrument, currency: income };
    return { kind: "ops", ops: [operation(tx.id, tx.incomeAccount, account, minor.toString(), minor < 0n ? outcome : income,
      describe(tx, false, original, context.instruments))] };
  }
  const from = bound(tx.outcomeAccount);
  const to = bound(tx.incomeAccount);
  if ((from && !outcome) || (to && !income)) return unknown();
  const ops: PlannedOperation[] = [];
  if (from && outcome && tx.outcome > 0) {
    const minor = minorOf(tx.outcome, outcome);
    if (minor !== "0") ops.push(operation(`${tx.id}:out`, tx.outcomeAccount, from, `-${minor}`, outcome,
      describe(tx, true, { amount: tx.opOutcome, instrument: tx.opOutcomeInstrument, currency: outcome }, context.instruments)));
  }
  if (to && income && tx.income > 0) {
    const minor = minorOf(tx.income, income);
    if (minor !== "0") ops.push(operation(`${tx.id}:in`, tx.incomeAccount, to, minor, income,
      describe(tx, true, { amount: tx.opIncome, instrument: tx.opIncomeInstrument, currency: income }, context.instruments)));
  }
  return { kind: "ops", ops };
}
