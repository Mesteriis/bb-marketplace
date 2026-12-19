import assert from "node:assert/strict";
import { test } from "node:test";
import { decideAdmission, waitReason } from "../src/core/admission.ts";

const DIRECTORY = {
  thr_s: "thr_m",
  thr_a: "thr_m",
  thr_b: "thr_m",
  thr_m: null,
};

function input(over = {}, directory = DIRECTORY) {
  return {
    attempt: "start-turn",
    thread: { id: "thr_s", status: "idle", parentThreadId: "thr_m" },
    hostId: "host_a",
    limitHostId: "host_a",
    limit: 2,
    senderThreadId: null,
    initiator: "agent",
    running: [],
    parentOf: (id) => directory[id],
    hasChildren: () => false,
    ...over,
  };
}

const onA = (...ids) => ids.map((id) => ({ id, hostId: "host_a" }));

test("a joining attempt proceeds", () => {
  assert.deepEqual(
    decideAdmission(input({ attempt: "join-turn", running: onA("thr_a", "thr_b") })),
    { action: "proceed", why: "joining" },
  );
});

test("an active thread proceeds as joining", () => {
  assert.deepEqual(
    decideAdmission(input({ thread: { id: "thr_s", status: "active", parentThreadId: "thr_m" }, running: onA("thr_a", "thr_b") })),
    { action: "proceed", why: "joining" },
  );
});

test("a starting thread proceeds as joining", () => {
  assert.deepEqual(
    decideAdmission(input({ thread: { id: "thr_s", status: "starting", parentThreadId: "thr_m" }, running: onA("thr_a", "thr_b") })),
    { action: "proceed", why: "joining" },
  );
});

test("an unknown limit proceeds", () => {
  assert.deepEqual(decideAdmission(input({ limit: null })), { action: "proceed", why: "no-limit" });
});

test("a main thread proceeds", () => {
  assert.deepEqual(
    decideAdmission(input({ thread: { id: "thr_s", status: "idle", parentThreadId: null }, running: onA("thr_a", "thr_b") })),
    { action: "proceed", why: "main" },
  );
});

test("another host proceeds", () => {
  assert.deepEqual(
    decideAdmission(input({ hostId: "host_b", running: onA("thr_a", "thr_b") })),
    { action: "proceed", why: "other-host" },
  );
});

test("an unnamed host proceeds", () => {
  assert.deepEqual(
    decideAdmission(input({ hostId: null, running: onA("thr_a", "thr_b") })),
    { action: "proceed", why: "other-host" },
  );
});

test("a reply from a direct child proceeds", () => {
  const directory = { ...DIRECTORY, thr_m2: "thr_root", thr_x: "thr_m2" };
  assert.deepEqual(
    decideAdmission(input({
      thread: { id: "thr_m2", status: "idle", parentThreadId: "thr_root" },
      senderThreadId: "thr_x",
      running: onA("thr_a", "thr_b"),
    }, directory)),
    { action: "proceed", why: "child-reply" },
  );
});

test("a message from a thread that is not a child waits", () => {
  const directory = { ...DIRECTORY, thr_m2: "thr_root", thr_x: "thr_other" };
  assert.deepEqual(
    decideAdmission(input({
      thread: { id: "thr_m2", status: "idle", parentThreadId: "thr_root" },
      senderThreadId: "thr_x",
      running: onA("thr_a", "thr_b"),
    }, directory)),
    { action: "wait", cause: "limit", running: 2, limit: 2 },
  );
});

test("a mixed sender waits", () => {
  const out = decideAdmission(input({ senderThreadId: "mixed", running: onA("thr_a", "thr_b") }));
  assert.equal(out.action, "wait");
  assert.equal(out.cause, "limit");
  assert.equal(out.running, 2);
});

test("a system notice to a thread with children proceeds", () => {
  assert.deepEqual(
    decideAdmission(input({ initiator: "system", hasChildren: (id) => id === "thr_s", running: onA("thr_a", "thr_b") })),
    { action: "proceed", why: "child-notice" },
  );
});

test("a system message to a thread without children waits", () => {
  assert.equal(
    decideAdmission(input({ initiator: "system", running: onA("thr_a", "thr_b") })).action,
    "wait",
  );
});

test("one running subthread under the limit leaves room", () => {
  assert.deepEqual(decideAdmission(input({ running: onA("thr_a") })), { action: "proceed", why: "free" });
});

test("a running main thread is not counted", () => {
  assert.deepEqual(decideAdmission(input({ running: onA("thr_a", "thr_m") })), { action: "proceed", why: "free" });
});

test("a running thread unknown to the directory is a subthread", () => {
  assert.deepEqual(
    decideAdmission(input({ running: onA("thr_a", "thr_u") })),
    { action: "wait", cause: "limit", running: 2, limit: 2 },
  );
});

test("running subthreads on another host are not counted", () => {
  assert.deepEqual(
    decideAdmission(input({ running: [{ id: "thr_a", hostId: "host_b" }, { id: "thr_b", hostId: "host_b" }] })),
    { action: "proceed", why: "free" },
  );
});

test("the target thread itself is not counted", () => {
  assert.deepEqual(
    decideAdmission(input({ limit: 1, running: onA("thr_s") })),
    { action: "proceed", why: "free" },
  );
});

test("a zero limit makes everyone wait", () => {
  assert.deepEqual(decideAdmission(input({ limit: 0 })), { action: "wait", cause: "limit", running: 0, limit: 0 });
});

test("the wait reason names the limit", () => {
  assert.equal(waitReason({ action: "wait", cause: "limit", running: 4, limit: 4 }), "4 of 4 subthreads running");
  assert.equal(
    waitReason({ action: "wait", cause: "share", familyRunning: 2, share: 2 }),
    "2 of 2 places of this main thread used; a free place is kept for another",
  );
});

test("an unknown limit host proceeds as other-host", () => {
  assert.deepEqual(
    decideAdmission(input({ limitHostId: null, running: onA("thr_a", "thr_b") })),
    { action: "proceed", why: "other-host" },
  );
});

test("a running entry without a host is not counted", () => {
  assert.deepEqual(
    decideAdmission(input({ running: [{ id: "thr_a", hostId: null }, { id: "thr_b", hostId: "host_a" }] })),
    { action: "proceed", why: "free" },
  );
});

// ---- families (slice 2) ----

const FAMILY_DIRECTORY = {
  thr_m1: null, thr_m2: null, thr_m3: null, thr_g: null,
  thr_a1: "thr_m1", thr_a2: "thr_m1", thr_a3: "thr_m1", thr_a4: "thr_m1",
  thr_b1: "thr_m2", thr_c1: "thr_m3", thr_g1: "thr_g",
};
const ROOTS = {
  thr_a1: "thr_m1", thr_a2: "thr_m1", thr_a3: "thr_m1", thr_a4: "thr_m1",
  thr_b1: "thr_m2", thr_c1: "thr_m3", thr_g1: "thr_g",
};

function fam({ thread, running = [], waiting = [], limit = 4, priorities = {}, rootOf }) {
  return decideAdmission(input({
    thread: { id: thread, status: "idle", parentThreadId: FAMILY_DIRECTORY[thread] },
    limit,
    running: onA(...running),
    families: {
      rootOf: rootOf ?? ((id) => ROOTS[id]),
      priorityOf: (root) => priorities[root] ?? (root === "thr_g" ? "background" : "normal"),
      waiting,
    },
  }, FAMILY_DIRECTORY));
}

test("a family alone in the queue owns the whole limit", () => {
  assert.deepEqual(fam({ thread: "thr_a3", running: ["thr_a1", "thr_a2"] }), { action: "proceed", why: "free" });
});

test("a family at its share borrows when another family is active but nobody waits", () => {
  assert.deepEqual(
    fam({ thread: "thr_a3", running: ["thr_a1", "thr_a2", "thr_b1"], limit: 4 }),
    { action: "proceed", why: "lent" },
  );
});

test("a family at its share waits while another family under its share is held", () => {
  assert.deepEqual(
    fam({ thread: "thr_a3", running: ["thr_a1", "thr_a2"], waiting: ["thr_b1"] }),
    { action: "wait", cause: "share", familyRunning: 2, share: 2 },
  );
});

test("a waiting thread of the same family does not hold the place", () => {
  assert.deepEqual(
    fam({ thread: "thr_a3", running: ["thr_a1", "thr_a2", "thr_b1"], waiting: ["thr_a4"] }),
    { action: "proceed", why: "lent" },
  );
});

test("the asking thread is not counted among the waiting", () => {
  assert.deepEqual(
    fam({ thread: "thr_a3", running: ["thr_a1", "thr_a2", "thr_b1"], waiting: ["thr_a3"] }),
    { action: "proceed", why: "lent" },
  );
});

test("a waiting thread that is also running is not waiting", () => {
  assert.deepEqual(
    fam({ thread: "thr_a3", running: ["thr_a1", "thr_a2", "thr_b1"], waiting: ["thr_b1"] }),
    { action: "proceed", why: "lent" },
  );
});

test("a family under its share proceeds as free", () => {
  assert.deepEqual(
    fam({ thread: "thr_b1", running: ["thr_a1", "thr_a2", "thr_a3"] }),
    { action: "proceed", why: "free" },
  );
});

test("a full limit waits with the limit cause whatever the shares", () => {
  assert.deepEqual(
    fam({ thread: "thr_b1", running: ["thr_a1", "thr_a2", "thr_a3", "thr_a4"] }),
    { action: "wait", cause: "limit", running: 4, limit: 4 },
  );
});

test("a background family with nobody waiting borrows a place", () => {
  assert.deepEqual(fam({ thread: "thr_g1", running: ["thr_a1"] }), { action: "proceed", why: "lent" });
});

test("a background family waits while a family under its share is held; its share is 0", () => {
  assert.deepEqual(
    fam({ thread: "thr_g1", running: ["thr_a1"], waiting: ["thr_b1"] }),
    { action: "wait", cause: "share", familyRunning: 0, share: 0 },
  );
});

test("a high priority family has the larger share", () => {
  assert.deepEqual(
    fam({ thread: "thr_a2", running: ["thr_a1", "thr_b1"], priorities: { thr_m1: "high" } }),
    { action: "proceed", why: "free" },
  );
});

test("a family left with no share waits for the held family and is never blocked forever", () => {
  assert.deepEqual(
    fam({ thread: "thr_c1", running: ["thr_b1"], waiting: ["thr_a1"], limit: 2 }),
    { action: "wait", cause: "share", familyRunning: 0, share: 0 },
  );
  assert.deepEqual(
    fam({ thread: "thr_c1", running: ["thr_b1"], limit: 2 }),
    { action: "proceed", why: "free" },
  );
});

test("a thread among its own waiting peers still proceeds when under its share", () => {
  assert.deepEqual(
    fam({ thread: "thr_a1", running: ["thr_b1"], waiting: ["thr_a1", "thr_c1"], limit: 2 }),
    { action: "proceed", why: "free" },
  );
});

test("threads with an unknown root take no part in shares", () => {
  assert.deepEqual(
    fam({ thread: "thr_a3", running: ["thr_a1", "thr_a2"], waiting: ["thr_b1"], rootOf: () => undefined }),
    { action: "proceed", why: "free" },
  );
});

test("a running thread with an unknown root still counts against the limit", () => {
  assert.deepEqual(
    fam({ thread: "thr_a3", running: ["thr_a1", "thr_a2"], limit: 2, rootOf: () => undefined }),
    { action: "wait", cause: "limit", running: 2, limit: 2 },
  );
});

// ---- the weight of a place (0.4, task 8) ----

const weights = (heavy) => (id) => (heavy.includes(id) ? 2 : 1);

test("a heavy subthread takes two places of the limit", () => {
  assert.deepEqual(
    decideAdmission(input({ limit: 4, running: onA("thr_a1", "thr_a2", "thr_b1"), weightOf: weights(["thr_a1"]) }, FAMILY_DIRECTORY)),
    { action: "wait", cause: "limit", running: 4, limit: 4 },
  );
});

test("a free place is a place for a new subthread, whatever the others weigh", () => {
  assert.deepEqual(
    decideAdmission(input({ limit: 4, running: onA("thr_a1", "thr_a2"), weightOf: weights(["thr_a1"]) }, FAMILY_DIRECTORY)),
    { action: "proceed", why: "free" },
  );
});

test("the thread that asks weighs one even when it is marked heavy", () => {
  assert.deepEqual(
    decideAdmission(input({ limit: 3, thread: { id: "thr_a1", status: "idle", parentThreadId: "thr_m1" }, running: onA("thr_a2", "thr_b1"), weightOf: weights(["thr_a1"]) }, FAMILY_DIRECTORY)),
    { action: "proceed", why: "free" },
  );
});

test("weight only counts running subthreads, so a sum above the limit just makes new ones wait", () => {
  assert.deepEqual(
    decideAdmission(input({ limit: 2, running: onA("thr_a1", "thr_a2"), weightOf: weights(["thr_a1", "thr_a2"]) }, FAMILY_DIRECTORY)),
    { action: "wait", cause: "limit", running: 4, limit: 2 },
  );
});

test("a family's running count is the sum of its subthreads' weights", () => {
  const withWeight = (heavy) =>
    decideAdmission(input({
      thread: { id: "thr_a2", status: "idle", parentThreadId: "thr_m1" },
      limit: 4,
      running: onA("thr_a1"),
      weightOf: weights(heavy),
      families: { rootOf: (id) => ROOTS[id], priorityOf: () => "normal", waiting: ["thr_b1"] },
    }, FAMILY_DIRECTORY));
  assert.deepEqual(withWeight([]), { action: "proceed", why: "free" });
  assert.deepEqual(withWeight(["thr_a1"]), { action: "wait", cause: "share", familyRunning: 2, share: 2 });
});

test("weightOf in a reply to its own parent or a joining turn changes nothing", () => {
  assert.deepEqual(
    decideAdmission(input({ attempt: "join-turn", limit: 1, running: onA("thr_a1"), weightOf: weights(["thr_a1"]) }, FAMILY_DIRECTORY)),
    { action: "proceed", why: "joining" },
  );
});
