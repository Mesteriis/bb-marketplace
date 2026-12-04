import assert from "node:assert/strict";
import { test } from "node:test";
import { setup } from "../server/fixture.ts";

// Review 2, Н-1: a batch moved old ATM withdrawals into a new wallet and their spending vanished from the months
// (September 100 → 0, October 205 → 5). A withdrawal in the wallet stays spent in its month until a count says otherwise.
type Call = <T = unknown>(method: string, input?: object) => Promise<T>;
type Summary = { regions: { region: string; currencies: { currency: string; expensesMinor: string; expenses: { category: string | null; minor: string }[] }[] }[] };

test("перенос снятий в кошелёк не стирает траты; сверка 150 € на 31.10 — потрачено 110 €, разнесение по категориям", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-11-05T10:00:00Z") });
  const { rpc, unlock } = await setup(t);
  const token = await unlock();
  const call: Call = (method, input = {}) => rpc(method, { token, ...input }) as never;
  const { id: es } = await call<{ id: string }>("accounts.create", { bank: "BBVA", holder: "Synthetic Holder", country: "ES", purpose: "personal",
    kind: "current", currencies: ["EUR"], requisites: { scheme: "sepa", iban: "ES9121000418450200051332", bic: "BBVAESMMXXX" } });
  const content = ["id,date,amount,currency,description",
    "w1,2026-09-05,-100.00,EUR,Ret. efectivo a debito con tarj. en cajero. aut.", "d1,2026-09-20,40.00,EUR,Ingreso en efectivo · Bbva oficina 0182-0001",
    "w2,2026-10-25,-200.00,EUR,Ret. efectivo a debito con tarj. en cajero. aut.", "p1,2026-10-26,-5.00,EUR,Synthetic shop"].join("\n") + "\n";
  const preview = await call<{ token: string }>("accounts.previewImport", { id: es, format: "csv", content });
  await call("accounts.applyImport", { id: es, format: "csv", content, confirmation: preview.token });
  // A month without spending of the currency has no line: it reads as nothing spent.
  const spent = async (month: string) => (await call<Summary>("personal.summary", { month })).regions[0].currencies.find(row => row.currency === "EUR")
    ?? { currency: "EUR", expensesMinor: "0", expenses: [] };
  assert.deepEqual([(await spent("2026-09")).expensesMinor, (await spent("2026-10")).expensesMinor], ["10000", "20500"]);

  const batch = await call<{ token: string; months: { month: string; beforeMinor: string; afterMinor: string }[]; shortMinor: string }>(
    "accounts.previewCashBatch", { region: "ES" });
  assert.deepEqual(batch.months, [{ month: "2026-09", beforeMinor: "10000", afterMinor: "10000" },
    { month: "2026-10", beforeMinor: "20000", afterMinor: "20000" }]);
  // Review 3, М-1: the shortage reads the cash physically at hand — 300 withdrawn, 40 deposited: nothing lacks a source.
  assert.equal(batch.shortMinor, "0");
  const { wallet } = await call<{ wallet: string }>("accounts.confirmCashBatch", { region: "ES", confirmation: batch.token });
  const lines = await call<{ ES: { cash: { wallets: { shortMinor: string }[] } } }>("budget.month", { month: "2026-10" });
  assert.deepEqual(lines.ES.cash.wallets.map(row => row.shortMinor), ["0"]);
  assert.deepEqual([(await spent("2026-09")).expensesMinor, (await spent("2026-10")).expensesMinor], ["10000", "20500"]);
  assert.deepEqual((await spent("2026-10")).expenses, [{ category: "cash", minor: "20000", sharePercent: 97.56 }, { category: null, minor: "500", sharePercent: 2.43 }]);

  // The first count after movements counts from zero: 300 withdrawn − 40 deposited − 150 kept = 110 spent.
  const count = await call<{ token: string; opening: boolean; inMinor: string; outMinor: string; spentMinor: string }>("accounts.previewCashCount",
    { wallet, on: "2026-10-31", minor: "15000" });
  assert.deepEqual([count.opening, count.inMinor, count.outMinor, count.spentMinor], [false, "30000", "4000", "11000"]);
  await call("accounts.applyCashCount", { wallet, on: "2026-10-31", minor: "15000", confirmation: count.token,
    lines: [{ category: "groceries", minor: "8000" }, { category: "cafe", minor: "3000" }] });
  assert.equal((await spent("2026-09")).expensesMinor, "0");
  assert.deepEqual((await spent("2026-10")).expenses.map(row => [row.category, row.minor]), [["groceries", "8000"], ["cafe", "3000"], [null, "500"]]);
});
