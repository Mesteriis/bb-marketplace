// K2b, stage 3, the guard of the owner's criterion: by cash the answers of the calculations are byte for byte those of
// 51d41733 (stages 1–2 and small slice 7) — 20 wide histories by cash, ten RPCs each (the target, model 100, deductions,
// 303 of IV 2026 and I 2027, the reconciliation of the year, the budget, the balances, the books' reconciliation and
// guard). The fixture was written by the code of 51d41733 in a temporary copy (the same histories, the same canonical form:
// random ids replaced, arrays in one order). Synthetic data.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { wideHistory } from "../books/wide-history.ts";
import { calls, canonical } from "./answers.ts";

/**
 * Tax audit item 3: by cash a note says how many expenses wait for a statement to confirm their day of payment — a note, no
 * figure; the figures are compared byte for byte as before.
 */
const paymentNote = /^Кассовый критерий \d{4}: расходов без привязанного списания/u;
const withoutPaymentNote = (value: unknown): unknown => Array.isArray(value)
  ? value.filter(item => !(typeof item === "string" && paymentNote.test(item))).map(withoutPaymentNote)
  : value && typeof value === "object" ? Object.fromEntries(Object.entries(value).map(([key, item]) => [key, withoutPaymentNote(item)])) : value;
const fixture = JSON.parse(readFileSync(new URL("./fixtures/cash-51d41733.json", import.meta.url), "utf8")) as Record<string, Record<string, unknown>>;

test("K2b, этап 3: по кассе ответы расчётов побайтно как в 51d41733 (20 историй, 10 RPC)", { timeout: 3_600_000 }, async t => {
  assert.equal(Object.keys(fixture).length, 20);
  for (const seed of Object.keys(fixture)) await t.test(`история ${seed}`, async t => {
    const history = await wideHistory(t, Number(seed), "cash");
    for (const [method, input] of calls) {
      const key = `${method} ${JSON.stringify(input)}`;
      assert.equal(JSON.stringify(withoutPaymentNote(canonical(await history.call(method, input)))), JSON.stringify(fixture[seed][key]), `история ${seed}: ${key}`);
    }
  });
});
