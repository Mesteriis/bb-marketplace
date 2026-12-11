// Review of money pass 1 (review-money-1.md), items 1–4 and 6: the mark «свои деньги вне Ledger» goes with its operation
// (deletion in ZenMoney, a move to another Ledger account); after the wallet is bound in Ledger one mechanism counts — the
// transfer between accounts; the question names the direction; the answer line says what still waits; an account of the
// activity keeps its taxes. Synthetic data only.
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { tx } from "./fake.ts";
import { zenmoneyServer } from "./server-fixture.ts";

type View = { decisions: { key: string; kind: string; reason: string | null }[] };
type Counts = { deleted: number; problems: number; decisions: number };

/** BBVA bound to `account` (the personal BBVA by default); 40 € between the wallet «Кошелёк» (never bound) and BBVA. */
async function stand(t: TestContext, options: { toWallet?: boolean; business?: boolean } = {}) {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-09T10:00:00Z") });
  const env = await zenmoneyServer(t);
  const business = options.business ? (await env.call<{ id: string }>("accounts.create", { bank: "Banco Sintético", holder: "Синтетический Владелец",
    country: "ES", purpose: "business", kind: "current", currencies: ["EUR"],
    requisites: { scheme: "sepa", iban: "ES4421000418450200099999", bic: "BBVAESMMXXX" } })).id : null;
  await env.connect();
  await env.call("zenmoney.sync");
  // Fix 1 of the current-balance task: the first sync made a Ledger wallet for «Кошелёк»; the owner unbound it — it is
  // never made again, and money from or to it asks «чей это счёт» (small slice 20) as before.
  await env.call("zenmoney.map", { zmAccount: "zm-cash", account: null });
  await env.call("zenmoney.map", { zmAccount: "zm-bbva", account: business ?? env.accounts.bbva });
  const [from, to] = options.toWallet ? ["zm-bbva", "zm-cash"] : ["zm-cash", "zm-bbva"];
  env.zm.transaction({ id: tx("40"), date: "2026-11-05", income: 40, outcome: 40, incomeAccount: to, outcomeAccount: from, incomeInstrument: 3, outcomeInstrument: 3 });
  await env.call("zenmoney.sync");
  const sphere = async (id: string) => (await env.call<{ rows: { id: string; sphere: string }[] }>("personal.operations", {})).rows.find(row => row.id === id)?.sphere;
  const income = async (month: string) => (await env.call<{ ES: { income: { actualMinor: string } } }>("budget.month", { month })).ES.income.actualMinor;
  const own = async () => {
    await env.call("zenmoney.answerOutside", { zmAccount: "zm-cash", answer: "own" });
    const preview = await env.call<{ token: string }>("zenmoney.previewOutside", { zmAccount: "zm-cash" });
    return env.call<{ changed: number }>("zenmoney.applyOutside", { zmAccount: "zm-cash", confirmation: preview.token });
  };
  const count = (sql: string) => Number((env.db.prepare(sql).get() as { n: number }).n);
  return { ...env, business, sphere, income, own, count };
}

test("п. 1: помеченную «свои деньги» операцию ZenMoney удаляет — операция и метка уходят, проблем нет", async t => {
  const s = await stand(t);
  assert.deepEqual(await s.own(), { changed: 1 });
  s.zm.remove("transaction", tx("40"));
  const counts = await s.call<Counts>("zenmoney.sync");
  assert.deepEqual([counts.deleted, counts.problems], [1, 0]);
  assert.equal(s.count(`SELECT count(*) AS n FROM ledger_bank_operations WHERE id='zm:${tx("40")}:in'`), 0);
  assert.equal(s.count("SELECT count(*) AS n FROM ledger_zenmoney_outside_operations"), 0);
});

test("п. 1: замена счёта Ledger с переносом — помеченная операция переходит вместе с меткой и остаётся переводом", async t => {
  const s = await stand(t);
  await s.own();
  const preview = await s.call<{ movable: number; token: string }>("zenmoney.previewMove", { zmAccount: "zm-bbva", account: s.accounts.revolut });
  assert.equal(preview.movable, 1);
  await s.call("zenmoney.map", { zmAccount: "zm-bbva", account: s.accounts.revolut, move: preview.token });
  assert.equal(s.count(`SELECT count(*) AS n FROM ledger_zenmoney_outside_operations WHERE account='${s.accounts.revolut}' AND id='zm:${tx("40")}:in'`), 1);
  assert.deepEqual([await s.sphere(`zm:${tx("40")}:in`), await s.income("2026-11")], ["transfer", "0"]);
});

test("п. 1–2: кошелёк привязан к счёту Ledger → пара перевода → отклонил пару → операция снова доход (40,00 €)", async t => {
  const s = await stand(t);
  await s.own();
  await s.call("zenmoney.map", { zmAccount: "zm-cash", account: s.accounts.revolut });
  const counts = await s.call<Counts & { transfers?: number }>("zenmoney.sync");
  assert.equal(counts.problems, 0);
  assert.deepEqual([await s.sphere(`zm:${tx("40")}:in`), await s.income("2026-11")], ["transfer", "0"]);
  const pair = { from: { account: s.accounts.revolut, id: `zm:${tx("40")}:out` }, to: { account: s.accounts.bbva, id: `zm:${tx("40")}:in` } };
  // The sync confirmed it automatically: the owner returns it to the suggestions and rejects it.
  await s.call("accounts.returnTransfer", pair);
  await s.call("accounts.rejectTransfer", pair);
  assert.deepEqual([await s.sphere(`zm:${tx("40")}:in`), await s.income("2026-11")], ["personal", "4000"]);
});

test("п. 3: вопрос по направлению — «со счёта» для прихода, «на счёт» для ухода", async t => {
  const into = await stand(t);
  assert.deepEqual((await into.call<View>("zenmoney.view")).decisions.filter(row => row.kind === "outside").map(row => row.reason),
    ["Перевод со счёта ZenMoney «Кошелёк», который не привязан к счёту Ledger: это ваши деньги вне Ledger или чужой счёт?"]);
});
test("п. 3: деньги ушли на непривязанный счёт — «Перевод на счёт ZenMoney «Кошелёк»…»", async t => {
  const out = await stand(t, { toWallet: true });
  assert.deepEqual((await out.call<View>("zenmoney.view")).decisions.filter(row => row.kind === "outside").map(row => row.reason),
    ["Перевод на счёт ZenMoney «Кошелёк», который не привязан к счёту Ledger: это ваши деньги вне Ledger или чужой счёт?"]);
});

test("п. 6: счёт деятельности — метка ставится, но разметка операции, 303, IRPF года и вычеты побайтно те же", async t => {
  const s = await stand(t, { business: true });
  const taxes = async () => JSON.stringify(await Promise.all([s.call("spainTax.quarter", { year: 2026, quarter: 4 }), s.call("irpf.annual", { year: 2026 }),
    s.call("irpf.deductions", { year: 2026 })]));
  const before = await taxes();
  const label = async () => (await s.call<{ rows: { id: string; sphere: string; category: string | null }[] }>("personal.operations", { account: s.business }))
    .rows.filter(row => row.id === `zm:${tx("40")}:in`).map(row => [row.sphere, row.category]);
  const labelBefore = await label();
  assert.equal(labelBefore.length, 1);
  assert.notEqual(labelBefore[0]![0], "transfer");
  assert.deepEqual(await s.own(), { changed: 1 });
  // The activity's operation keeps its label: «свои деньги» is a transfer on a personal account only.
  assert.deepEqual(await label(), labelBefore);
  assert.equal(s.count(`SELECT count(*) AS n FROM ledger_zenmoney_outside_operations WHERE account='${s.business}'`), 1);
  assert.equal(await taxes(), before);
});

test("п. 4: сколько прежних операций ещё не изменено — после ответа, после подтверждения, после смены ответа", async t => {
  const s = await stand(t);
  const waiting = async () => (await s.call<{ accounts: { id: string; outside: string | null; outsideWaiting: number }[] }>("zenmoney.view"))
    .accounts.filter(row => row.id === "zm-cash" || row.id === "zm-bbva").map(row => [row.id, row.outside, row.outsideWaiting]);
  assert.deepEqual(await waiting(), [["zm-bbva", null, 0], ["zm-cash", null, 0]]);
  assert.deepEqual(await s.own(), { changed: 1 });
  assert.deepEqual(await waiting(), [["zm-bbva", null, 0], ["zm-cash", "own", 0]]);
  await s.call("zenmoney.answerOutside", { zmAccount: "zm-cash", answer: "foreign" });
  assert.deepEqual(await waiting(), [["zm-bbva", null, 0], ["zm-cash", "foreign", 1]]);
});
