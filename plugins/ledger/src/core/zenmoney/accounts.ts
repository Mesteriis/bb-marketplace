// ZenMoney accounts bound nowhere become Ledger accounts at the sync (the owner's word of 11.12.2026): the plan, pure. Not
// for a debt, an archived or removed account, one the owner called «чужой» (small slice 20), one created before (closed or
// unbound since: never again) or one without a currency Ledger keeps (a code of three Latin letters: «USDT» — no). A second currency of a bank already bound is added to that
// account; a cash account goes to the country's wallet of its currency when there is one.

export type PlanAccount = { id: string; title: string; type: string; instrument: number | null; archive: boolean; removed: boolean;
  syncID: readonly string[] | null };
export type AccountPlan =
  | { kind: "create"; zmAccount: string; currency: string;
    account: { bank: string; country: string; purpose: "personal"; kind: "current" | "cash"; currencies: [string] } }
  | { kind: "currency"; zmAccount: string; currency: string; account: string }
  | { kind: "bind"; zmAccount: string; currency: string; account: string };

/** The title without a currency code in it («Revolut USD» → «revolut»): two currencies of one bank account. */
const bare = (title: string, codes: ReadonlySet<string>) => title.toLocaleLowerCase("ru").split(/[^\p{L}\p{N}]+/u)
  .filter(word => word && !codes.has(word.toUpperCase())).join(" ");

export function planZenmoneyAccounts(accounts: readonly PlanAccount[], instruments: ReadonlyMap<number, string>, known: {
  /** ZenMoney account → the owner account and currency it is bound to. */
  mapped: ReadonlyMap<string, { account: string; currency: string }>;
  /** ZenMoney accounts the owner answered «чужой счёт». */
  foreign: ReadonlySet<string>;
  /** ZenMoney accounts Ledger created an account for before. */
  created: ReadonlySet<string>;
  /** `country\u0000currency` → the open cash wallet. */
  wallets: ReadonlyMap<string, string>;
  /** ZenMoney accounts a Ledger account matches (the binding's suggestion): not «only in ZenMoney», they wait to be bound. */
  suggested: ReadonlySet<string>;
}): AccountPlan[] {
  const codes = new Set(instruments.values());
  const byId = new Map(accounts.map(row => [row.id, row]));
  const bound = [...known.mapped].flatMap(([id, mapping]) => {
    const row = byId.get(id);
    return row ? [{ row, ...mapping }] : [];
  });
  const plans: AccountPlan[] = [];
  const candidates = accounts.filter(row => !known.mapped.has(row.id) && !row.archive && !row.removed && row.type !== "debt"
    && !known.foreign.has(row.id) && !known.created.has(row.id) && !known.suggested.has(row.id) && row.instrument !== null && /^[A-Z]{3}$/u.test(instruments.get(row.instrument) ?? ""))
    .sort((a, b) => a.id.localeCompare(b.id));
  for (const row of candidates) {
    const currency = instruments.get(row.instrument!)!;
    const sibling = bound.find(other => other.currency !== currency && (
      (row.syncID ?? []).some(number => (other.row.syncID ?? []).includes(number))
      || (bare(row.title, codes) !== "" && bare(row.title, codes) === bare(other.row.title, codes))));
    if (sibling) {
      plans.push({ kind: "currency", zmAccount: row.id, currency, account: sibling.account });
      continue;
    }
    const country = currency === "RUB" ? "RU" : "ES";
    const wallet = row.type === "cash" ? known.wallets.get(`${country}\u0000${currency}`) : undefined;
    if (wallet) {
      plans.push({ kind: "bind", zmAccount: row.id, currency, account: wallet });
      continue;
    }
    plans.push({ kind: "create", zmAccount: row.id, currency,
      account: { bank: row.title, country, purpose: "personal", kind: row.type === "cash" ? "cash" : "current", currencies: [currency] } });
  }
  return plans;
}
