// Latest balances by account and currency, grouped by country. Currencies are never converted and countries are never
// added up: the owner keeps Russia and Spain apart.
import type { AccountView } from "./model.ts";

export type StoredBalance = { account: string; currency: string; product: string; on: string; minor: string };
export type BalanceRow = Omit<StoredBalance, "account"> & { debtMinor: string | null };
export type CountryBalances = { country: string; accounts: { id: string; rows: BalanceRow[] }[] };

export function balanceSummary(accounts: readonly Pick<AccountView, "id" | "country" | "kind">[],
  balances: readonly StoredBalance[]): CountryBalances[] {
  const countries = new Map<string, CountryBalances>();
  for (const account of accounts) {
    const rows = balances.filter(row => row.account === account.id)
      .map(({ account: _, ...row }) => ({ ...row,
        // A credit card's negative balance is what the owner owes.
        debtMinor: account.kind === "credit" && BigInt(row.minor) < 0n ? (-BigInt(row.minor)).toString() : null }))
      .sort((a, b) => a.product.localeCompare(b.product) || a.currency.localeCompare(b.currency));
    const group = countries.get(account.country) ?? { country: account.country, accounts: [] };
    group.accounts.push({ id: account.id, rows });
    countries.set(account.country, group);
  }
  return [...countries.values()].sort((a, b) => a.country.localeCompare(b.country));
}
