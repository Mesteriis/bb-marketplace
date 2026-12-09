// Small slice 16.2, the coordinator's decision on item 3 of 16.1: the label «обмен» (the owner's, a rule's) outranks a
// confirmed transfer in the effective sphere. Both are neither income nor spending — the budget's totals stay; only the
// month's exchange and the forecast's average exchange change. A transfer without the label stays a transfer. The order
// of the other strong sources (a client's payment, a salary) is untouched. Synthetic data only.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test, type TestContext } from "node:test";
import { tx } from "../zenmoney/fake.ts";
import { zenmoneyServer } from "../zenmoney/server-fixture.ts";
import { confirmByLabels } from "../../src/adapters/bb/accounts/transfers.ts";
import { exchangeHold } from "../../src/core/accounts/transfer-hold.ts";

type Key = { account: string; id: string };
type Transfers = { suggested: { from: Key; to: Key }[]; decided: { from: Key; to: Key; state: string }[] };
type Budget = Record<"ES" | "RU", { exchange: { currency: string; outMinor: string; inMinor: string; count: number } }>;
type Ops = { rows: { account: string; id: string; sphere: string }[] };

/** EUR → USD on Revolut (one country), one ZenMoney transfer: the sync confirms it, as in 16.1. */
async function confirmed(t: TestContext, payee = "Обмен валюты") {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-09T10:00:00Z") });
  const env = await zenmoneyServer(t);
  await env.connect();
  await env.call("zenmoney.sync");
  env.zm.transaction({ id: tx("7"), date: "2026-11-21", outcome: 100, outcomeAccount: "zm-rev-eur", outcomeInstrument: 3,
    income: 110, incomeAccount: "zm-rev-usd", incomeInstrument: 1, payee });
  await env.call("zenmoney.sync");
  await env.call("zenmoney.map", { zmAccount: "zm-rev-eur", account: env.accounts.revolut });
  await env.call("zenmoney.map", { zmAccount: "zm-rev-usd", account: env.accounts.revolut });
  assert.equal((await env.call<{ transfers?: number }>("zenmoney.sync")).transfers, 1);
  return env;
}
type Env = Awaited<ReturnType<typeof confirmed>>;
const out = (env: Env) => ({ account: env.accounts.revolut, id: `zm:${tx("7")}:out` });
const into = (env: Env) => ({ account: env.accounts.revolut, id: `zm:${tx("7")}:in` });
const exchangeES = async (env: Env) => (await env.call<Budget>("budget.month", { month: "2026-11" })).ES.exchange;
const spheres = async (env: Env) => (await env.call<Ops>("personal.operations", {})).rows
  .filter(row => row.id.startsWith(`zm:${tx("7")}`)).map(row => [row.id.slice(-3), row.sphere]).sort();
const totals = async (env: Env) => {
  const budget = await env.call<Record<string, unknown>>("budget.month", { month: "2026-11" });
  const { ES, RU } = budget as unknown as Record<"ES" | "RU", Record<string, unknown>>;
  const strip = (region: Record<string, unknown>) => Object.fromEntries(Object.entries(region).filter(([key]) => key !== "exchange"));
  return JSON.stringify([strip(ES), strip(RU)]);
};
const none = { currency: "EUR", outMinor: "0", inMinor: "0", count: 0 };

test("дыра A: EUR → USD подтверждён синхронизацией, правило «обмен» создано потом — операции считаются обменом, перевод остаётся подтверждённым, итоги бюджета прежние", async t => {
  const env = await confirmed(t);
  assert.deepEqual(await exchangeES(env), none);
  assert.deepEqual(await spheres(env), [["out", "transfer"], [":in", "transfer"]].sort());
  const before = await totals(env);
  const rule = randomUUID();
  await env.call("personal.createRule", { id: rule, match: { kind: "contains", text: "Обмен валюты" }, action: { sphere: "exchange" } });
  const shown = await env.call<{ token: string; count: number; excluded: unknown[] }>("personal.previewRule", { id: rule });
  assert.deepEqual([shown.count, shown.excluded], [2, []]);
  await env.call("personal.applyRule", { id: rule, confirmation: shown.token });
  assert.deepEqual(await exchangeES(env), { currency: "EUR", outMinor: "10000", inMinor: "0", count: 1 });
  assert.deepEqual(await spheres(env), [["out", "exchange"], [":in", "exchange"]].sort());
  assert.deepEqual((await env.call<Transfers>("accounts.transfers")).decided.map(row => [row.from.id, row.state]), [[`zm:${tx("7")}:out`, "confirmed"]]);
  assert.equal(await totals(env), before);
});

test("подтверждённый перевод, сторону которого владелец разметил «обмен», — обмен; другую сферу на переводе по-прежнему не поставить", async t => {
  const env = await confirmed(t, "");
  await env.call("personal.label", { operations: [out(env)], sphere: "exchange" });
  assert.deepEqual(await exchangeES(env), { currency: "EUR", outMinor: "10000", inMinor: "0", count: 1 });
  assert.deepEqual(await spheres(env), [["out", "exchange"], [":in", "transfer"]].sort());
  await assert.rejects(env.call("personal.label", { operations: [into(env)], sphere: "personal" }),
    /Перевод между своими счетами не размечается: он не доход и не расход\./u);
  // The owner's reset gives the transfer back.
  await env.call("personal.label", { operations: [out(env)], clear: true });
  assert.deepEqual(await spheres(env), [["out", "transfer"], [":in", "transfer"]].sort());
  assert.deepEqual(await exchangeES(env), none);
});

test("перевод, подтверждённый владельцем вручную, со стороной «обмен» — обмен", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-09T10:00:00Z") });
  const env = await zenmoneyServer(t);
  env.zm.transaction({ id: tx("7"), date: "2026-11-21", outcome: 100, outcomeAccount: "zm-rev-eur", outcomeInstrument: 3,
    income: 110, incomeAccount: "zm-rev-usd", incomeInstrument: 1, payee: "Обмен валюты" });
  await env.connect();
  await env.call("zenmoney.sync");
  await env.call("zenmoney.map", { zmAccount: "zm-rev-eur", account: env.accounts.revolut });
  await env.call("zenmoney.map", { zmAccount: "zm-rev-usd", account: env.accounts.revolut });
  await env.call("personal.label", { operations: [into(env)], sphere: "exchange" });
  // Held by the label (16.1); the owner confirms it as a transfer by hand — the label still makes it an exchange.
  await env.call("accounts.confirmTransfer", { from: out(env), to: into(env) });
  assert.deepEqual((await env.call<Transfers>("accounts.transfers")).decided.map(row => row.state), ["confirmed"]);
  assert.deepEqual(await spheres(env), [["out", "transfer"], [":in", "exchange"]].sort());
  // USD is not the region's own currency: the month's exchange counts only euros (as in 16.1).
  assert.deepEqual(await exchangeES(env), none);
  await env.call("personal.label", { operations: [out(env)], sphere: "exchange" });
  assert.deepEqual(await exchangeES(env), { currency: "EUR", outMinor: "10000", inMinor: "0", count: 1 });
});

// Probe 1 of 16.2 (the coordinator's, on a copy of the live base): a text rule is wider than the owner's decision — the
// owner's confirmed repayments of a credit card read like the transfers to an exchange's counterpart. A rule «обмен»
// outranks only a transfer the sync confirmed; a transfer the owner confirmed or linked stays one, and «Применить к
// прошлым» passes its sides by (`excluded: transfer`). The owner's own label «обмен» outranks a transfer of any author.
async function confirmedByOwner(t: TestContext, ruleFirst: boolean) {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-09T10:00:00Z") });
  const env = await zenmoneyServer(t);
  const rule = randomUUID();
  if (ruleFirst) await env.call("personal.createRule", { id: rule, match: { kind: "contains", text: "Погашение кредитной карты" }, action: { sphere: "exchange" } });
  env.zm.transaction({ id: tx("7"), date: "2026-11-21", outcome: 100, outcomeAccount: "zm-rev-eur", outcomeInstrument: 3,
    income: 100, incomeAccount: "zm-bbva", incomeInstrument: 3, payee: "Погашение кредитной карты" });
  await env.connect();
  await env.call("zenmoney.sync");
  // Not mapped yet: the sync confirms nothing, the owner confirms the pair by hand.
  await env.call("zenmoney.map", { zmAccount: "zm-rev-eur", account: env.accounts.revolut });
  await env.call("zenmoney.map", { zmAccount: "zm-bbva", account: env.accounts.bbva });
  const pair = { from: { account: env.accounts.revolut, id: `zm:${tx("7")}:out` }, to: { account: env.accounts.bbva, id: `zm:${tx("7")}:in` } };
  if (!ruleFirst) await env.call("accounts.confirmTransfer", pair);
  else {
    // The rule labelled both sides at the import: the sync holds the pair (16.1), the owner confirms it.
    assert.equal((await env.call<{ transfers?: number }>("zenmoney.sync")).transfers, 0);
    await env.call("accounts.confirmTransfer", pair);
  }
  const decided = (await env.call<{ decided: { state: string; author?: string }[] }>("accounts.transfers")).decided;
  assert.deepEqual(decided.map(row => row.state), ["confirmed"]);
  if (!ruleFirst) await env.call("personal.createRule", { id: rule, match: { kind: "contains", text: "Погашение кредитной карты" }, action: { sphere: "exchange" } });
  const spheresOf = async () => (await env.call<Ops>("personal.operations", {})).rows
    .filter(row => row.id.startsWith(`zm:${tx("7")}`)).map(row => [row.id.slice(-3), row.sphere]).sort();
  return { env, rule, pair, spheresOf };
}

test("проба 1: перевод подтверждён владельцем, правило «обмен» совпадает по тексту — остаётся переводом, предпросмотр его исключает", async t => {
  const { env, rule, spheresOf } = await confirmedByOwner(t, false);
  const shown = await env.call<{ token: string; count: number; excluded: unknown[] }>("personal.previewRule", { id: rule });
  assert.deepEqual([shown.count, shown.excluded], [0, [{ reason: "transfer", count: 2 }]]);
  await env.call("personal.applyRule", { id: rule, confirmation: shown.token });
  assert.deepEqual(await spheresOf(), [["out", "transfer"], [":in", "transfer"]].sort());
  assert.deepEqual((await env.call<Budget>("budget.month", { month: "2026-11" })).ES.exchange, none);
});

test("проба 1: правило «обмен» разметило стороны при импорте, владелец подтвердил перевод — перевод", async t => {
  const { env, spheresOf } = await confirmedByOwner(t, true);
  assert.deepEqual(await spheresOf(), [["out", "transfer"], [":in", "transfer"]].sort());
  assert.deepEqual((await env.call<Budget>("budget.month", { month: "2026-11" })).ES.exchange, none);
});

test("проба 1: метка владельца «обмен» на переводе, подтверждённом владельцем, — обмен", async t => {
  const { env, pair, spheresOf } = await confirmedByOwner(t, false);
  await env.call("personal.label", { operations: [pair.from], sphere: "exchange" });
  assert.deepEqual(await spheresOf(), [["out", "exchange"], [":in", "transfer"]].sort());
  assert.deepEqual((await env.call<Budget>("budget.month", { month: "2026-11" })).ES.exchange, { currency: "EUR", outMinor: "10000", inMinor: "0", count: 1 });
});

// Review of 16.2 (`review-small-16-2.md`, item 1): a rule «обмен» on credits in euros («Sent from revolut», «Ayuda
// familiar») must not make an exchange of a transfer EUR → EUR the sync confirmed. A rule outranks an automatic transfer
// only when the pair's sides are in two currencies; the owner's own «обмен» outranks any.
test("ревью 16.2: автоподтверждённый перевод EUR → EUR, правило «обмен» на поступления — остаётся переводом, обмен месяца прежний, предпросмотр его исключает", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-09T10:00:00Z") });
  const env = await zenmoneyServer(t);
  await env.connect();
  await env.call("zenmoney.sync");
  env.zm.transaction({ id: tx("7"), date: "2026-11-21", outcome: 500, outcomeAccount: "zm-rev-eur", outcomeInstrument: 3,
    income: 500, incomeAccount: "zm-bbva", incomeInstrument: 3, payee: "Sent from revolut" });
  await env.call("zenmoney.sync");
  await env.call("zenmoney.map", { zmAccount: "zm-rev-eur", account: env.accounts.revolut });
  await env.call("zenmoney.map", { zmAccount: "zm-bbva", account: env.accounts.bbva });
  assert.equal((await env.call<{ transfers?: number }>("zenmoney.sync")).transfers, 1);
  const rule = randomUUID();
  await env.call("personal.createRule", { id: rule, match: { kind: "contains", text: "Sent from revolut" }, sign: "credit", action: { sphere: "exchange" } });
  const shown = await env.call<{ token: string; count: number; excluded: unknown[] }>("personal.previewRule", { id: rule });
  assert.deepEqual([shown.count, shown.excluded], [0, [{ reason: "transfer", count: 1 }]]);
  await env.call("personal.applyRule", { id: rule, confirmation: shown.token });
  assert.deepEqual(await spheres(env), [["out", "transfer"], [":in", "transfer"]].sort());
  assert.deepEqual(await exchangeES(env), none);
  // The owner's own «обмен» still outranks it.
  await env.call("personal.label", { operations: [{ account: env.accounts.bbva, id: `zm:${tx("7")}:in` }], sphere: "exchange" });
  assert.deepEqual(await spheres(env), [["out", "transfer"], [":in", "exchange"]].sort());
  assert.deepEqual(await exchangeES(env), { currency: "EUR", outMinor: "0", inMinor: "50000", count: 1 });
});

test("ревью 16.2: правило разметило поступление при импорте, перевод EUR → EUR подтверждён, владелец меняет правило на «обмен» — перевод остаётся переводом", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-09T10:00:00Z") });
  const env = await zenmoneyServer(t);
  const rule = randomUUID();
  const body = { match: { kind: "contains", text: "Ayuda familiar" }, sign: "credit" };
  await env.call("personal.createRule", { id: rule, ...body, action: { sphere: "personal" } });
  env.zm.transaction({ id: tx("7"), date: "2026-11-21", outcome: 300, outcomeAccount: "zm-rev-eur", outcomeInstrument: 3,
    income: 300, incomeAccount: "zm-bbva", incomeInstrument: 3, payee: "Ayuda familiar" });
  await env.connect();
  await env.call("zenmoney.sync");
  await env.call("zenmoney.map", { zmAccount: "zm-rev-eur", account: env.accounts.revolut });
  await env.call("zenmoney.map", { zmAccount: "zm-bbva", account: env.accounts.bbva });
  assert.equal((await env.call<{ transfers?: number }>("zenmoney.sync")).transfers, 1);
  // The rule's own label stays on the side; changed to «обмен», it is relabelled — the transfer in one currency stays one.
  await env.call("personal.updateRule", { id: rule, ...body, action: { sphere: "exchange" } });
  assert.deepEqual(await spheres(env), [["out", "transfer"], [":in", "transfer"]].sort());
  assert.deepEqual(await exchangeES(env), none);
});

test("ревью 16.2, п. 2: сторона перевода, ставшая обменом, несёт признак transferSide; строки без него — как раньше", async t => {
  const env = await confirmed(t, "");
  const rows = async () => (await env.call<{ rows: Record<string, unknown>[] }>("personal.operations", {})).rows
    .filter(row => String(row.id).startsWith(`zm:${tx("7")}`)).map(row => [String(row.id).slice(-3), row.sphere, row.transferSide ?? null]).sort();
  assert.deepEqual(await rows(), [["out", "transfer", null], [":in", "transfer", null]].sort());
  await env.call("personal.label", { operations: [out(env)], sphere: "exchange" });
  assert.deepEqual(await rows(), [["out", "exchange", true], [":in", "transfer", null]].sort());
});

test("перевод без метки — перевод, как раньше: обмена месяца нет, правило с другой сферой перевод не трогает", async t => {
  const env = await confirmed(t);
  const rule = randomUUID();
  await env.call("personal.createRule", { id: rule, match: { kind: "contains", text: "Обмен валюты" }, action: { sphere: "personal" } });
  const shown = await env.call<{ count: number; excluded: unknown[] }>("personal.previewRule", { id: rule });
  assert.deepEqual([shown.count, shown.excluded], [0, [{ reason: "transfer", count: 2 }]]);
  assert.deepEqual(await spheres(env), [["out", "transfer"], [":in", "transfer"]].sort());
  assert.deepEqual(await exchangeES(env), none);
});

test("мелочь B: пара, которую держит метка «обмен», показывает причину на карточке", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-09T10:00:00Z") });
  const env = await zenmoneyServer(t);
  await env.connect();
  await env.call("zenmoney.sync");
  env.zm.transaction({ id: tx("7"), date: "2026-11-21", outcome: 100, outcomeAccount: "zm-rev-eur", outcomeInstrument: 3,
    income: 110, incomeAccount: "zm-rev-usd", incomeInstrument: 1 });
  await env.call("zenmoney.sync");
  await env.call("zenmoney.map", { zmAccount: "zm-rev-eur", account: env.accounts.revolut });
  await env.call("zenmoney.map", { zmAccount: "zm-rev-usd", account: env.accounts.revolut });
  await env.call("personal.label", { operations: [{ account: env.accounts.revolut, id: `zm:${tx("7")}:out` }], sphere: "exchange" });
  assert.equal((await env.call<{ transfers?: number }>("zenmoney.sync")).transfers, 0);
  const card = await env.call<{ transfers: { held?: string }[] }>("accounts.get", { id: env.accounts.revolut });
  assert.deepEqual(card.transfers.map(row => row.held), ["Размечена как обмен — решите сами."]);
});

// Item 4: an account without a country is unreachable by the data (the account's schema asks for one), the rule is the
// core's: a pair in two currencies is held unless both accounts name the same country.
test("п. 4: разные валюты — пара удерживается, если страна хоть одного счёта не указана; одна страна — подтверждается", () => {
  assert.equal(exchangeHold({ currency: "RUB", country: undefined }, { currency: "EUR", country: undefined }),
    "Обмен: разные валюты, страна счёта не указана — решите сами.");
  assert.equal(exchangeHold({ currency: "RUB", country: undefined }, { currency: "EUR", country: "ES" }),
    "Обмен: разные валюты, страна счёта не указана — решите сами.");
  assert.equal(exchangeHold({ currency: "RUB", country: "RU" }, { currency: "EUR", country: "ES" }),
    "Обмен: разные валюты на счетах разных стран — решите сами.");
  assert.equal(exchangeHold({ currency: "EUR", country: "LT" }, { currency: "USD", country: "LT" }), null);
  assert.equal(exchangeHold({ currency: "EUR", country: undefined }, { currency: "EUR", country: undefined }), null);
});

test("п. 5: без пар ZenMoney к подтверждению сферы не считаются; с парой — считаются один раз", async () => {
  let asked = 0;
  const spheres = async () => { asked++; return new Set<string>(); };
  const confirmed: unknown[] = [];
  const transfers = (pending: boolean) => ({ pendingZenmoney: () => pending, confirmZenmoney: (exchange: unknown) => { confirmed.push(exchange); return 0; } });
  assert.equal(await confirmByLabels(transfers(false), spheres), 0);
  assert.deepEqual([asked, confirmed.length], [0, 0]);
  await confirmByLabels(transfers(true), spheres);
  assert.deepEqual([asked, confirmed.length], [1, 1]);
});
