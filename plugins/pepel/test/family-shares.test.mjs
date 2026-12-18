import assert from "node:assert/strict";
import { test } from "node:test";
import { PRIORITY_WEIGHT, familyShares } from "../src/core/family-shares.ts";

const fam = (spec) => spec.map((s) => { const [root, priority] = s.split(":"); return { root, priority }; });
const check = (limit, spec, expected) =>
  assert.deepEqual(familyShares(limit, fam(spec)), new Map(Object.entries(expected)));

test("weights are 2, 1, 0", () => {
  assert.deepEqual(PRIORITY_WEIGHT, { high: 2, normal: 1, background: 0 });
});
test("8: high + two normal", () => check(8, ["thr_a:high", "thr_b:normal", "thr_c:normal"], { thr_a: 4, thr_b: 2, thr_c: 2 }));
test("8: two normal", () => check(8, ["thr_a:normal", "thr_b:normal"], { thr_a: 4, thr_b: 4 }));
test("7: two normal, smaller id gets the odd place", () => check(7, ["thr_a:normal", "thr_b:normal"], { thr_a: 4, thr_b: 3 }));
test("5: high + normal", () => check(5, ["thr_a:high", "thr_b:normal"], { thr_a: 3, thr_b: 2 }));
test("2: three normal", () => check(2, ["thr_a:normal", "thr_b:normal", "thr_c:normal"], { thr_a: 1, thr_b: 1, thr_c: 0 }));
test("2: two normal + high", () => check(2, ["thr_a:normal", "thr_b:normal", "thr_c:high"], { thr_c: 1, thr_a: 1, thr_b: 0 }));
test("8: background gets 0", () => check(8, ["thr_a:normal", "thr_g:background"], { thr_a: 8, thr_g: 0 }));
test("8: only background", () => check(8, ["thr_g:background"], { thr_g: 0 }));
test("0: limit zero", () => check(0, ["thr_a:high", "thr_b:normal"], { thr_a: 0, thr_b: 0 }));
test("3: no families", () => check(3, [], {}));
test("4: high + normal take 3 and 1", () => check(4, ["thr_a:high", "thr_b:normal"], { thr_a: 3, thr_b: 1 }));
test("3: high + two normal give each one", () => check(3, ["thr_a:high", "thr_b:normal", "thr_c:normal"], { thr_a: 1, thr_b: 1, thr_c: 1 }));
