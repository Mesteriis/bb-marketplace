// Small slice 13, item 2: ZenMoney keeps the day of the purchase, the bank's statement the day of the posting. A statement
// row is a candidate from one day before to seven days after the ZenMoney day; a sure pair as before (alike descriptions
// and the only one on both sides, or an equal group pair by pair in date order); a nearer pair wins over a farther one.
// Literals at the edges; synthetic payees.
import assert from "node:assert/strict";
import { test } from "node:test";
import { pairStatements } from "../../src/core/zenmoney/match.ts";

const zm = (key: string, date: string, minor = "-1250", text = "Mercadona") => ({ key, date, minor, currency: "EUR", text });
const row = (id: string, date: string, minor = "-1250", description = "MERCADONA SINTESIS · Pago con tarjeta") =>
  ({ id, date, minor, currency: "EUR", description });
const result = (value: ReturnType<typeof pairStatements>) => ({ pairs: Object.fromEntries(value.pairs), doubts: Object.fromEntries(value.doubts) });

test("окно: +7 дней — пара, +8 — нет; −1 — пара, −2 — нет", () => {
  assert.deepEqual(result(pairStatements([zm("a", "2026-11-03")], [row("r", "2026-11-10")])), { pairs: { a: "r" }, doubts: {} });
  assert.deepEqual(result(pairStatements([zm("a", "2026-11-03")], [row("r", "2026-11-11")])), { pairs: {}, doubts: {} });
  assert.deepEqual(result(pairStatements([zm("a", "2026-11-03")], [row("r", "2026-11-02")])), { pairs: { a: "r" }, doubts: {} });
  assert.deepEqual(result(pairStatements([zm("a", "2026-11-03")], [row("r", "2026-11-01")])), { pairs: {}, doubts: {} });
});

test("две одинаковые покупки в разные дни и две проводки позже — попарно по порядку дат", () => {
  assert.deepEqual(result(pairStatements([zm("a", "2026-11-03"), zm("b", "2026-11-05")], [row("r2", "2026-11-08"), row("r1", "2026-11-05")])),
    { pairs: { a: "r1", b: "r2" }, doubts: {} });
});

test("одна проводка на две покупки — вопрос по обеим, не связь", () => {
  assert.deepEqual(result(pairStatements([zm("a", "2026-11-03"), zm("b", "2026-11-04")], [row("r", "2026-11-05")])),
    { pairs: {}, doubts: { a: ["r"], b: ["r"] } });
});

test("ближняя пара предпочтительнее дальней: проводки через 2 и через 6 дней — берётся ближняя, дальняя свободна", () => {
  assert.deepEqual(result(pairStatements([zm("a", "2026-11-03")], [row("near", "2026-11-05"), row("far", "2026-11-09")])),
    { pairs: { a: "near" }, doubts: {} });
});

// Item 4: a transfer between the owner's accounts or an operation without a payee has no description to compare. A sure
// pair is the only candidate on both sides within 0…+1 day with the same sum; otherwise a question.
test("перевод между своими счетами и безымянная: единственный кандидат того же дня — связь; два кандидата — вопрос", () => {
  const transfer = { key: "t1:out", date: "2026-11-03", minor: "-50000", currency: "EUR", text: "" };
  const traspaso = (id: string, date: string) => ({ id, date, minor: "-50000", currency: "EUR", description: "Traspaso a cuenta · Titular Sintético" });
  // Was: a doubt — «Перевод ZenMoney» and «Traspaso a cuenta» are never alike.
  assert.deepEqual(result(pairStatements([transfer], [traspaso("r", "2026-11-03")])), { pairs: { "t1:out": "r" }, doubts: {} });
  assert.deepEqual(result(pairStatements([transfer], [traspaso("r", "2026-11-04")])), { pairs: { "t1:out": "r" }, doubts: {} });
  assert.deepEqual(result(pairStatements([transfer], [traspaso("r1", "2026-11-03"), traspaso("r2", "2026-11-04")])),
    { pairs: {}, doubts: { "t1:out": ["r1", "r2"] } });
  // Two days later is outside 0…+1 for such an operation: a question.
  assert.deepEqual(result(pairStatements([transfer], [traspaso("r", "2026-11-05")])), { pairs: {}, doubts: { "t1:out": ["r"] } });
  const nameless = { key: "n1", date: "2026-11-10", minor: "20000", currency: "EUR", text: "" };
  const cash = (id: string) => ({ id, date: "2026-11-10", minor: "20000", currency: "EUR", description: "Ingreso en efectivo · Oficina 0001" });
  assert.deepEqual(result(pairStatements([nameless], [cash("c")])), { pairs: { n1: "c" }, doubts: {} });
  // Two nameless operations of the same day and sum, two rows: not paired by order — a question.
  assert.deepEqual(result(pairStatements([nameless, { ...nameless, key: "n2" }], [cash("c1"), cash("c2")])),
    { pairs: {}, doubts: { n1: ["c1", "c2"], n2: ["c1", "c2"] } });
});
