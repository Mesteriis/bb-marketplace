// One purchase counts once: a Ledger expense (the supplier's invoice) by its date, and the bank debit that paid it out of
// IVA. The debit is the expense's when linked («Потрачено», in any currency), or for an EUR invoice when it is the same
// supplier within five days with the same EUR amount. An invoice in another currency is never matched by guess: without
// an official rate in Ledger any nearby debit could be another purchase; only its link gives the EUR base.
import { daysBetween } from "../subscriptions/dates.ts";
import type { VatDebit, VatExpense } from "./quarter.ts";
import { supplierBrand } from "./suppliers.ts";

const nearDays = 5;
const keyOf = (account: string, id: string) => `${account}\u0000${id}`;
const abs = (minor: string) => minor.startsWith("-") ? minor.slice(1) : minor;

export function matchDebits(expenses: readonly VatExpense[], debits: readonly VatDebit[]) {
  const linked = new Set(expenses.flatMap(row => row.debit ? [keyOf(row.debit.account, row.debit.id)] : []));
  const taken = new Set<VatDebit>();
  // The EUR debits by supplier brand, read once.
  const byBrand = new Map<string, VatDebit[]>();
  for (const row of debits) {
    if (linked.has(keyOf(row.account, row.id)) || row.currency !== "EUR") continue;
    const brand = supplierBrand(row.description);
    if (!brand) continue;
    const list = byBrand.get(brand);
    if (list) list.push(row);
    else byBrand.set(brand, [row]);
  }
  const matched = expenses.map(row => {
    if (row.debit || row.currency !== "EUR") return row;
    const brand = supplierBrand(row.supplier);
    const found = (brand ? byBrand.get(brand) ?? [] : []).find(item => !taken.has(item)
      && Math.abs(daysBetween(row.date, item.date)) <= nearDays && abs(item.minor) === row.minor);
    if (!found) return row;
    taken.add(found);
    return { ...row, debit: { account: found.account, id: found.id, minor: abs(found.minor), currency: "EUR" } };
  });
  return { expenses: matched, debits: debits.filter(row => !linked.has(keyOf(row.account, row.id)) && !taken.has(row)) };
}
