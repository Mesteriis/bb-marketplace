import test from "node:test";
import assert from "node:assert/strict";
import { PARTS, rootState } from "../src/core/settings.ts";

test("with no values every part is on", () => {
  assert.deepEqual(rootState({}), { enabled: true, off: [] });
});

test("the master switch off disables everything", () => {
  assert.deepEqual(rootState({ enabled: false }), { enabled: false, off: [] });
});

test("a part set to false lands in the off list, in declared order", () => {
  assert.deepEqual(rootState({ motion: false, shelf: false }), { enabled: true, off: ["shelf", "motion"] });
});

test("untrusted values: only a literal false switches a part off", () => {
  assert.deepEqual(rootState({ shelf: "false", menu: 0, footer: null, actions: undefined }), { enabled: true, off: [] });
  assert.deepEqual(rootState({ enabled: "no" }), { enabled: true, off: [] });
});

test("the five parts are fixed", () => {
  assert.deepEqual(Object.keys(PARTS), ["shelf", "actions", "menu", "footer", "motion"]);
});

test("the answer speed figure is on unless set to a literal false", async () => {
  const { speedEnabled } = await import("../src/core/settings.ts");
  assert.equal(speedEnabled({}), true);
  assert.equal(speedEnabled({ speed: true }), true);
  assert.equal(speedEnabled({ speed: "false" }), true);
  assert.equal(speedEnabled({ speed: false }), false);
});

test("the speed figure is not a style part and is independent of the master switch", async () => {
  const { speedEnabled } = await import("../src/core/settings.ts");
  assert.equal(Object.keys(PARTS).includes("speed"), false);
  assert.deepEqual(rootState({ speed: false }), { enabled: true, off: [] });
  assert.equal(speedEnabled({ enabled: false }), true);
});
