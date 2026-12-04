import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import type { BudgetMonthView } from "../../src/core/budget/contract.ts";
import { setup } from "../server/fixture.ts";

// Review В1 of 07ccd9f5: an ATM withdrawal confirmed after the count that covered it fell out of every count. The count is
// refused while its period holds suggestions not decided; a late confirmation needs «пересчитать сверку» (a new version).
type Call = <T = unknown>(method: string, input?: object) => Promise<T>;
type Preview = { token: string; spentMinor: string; recount: boolean; previous: { on: string } | null;
  pendingOperations: { id: string }[] };

async function profile(t: TestContext) {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-10T10:00:00Z") });
  const { rpc, unlock } = await setup(t);
  const token = await unlock();
  const call: Call = (method, input = {}) => rpc(method, { token, ...input }) as never;
  const { id: es } = await call<{ id: string }>("accounts.create", { bank: "BBVA", holder: "Synthetic Holder", country: "ES", purpose: "personal",
    kind: "current", currencies: ["EUR"], requisites: { scheme: "sepa", iban: "ES9121000418450200051332", bic: "BBVAESMMXXX" } });
  const { id: wallet } = await call<{ id: string }>("accounts.create", { bank: "Наличные EUR", country: "ES", purpose: "personal", kind: "cash",
    currencies: ["EUR"] });
  const load = async (lines: string[]) => {
    const content = ["id,date,amount,currency,description", ...lines].join("\n") + "\n";
    const preview = await call<{ token: string }>("accounts.previewImport", { id: es, format: "csv", content });
    await call("accounts.applyImport", { id: es, format: "csv", content, confirmation: preview.token });
  };
  const count = async (on: string, minor: string, lines: object[] = []) => {
    const preview = await call<Preview>("accounts.previewCashCount", { wallet, on, minor });
    return { preview, apply: () => call<{ spentMinor: string; operations: number }>("accounts.applyCashCount",
      { wallet, on, minor, confirmation: preview.token, lines }) };
  };
  await (await count("2026-11-01", "30000")).apply();
  return { call, es, wallet, load, count };
}
const outside = async (call: Call) => (await call<BudgetMonthView>("budget.month", { month: "2026-11" })).ES.outsidePlan;

test("ревью В1: сверка не применяется, пока в периоде есть неподтверждённые снятия; после подтверждения — 380 €", async t => {
  const { call, es, load, count } = await profile(t);
  await load(["atm1,2026-11-10,-200.00,EUR,Retirada de efectivo · Cajero BBVA"]);
  const blocked = await count("2026-11-30", "12000", [{ category: "groceries", minor: "18000" }]);
  assert.deepEqual(blocked.preview.pendingOperations.map(row => row.id), ["atm1"]);
  await assert.rejects(blocked.apply(), { code: "conflict", message: "Подтвердите или отклоните снятия и внесения периода: 1." });
  await call("accounts.confirmCash", { operation: { account: es, id: "atm1" } });
  const counted = await count("2026-11-30", "12000", [{ category: "groceries", minor: "38000" }]);
  assert.deepEqual(counted.preview.pendingOperations, []);
  assert.equal((await counted.apply()).spentMinor, "38000");
  assert.deepEqual(await outside(call), { minor: "38000", rows: [{ category: "groceries", minor: "38000" }] });
});

test("ревью В1: «Не наличные» — трата карты, сверка без неё; деньги не теряются (200 + 180 = 380 €)", async t => {
  const { call, es, load, count } = await profile(t);
  await load(["atm1,2026-11-10,-200.00,EUR,Retirada de efectivo · Cajero BBVA"]);
  await call("accounts.dismissCash", { operation: { account: es, id: "atm1" } });
  const counted = await count("2026-11-30", "12000", [{ category: "groceries", minor: "18000" }]);
  assert.equal((await counted.apply()).spentMinor, "18000");
  assert.deepEqual(await outside(call), { minor: "38000", rows: [{ category: "groceries", minor: "18000" }, { category: null, minor: "20000" }] });
});

test("ревью В1: снятие до последней сверки — только с пересчётом; новая версия сверки, история хранится", async t => {
  const { call, es, wallet, load, count } = await profile(t);
  await (await count("2026-11-30", "30000")).apply();
  // A statement brought later: an ATM withdrawal of 20.11, inside the counted period.
  await load(["atm2,2026-11-20,-50.00,EUR,Ret. efectivo a debito con tarj. en cajero. aut."]);
  await assert.rejects(call("accounts.confirmCash", { operation: { account: es, id: "atm2" } }),
    { code: "conflict", message: "Операция 20.11.2026 — в уже сверенном периоде (сверка 30.11.2026): подтвердите с пересчётом сверки." });
  await call("accounts.confirmCash", { operation: { account: es, id: "atm2" }, recount: true });
  const view = await call<BudgetMonthView>("budget.month", { month: "2026-11" });
  assert.deepEqual(view.ES.cash.wallets.map(row => row.staleOn), ["2026-11-30"]);
  await assert.rejects(call("accounts.previewCashCount", { wallet, on: "2026-12-05", minor: "30000" }),
    { code: "conflict", message: "Сначала пересчитайте сверку 30.11.2026." });
  const again = await count("2026-11-30", "30000", [{ category: "cafe", minor: "5000" }]);
  assert.deepEqual([again.preview.recount, again.preview.previous?.on, again.preview.spentMinor], [true, "2026-11-01", "5000"]);
  assert.equal((await again.apply()).operations, 1);
  assert.deepEqual(await outside(call), { minor: "5000", rows: [{ category: "cafe", minor: "5000" }] });
  const { counts } = await call<{ counts: { on: string; version: number; spentMinor: string; stale: boolean }[] }>("accounts.cashCounts", { wallet });
  assert.deepEqual(counts.map(row => [row.on, row.version, row.spentMinor, row.stale]), [["2026-11-01", 1, "0", false], ["2026-11-30", 2, "5000", false]]);
  const history = await call<{ versions: { on: string; version: number; spentMinor: string }[] }>("accounts.cashCountHistory", { wallet });
  assert.deepEqual(history.versions.map(row => [row.on, row.version, row.spentMinor]), [["2026-11-30", 1, "0"]]);
  // Before an earlier count too: only the last count can be counted again.
  await load(["atm3,2026-10-20,-10.00,EUR,Ret. efectivo a debito con tarj. en cajero. aut."]);
  await assert.rejects(call("accounts.confirmCash", { operation: { account: es, id: "atm3" }, recount: true }),
    { code: "conflict", message: "Операция 20.10.2026 — до сверки 01.11.2026: пересчитать можно только последнюю сверку; отметьте её «Не наличные»." });
  // «Не наличные» changes nothing in the wallet: allowed in a counted period.
  assert.deepEqual(await call("accounts.dismissCash", { operation: { account: es, id: "atm3" } }), { changed: true });
});
