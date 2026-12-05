import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { randomProfile } from "./random-set.ts";

// The calculated RPC answers of 3e82031c on seeded random synthetic profiles without manual invoices, captured with
// that commit's code (tests/settlements/random-set.ts). K1 keeps them byte for byte, except the changes the design
// names (docs/specs/2026-12-05-accounting-core-design.md, п. 4): the forecast's expected invoice receipts of Spain
// and what follows from them, and the new «Ожидаемые поступления по счетам» envelope of «Кешфлоу».
const expected = JSON.parse(readFileSync(new URL("./fixtures/answers-3e82031c.json", import.meta.url), "utf8")) as
  Record<string, Record<string, string>>;

/** Spain's income and the balances it drives; everything else of the forecast must stay. */
function withoutReceipts(answer: string) {
  const view = JSON.parse(answer);
  for (const plan of [view.ES.base, view.ES.scenario]) {
    if (!plan) continue;
    delete plan.firstDip;
    delete plan.incomeGap;
    for (const row of plan.rows) {
      for (const field of ["incomeMinor", "incomeMissing", "startMinor", "endMinor", "negative", "belowCushion"]) delete row[field];
      delete row.sources.income;
    }
  }
  return JSON.stringify(view);
}

function withoutReceivable(answer: string) {
  const view = JSON.parse(answer);
  view.spain.envelopes = view.spain.envelopes.filter((row: { id: string }) => row.id !== "receivable");
  return JSON.stringify(view);
}

for (const seed of Object.keys(expected)) {
  test(`расчётные RPC на случайном наборе ${seed} без ручных счетов — побайтно как в 3e82031c, кроме ожидаемых поступлений`, async t => {
    const { answers } = await randomProfile(t, Number(seed));
    const actual = await answers();
    for (const [call, answer] of Object.entries(expected[seed])) {
      if (call.startsWith("forecast.view")) assert.equal(withoutReceipts(actual[call]), withoutReceipts(answer), call);
      else if (call.startsWith("cashflow.view")) assert.equal(withoutReceivable(actual[call]), answer, call);
      else assert.equal(actual[call], answer, call);
    }
  });
}
