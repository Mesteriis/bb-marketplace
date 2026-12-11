// An account's current balance (the owner's decision of 11.12.2026): the last statement's balance plus the operations
// after it the statement does not hold — ZenMoney's, from the statement's own day on (some came after the statement was
// cut), never one a later statement already holds — checked against ZenMoney. An account without a statement bound to
// ZenMoney shows ZenMoney's balance. Currencies never add up; the calculations keep the statement's balance for now.
import type { StoredBalance } from "./balances.ts";

/**
 * A ZenMoney operation on an owner account; `covered` — a statement already holds it (a twin of a statement row);
 * `doubted` — an open question «дубль?» against statement rows (review of the slice): it may be a row's own, not added.
 */
export type ZenmoneyOperation = { account: string; currency: string; date: string; minor: string; covered: boolean; doubted?: boolean };
/**
 * A ZenMoney account bound to an owner account and currency, with ZenMoney's balance in minor units; `hold` — its
 * operations waiting in ZenMoney, `lastOn` — the day of its last operation there (why a balance may differ).
 */
export type ZenmoneyBalance = { account: string; currency: string; minor: string; hold?: number; lastOn?: string | null };
export type CurrentInput = {
  statements: readonly StoredBalance[]; operations: readonly ZenmoneyOperation[]; zenmoney: readonly ZenmoneyBalance[];
  /** The last ZenMoney sync, ISO time; `null` — never. */
  syncedAt: string | null;
};
export type CurrentBalance = {
  currency: string;
  /** `statement` — the statement plus what came after; `zenmoney` — no statement, ZenMoney's balance. */
  source: "statement" | "zenmoney";
  minor: string;
  statement: { on: string; minor: string } | null;
  /** The operations added; `doubted` — those after the statement that wait for the owner's «дубль?», not added. */
  after: { count: number; minor: string; lastOn: string | null; doubted: number };
  /** ZenMoney's balance and the difference «Ledger − ZenMoney»; `null` — the account is not bound to ZenMoney. */
  zenmoney: { minor: string; diffMinor: string; syncedAt: string | null; hold: number; lastOn: string | null } | null;
};

/** The account's own balance among the statement's products (Revolut's pockets and a wallet's cash count stay apart). */
const mainProducts = new Set(["", "Текущий", "Current"]);
const keyOf = (account: string, currency: string) => `${account}\u0000${currency}`;

/** Current balances by `account\u0000currency`; an account and currency with neither a statement nor ZenMoney has none. */
export function currentBalances(input: CurrentInput): Map<string, CurrentBalance> {
  const zenmoney = new Map(input.zenmoney.map(row => [keyOf(row.account, row.currency), row]));
  const statements = new Map(input.statements.filter(row => mainProducts.has(row.product)).map(row => [keyOf(row.account, row.currency), row]));
  const result = new Map<string, CurrentBalance>();
  const check = (key: string, minor: bigint) => {
    const theirs = zenmoney.get(key);
    return theirs === undefined ? null : { minor: theirs.minor, diffMinor: (minor - BigInt(theirs.minor)).toString(), syncedAt: input.syncedAt,
      hold: theirs.hold ?? 0, lastOn: theirs.lastOn ?? null };
  };
  for (const [key, row] of statements) {
    const later = input.operations.filter(op => keyOf(op.account, op.currency) === key && !op.covered && op.date >= row.on);
    const after = later.filter(op => !op.doubted);
    const sum = after.reduce((total, op) => total + BigInt(op.minor), 0n);
    const minor = BigInt(row.minor) + sum;
    result.set(key, { currency: row.currency, source: "statement", minor: minor.toString(), statement: { on: row.on, minor: row.minor },
      after: { count: after.length, minor: sum.toString(), lastOn: after.reduce<string | null>((last, op) => last === null || op.date > last ? op.date : last, null),
        doubted: later.length - after.length },
      zenmoney: check(key, minor) });
  }
  for (const row of input.zenmoney) {
    const key = keyOf(row.account, row.currency);
    if (result.has(key)) continue;
    result.set(key, { currency: row.currency, source: "zenmoney", minor: row.minor, statement: null, after: { count: 0, minor: "0", lastOn: null, doubted: 0 },
      zenmoney: check(key, BigInt(row.minor)) });
  }
  return result;
}
