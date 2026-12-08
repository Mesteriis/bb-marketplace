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
