// FX income changes no answer for data in EUR: the answers of the calculations are byte for byte those of d30a2444 (origin/main, K2) — 10
// wide histories by cash and 10 by devengo, ten RPCs each (the target, model 100, deductions, 303 of two quarters, the
// reconciliation of the year, the budget, the balances, the books' reconciliation and guard). The fixture was written by
// the code of d30a2444 in a temporary copy, in the canonical form of tests/k2b-3/answers.ts. Synthetic data.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { wideHistory } from "../books/wide-history.ts";
import { calls, canonical } from "../k2b-3/answers.ts";

/**
 * Tax audit item 3: by cash (the criterion not set counts as cash) a note says how many expenses wait for a statement to
 * confirm their day of payment — a note, no figure; the figures are compared byte for byte as before.
 */
const paymentNote = /^Кассовый критерий \d{4}: расходов без привязанного списания/u;
const withoutPaymentNote = (value: unknown): unknown => Array.isArray(value)
  ? value.filter(item => !(typeof item === "string" && paymentNote.test(item))).map(withoutPaymentNote)
  : value && typeof value === "object" ? Object.fromEntries(Object.entries(value).map(([key, item]) => [key, withoutPaymentNote(item)])) : value;
const fixture = JSON.parse(readFileSync(new URL("./fixtures/calc-d30a2444.json", import.meta.url), "utf8")) as Record<string, Record<string, unknown>>;

test("Доход в валюте: ответы расчётов побайтно как в d30a2444 (10 историй по кассе, 10 при начислении, 10 RPC)", { timeout: 3_600_000 }, async t => {
  assert.equal(Object.keys(fixture).length, 20);
  for (const key of Object.keys(fixture)) await t.test(`история ${key}`, async t => {
    const [criterion, seed] = key.split(":");
    const history = await wideHistory(t, Number(seed), criterion as "cash" | "accrual");
    for (const [method, input] of calls) {
      const name = `${method} ${JSON.stringify(input)}`;
      assert.equal(JSON.stringify(withoutPaymentNote(canonical(await history.call(method, input)))), JSON.stringify(fixture[key][name]), `история ${key}: ${name}`);
    }
  });
});
