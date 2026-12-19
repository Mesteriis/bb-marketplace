// The popover stand's states (stand/states.mjs) must be real status answers:
// each one parses with the plugin's own schema, and the brief's names exist.
import assert from "node:assert/strict";
import { test } from "node:test";
import { limitStatusSchema } from "../lib/contract.ts";
import { STATES } from "../stand/states.mjs";

const NAMES = [
  "empty",
  "three-of-eight",
  "full",
  "over",
  "ceiling",
  "long-title",
  "three-families",
  "background",
  "not-settable",
  "priority-error",
  "held",
  "waiting-collapsed",
  "waiting-open",
  "waiting-crowded",
  "heavy",
  "heavy-over",
  "editing",
  "cleanup-finished",
  "cleanup-finished-ticked",
  "cleanup-finished-done",
];
const CLEANUP_NAMES = NAMES.filter((name) => name.startsWith("cleanup-"));

test("the stand has the agreed states", () => {
  assert.deepEqual(Object.keys(STATES), NAMES);
});

for (const name of NAMES.filter((entry) => !CLEANUP_NAMES.includes(entry))) {
  test(`stand state ${name} is a valid limit status`, () => {
    assert.doesNotThrow(() => limitStatusSchema.parse(STATES[name].status));
  });
}

test("full has every place used and over has more running than the limit", () => {
  assert.equal(STATES.full.status.running.length, 8);
  assert.equal(STATES.full.status.limit, 8);
  assert.equal(STATES.over.status.running.length, 10);
  assert.equal(STATES.over.status.limit, 8);
});

test("not-settable has a family whose priority cannot be set", () => {
  assert.equal(STATES["not-settable"].status.families.some((family) => family.settable === false), true);
});

test("long-title carries a 120-character title", () => {
  assert.equal(STATES["long-title"].status.families[0].title.length, 120);
});

test("held pins the limit and stops the rule", () => {
  assert.equal(STATES.held.status.auto, false);
  assert.equal(STATES.held.status.hold.limit, 5);
});

test("ceiling sits below the limit", () => {
  assert.equal(STATES.ceiling.status.limit, 8);
  assert.equal(STATES.ceiling.status.ceiling, 4);
});

test("three-families has one family per priority", () => {
  assert.deepEqual(
    STATES["three-families"].status.families.map((family) => family.priority),
    ["high", "normal", "background"],
  );
});

test("background has a background family with no share", () => {
  const background = STATES.background.status.families.filter((family) => family.priority === "background");
  assert.equal(background.length, 1);
  assert.equal(background[0].share, 0);
});

test("priority-error fails prioritySet and presses High", () => {
  assert.equal(STATES["priority-error"].rejects.prioritySet, "That thread is not a main thread.");
  assert.equal(STATES["priority-error"].click, "High");
});

test("editing opens the limit field on an unheld limit", () => {
  assert.equal(STATES.editing.editLimit, true);
  assert.equal(STATES.editing.status.hold, null);
  assert.equal(STATES.editing.status.limit, 5);
});

test("the waiting states hold three rows, longest wait first: a limit, a share and an unknown reason", () => {
  for (const name of ["waiting-collapsed", "waiting-open"]) {
    const queue = STATES[name].status.queue;
    assert.deepEqual(queue.map((row) => row.cause), ["share", "limit", null]);
    assert.ok(queue.every((row, i) => i === 0 || queue[i - 1].since <= row.since));
  }
  assert.equal(STATES["waiting-open"].openWaiting, true);
  assert.equal(STATES.empty.status.queue, null);
});

test("the cleanup states list finished subthreads next to another kind, with a failed, an unread and a 120-character row", () => {
  for (const name of CLEANUP_NAMES) {
    const reports = STATES[name].plan.reports;
    assert.deepEqual(reports.map((report) => report.kind), ["docker-images", "finished-subthreads"]);
    const rows = reports[1].rows;
    assert.equal(rows.length, 3);
    assert.equal(rows[0].detail, "under Main · idle 45 min");
    assert.match(rows[1].detail, /· failed$/);
    assert.match(rows[2].detail, /· unread$/);
    assert.equal(rows[2].title.length, 120);
    assert.ok(rows.every((row) => row.preselected === false && row.id.startsWith("finished:")));
  }
});

test("the cleanup states perform the clicks that reach their phase", () => {
  assert.deepEqual(STATES["cleanup-finished"].clicks, [{ text: "Check what can be removed" }]);
  const ticked = STATES["cleanup-finished-ticked"].clicks;
  assert.equal(ticked.filter((step) => step.tick !== undefined).length, 2);
  assert.deepEqual(ticked.at(-1), { text: "Remove selected…" });
  const done = STATES["cleanup-finished-done"];
  assert.deepEqual(done.clicks.at(-1), { text: "Remove" });
  assert.deepEqual(done.outcome.results.map((result) => [result.ok, result.detail]), [[true, "archived"], [false, "HTTP 503"]]);
  assert.equal(done.outcome.stale.length, 1);
});

test("heavy has one heavy and one ordinary subthread under a limit of 4, leaving one place free", () => {
  const { running, limit } = STATES.heavy.status;
  assert.deepEqual([limit, running.map((thread) => thread.weight)], [4, [2, 1]]);
});

test("heavy-over has the same two subthreads under a limit of 2", () => {
  const { running, limit } = STATES["heavy-over"].status;
  assert.deepEqual([limit, running.map((thread) => thread.weight)], [2, [2, 1]]);
});
