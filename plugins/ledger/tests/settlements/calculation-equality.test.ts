import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { randomProfile } from "./random-set.ts";

// The calculated RPC answers of 3e82031c on seeded random synthetic profiles without manual invoices, captured with
// that commit's code (tests/settlements/random-set.ts). K1 keeps them byte for byte.
const expected = JSON.parse(readFileSync(new URL("./fixtures/answers-3e82031c.json", import.meta.url), "utf8")) as
  Record<string, Record<string, string>>;

for (const seed of Object.keys(expected)) {
  test(`расчётные RPC на случайном наборе ${seed} без ручных счетов — побайтно как в 3e82031c`, async t => {
    const { answers } = await randomProfile(t, Number(seed));
    const actual = await answers();
    for (const [call, answer] of Object.entries(expected[seed])) assert.equal(actual[call], answer, call);
  });
}
