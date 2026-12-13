// Transfers between the owner's own accounts: a debit on one account and a credit on another, same amount and
// currency, within three days. Suggestions only; the owner confirms or rejects each pair. Currency exchanges differ
// in amount and currency and are linked by hand.
import type { BankOperation, OperationKey } from "../reconciliation/csv.ts";

export const transferWindowDays = 3;
export type TransferSuggestion = {
  from: OperationKey; to: OperationKey; minor: string; currency: string; fromDate: string; toDate: string;
  /** Why the ZenMoney sync leaves this pair to the owner, when it is known (small slice 16.1). */
  held?: string;
  /** The owner returned it to the proposals: a decision on it taken back returns it again. */
  returned?: true;
};

export const operationRef = ({ account, id }: OperationKey) => `${account}\u0000${id}`;
export const pairRef = (from: OperationKey, to: OperationKey) => `${operationRef(from)}\u0001${operationRef(to)}`;
const order = (a: BankOperation, b: BankOperation) =>
  a.date.localeCompare(b.date) || a.account.localeCompare(b.account) || a.id.localeCompare(b.id);

/**
 * `taken` holds operations already in a confirmed pair; `rejected` the pairs the owner refused (`pairRef`). A debit
 * takes the nearest credit of its own sum and currency on another account within the window; of equally near ones the
 * earliest. The credits are looked up by currency and sum, so the count does not grow with debits × credits.
 */
export function suggestTransfers(operations: readonly BankOperation[], taken: ReadonlySet<string>,
  rejected: ReadonlySet<string> = new Set()): TransferSuggestion[] {
  const open = operations.filter(row => !taken.has(operationRef(row)));
  const day = (date: string) => Date.parse(`${date}T00:00:00Z`) / 86_400_000;
  // By currency and sum, each list in the order the credits are tried in.
  const credits = new Map<string, { row: BankOperation; ref: string; day: number; used: boolean }[]>();
  for (const row of open.filter(row => BigInt(row.minor) > 0n).sort(order)) {
    const key = `${row.currency}\u0000${row.minor}`;
    const list = credits.get(key);
    const credit = { row, ref: operationRef(row), day: day(row.date), used: false };
    if (list) list.push(credit);
    else credits.set(key, [credit]);
  }
  const result: TransferSuggestion[] = [];
  for (const debit of open.filter(row => BigInt(row.minor) < 0n).sort(order)) {
    const amount = (-BigInt(debit.minor)).toString();
    const from = day(debit.date);
    const debitRef = operationRef(debit);
    let best: { row: BankOperation; ref: string; day: number; used: boolean } | undefined;
    for (const credit of credits.get(`${debit.currency}\u0000${amount}`) ?? []) {
      if (credit.used || credit.row.account === debit.account || Math.abs(credit.day - from) > transferWindowDays
        || rejected.has(`${debitRef}\u0001${credit.ref}`)) continue;
      if (!best || Math.abs(credit.day - from) < Math.abs(best.day - from)) best = credit;
    }
    if (!best) continue;
    best.used = true;
    result.push({ from: { account: debit.account, id: debit.id }, to: { account: best.row.account, id: best.row.id },
      minor: amount, currency: debit.currency, fromDate: debit.date, toDate: best.row.date });
  }
  return result;
}
