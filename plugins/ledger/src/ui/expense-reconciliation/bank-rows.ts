import { currencyPlaces } from "../../core/money.ts";
import type { BankOperation } from "../../core/reconciliation/csv.ts";
import { formatDay } from "../kit/dates.ts";
import { amount } from "../kit/money.ts";
import type { ReconciliationInvoice } from "./bank.tsx";

export interface BankRow {
  id: string;
  date: string;
  description: string;
  amount: string;
  /** An incoming operation can be matched to an invoice; a debit is only marked. */
  incoming: boolean;
  /** The invoice of the same currency and amount, offered first. */
  suggested?: ReconciliationInvoice;
  operation: BankOperation;
}

/** The account's operations awaiting reconciliation in the period (all with an empty one), newest first. */
export function bankRows({ account, period, operations, invoices }: {
  account: string; period: string; operations: readonly BankOperation[]; invoices: readonly ReconciliationInvoice[];
}): BankRow[] {
  return operations.filter(row => row.account === account && (!period || row.date.startsWith(`${period}-`)))
    .sort((a, b) => b.date.localeCompare(a.date) || a.id.localeCompare(b.id))
    .map(row => {
      const incoming = BigInt(row.minor) > 0n;
      const suggested = incoming ? invoices.find(item => item.currency === row.currency && item.minor === row.minor) : undefined;
      return {
        id: row.id, date: formatDay(row.date), description: row.description || "Без описания",
        amount: amount(row.minor, row.currency, currencyPlaces(row.currency)), incoming,
        ...suggested ? { suggested } : {}, operation: row,
      };
    });
}

/** The months the account has operations in, newest first. */
export function bankPeriods(account: string, operations: readonly BankOperation[]) {
  return [...new Set(operations.filter(row => row.account === account).map(row => row.date.slice(0, 7)))].sort().reverse();
}
