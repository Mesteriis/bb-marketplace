// Tax audit of 10.12.2026, item 2: the whole scale of art. 20 LIRPF (BOE-A-2006-20764, current wording) at its borders —
// literals from the norm, not counted by the code under test.
import assert from "node:assert/strict";
import { test } from "node:test";
import { workReduction } from "../../src/core/irpf/annual.ts";

test("ст. 20 LIRPF: шкала уменьшения на границах — 14 852; 16 000; 17 673,52; 18 000; 19 747,50; иные доходы свыше 6 500", () => {
  const cases: [string, string, string][] = [
    ["1000000", "0", "730200"], ["1485200", "0", "730200"],
    // 7 302 − 1,75 × (16 000 − 14 852) = 5 293,00.
    ["1600000", "0", "529300"],
    // 7 302 − 1,75 × 2 821,52 = 2 364,34 = the second step's start.
    ["1767352", "0", "236434"],
    // 2 364,34 − 1,14 × (18 000 − 17 673,52) = 1 992,15.
    ["1800000", "0", "199215"],
    ["1974750", "0", "0"],
    // Net work income below the reduction: the balance cannot be negative.
    ["500000", "0", "500000"],
    ["1000000", "650000", "730200"], ["1000000", "650001", "0"],
  ];
  assert.deepEqual(cases.map(([net, other]) => workReduction(BigInt(net), BigInt(other)).toString()), cases.map(row => row[2]));
});
