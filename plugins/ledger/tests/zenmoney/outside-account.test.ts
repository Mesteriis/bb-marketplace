// Small slice 20 (the owner's decision of 10.12.2026): money from the owner's own ZenMoney account that is not bound in
// Ledger (a cash wallet) — asked once per such account, then counted by the answer. «Свои деньги вне Ledger»: a transfer
// from own money, neither income nor spending of the budget; «Чужой счёт»: income or spending as usual. Operations that
// already came change only by the owner's preview and confirmation; the Spanish taxes are untouched. Synthetic data only.
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { tx } from "./fake.ts";
import { zenmoneyServer } from "./server-fixture.ts";

type View = { decisions: { key: string; kind: string; account: string | null; accountTitle: string | null; reason: string | null }[];
  accounts: { id: string; outside: "own" | "foreign" | null }[] };

/** BBVA bound; 40 € from the cash wallet «Кошелёк» (never bound) to BBVA on 05.11.2026. */
async function stand(t: TestContext) {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-09T10:00:00Z") });
  const env = await zenmoneyServer(t);
  await env.connect();
  await env.call("zenmoney.sync");
  // Fix 1 of the current-balance task: the first sync made a Ledger wallet for «Кошелёк»; the owner unbound it — it is
  // never made again, and money from or to it asks «чей это счёт» (small slice 20) as before.
  await env.call("zenmoney.map", { zmAccount: "zm-cash", account: null });
  await env.call("zenmoney.map", { zmAccount: "zm-bbva", account: env.accounts.bbva });
  env.zm.transaction({ id: tx("40"), date: "2026-11-05", income: 40, outcome: 40, incomeAccount: "zm-bbva", outcomeAccount: "zm-cash",
    incomeInstrument: 3, outcomeInstrument: 3 });
  assert.equal((await env.call<{ decisions: number }>("zenmoney.sync")).decisions, 1);
  const view = () => env.call<View>("zenmoney.view");
  const sphere = async (id: string) => (await env.call<{ rows: { id: string; sphere: string }[] }>("personal.operations", {})).rows.find(row => row.id === id)?.sphere;
  const income = async (month: string) => (await env.call<{ ES: { income: { actualMinor: string } } }>("budget.month", { month })).ES.income.actualMinor;
  return { ...env, view, sphere, income };
}
const question = { key: "outside:zm-cash", kind: "outside", account: null, accountTitle: "Кошелёк",
  reason: "Перевод со счёта ZenMoney «Кошелёк», который не привязан к счёту Ledger: это ваши деньги вне Ledger или чужой счёт?" };

test("срез 20: первый перевод с непривязанного счёта ZenMoney — один вопрос про этот счёт; до ответа операция считается как сейчас (доход 40,00 €)", async t => {
  const s = await stand(t);
  assert.deepEqual((await s.view()).decisions.filter(row => row.kind === "outside").map(row => ({ key: row.key, kind: row.kind, account: row.account,
    accountTitle: row.accountTitle, reason: row.reason })), [question]);
  assert.equal(await s.sphere(`zm:${tx("40")}:in`), "personal");
  assert.equal(await s.income("2026-11"), "4000");
  // A second transfer from the same account: still one question.
  s.zm.transaction({ id: tx("41"), date: "2026-11-20", income: 15, outcome: 15, incomeAccount: "zm-bbva", outcomeAccount: "zm-cash", incomeInstrument: 3, outcomeInstrument: 3 });
  // The sync that brought the question said «требует решения 1» (the stand's own sync); this one adds none.
  assert.equal((await s.call<{ decisions: number }>("zenmoney.sync")).decisions, 0);
  assert.equal((await s.view()).decisions.filter(row => row.kind === "outside").length, 1);
});

test("срез 20: ответ «свои деньги» — прежние операции не меняются без предпросмотра; предпросмотр по месяцам, подтверждение; новые — сразу перевод", async t => {
  const s = await stand(t);
  await s.call("zenmoney.answerOutside", { zmAccount: "zm-cash", answer: "own" });
  assert.equal((await s.view()).decisions.filter(row => row.kind === "outside").length, 0);
  assert.deepEqual((await s.view()).accounts.find(row => row.id === "zm-cash")?.outside, "own");
  // Nothing changes by itself.
  assert.deepEqual([await s.sphere(`zm:${tx("40")}:in`), await s.income("2026-11")], ["personal", "4000"]);
  const preview = await s.call<{ operations: number; months: unknown[]; token: string }>("zenmoney.previewOutside", { zmAccount: "zm-cash" });
  assert.deepEqual([preview.operations, preview.months], [1, [{ month: "2026-11", currency: "EUR", count: 1, inMinor: "4000", outMinor: "0" }]]);
  await assert.rejects(s.call("zenmoney.applyOutside", { zmAccount: "zm-cash", confirmation: "0".repeat(64) }), { code: "conflict" });
  assert.deepEqual(await s.call("zenmoney.applyOutside", { zmAccount: "zm-cash", confirmation: preview.token }), { changed: 1 });
  assert.deepEqual([await s.sphere(`zm:${tx("40")}:in`), await s.income("2026-11")], ["transfer", "0"]);
  // A new one from the wallet after the answer: a transfer at once.
  s.zm.transaction({ id: tx("42"), date: "2026-12-02", income: 25, outcome: 25, incomeAccount: "zm-bbva", outcomeAccount: "zm-cash", incomeInstrument: 3, outcomeInstrument: 3 });
  await s.call("zenmoney.sync");
  assert.deepEqual([await s.sphere(`zm:${tx("42")}:in`), await s.income("2026-12")], ["transfer", "0"]);
  // Nothing left to apply.
  assert.equal((await s.call<{ operations: number }>("zenmoney.previewOutside", { zmAccount: "zm-cash" })).operations, 0);
});

test("срез 20: ответ «чужой счёт» — как сейчас (доход), вопрос снят; ответ можно изменить", async t => {
  const s = await stand(t);
  await s.call("zenmoney.answerOutside", { zmAccount: "zm-cash", answer: "foreign" });
  assert.equal((await s.view()).decisions.filter(row => row.kind === "outside").length, 0);
  s.zm.transaction({ id: tx("43"), date: "2026-12-03", income: 10, outcome: 10, incomeAccount: "zm-bbva", outcomeAccount: "zm-cash", incomeInstrument: 3, outcomeInstrument: 3 });
  await s.call("zenmoney.sync");
  assert.deepEqual([await s.sphere(`zm:${tx("43")}:in`), await s.income("2026-12")], ["personal", "1000"]);
  await s.call("zenmoney.answerOutside", { zmAccount: "zm-cash", answer: "own" });
  assert.equal((await s.call<{ operations: number }>("zenmoney.previewOutside", { zmAccount: "zm-cash" })).operations, 2);
});

test("срез 20: привязка счёта ZenMoney к Ledger снимает вопрос — дальше обычный перевод между счетами", async t => {
  const s = await stand(t);
  assert.equal((await s.view()).decisions.filter(row => row.kind === "outside").length, 1);
  await s.call("zenmoney.map", { zmAccount: "zm-cash", account: s.accounts.revolut });
  assert.equal((await s.view()).decisions.filter(row => row.kind === "outside").length, 0);
});

test("срез 20: на налоги Испании ответ не влияет — 303 и IRPF до и после ответа и подтверждения побайтно те же", async t => {
  const s = await stand(t);
  const taxes = async () => JSON.stringify(await Promise.all([s.call("spainTax.quarter", { year: 2026, quarter: 4 }), s.call("irpf.annual", { year: 2026 }),
    s.call("irpf.deductions", { year: 2026 })]));
  const before = await taxes();
  await s.call("zenmoney.answerOutside", { zmAccount: "zm-cash", answer: "own" });
  const preview = await s.call<{ token: string }>("zenmoney.previewOutside", { zmAccount: "zm-cash" });
  await s.call("zenmoney.applyOutside", { zmAccount: "zm-cash", confirmation: preview.token });
  assert.equal(await taxes(), before);
});
