// ZenMoney accounts bound nowhere become Ledger accounts at the sync (the owner's word of 11.12.2026): the plan, pure. Not
// for a debt, an archived or removed account, one the owner called «чужой» (small slice 20), one created before (closed or
// unbound since: never again) or one without a currency Ledger keeps (a code of three Latin letters: «USDT» — no). Never
// for cash (review of the slice): the wallet Ledger keeps by counts and withdrawals would get ZenMoney's cash history twice —
// a cash account stays with the question «чей это счёт» and in «Только в ZenMoney». A second currency is added to a Ledger
// account only by the title of the ZenMoney account already bound to it (Revolut's pair), the same number if both have one.

export type PlanAccount = { id: string; title: string; type: string; instrument: number | null; archive: boolean; removed: boolean;
  syncID: readonly string[] | null };
export type AccountPlan =
  | { kind: "create"; zmAccount: string; currency: string;
    account: { bank: string; country: string; purpose: "personal"; kind: "current"; currencies: [string] } }
  | { kind: "currency"; zmAccount: string; currency: string; account: string };

/** The title without a currency code in it («Revolut USD» → «revolut»): two currencies of one bank account. */
const bare = (title: string, codes: ReadonlySet<string>) => title.toLocaleLowerCase("ru").split(/[^\p{L}\p{N}]+/u)
  .filter(word => word && !codes.has(word.toUpperCase())).join(" ");
/** Titles that name a kind of account, not one account: never a reason to join two («Карта» of two banks). */
const generic = new Set(["карта", "card", "счёт", "счет", "account", "текущий", "current", "основной", "main", "наличные", "cash", "кошелёк", "кошелек", "wallet"]);
const named = (title: string) => title !== "" && title.split(" ").some(word => !generic.has(word));

export function planZenmoneyAccounts(accounts: readonly PlanAccount[], instruments: ReadonlyMap<number, string>, known: {
  /** ZenMoney account → the owner account and currency it is bound to. */
  mapped: ReadonlyMap<string, { account: string; currency: string }>;
  /** ZenMoney accounts the owner answered «чужой счёт». */
  foreign: ReadonlySet<string>;
  /** ZenMoney accounts Ledger created an account for before. */
  created: ReadonlySet<string>;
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
  const candidates = accounts.filter(row => !known.mapped.has(row.id) && !row.archive && !row.removed && row.type !== "debt" && row.type !== "cash"
    && !known.foreign.has(row.id) && !known.created.has(row.id) && !known.suggested.has(row.id) && row.instrument !== null && /^[A-Z]{3}$/u.test(instruments.get(row.instrument) ?? ""))
    .sort((a, b) => a.id.localeCompare(b.id));
  for (const row of candidates) {
    const currency = instruments.get(row.instrument!)!;
    const title = bare(row.title, codes);
    const ours = row.syncID ?? [];
    const sibling = bound.find(other => other.currency !== currency && other.row.type !== "cash" && named(title)
      && title === bare(other.row.title, codes)
      && (!ours.length || !(other.row.syncID ?? []).length || ours.some(number => (other.row.syncID ?? []).includes(number))));
    if (sibling) {
      plans.push({ kind: "currency", zmAccount: row.id, currency, account: sibling.account });
      continue;
    }
    plans.push({ kind: "create", zmAccount: row.id, currency,
      account: { bank: row.title, country: currency === "RUB" ? "RU" : "ES", purpose: "personal", kind: "current", currencies: [currency] } });
  }
  return plans;
}
