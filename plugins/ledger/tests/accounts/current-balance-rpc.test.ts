// The current balance through `accounts.list` (owner's decision of 11.12.2026): the statement plus ZenMoney's operations
// from its day on; a later statement holding them takes them over (no double count); an account without a statement bound
// to ZenMoney — ZenMoney's balance; ZenMoney accounts bound nowhere — a group of their own, outside Ledger's totals. A read
// writes nothing. Synthetic data, a fake ZenMoney.
import assert from "node:assert/strict";
import { test } from "node:test";
import { tx } from "../zenmoney/fake.ts";
import { zenmoneyServer } from "../zenmoney/server-fixture.ts";

type Current = { currency: string; source: string; minor: string; statement: { on: string; minor: string } | null;
  after: { count: number; minor: string; lastOn: string | null }; zenmoney: { minor: string; diffMinor: string; syncedAt: string | null } | null; debtMinor: string | null };
type List = { balances: { country: string; accounts: { id: string; rows: { minor: string }[]; current: Current[] }[] }[];
  zenmoneyOnly: { zmAccount: string; title: string; type: string; currency: string | null; minor: string | null }[] };
const base = { incomeAccount: "zm-bbva", outcomeAccount: "zm-bbva", incomeInstrument: 3, outcomeInstrument: 3 };

test("текущий остаток: выписка 103,14 на 02.12 + операции ZenMoney с этого дня = 143,68, совпало; поздняя выписка их забирает", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-11T10:00:00Z") });
  const env = await zenmoneyServer(t);
  await env.connect();
  await env.call("zenmoney.sync");
  await env.call("zenmoney.map", { zmAccount: "zm-bbva", account: env.accounts.bbva });
  await env.call("zenmoney.map", { zmAccount: "zm-tb", account: env.accounts.tbank });
  const balance = (account: string, currency: string, on: string, minor: string) => env.db.prepare(`INSERT OR REPLACE INTO ledger_account_balances
    (account, currency, product, on_date, minor) VALUES (?, ?, '', ?, ?)`).run(account, currency, on, minor);
  balance(env.accounts.bbva, "EUR", "2026-12-02", "10314");
  env.zm.transaction({ ...base, id: tx("0"), date: "2026-12-01", income: 7, outcome: 0, payee: "Previo" });
  env.zm.transaction({ ...base, id: tx("1"), date: "2026-12-02", income: 0.14, outcome: 0, payee: "Interes" });
  env.zm.transaction({ ...base, id: tx("2"), date: "2026-12-02", income: 0, outcome: 5, payee: "Kiosko" });
  env.zm.transaction({ ...base, id: tx("3"), date: "2026-12-02", income: 0, outcome: 4.6, payee: "Panaderia" });
  env.zm.transaction({ ...base, id: tx("4"), date: "2026-12-05", income: 50, outcome: 0, payee: "Devolucion" });
  env.zm.change("account", "zm-bbva", { balance: 143.68 });
  await env.call("zenmoney.sync");
  const list = () => env.call<List>("accounts.list");
  const current = async (id: string) => (await list()).balances.flatMap(group => group.accounts).find(row => row.id === id)!.current;
  const db = env.bb.storage.database() as unknown as { prepare(sql: string): { get(): { n: number } } };
  const changes = () => Number(db.prepare("SELECT total_changes() AS n").get().n);
  const at = changes();
  const [bbva] = await current(env.accounts.bbva);
  assert.equal(changes(), at);
  assert.deepEqual(bbva, { currency: "EUR", source: "statement", minor: "14368", statement: { on: "2026-12-02", minor: "10314" },
    after: { count: 4, minor: "4054", lastOn: "2026-12-05" }, zenmoney: { minor: "14368", diffMinor: "0", syncedAt: "2026-12-11T10:00:00.000Z" }, debtMinor: null });
  // The statement's old row stays as it was.
  assert.deepEqual((await list()).balances.flatMap(group => group.accounts).find(row => row.id === env.accounts.bbva)!.rows.map(row => row.minor), ["10314"]);

  // A statement of 06.12 holds the four operations: they are its rows now (twins), the balance is the statement's alone.
  const content = ["id,date,amount,currency,description", "s1,2026-12-02,0.14,EUR,INTERES", "s2,2026-12-02,-5.00,EUR,KIOSKO",
    "s3,2026-12-02,-4.60,EUR,PANADERIA", "s4,2026-12-05,50.00,EUR,DEVOLUCION"].join("\n");
  const plan = await env.call<{ token: string; counts: { same: number } }>("accounts.previewImport", { id: env.accounts.bbva, format: "csv", content });
  assert.equal(plan.counts.same, 4);
  await env.call("accounts.applyImport", { id: env.accounts.bbva, format: "csv", content, confirmation: plan.token });
  balance(env.accounts.bbva, "EUR", "2026-12-06", "14368");
  const [later] = await current(env.accounts.bbva);
  assert.deepEqual([later.minor, later.statement, later.after, later.zenmoney?.diffMinor],
    ["14368", { on: "2026-12-06", minor: "14368" }, { count: 0, minor: "0", lastOn: null }, "0"]);
  // A statement of the same day (02.12 again) that holds them: the twins are not counted twice.
  balance(env.accounts.bbva, "EUR", "2026-12-02", "10314");
  env.db.prepare("DELETE FROM ledger_account_balances WHERE account=? AND on_date='2026-12-06'").run(env.accounts.bbva);
  balance(env.accounts.bbva, "EUR", "2026-12-02", "10314");
  const [same] = await current(env.accounts.bbva);
  assert.deepEqual([same.minor, same.after.count], ["10314", 0]);

  // Т-Банк without a statement, bound to ZenMoney: ZenMoney's −1 200,50, a credit card — owed 1 200,50.
  assert.deepEqual(await current(env.accounts.tbank), [{ currency: "RUB", source: "zenmoney", minor: "-120050", statement: null,
    after: { count: 0, minor: "0", lastOn: null }, zenmoney: { minor: "-120050", diffMinor: "0", syncedAt: "2026-12-11T10:00:00.000Z" }, debtMinor: null }]);
  // Revolut: neither a statement nor a binding — no current balance.
  assert.deepEqual(await current(env.accounts.revolut), []);
  // The cash «Кошелёк» is never made (review of the slice): bound nowhere, shown apart; Revolut's two match the Ledger
  // Revolut (a suggestion to bind) — not «only in ZenMoney».
  assert.deepEqual((await list()).zenmoneyOnly, [{ zmAccount: "zm-cash", title: "Кошелёк", type: "cash", currency: "EUR", minor: "4000" }]);
  assert.ok(!(await list() as unknown as { accounts: { bank: string }[] }).accounts.some(row => row.bank === "Кошелёк"));
});
