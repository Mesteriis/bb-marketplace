// Small slice 20 (the owner's decision of 10.12.2026): money from or to the owner's own ZenMoney account that is not bound
// in Ledger (a cash wallet). Ledger asks once per such account: «свои деньги вне Ledger» — a transfer from or to own money,
// neither income nor spending — or «чужой счёт» — as usual. Until the answer nothing changes; after `own` the sync counts
// the new operations as such; the ones that came earlier change only by the owner's preview and confirmation.
import { AccountError } from "../../../core/accounts/model.ts";
import type { ImportDatabase } from "../import.ts";
import { sha256 } from "../mactower-snapshot.ts";
import { registryTransaction } from "../registry/migration.ts";
import { countedOutsideSql, zmOutsideOperationsTable, zmOutsideTable } from "./schema.ts";
import type { ZenmoneyStore } from "./store.ts";

export type OutsideAnswer = "own" | "foreign";
type Link = { key: string; account: string; id: string; state: "active" | "deleted" };
type Side = { key: string; account: string; id: string; zmAccount: string; direction: "out" | "in" };

const keyOf = (account: string, id: string) => JSON.stringify([account, id]);
/** By the direction of the money: from the wallet («in» on the Ledger side), to it («out»), or both ways. */
const question = (title: string, directions: ReadonlySet<"out" | "in">) => {
  const way = directions.size > 1 ? "Переводы со счёта и на счёт" : directions.has("out") ? "Перевод на счёт" : "Перевод со счёта";
  return `${way} ZenMoney «${title}», который не привязан к счёту Ledger: это ваши деньги вне Ledger или чужой счёт?`;
};
export function createOutside(deps: { db: ImportDatabase; store: ZenmoneyStore; links(): Link[] }) {
  const { db, store } = deps;

  /** Each operation Ledger took over from a ZenMoney transfer whose other side is an account not bound in Ledger. */
  function sides(): Side[] {
    const mapped = store.mappings();
    const transactions = new Map(store.transactions().map(tx => [tx.id, tx]));
    return deps.links().flatMap(link => {
      const side = /^(.+):(out|in)$/u.exec(link.key);
      const tx = side ? transactions.get(side[1]) : undefined;
      if (link.state !== "active" || !side || !tx || tx.deleted) return [];
      const other = side[2] === "out" ? tx.incomeAccount : tx.outcomeAccount;
      return mapped.has(other) ? [] : [{ key: link.key, account: link.account, id: link.id, zmAccount: other, direction: side[2] as "out" | "in" }];
    });
  }
  function answers() {
    return new Map(db.prepare(`SELECT zm_account, answer FROM ${zmOutsideTable}`).all()
      .map(row => [String(row.zm_account), String(row.answer) as OutsideAnswer]));
  }
  function marked(zmAccount?: string) {
    return db.prepare(`SELECT account, id, zm_account FROM ${zmOutsideOperationsTable}${zmAccount ? " WHERE zm_account=?" : ""}`)
      .all(...zmAccount ? [zmAccount] : []).map(row => ({ account: String(row.account), id: String(row.id), zmAccount: String(row.zm_account) }));
  }
  const title = (zmAccount: string) => store.accounts().find(row => row.id === zmAccount)?.title ?? zmAccount;

  /** What the answer asks for and is not done yet: the operations to count as own money (`own`) or as usual (`foreign`). */
  function plan(zmAccount: string) {
    const answer = answers().get(zmAccount) ?? null;
    if (answer === null) throw new AccountError("conflict", "Сначала ответьте, чей это счёт.");
    const done = new Set(marked(zmAccount).map(row => keyOf(row.account, row.id)));
    const rows = answer === "own"
      ? sides().filter(side => side.zmAccount === zmAccount && !done.has(keyOf(side.account, side.id)))
      : marked(zmAccount).map(row => ({ key: "", ...row }));
    const keys = rows.map(row => [row.account, row.id] as const).sort((a, b) => a[0].localeCompare(b[0]) || a[1].localeCompare(b[1]));
    return { answer, keys, token: sha256(JSON.stringify(["zenmoney-outside-v1", zmAccount, answer, keys])) };
  }

  return {
    /** The operations counted as a transfer from or to own money outside Ledger (by `JSON.stringify([account, id])`). */
    operations: () => new Set(db.prepare(countedOutsideSql).all().map(row => keyOf(String(row.account), String(row.id)))),
    answers,
    /** One question per such account not answered yet, for the screen's decisions and the counts that read them. */
    questions() {
      const known = answers();
      const all = sides();
      const accounts = [...new Set(all.map(side => side.zmAccount))].filter(id => !known.has(id))
        .sort((a, b) => title(a).localeCompare(title(b)) || a.localeCompare(b));
      return accounts.map(zmAccount => ({ key: `outside:${zmAccount}`, kind: "outside" as const, account: null, accountTitle: title(zmAccount),
        reason: question(title(zmAccount), new Set(all.filter(side => side.zmAccount === zmAccount).map(side => side.direction))), planned: null, current: null, candidates: [] }));
    },
    /** The owner's answer (it can change); nothing that came earlier changes by it. */
    answer(actor: string, zmAccount: string, answer: OutsideAnswer) {
      const account = store.accounts().find(row => row.id === zmAccount);
      if (!account || account.removed) throw new AccountError("not_found", "Счёт ZenMoney не найден.");
      if (store.mappings().has(zmAccount)) throw new AccountError("conflict", "Счёт ZenMoney привязан к счёту Ledger: это обычный перевод между счетами.");
      const at = new Date().toISOString();
      db.prepare(`INSERT INTO ${zmOutsideTable} (zm_account, answer, at, actor) VALUES (?, ?, ?, ?)
        ON CONFLICT(zm_account) DO UPDATE SET answer=excluded.answer, at=excluded.at, actor=excluded.actor`).run(zmAccount, answer, at, actor);
      store.record(actor, "outsideAnswer", { zmAccount, answer }, at);
      return { zmAccount, answer };
    },
    /** How many earlier operations the answer does not cover yet (0 without an answer). */
    waiting: (zmAccount: string) => answers().has(zmAccount) ? plan(zmAccount).keys.length : 0,
    /** What applying the answer to the operations that came earlier changes: the count and the sums by month and currency. */
    preview(zmAccount: string) {
      const { keys, token } = plan(zmAccount);
      const months = new Map<string, { month: string; currency: string; count: number; in: bigint; out: bigint }>();
      const read = db.prepare("SELECT date, minor, currency FROM ledger_bank_operations WHERE account=? AND id=?");
      for (const [account, id] of keys) {
        const row = read.get(account, id);
        if (!row) continue;
        const month = String(row.date).slice(0, 7);
        const currency = String(row.currency);
        const sum = months.get(`${month}|${currency}`) ?? { month, currency, count: 0, in: 0n, out: 0n };
        const minor = BigInt(String(row.minor));
        // Currencies never add up: one row per month and currency.
        months.set(`${month}|${currency}`, { ...sum, count: sum.count + 1, in: sum.in + (minor > 0n ? minor : 0n), out: sum.out + (minor < 0n ? -minor : 0n) });
      }
      return { operations: keys.length, months: [...months.values()].sort((a, b) => a.month.localeCompare(b.month) || a.currency.localeCompare(b.currency))
        .map(row => ({ month: row.month, currency: row.currency, count: row.count, inMinor: row.in.toString(), outMinor: row.out.toString() })), token };
    },
    /** The owner's confirmation of the preview: the operations that came earlier follow the answer. */
    apply(actor: string, zmAccount: string, confirmation: string) {
      return registryTransaction(db, () => {
        const { answer, keys, token } = plan(zmAccount);
        if (token !== confirmation) throw new AccountError("conflict", "Предпросмотр устарел: откройте его ещё раз.");
        for (const [account, id] of keys) {
          if (answer === "own") db.prepare(`INSERT OR IGNORE INTO ${zmOutsideOperationsTable} (account, id, zm_account) VALUES (?, ?, ?)`).run(account, id, zmAccount);
          else db.prepare(`DELETE FROM ${zmOutsideOperationsTable} WHERE account=? AND id=?`).run(account, id);
        }
        store.record(actor, "outsideApply", { zmAccount, answer, count: keys.length });
        return { changed: keys.length };
      });
    },
    /** After a sync: the operations it took over from an account answered `own` are counted as own money at once. */
    afterSync(before: ReadonlySet<string>) {
      const own = new Set([...answers()].filter(([, answer]) => answer === "own").map(([id]) => id));
      for (const side of sides()) {
        if (before.has(side.key) || !own.has(side.zmAccount)) continue;
        db.prepare(`INSERT OR IGNORE INTO ${zmOutsideOperationsTable} (account, id, zm_account) VALUES (?, ?, ?)`).run(side.account, side.id, side.zmAccount);
      }
    },
  };
}
export type ZenmoneyOutside = ReturnType<typeof createOutside>;
