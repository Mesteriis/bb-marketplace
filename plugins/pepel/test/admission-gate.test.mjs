import assert from "node:assert/strict";
import { test } from "node:test";
import { createAdmissionGate, guardWeights } from "../src/adapters/bb/admission-gate.ts";
import { createThreadParents } from "../src/adapters/bb/thread-parents.ts";

const RUNNING = [
  { id: "thr_a", hostId: "h1" },
  { id: "thr_b", hostId: "h1" },
];

function make(overrides = {}) {
  const warnings = [];
  const calls = { listRunning: 0 };
  const warn = (m) => warnings.push(m);
  const parents = createThreadParents({ list: async () => [], warn });
  parents.note({ id: "thr_m", parentThreadId: null });
  parents.note({ id: "thr_a", parentThreadId: "thr_m" });
  parents.note({ id: "thr_b", parentThreadId: "thr_m" });
  const gate = createAdmissionGate({
    parents,
    limit: overrides.limit ?? (() => ({ limit: 2, hostId: "h1" })),
    listRunning:
      overrides.listRunning ??
      (async () => {
        calls.listRunning += 1;
        return RUNNING;
      }),
    warn: overrides.warn ?? warn,
    weightOf: overrides.weightOf && guardWeights(overrides.weightOf, overrides.warn ?? warn),
  });
  return { gate, parents, warnings, calls };
}

const ctx = (thread, extra = {}) => ({
  attempt: "start-turn",
  thread,
  host: { id: "h1" },
  senderThreadId: null,
  initiator: "user",
  ...extra,
});
const SUB = { id: "thr_new", status: "idle", parentThreadId: "thr_m" };
const MAIN = { id: "thr_main2", status: "idle", parentThreadId: null };

test("a subthread waits when the limit of 2 is full", async () => {
  const { gate } = make();
  assert.deepEqual(await gate.decide(ctx(SUB)), { action: "wait", reason: "2 of 2 subthreads running" });
});

test("a main thread proceeds under the same full limit", async () => {
  const { gate } = make();
  assert.deepEqual(await gate.decide(ctx(MAIN)), { action: "proceed" });
});

test("a subthread proceeds when a place is free", async () => {
  const { gate } = make({ limit: () => ({ limit: 3, hostId: "h1" }) });
  assert.deepEqual(await gate.decide(ctx(SUB)), { action: "proceed" });
});

test("listRunning throwing proceeds and warns once", async () => {
  const { gate, warnings } = make({
    listRunning: async () => {
      throw new Error("boom");
    },
  });
  assert.deepEqual(await gate.decide(ctx(SUB)), { action: "proceed" });
  assert.equal(warnings.length, 1);
});

test("a listRunning that never resolves proceeds and warns once", async () => {
  const warnings = [];
  const parents = createThreadParents({ list: async () => [], warn: () => {} });
  const gate = createAdmissionGate({
    parents,
    limit: () => ({ limit: 2, hostId: "h1" }),
    listRunning: () => new Promise(() => {}),
    warn: (m) => warnings.push(m),
    timeoutMs: 20,
  });
  assert.deepEqual(await gate.decide(ctx({ id: "thr_s", status: "idle", parentThreadId: "thr_m" })), { action: "proceed" });
  assert.equal(warnings.length, 1);
});

test("listRunning resolving to a non-array proceeds and warns once", async () => {
  const { gate, warnings } = make({ listRunning: async () => ({ not: "an array" }) });
  assert.deepEqual(await gate.decide(ctx(SUB)), { action: "proceed" });
  assert.equal(warnings.length, 1);
});

test("limit() throwing proceeds and warns once", async () => {
  const { gate, warnings } = make({
    limit: () => {
      throw new Error("boom");
    },
  });
  assert.deepEqual(await gate.decide(ctx(SUB)), { action: "proceed" });
  assert.equal(warnings.length, 1);
});

test("decide records the thread from the context in the directory", async () => {
  const { gate, parents } = make();
  await gate.decide(ctx({ id: "thr_fresh", status: "idle", parentThreadId: "thr_m" }));
  assert.equal(parents.parentOf("thr_fresh"), "thr_m");
});

test("parents.note throwing does not escape decide", async () => {
  const { gate, parents, warnings } = make();
  parents.note = () => {
    throw new Error("boom");
  };
  assert.deepEqual(await gate.decide(ctx(SUB)), { action: "proceed" });
  assert.equal(warnings.length, 1);
});

test("warn throwing does not escape decide", async () => {
  const { gate } = make({
    limit: () => {
      throw new Error("boom");
    },
    warn: () => {
      throw new Error("warn boom");
    },
  });
  assert.deepEqual(await gate.decide(ctx(SUB)), { action: "proceed" });
});

const NO_COUNT_CASES = [
  ["joining a turn", SUB, { attempt: "join-turn" }, {}],
  ["an active thread", { ...SUB, status: "active" }, {}, {}],
  ["no limit", SUB, {}, { limit: () => ({ limit: null, hostId: "h1" }) }],
  ["a main thread", MAIN, {}, {}],
  ["another host", SUB, { host: { id: "h2" } }, {}],
  ["an unnamed host", SUB, { host: null }, {}],
  ["a reply from a child", SUB, { senderThreadId: "thr_kid" }, { kid: { id: "thr_kid", parentThreadId: "thr_new" } }],
  [
    "a system notice to a thread with children",
    SUB,
    { initiator: "system" },
    { kid: { id: "thr_kid", parentThreadId: "thr_new" } },
  ],
];

for (const [name, thread, extra, setup] of NO_COUNT_CASES) {
  test(`listRunning is not called for ${name}`, async () => {
    const { gate, parents, calls } = make({ limit: setup.limit });
    if (setup.kid) parents.note(setup.kid);
    assert.deepEqual(await gate.decide(ctx(thread, extra)), { action: "proceed" });
    assert.equal(calls.listRunning, 0);
  });
}

test("a zero limit lists the running threads once and waits", async () => {
  const { gate, calls } = make({ limit: () => ({ limit: 0, hostId: "h1" }) });
  assert.deepEqual(await gate.decide(ctx(SUB)), { action: "wait", reason: "0 of 0 subthreads running" });
  assert.equal(calls.listRunning, 1);
});

test("a subthread with a free place lists the running threads once", async () => {
  const { gate, calls } = make({ limit: () => ({ limit: 3, hostId: "h1" }) });
  assert.deepEqual(await gate.decide(ctx(SUB)), { action: "proceed" });
  assert.equal(calls.listRunning, 1);
});

// ---- the weight of a place (0.4, task 8) ----

test("a heavy running subthread takes two places at the gate", async () => {
  const { gate } = make({ limit: () => ({ limit: 3, hostId: "h1" }), weightOf: (id) => (id === "thr_a" ? 2 : 1) });
  assert.deepEqual(await gate.decide(ctx(SUB)), { action: "wait", reason: "3 of 3 subthreads running" });
});

test("a weight reader that throws counts every weight as one, and warns once for the whole run", async () => {
  const { gate, warnings } = make({
    limit: () => ({ limit: 3, hostId: "h1" }),
    weightOf: () => {
      throw new Error("memory unreadable");
    },
  });
  assert.deepEqual(await gate.decide(ctx(SUB)), { action: "proceed" });
  assert.deepEqual(await gate.decide(ctx(SUB)), { action: "proceed" });
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /weights/);
});

test("a weight other than two counts as one", async () => {
  const { gate } = make({ limit: () => ({ limit: 3, hostId: "h1" }), weightOf: () => 7 });
  assert.deepEqual(await gate.decide(ctx(SUB)), { action: "proceed" });
});
