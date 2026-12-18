import assert from "node:assert/strict";
import { test } from "node:test";
import { createDispatchHandler, createRecheck } from "../src/adapters/bb/dispatch-wiring.ts";

const context = {
  attempt: "start-turn",
  thread: { id: "thr_a", status: "idle", parentThreadId: null, extra: 1 },
  host: { id: "host_1", extra: 2 },
  senderThreadId: null,
  initiator: "user",
};

test("the handler passes only the fields the gate reads", async () => {
  const seen = [];
  const handler = createDispatchHandler({ decide: async (input) => (seen.push(input), { action: "proceed" }) }, () => {});
  await handler(context);
  assert.deepEqual(seen, [{
    attempt: "start-turn",
    thread: { id: "thr_a", status: "idle", parentThreadId: null },
    host: { id: "host_1" },
    senderThreadId: null,
    initiator: "user",
  }]);
});

test("a gate that throws, even with a throwing logger, still answers proceed", async () => {
  const handler = createDispatchHandler({ decide: async () => { throw new Error("boom"); } }, () => { throw new Error("log"); });
  assert.deepEqual(await handler(context), { action: "proceed" });
});

test("a rejected or throwing recheck is logged and never unhandled", async () => {
  const warnings = [];
  createRecheck(async () => { throw new Error("down"); }, (m) => warnings.push(m))();
  createRecheck(() => { throw new Error("sync"); }, (m) => warnings.push(m))();
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.deepEqual(warnings, ["queue recheck failed: sync", "queue recheck failed: down"]);
});
