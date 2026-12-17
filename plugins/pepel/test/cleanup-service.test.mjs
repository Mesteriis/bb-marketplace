import assert from "node:assert/strict";
import { test } from "node:test";
import { createCleanupService } from "../src/adapters/bb/cleanup-service.ts";

const row = (kind, id, over = {}) => ({
  id, kind, title: id, detail: null, bytes: 10, preselected: false, skipped: null, fingerprint: "v1", ...over,
});

/** A source over a mutable list of rows; records what it was asked to remove. */
function source(kind, rows) {
  const state = { rows, applied: [], collects: 0, fail: null, result: { ok: true, detail: null } };
  return {
    state,
    source: {
      kind,
      async collect() {
        state.collects += 1;
        if (state.fail !== null) throw state.fail;
        return { kind, unavailable: null, rows: state.rows };
      },
      async apply(entry) {
        state.applied.push(entry.id);
        return state.result;
      },
    },
  };
}

function setup() {
  const images = source("docker-images", [row("docker-images", "image:a"), row("docker-images", "image:b")]);
  const terminals = source("terminals", [row("terminals", "terminal:t1")]);
  const clock = { now: 1_000_000 };
  const logs = [];
  const ids = ["11111111-1111-4111-8111-111111111111", "22222222-2222-4222-8222-222222222222", "33333333-3333-4333-8333-333333333333"];
  const service = createCleanupService({
    sources: [images.source, terminals.source],
    now: () => clock.now,
    newId: () => ids.shift(),
    info: (message) => logs.push(message),
  });
  return { service, images, terminals, clock, logs };
}

test("a plan lists every kind and lives two minutes", async () => {
  const { service } = setup();
  const plan = await service.plan();
  assert.equal(plan.planId, "11111111-1111-4111-8111-111111111111");
  assert.equal(plan.expiresAt, 1_000_000 + 120_000);
  assert.deepEqual(plan.reports.map((report) => [report.kind, report.rows.map((entry) => entry.id)]), [
    ["docker-images", ["image:a", "image:b"]],
    ["terminals", ["terminal:t1"]],
  ]);
});

test("applying removes only the ticked rows, through their own source", async () => {
  const { service, images, terminals, logs } = setup();
  const plan = await service.plan();
  const outcome = await service.apply(plan.planId, ["image:b", "terminal:t1"]);
  assert.deepEqual(outcome, {
    expired: false,
    results: [{ id: "image:b", ok: true, detail: null }, { id: "terminal:t1", ok: true, detail: null }],
    stale: [],
  });
  assert.deepEqual([images.state.applied, terminals.state.applied], [["image:b"], ["terminal:t1"]]);
  assert.deepEqual(logs, ["cleanup applied: 2 removed, 0 failed, 0 stale"]);
});

test("a plan applies once, and not at all after two minutes or under a made-up id", async () => {
  const { service, images, clock } = setup();
  const first = await service.plan();
  await service.apply(first.planId, ["image:a"]);
  assert.deepEqual(await service.apply(first.planId, ["image:b"]), { expired: true, results: [], stale: [] });
  const second = await service.plan();
  clock.now += 120_000;
  assert.deepEqual(await service.apply(second.planId, ["image:b"]), { expired: true, results: [], stale: [] });
  assert.deepEqual(await service.apply("99999999-9999-4999-8999-999999999999", ["image:b"]), { expired: true, results: [], stale: [] });
  assert.deepEqual(images.state.applied, ["image:a"]);
});

test("a row that changed or vanished since the plan was shown is reported stale and left alone", async () => {
  const { service, images } = setup();
  const plan = await service.plan();
  images.state.rows = [row("docker-images", "image:a", { fingerprint: "v2" })];
  const outcome = await service.apply(plan.planId, ["image:a", "image:b"]);
  assert.deepEqual(outcome, { expired: false, results: [], stale: ["image:a", "image:b"] });
  assert.deepEqual(images.state.applied, []);
});

test("only the kinds with ticked rows are read again", async () => {
  const { service, images, terminals } = setup();
  const plan = await service.plan();
  await service.apply(plan.planId, ["terminal:t1"]);
  assert.deepEqual([images.state.collects, terminals.state.collects], [1, 2]);
});

test("a source that throws makes its own kind unavailable and leaves the others", async () => {
  const { service, images } = setup();
  images.state.fail = new Error("socket hang up");
  const plan = await service.plan();
  assert.deepEqual(plan.reports.map((report) => [report.kind, report.unavailable, report.rows.length]), [
    ["docker-images", "Could not be read: socket hang up", 0],
    ["terminals", null, 1],
  ]);
});

test("a failed removal is that row's result and does not stop the rest", async () => {
  const { service, images, terminals, logs } = setup();
  images.state.result = { ok: false, detail: "in use" };
  const plan = await service.plan();
  const outcome = await service.apply(plan.planId, ["image:a", "terminal:t1"]);
  assert.deepEqual(outcome.results, [{ id: "image:a", ok: false, detail: "in use" }, { id: "terminal:t1", ok: true, detail: null }]);
  assert.deepEqual(terminals.state.applied, ["terminal:t1"]);
  assert.deepEqual(logs, ["cleanup applied: 1 removed, 1 failed, 0 stale"]);
});

test("a source that throws while removing fails that row only", async () => {
  const { service, images, terminals } = setup();
  images.source.apply = async () => {
    throw new Error("EPIPE");
  };
  const plan = await service.plan();
  const outcome = await service.apply(plan.planId, ["image:a", "terminal:t1"]);
  assert.deepEqual(outcome.results, [{ id: "image:a", ok: false, detail: "EPIPE" }, { id: "terminal:t1", ok: true, detail: null }]);
  assert.deepEqual(terminals.state.applied, ["terminal:t1"]);
});

test("only the eight newest plans are kept", async () => {
  const images = source("docker-images", [row("docker-images", "image:a")]);
  let n = 0;
  const service = createCleanupService({ sources: [images.source], now: () => 5, newId: () => `plan-${(n += 1)}`, info: () => undefined });
  for (let i = 0; i < 9; i += 1) await service.plan();
  assert.equal((await service.apply("plan-1", ["image:a"])).expired, true);
  assert.equal((await service.apply("plan-9", ["image:a"])).expired, false);
});

test("a kind read more than ten seconds ago is read again before its next row", async () => {
  const { service, images, terminals, clock } = setup();
  const plan = await service.plan();
  // Removing the image takes a minute; meanwhile the terminal's thread went back to work.
  images.source.apply = async (entry) => {
    images.state.applied.push(entry.id);
    clock.now += 60_000;
    terminals.state.rows = [];
    return { ok: true, detail: null };
  };
  const outcome = await service.apply(plan.planId, ["image:a", "terminal:t1"]);
  assert.deepEqual(outcome.results.map((result) => result.id), ["image:a"]);
  assert.deepEqual(outcome.stale, ["terminal:t1"]);
  assert.deepEqual(terminals.state.applied, []);
});
