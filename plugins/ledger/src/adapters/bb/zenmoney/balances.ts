// What the accounts screen needs from ZenMoney for the current balance (owner's decision of 11.12.2026): the operations
// ZenMoney brought to owner accounts (and whether a statement holds them), ZenMoney's balances of bound accounts, the last
// sync, and the ZenMoney accounts bound nowhere. Reads only.
import type { ZenmoneyBalance, ZenmoneyOperation } from "../../../core/accounts/current.ts";
import { minorOf } from "../../../core/zenmoney/money.ts";
import type { ImportDatabase } from "../import.ts";
import { zmLinksTable, zmTwinsTable } from "./schema.ts";
import type { ZenmoneyStore } from "./store.ts";

export type ZenmoneyOnlyAccount = { zmAccount: string; title: string; type: string; currency: string | null; minor: string | null };
export type ZenmoneyBalanceFacts = { operations: ZenmoneyOperation[]; zenmoney: ZenmoneyBalance[]; syncedAt: string | null; only: ZenmoneyOnlyAccount[] };

export function zenmoneyBalanceFacts(db: ImportDatabase, store: ZenmoneyStore, skip: (zmAccount: string) => boolean = () => false): ZenmoneyBalanceFacts {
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
  const only = accounts.filter(row => !mappings.has(row.id) && !row.archive && !row.removed && row.type !== "debt" && !skip(row.id))
    .map(row => {
      const currency = row.instrument === null ? null : instruments.get(row.instrument) ?? null;
      return { zmAccount: row.id, title: row.title, type: row.type, currency, minor: row.balance === null || !currency ? null : minorOf(row.balance, currency) };
    })
    .sort((a, b) => a.title.localeCompare(b.title, "ru") || a.zmAccount.localeCompare(b.zmAccount));
  return { operations, zenmoney, syncedAt: store.state().lastSyncAt, only };
}
