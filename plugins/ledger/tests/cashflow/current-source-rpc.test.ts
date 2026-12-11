// The owner's word of 11.12.2026 through the server: «Деньги», «Конверты» and the forecast take an account's current
// balance (the statement plus ZenMoney's operations after it) from the one source; a difference with ZenMoney is shown,
// the calculation goes on with Ledger's. The budget's past months, 303, IRPF and the books never read a balance: a changed
// stored statement balance leaves them equal byte for byte. Synthetic data, a fake ZenMoney.
import assert from "node:assert/strict";
import { test } from "node:test";
import { tx } from "../zenmoney/fake.ts";
import { zenmoneyServer } from "../zenmoney/server-fixture.ts";

type Line = { account: string; currency: string; minor: string | null; on: string | null; stale: boolean;
  origin: { kind: string; statementOn: string | null; count: number; diffMinor: string | null; bound: boolean } | null };
type Cash = { spain: { lines: Line[]; envelopes: { id: string; minor: string | null }[] } };
const base = { incomeAccount: "zm-bbva", outcomeAccount: "zm-bbva", incomeInstrument: 3, outcomeInstrument: 3 };

test("«Деньги», «Конверты», прогноз — текущий остаток 143,68 € (выписка 103,14 + 4 операции); расходится — расчёт идёт; налоги и прошлый месяц не читают остаток", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-11T10:00:00Z") });
  const env = await zenmoneyServer(t);
  await env.connect();
  await env.call("zenmoney.sync");
  await env.call("zenmoney.map", { zmAccount: "zm-bbva", account: env.accounts.bbva });
  const balance = (minor: string) => env.db.prepare(`INSERT OR REPLACE INTO ledger_account_balances (account, currency, product, on_date, minor)
    VALUES (?, 'EUR', '', '2026-12-02', ?)`).run(env.accounts.bbva, minor);
  balance("10314");
  env.zm.transaction({ ...base, id: tx("1"), date: "2026-12-02", income: 0.14, outcome: 0, payee: "Interes" });
  env.zm.transaction({ ...base, id: tx("2"), date: "2026-12-02", income: 0, outcome: 5, payee: "Kiosko" });
  env.zm.transaction({ ...base, id: tx("3"), date: "2026-12-02", income: 0, outcome: 4.6, payee: "Panaderia" });
  env.zm.transaction({ ...base, id: tx("4"), date: "2026-12-05", income: 50, outcome: 0, payee: "Devolucion" });
  // ZenMoney says 140,00 €: Ledger's 143,68 € goes into the calculation, the difference 3,68 € is shown.
  env.zm.change("account", "zm-bbva", { balance: 140 });
  await env.call("zenmoney.sync");
  const spain = async () => (await env.call<Cash>("cashflow.view", {})).spain;
  const es = await spain();
  const line = es.lines.find(row => row.account === env.accounts.bbva)!;
  assert.deepEqual({ minor: line.minor, on: line.on, stale: line.stale, origin: line.origin },
    { minor: "14368", on: "2026-12-11", stale: false, origin: { kind: "statement", statementOn: "2026-12-02", count: 4, diffMinor: "368", bound: true } });
  assert.equal(es.envelopes.find(row => row.id === "accounts")!.minor, "14368");
  const forecast = await env.call<{ ES: { base: { opening: { minor: string | null } } } }>("forecast.view", {});
  assert.equal(forecast.ES.base.opening.minor, "14368");

  // Only the stored statement balance changes: the money screens follow it, the past month and the taxes do not.
  const untouched = async () => JSON.stringify(await Promise.all([env.call("budget.month", { month: "2026-11" }), env.call("spainTax.quarter", { year: 2026, quarter: 4 }),
    env.call("irpf.annual", { year: 2026 }), env.call("books.view", { book: "received", year: 2026, quarter: 4 })]));
  const before = await untouched();
  balance("20314");
  assert.equal((await spain()).envelopes.find(row => row.id === "accounts")!.minor, "24368");
  assert.equal(await untouched(), before);
});
