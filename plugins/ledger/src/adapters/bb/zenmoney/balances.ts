// What the accounts screen needs from ZenMoney for the current balance (owner's decision of 11.12.2026): the operations
// ZenMoney brought to owner accounts (and whether a statement holds them), ZenMoney's balances of bound accounts, the last
// sync, and the ZenMoney accounts bound nowhere. Reads only.
import type { ZenmoneyBalance, ZenmoneyOperation } from "../../../core/accounts/current.ts";
import type { AccountView } from "../../../core/accounts/model.ts";
import { suggestAccount } from "../../../core/zenmoney/match.ts";
import { minorOf } from "../../../core/zenmoney/money.ts";
import type { ImportDatabase } from "../import.ts";
import { autoBoundSql, zmJournalTable, zmLinksTable, zmTwinsTable } from "./schema.ts";
import type { ZenmoneyStore } from "./store.ts";

export type ZenmoneyOnlyAccount = { zmAccount: string; title: string; type: string; currency: string | null; minor: string | null };
export type ZenmoneyBalanceFacts = { operations: ZenmoneyOperation[]; zenmoney: ZenmoneyBalance[]; syncedAt: string | null;
  only: ZenmoneyOnlyAccount[]; created: { account: string; since: string | null }[] };

/** ZenMoney accounts a Ledger account matches — the binding's suggestion: they wait to be bound, not «only in ZenMoney». */
export function suggestedZenmoney(store: ZenmoneyStore, views: readonly AccountView[]) {
  const choices = views.filter(view => !view.archived)
    .map(view => ({ id: view.id, bank: view.bank, mask: view.mask, currencies: view.currencies, closed: Boolean(view.closedOn) }));
  const instruments = store.instruments();
  return new Set(store.accounts().filter(account => {
    const currency = account.instrument === null ? null : instruments.get(account.instrument) ?? null;
    return currency !== null && suggestAccount({ ...account, currency }, choices) !== null;
  }).map(account => account.id));
}

export function zenmoneyBalanceFacts(db: ImportDatabase, store: ZenmoneyStore, views: readonly AccountView[]): ZenmoneyBalanceFacts {
  const operations = db.prepare(`SELECT o.account, o.currency, o.date, o.minor,
      EXISTS (SELECT 1 FROM ${zmTwinsTable} t WHERE t.account=o.account AND t.id=o.id) AS covered
    FROM ledger_bank_operations o JOIN ${zmLinksTable} l ON l.account=o.account AND l.id=o.id
    WHERE l.origin='zenmoney' AND l.state='active'`).all()
    .map(row => ({ account: String(row.account), currency: String(row.currency), date: String(row.date), minor: String(row.minor), covered: Boolean(row.covered) }));
  const instruments = store.instruments();
  const mappings = store.mappings();
  const accounts = store.accounts();
  const zenmoney: ZenmoneyBalance[] = [];
  for (const [zmAccount, mapping] of mappings) {
    const account = accounts.find(row => row.id === zmAccount);
    if (!account || account.balance === null || account.removed) continue;
    zenmoney.push({ account: mapping.account, currency: mapping.currency, minor: minorOf(account.balance, mapping.currency) });
  }
  // Bound nowhere and not taken over (the owner called it «чужой», or unbound or closed what the sync made): shown apart.
  const suggested = suggestedZenmoney(store, views);
  const only = accounts.filter(row => !mappings.has(row.id) && !row.archive && !row.removed && row.type !== "debt" && !suggested.has(row.id))
    .map(row => {
      const currency = row.instrument === null ? null : instruments.get(row.instrument) ?? null;
      return { zmAccount: row.id, title: row.title, type: row.type, currency, minor: row.balance === null || !currency ? null : minorOf(row.balance, currency) };
    })
    .sort((a, b) => a.title.localeCompare(b.title, "ru") || a.zmAccount.localeCompare(b.zmAccount));
  // The accounts the sync made (their card waits for the owner's check).
  // `since` — the day its operations are taken from while the sync's binding stands (the owner's own binding: none).
  const auto = new Map(db.prepare(autoBoundSql).all().map(row => [String(row.zm_account), String(row.since)]));
  const created = db.prepare(`SELECT json_extract(detail, '$.account') AS account, json_extract(detail, '$.zmAccount') AS zm FROM ${zmJournalTable}
    WHERE action='createAccount' AND json_extract(detail, '$.kind')='create'`).all()
    .map(row => ({ account: String(row.account), since: auto.get(String(row.zm)) ?? null }));
  return { operations, zenmoney, syncedAt: store.state().lastSyncAt, only, created };
}
