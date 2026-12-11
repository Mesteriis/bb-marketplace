// Ход 2, п. 3 (review-small-17-r2): small slice 17's category guard on a synced account. In a group of one sum whose
// operations carry different ZenMoney tags, a nameless operation's pair is «sure» only by the day window (`plainWindow`),
// not by alike descriptions — so the alignment's choice by day and key order must stay a question, as a named operation's
// weak pair does. Transfer sides keep their pairs. Literals: seed 217 of `plausible-history.ts`. Synthetic data only.
import assert from "node:assert/strict";
import { test } from "node:test";
import { pairStatements, type ZenmoneySide } from "../../src/core/zenmoney/match.ts";
import { plausibleHistory } from "./plausible-history.ts";

const side = (key: string, date: string, text: string, tags: string[]): ZenmoneySide =>
  ({ key, date, minor: "-39900", currency: "RUB", text, synced: true, tags });
const row = (id: string, date: string, description = "Card payment RU") => ({ id, date, minor: "-39900", currency: "RUB", description });
const plain = (result: ReturnType<typeof pairStatements>) => ({ pairs: [...result.pairs].sort(), doubts: [...result.doubts].sort() });

test("seed 217: безымянная «Оплата 03.11» (подписки) и «МТС» (телефон) в один день, строки 03.11 и 04.11 — обе вопросы", () => {
  const result = pairStatements([side("z16", "2026-11-03", "МТС", ["phone"]), side("z26", "2026-11-03", "Оплата 03.11", ["subscriptions"])],
    [row("r29", "2026-11-04"), row("r21", "2026-11-03")]);
  assert.deepEqual(plain(result), { pairs: [], doubts: [["z16", ["r21", "r29"]], ["z26", ["r21", "r29"]]] });
});

test("seed 217 генератора: пары z26 → r29 (строка МТС) больше нет", () => {
  const history = plausibleHistory(217);
  const result = pairStatements(history.sides, history.rows);
  assert.equal(result.pairs.get("z26"), undefined);
  assert.deepEqual(result.doubts.get("z26"), ["r21", "r29"]);
});

test("теги одинаковые — как прежде: выравнивание по дню и ключам", () => {
  const result = pairStatements([side("z16", "2026-11-03", "МТС", ["phone"]), side("z26", "2026-11-03", "Оплата 03.11", ["phone"])],
    [row("r29", "2026-11-04"), row("r21", "2026-11-03")]);
  assert.deepEqual(plain(result).pairs, [["z16", "r21"], ["z26", "r29"]]);
});

// Before: the nameless one took «МТС»'s own row (z26 → r29). The named sure pair is not set either: the order-keeping alignment
// prefers two pairs by the day to one sure pair — a question, not a guess.
test("строка 04.11 «МТС» — безымянная её не берёт: обе вопросы", () => {
  const result = pairStatements([side("z16", "2026-11-03", "МТС", ["phone"]), side("z26", "2026-11-03", "Оплата 03.11", ["subscriptions"])],
    [row("r29", "2026-11-04", "МТС"), row("r21", "2026-11-03")]);
  assert.deepEqual(plain(result), { pairs: [], doubts: [["z16", ["r21", "r29"]], ["z26", ["r21", "r29"]]] });
});

test("сторона перевода — исключение: пара по окну стоит и при разных тегах", () => {
  const result = pairStatements([side("z16", "2026-11-03", "МТС", ["phone"]), side("t1:out", "2026-11-03", "Перевод ZenMoney", ["subscriptions"])],
    [row("r29", "2026-11-04"), row("r21", "2026-11-03")]);
  assert.deepEqual(plain(result).pairs, [["t1:out", "r21"]]);
});
