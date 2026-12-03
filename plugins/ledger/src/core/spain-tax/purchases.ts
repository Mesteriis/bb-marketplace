// One purchase counts once: a Ledger expense (the supplier's invoice) by its date, and the bank debit that paid it out of
// IVA. The debit is the expense's when linked («Потрачено»), or when it is the same supplier within five days — with the
// same EUR amount, or the only such debit for an invoice in another currency (then it gives the EUR base).
import { daysBetween } from "../subscriptions/dates.ts";
import type { VatDebit, VatExpense } from "./quarter.ts";
import { supplierBrand } from "./suppliers.ts";

const nearDays = 5;
const keyOf = (account: string, id: string) => `${account}\u0000${id}`;
const abs = (minor: string) => minor.startsWith("-") ? minor.slice(1) : minor;

export function matchDebits(expenses: readonly VatExpense[], debits: readonly VatDebit[]) {
  const linked = new Set(expenses.flatMap(row => row.debit ? [keyOf(row.debit.account, row.debit.id)] : []));
  let remaining = debits.filter(row => !linked.has(keyOf(row.account, row.id)));
  const matched = expenses.map(row => {
    if (row.debit) return row;
    const brand = supplierBrand(row.supplier);
    if (!brand) return row;
    const candidates = remaining.filter(item => item.currency === "EUR" && supplierBrand(item.description) === brand
      && Math.abs(daysBetween(row.date, item.date)) <= nearDays && (row.currency !== "EUR" || abs(item.minor) === row.minor));
    if (!candidates.length || (row.currency !== "EUR" && candidates.length > 1)) return row;
    const [found] = candidates;
    remaining = remaining.filter(item => item !== found);
    return { ...row, debit: { account: found.account, id: found.id, minor: abs(found.minor) } };
  });
  return { expenses: matched, debits: remaining };
}
