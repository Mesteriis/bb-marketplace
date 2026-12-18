import assert from "node:assert/strict";
import { test } from "node:test";
import { createFamilies } from "../src/adapters/bb/families.ts";
import { createWaiting } from "../src/adapters/bb/waiting.ts";

test("forgetting a thread cleans the waiting set even when the priority write throws", () => {
  const waiting = createWaiting("makosh-pepel");
  waiting.queued({ id: "q1", threadId: "thr_m", waitingOn: { kind: "plugin", pluginId: "makosh-pepel" } });
  const priorities = { get: () => "normal", set() {}, forget() { throw new Error("database is locked"); } };
  const families = createFamilies({ parents: { parentOf: () => null, rootOf: (id) => id }, priorities, waiting });
  assert.throws(() => families.forget("thr_m"), /database is locked/);
  assert.deepEqual(waiting.threads(), []);
});
