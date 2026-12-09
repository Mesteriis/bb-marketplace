// Small slice 14, item 1: on an account ZenMoney syncs with the bank (its account has a syncID), an operation and a
// statement row of the same sum and currency on the same day — or a day apart — each the only candidate of the other in
// the whole window (−1…+7), are a sure pair whatever their descriptions (the bank's statement may be in another language).
// Further apart a description must be alike, as before; a hand-kept account keeps the question. Synthetic data only.
import assert from "node:assert/strict";
import { test } from "node:test";
import { pairStatements } from "../../src/core/zenmoney/match.ts";

const salary = (date: string, synced = true) => ({ key: "z", date, minor: "5000000", currency: "RUB", text: "Заработная плата за первую половину", synced });
const row = (id: string, date: string) => ({ id, date, minor: "5000000", currency: "RUB", description: "External bank transfer PAO Bank" });
const result = (value: ReturnType<typeof pairStatements>) => ({ pairs: Object.fromEntries(value.pairs), doubts: Object.fromEntries(value.doubts) });

test("синхронизируемый счёт: тот же день и ±1 при единственности — связь без похожести; +2 — вопрос; два кандидата — вопрос; ручной счёт — вопрос", () => {
  // Was: a question — «Заработная плата…» and «External bank transfer…» are never alike.
  assert.deepEqual(result(pairStatements([salary("2026-11-15")], [row("r", "2026-11-15")])), { pairs: { z: "r" }, doubts: {} });
  assert.deepEqual(result(pairStatements([salary("2026-11-15")], [row("r", "2026-11-16")])), { pairs: { z: "r" }, doubts: {} });
  assert.deepEqual(result(pairStatements([salary("2026-11-15")], [row("r", "2026-11-14")])), { pairs: { z: "r" }, doubts: {} });
  assert.deepEqual(result(pairStatements([salary("2026-11-15")], [row("r", "2026-11-17")])), { pairs: {}, doubts: { z: ["r"] } });
  assert.deepEqual(result(pairStatements([salary("2026-11-15")], [row("r1", "2026-11-15"), row("r2", "2026-11-20")])),
    { pairs: {}, doubts: { z: ["r1", "r2"] } });
  assert.deepEqual(result(pairStatements([salary("2026-11-15", false)], [row("r", "2026-11-15")])), { pairs: {}, doubts: { z: ["r"] } });
  // The row is another operation's only candidate too: not the only one on its side — a question for both.
  assert.deepEqual(result(pairStatements([salary("2026-11-15"), { ...salary("2026-11-12"), key: "y" }], [row("r", "2026-11-15")])),
    { pairs: {}, doubts: { y: ["r"], z: ["r"] } });
});

// The rule pairs descriptions that cannot be compared (another alphabet, as the bank's English against ZenMoney's Russian),
// not ones that say a different payee: the same alphabet and not alike, or different kinds of place, stay a question
// (review literals of earlier slices: Netflix and Spotify, «Яндекс Еда» and YANDEX.TAXI).
test("синхронизируемый счёт: явно другой получатель (тот же алфавит или другой вид места) — вопрос, не связь", () => {
  const side = (text: string) => ({ key: "z", date: "2026-11-15", minor: "-999", currency: "EUR", text, synced: true });
  const line = (description: string) => ({ id: "r", date: "2026-11-15", minor: "-999", currency: "EUR", description });
  assert.deepEqual(result(pairStatements([side("Netflix")], [line("SPOTIFY STOCKHOLM")])), { pairs: {}, doubts: { z: ["r"] } });
  assert.deepEqual(result(pairStatements([side("Яндекс Еда")], [line("YANDEX.TAXI")])), { pairs: {}, doubts: { z: ["r"] } });
  assert.deepEqual(result(pairStatements([side("Комиссия: Плата за обслуживание")], [line("Bank service payment")])), { pairs: { z: "r" }, doubts: {} });
});

// The coordinator's check of 5df41a06: where «different alphabets» ends. A Cyrillic name in Latin transliteration is the
// same name (й → y as well), a mixed description is compared by each of its parts.
test("граница алфавитов: кириллица ⇄ латиница — связь; транслит — связь; латиница ⇄ латиница с разными названиями — вопрос; смешанное — по частям", () => {
  const side = (text: string) => ({ key: "z", date: "2026-11-15", minor: "-1999", currency: "RUB", text, synced: true });
  const line = (description: string) => ({ id: "r", date: "2026-11-15", minor: "-1999", currency: "RUB", description });
  const linked = { pairs: { z: "r" }, doubts: {} };
  const asked = { pairs: {}, doubts: { z: ["r"] } };
  assert.deepEqual(result(pairStatements([side("Аренда квартиры")], [line("RENT PAYMENT")])), linked);
  assert.deepEqual(result(pairStatements([side("Яндекс Такси")], [line("YANDEX TAXI")])), linked);
  assert.deepEqual(result(pairStatements([side("Netflix")], [line("SPOTIFY")])), asked);
  // Was: a question — «wildberries» is not «vayldberriz», and «Вайлдберриз» lost its «й» before transliteration.
  assert.deepEqual(result(pairStatements([side("WILDBERRIES · Вайлдберриз Оплата")], [line("Payment in Vayldberriz MOSCOW RU")])), linked);
  // A mixed description none of whose parts is the statement's payee: a question.
  assert.deepEqual(result(pairStatements([side("OZON · Озон")], [line("Payment in Vayldberriz MOSCOW RU")])), asked);
});

test("через сервер: тот же день на синхронизируемом счёте (BBVA, syncID) — связь; на ручном (Revolut без syncID) — вопрос", async t => {
  const { zenmoneyServer } = await import("./server-fixture.ts");
  const { tx } = await import("./fake.ts");
  const env = await zenmoneyServer(t);
  await env.connect();
  await env.call("zenmoney.sync");
  await env.call("zenmoney.map", { zmAccount: "zm-bbva", account: env.accounts.bbva });
  await env.call("zenmoney.map", { zmAccount: "zm-rev-eur", account: env.accounts.revolut });
  const load = async (id: string, line: string) => {
    const content = ["id,date,amount,currency,description", line].join("\n");
    const plan = await env.call<{ token: string }>("accounts.previewImport", { id, format: "csv", content });
    await env.call("accounts.applyImport", { id, format: "csv", content, confirmation: plan.token });
  };
  await load(env.accounts.bbva, "b1,2026-11-15,500.00,EUR,External bank transfer");
  await load(env.accounts.revolut, "v1,2026-11-15,500.00,EUR,External bank transfer");
  const base = { outcome: 0, incomeInstrument: 3, outcomeInstrument: 3, payee: "Заработная плата" };
  env.zm.transaction({ ...base, id: tx("1"), date: "2026-11-15", income: 500, incomeAccount: "zm-bbva", outcomeAccount: "zm-bbva" });
  env.zm.transaction({ ...base, id: tx("2"), date: "2026-11-15", income: 500, incomeAccount: "zm-rev-eur", outcomeAccount: "zm-rev-eur" });
  const counts = await env.call<{ created: number; linked: number; decisions: number }>("zenmoney.sync");
  // Was: two questions.
  assert.deepEqual([counts.created, counts.linked, counts.decisions], [0, 1, 1]);
  const { decisions } = await env.call<{ decisions: { key: string; kind: string }[] }>("zenmoney.view");
  assert.deepEqual(decisions.map(row => [row.key, row.kind]), [[tx("2"), "duplicate"]]);
});
