// Transfers between the owner's own accounts: a debit on one account and a credit on another, same amount and
// currency, within three days. Suggestions only; the owner confirms or rejects each pair. Currency exchanges differ
// in amount and currency and are linked by hand.
import type { BankOperation, OperationKey } from "../reconciliation/csv.ts";

export const transferWindowDays = 3;
export type TransferSuggestion = {
  from: OperationKey; to: OperationKey; minor: string; currency: string; fromDate: string; toDate: string;
  /** Why the ZenMoney sync leaves this pair to the owner, when it is known (small slice 16.1). */
  held?: string;
};

export const operationRef = ({ account, id }: OperationKey) => `${account}\u0000${id}`;
export const pairRef = (from: OperationKey, to: OperationKey) => `${operationRef(from)}\u0001${operationRef(to)}`;
const days = (a: string, b: string) => Math.abs(Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / 86_400_000;
const order = (a: BankOperation, b: BankOperation) =>
  a.date.localeCompare(b.date) || a.account.localeCompare(b.account) || a.id.localeCompare(b.id);

/** `taken` holds operations already in a confirmed pair; `rejected` the pairs the owner refused (`pairRef`). */
export function suggestTransfers(operations: readonly BankOperation[], taken: ReadonlySet<string>,
  rejected: ReadonlySet<string> = new Set()): TransferSuggestion[] {
  const open = operations.filter(row => !taken.has(operationRef(row)));
  const credits = open.filter(row => BigInt(row.minor) > 0n).sort(order);
  const used = new Set<string>();
  const result: TransferSuggestion[] = [];
  for (const debit of open.filter(row => BigInt(row.minor) < 0n).sort(order)) {
    const amount = (-BigInt(debit.minor)).toString();
    let best: BankOperation | undefined;
    for (const credit of credits) {
      if (used.has(operationRef(credit)) || rejected.has(pairRef(debit, credit)) || credit.account === debit.account || credit.currency !== debit.currency
        || credit.minor !== amount || days(credit.date, debit.date) > transferWindowDays) continue;
      if (!best || days(credit.date, debit.date) < days(best.date, debit.date)) best = credit;
    }
    if (!best) continue;
    used.add(operationRef(best));
    result.push({ from: { account: debit.account, id: debit.id }, to: { account: best.account, id: best.id },
      minor: amount, currency: debit.currency, fromDate: debit.date, toDate: best.date });
  }
  return result;
}
