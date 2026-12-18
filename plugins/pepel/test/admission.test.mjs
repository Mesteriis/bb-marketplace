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
    { action: "wait", running: 2, limit: 2 },
  );
});

test("a mixed sender waits", () => {
  const out = decideAdmission(input({ senderThreadId: "mixed", running: onA("thr_a", "thr_b") }));
  assert.equal(out.action, "wait");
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
    { action: "wait", running: 2, limit: 2 },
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
  assert.deepEqual(decideAdmission(input({ limit: 0 })), { action: "wait", running: 0, limit: 0 });
});

test("the wait reason names the limit", () => {
  assert.equal(waitReason(3), "3 of 3 subthreads running");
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
