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
