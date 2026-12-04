import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import type { BudgetMonthView } from "../../src/core/budget/contract.ts";
import { setup } from "../server/fixture.ts";

// Probe of 07ccd9f5 on a copy of the owner's base: BBVA writes ATM withdrawals «Ret. efectivo a debito con tarj. en
// cajero. aut.» and cash deposits «Ingreso en efectivo · Bbva oficina …»; there were no wallets, and more was deposited
// than withdrawn. Synthetic descriptions of the same shape.
const esAccount = {
  bank: "BBVA", holder: "Synthetic Holder", country: "ES", purpose: "personal", kind: "current", currencies: ["EUR"],
  requisites: { scheme: "sepa", iban: "ES9121000418450200051332", bic: "BBVAESMMXXX" },
};
type Call = <T = unknown>(method: string, input?: object) => Promise<T>;
type Suggestion = { operation: { id: string }; wallet: string | null; region: string; currency: string; kind: string };
type Batch = { wallet: string | null; withdrawals: { count: number; minor: string }; deposits: { count: number; minor: string };
  shortMinor: string; token: string };

async function profile(t: TestContext) {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-03T10:00:00Z") });
  const { bb, rpc, unlock } = await setup(t);
  const token = await unlock();
  const call: Call = (method, input = {}) => rpc(method, { token, ...input }) as never;
  const { id } = await call<{ id: string }>("accounts.create", esAccount);
  const content = ["id,date,amount,currency,description",
    "w1,2026-10-02,-50.00,EUR,Ret. efectivo a debito con tarj. en cajero. aut. · Tarjeta •• 1111",
    "d1,2026-11-05,200.00,EUR,Ingreso en efectivo · Bbva oficina 0182-0001",
    "w2,2026-11-20,-30.00,EUR,RET.EFECTIVO TARJ. •• 1111",
    "w3,2026-12-01,-40.00,EUR,Ret. efectivo a debito con tarj. en cajero. aut.",
  ].join("\n") + "\n";
  const preview = await call<{ token: string }>("accounts.previewImport", { id, format: "csv", content });
  await call("accounts.applyImport", { id, format: "csv", content, confirmation: preview.token });
  const db = bb.storage.database();
  const changes = () => Number((db.prepare("SELECT total_changes() AS changes").get() as { changes: number }).changes);
  return { call, es: id, changes };
}

test("проба 1: без кошелька — предложения по всей истории и за период; пакет с предпросмотром заводит кошелёк; повтор пуст", async t => {
  const { call, changes, es } = await profile(t);
  const all = await call<{ suggestions: Suggestion[] }>("accounts.cashSuggestions");
  assert.deepEqual(all.suggestions.map(row => [row.operation.id, row.wallet, row.region, row.currency, row.kind]), [
    ["w1", null, "ES", "EUR", "withdrawal"], ["d1", null, "ES", "EUR", "deposit"], ["w2", null, "ES", "EUR", "withdrawal"],
    ["w3", null, "ES", "EUR", "withdrawal"]]);
  const period = await call<{ suggestions: Suggestion[] }>("accounts.cashSuggestions", { from: "2026-10-01", through: "2026-11-30" });
  assert.deepEqual(period.suggestions.map(row => row.operation.id), ["w1", "d1", "w2"]);

  const quiet = changes();
  const batch = await call<Batch>("accounts.previewCashBatch", { region: "ES", from: "2026-10-01", through: "2026-11-30" });
  assert.equal(changes(), quiet);
  // 50 + 30 withdrawn stay spent until a count (review 2, Н-1): the 200 deposited lacked a source entirely.
  assert.deepEqual([batch.wallet, batch.withdrawals, batch.deposits, batch.shortMinor],
    [null, { count: 2, minor: "8000" }, { count: 1, minor: "20000" }, "20000"]);
  const done = await call<{ confirmed: number; wallet: string }>("accounts.confirmCashBatch",
    { region: "ES", from: "2026-10-01", through: "2026-11-30", confirmation: batch.token });
  assert.equal(done.confirmed, 3);
  const again = await call<{ confirmed: number; wallet: string }>("accounts.confirmCashBatch",
    { region: "ES", from: "2026-10-01", through: "2026-11-30", confirmation: batch.token });
  assert.deepEqual(again, { confirmed: 0, wallet: done.wallet });
  const left = await call<{ suggestions: Suggestion[] }>("accounts.cashSuggestions");
  assert.deepEqual(left.suggestions.map(row => [row.operation.id, row.wallet]), [["w3", done.wallet]]);
  // One wallet: a single confirmation of the rest goes into it.
  await call("accounts.confirmCash", { operation: { account: es, id: "w3" } });
  const views = (await call<{ accounts: { kind: string }[] }>("accounts.list")).accounts.filter(row => row.kind === "cash");
  assert.equal(views.length, 1);
});

test("проба 2: внесений больше, чем было — «не хватало», источник «не доход» по умолчанию или доход по слову владельца", async t => {
  const { call, es } = await profile(t);
  const batch = await call<Batch>("accounts.previewCashBatch", { region: "ES" });
  const { wallet } = await call<{ wallet: string }>("accounts.confirmCashBatch", { region: "ES", confirmation: batch.token });
  const month = async () => (await call<BudgetMonthView>("budget.month", { month: "2026-11" })).ES;
  // Withdrawals stay spent until a count, so the wallet holds nothing: the 200 deposited on 05.11 lack a source.
  assert.deepEqual((await month()).cash.wallets.map(row => [row.shortMinor, row.shortSince]), [["20000", "2026-11-05"]]);
  // The deposits are transfers: not income while the source waits for the owner.
  assert.equal((await month()).income.actualMinor, "0");

  await assert.rejects(call("accounts.addCashSource", { id: "6c1f6f3e-2f1a-4a8b-9c2d-1e0f9a8b7c6d", wallet, on: "2026-11-05", minor: "10000",
    kind: "not_income" }), { code: "invalid", message: "Поясните, откуда наличные: например, возврат долга или перевод от себя." });
  const source = { id: "6c1f6f3e-2f1a-4a8b-9c2d-1e0f9a8b7c6d", wallet, on: "2026-11-05", minor: "10000", kind: "not_income",
    reason: "Перевод от себя из РФ" };
  assert.equal((await call<{ created: boolean }>("accounts.addCashSource", source)).created, true);
  assert.equal((await call<{ created: boolean }>("accounts.addCashSource", source)).created, false);
  assert.deepEqual((await month()).cash.wallets.map(row => [row.shortMinor, row.shortSince]), [["10000", "2026-11-05"]]);
  assert.equal((await month()).income.actualMinor, "0");
  await call("accounts.addCashSource", { id: "7d2a7a4f-3a2b-4b9c-8d3e-2f1a0b9c8d7e", wallet, on: "2026-11-04", minor: "10000", kind: "income",
    category: "income-other" });
  const after = await month();
  assert.deepEqual(after.cash.wallets.map(row => [row.shortMinor, row.shortSince]), [["0", null]]);
  assert.equal(after.income.actualMinor, "10000");
  const { rows } = await call<{ rows: { id: string; sphere: string; reason: string | null }[] }>("personal.operations");
  assert.deepEqual(rows.filter(row => row.id.startsWith("source:")).map(row => [row.sphere, row.reason]).sort(),
    [["excluded", "Перевод от себя из РФ"], ["personal", null]]);
  assert.ok(es);
});

test("проба 2: сверка с остатком больше ожидаемого — по умолчанию «не доход» с пояснением", async t => {
  const { call, es } = await profile(t);
  const wallet = await call<{ id: string }>("accounts.create", { bank: "Наличные EUR", country: "ES", purpose: "personal", kind: "cash", currencies: ["EUR"] });
  // The period's withdrawal waits for the owner's word: here it was spent by card.
  await call("accounts.dismissCash", { operation: { account: es, id: "w1" } });
  const first = await call<{ token: string }>("accounts.previewCashCount", { wallet: wallet.id, on: "2026-10-01", minor: "0" });
  await call("accounts.applyCashCount", { wallet: wallet.id, on: "2026-10-01", minor: "0", confirmation: first.token, lines: [] });
  const second = await call<{ token: string; spentMinor: string }>("accounts.previewCashCount", { wallet: wallet.id, on: "2026-10-31", minor: "2500" });
  assert.equal(second.spentMinor, "-2500");
  await call("accounts.applyCashCount", { wallet: wallet.id, on: "2026-10-31", minor: "2500", confirmation: second.token, lines: [],
    explanation: "Подарок" });
  const { rows } = await call<{ rows: { id: string; sphere: string; reason: string | null }[] }>("personal.operations");
  assert.deepEqual(rows.filter(row => row.id.startsWith("count:")).map(row => [row.sphere, row.reason]), [["excluded", "Подарок"]]);
});
