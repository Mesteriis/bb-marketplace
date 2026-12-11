// «На счетах»: the latest balance of every open owner account by currency, Spain and Russia apart. Nothing is
// converted; an account without a statement is «нет данных», never 0.
import { regionOf, type Region } from "../personal/summary.ts";
import { addDays } from "../subscriptions/dates.ts";
import type { BalanceOrigin } from "../accounts/current.ts";
import type { BalanceLine } from "./contract.ts";

export type CashAccount = {
  id: string; title: string; country: string; kind: "current" | "credit" | "cash" | "savings"; purpose: "personal" | "business" | "employment";
  currencies: readonly string[]; closedOn?: string; archived: boolean;
};
/** A balance row: the account's own product carries the current balance and its origin (`core/accounts/current.ts`). */
export type CashBalance = { account: string; currency: string; product: string; on: string; minor: string; origin?: BalanceOrigin };
export type RegionLines = { lines: BalanceLine[]; totals: { currency: string; minor: string; partial: boolean }[] };
/** A balance older than this many days is shown with its date as stale. */
export const staleDays = 7;
export const mainCurrency: Record<Region, string> = { ES: "EUR", RU: "RUB" };

export const isOpen = (account: CashAccount, today: string) => !account.archived && (!account.closedOn || account.closedOn > today);

export function regionLines(accounts: readonly CashAccount[], balances: readonly CashBalance[], today: string): Record<Region, RegionLines> {
  const staleBefore = addDays(today, -staleDays);
  const byAccount = new Map<string, CashBalance[]>();
  for (const row of balances) byAccount.set(row.account, [...byAccount.get(row.account) ?? [], row]);
  const result: Record<Region, RegionLines> = { ES: { lines: [], totals: [] }, RU: { lines: [], totals: [] } };
  for (const account of accounts.filter(row => isOpen(row, today))) {
    const own = byAccount.get(account.id) ?? [];
    const currencies = [...new Set([...account.currencies, ...own.map(row => row.currency)])];
    for (const currency of currencies) {
      const rows = own.filter(row => row.currency === currency);
      // Several products of one currency (a card and its account) add up; the oldest date speaks for them.
      const on = rows.length ? rows.map(row => row.on).sort()[0] : null;
      const origin = rows.find(row => row.origin)?.origin ?? null;
      result[regionOf(account.country)].lines.push({
        account: account.id, title: account.title, currency,
        minor: rows.length ? rows.reduce((sum, row) => sum + BigInt(row.minor), 0n).toString() : null,
        // «устарел» only without ZenMoney: a bound account's balance is as of the sync (the owner's word of 11.12.2026).
        on, stale: on !== null && on < staleBefore && !origin?.bound, debt: account.kind === "credit", origin,
      });
    }
  }
  for (const region of ["ES", "RU"] as const) {
    const own = result[region];
    own.lines.sort((a, b) => a.account.localeCompare(b.account) || a.currency.localeCompare(b.currency));
    const totals = new Map<string, { minor: bigint; partial: boolean }>();
    for (const line of own.lines) {
      const total = totals.get(line.currency) ?? { minor: 0n, partial: false };
      if (line.minor === null) total.partial = true;
      else total.minor += BigInt(line.minor);
      totals.set(line.currency, total);
    }
    const main = mainCurrency[region];
    own.totals = [...totals].sort(([a], [b]) => Number(b === main) - Number(a === main) || a.localeCompare(b))
      .map(([currency, total]) => ({ currency, minor: total.minor.toString(), partial: total.partial }));
  }
  return result;
}
