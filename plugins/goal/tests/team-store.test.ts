import { afterEach, beforeEach, expect, it } from "vitest";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { TeamStore } from "../src/adapters/bb/team-store";
import { sample } from "./fixture";

let host: ReturnType<typeof createFakePluginHost>;
let store: TeamStore;
const team = {
  worker: { providerId: "test", model: "worker" },
  reviewer: { providerId: "test", model: "reviewer" },
};
const brief = {
  ...sample,
  team,
  stages: [
    { name: "A", adrs: [] },
    { name: "B", adrs: [] },
    { name: "C", adrs: [], dependsOn: [1, 2] },
  ],
};
const claim = () => store.claim("root", 1)!;
const single = () => store.start("root", 1, { ...brief, stages: brief.stages.slice(0, 1) });
function assign(stage: number, attempt: number, role: "worker" | "reviewer", child: string) {
  const action = claim();
  expect(action).toMatchObject({ stage, attempt, kind: role, target: null });
  store.delivered(action.id, child);
}
beforeEach(() => {
  host = createFakePluginHost({ pluginId: "makosh-goal" });
  store = new TeamStore(host.bb.storage.database());
});
afterEach(() => host.harness.lifecycle.dispose());

it("starts independent workers together and releases a dependent only after every prerequisite passes", () => {
  store.start("root", 1, brief);
  store.start("root", 1, brief);
  assign(1, 1, "worker", "w1");
  assign(2, 1, "worker", "w2");
  expect(claim()).toBeNull();
  for (const n of [2, 1]) {
    store.submit("root", 1, n, 1, "w" + n, "commit " + n);
    assign(n, 1, "reviewer", "r" + n);
    store.review("root", 1, n, 1, "r" + n, "approve", "tests passed");
    if (n === 2) expect(claim()).toBeNull();
  }
  expect(claim()).toMatchObject({ stage: 3, kind: "worker" });
  expect(store.workerEvidence("root", 1, 2, 1)).toBe("commit 2");
  expect(store.view("root", 1)?.stages.map((s) => s.state)).toEqual(["approved", "approved", "working"]);
});

it("routes rework to the same pair and accepts replayed tool results without duplicating turns", () => {
  single();
  assign(1, 1, "worker", "w");
  expect(() => store.submit("root", 1, 1, 1, "stranger", "result")).toThrow();
  store.submit("root", 1, 1, 1, "w", "first");
  assign(1, 1, "reviewer", "r");
  expect(() => store.review("root", 1, 1, 1, "w", "approve", "self")).toThrow();
  store.review("root", 1, 1, 1, "r", "rework", "fix case");
  const repair = claim();
  expect(repair).toMatchObject({ kind: "worker", attempt: 2, target: "w", evidence: "fix case" });
  store.delivered(repair.id);
  store.submit("root", 1, 1, 2, "w", "fixed");
  store.submit("root", 1, 1, 1, "w", "first");
  store.review("root", 1, 1, 1, "r", "rework", "fix case");
  expect(() => store.review("root", 1, 1, 1, "r", "approve", "other")).toThrow();
  const review = claim();
  expect(review).toMatchObject({ kind: "reviewer", attempt: 2, target: "r", evidence: "fixed" });
  store.delivered(review.id);
  store.review("root", 1, 1, 2, "r", "approve", "checked");
  store.review("root", 1, 1, 2, "r", "approve", "checked");
  expect(claim()).toMatchObject({ kind: "final", target: "root" });
  expect(claim()).toBeNull();
  store.finish("root", 1, "accepted", "integrated tests passed");
  store.finish("root", 1, "accepted", "integrated tests passed");
  expect(store.view("root", 1)).toMatchObject({ final: "accepted", evidence: "integrated tests passed" });
});

it("allows only an escalated stage to resume, once per attempt", () => {
  single();
  assign(1, 1, "worker", "w");
  store.submit("root", 1, 1, 1, "w", "first");
  assign(1, 1, "reviewer", "r");
  store.review("root", 1, 1, 1, "r", "escalate", "decision?");
  const notice = claim();
  expect(notice).toMatchObject({ kind: "escalate", target: "root" });
  store.delivered(notice.id);
  expect(claim()).toBeNull();
  store.resume("root", 1, 1, "choose A", 1);
  store.resume("root", 1, 1, "choose A", 1);
  expect(claim()).toMatchObject({ kind: "worker", attempt: 2, target: "w", evidence: "choose A" });
  expect(claim()).toBeNull();
  expect(() => store.finish("root", 1, "accepted", "early")).toThrow();
});

it("preserves uncertain delivery across restart and reconciles a spawn without another turn", () => {
  single();
  const action = claim();
  store = new TeamStore(host.bb.storage.database());
  store.interrupt();
  expect(store.pendingRecovery("root", 1).map((a) => a.id)).toEqual([action.id]);
  expect(store.view("root", 1)?.issue).toBeTruthy();
  expect(store.claim("root", 1)).toBeNull();
  store.delivered(action.id, "w");
  store.failed(action.id, "late error");
  expect(store.assignment("w")).toMatchObject({ role: "worker", root: "root", revision: 1, stage: 1 });
  expect(store.view("root", 1)?.issue).toBeNull();
  expect(store.byAction(action.id)).toMatchObject({ kind: "worker" });
  expect(() => store.delivered(action.id, "other")).toThrow();
  store.submit("root", 1, 1, 1, "w", "first");
  const reviewer = claim();
  store.failed(reviewer.id, "network");
  expect(claim()).toBeNull();
  store.retry(reviewer.id);
  expect(claim()?.id).toBe(reviewer.id);
});

it("reviews each step, caps consecutive rework and resets the allowance after the owner responds", () => {
  single();
  assign(1, 1, "worker", "w");
  function checkStep(
    attempt: number,
    verdict: "next" | "rework",
    expected: "working" | "rework" | "escalated",
  ) {
    store.submit("root", 1, 1, attempt, "w", "build " + attempt);
    if (attempt === 1) assign(1, 1, "reviewer", "r");
    else store.delivered(claim().id);
    store.review("root", 1, 1, attempt, "r", verdict, "check " + attempt);
    expect(store.view("root", 1)?.stages[0]?.state).toBe(expected);
    store.delivered(claim().id);
  }
  checkStep(1, "rework", "rework");
  checkStep(2, "next", "working");
  checkStep(3, "rework", "rework");
  checkStep(4, "rework", "rework");
  checkStep(5, "rework", "escalated");
  store.resume("root", 1, 1, "agreed scope", 5);
  store.delivered(claim().id);
  checkStep(6, "rework", "rework");
  expect(store.history("root", 1, 1)[1]).toEqual({
    attempt: 2,
    worker: "build 2",
    verdict: "next",
    reviewer: "check 2",
  });
});

it("carries an approved artifact and its evidence into a confirmed revision while keeping independent final acceptance", () => {
  const base = "b".repeat(40);
  const oneStage = { ...brief, stages: brief.stages.slice(0, 1) };
  store.start("root", 1, oneStage, [], base);
  assign(1, 1, "worker", "w");
  store.submit("root", 1, 1, 1, "w", "commit abc");
  assign(1, 1, "reviewer", "r");
  store.review("root", 1, 1, 1, "r", "approve", "test at abc");
  store.delivered(claim().id);
  store.finish("root", 1, "escalated", "question");
  store.finish("root", 1, "accepted", "owner decision");
  const reuse = [{ stage: 1, sourceRevision: 1 }];
  expect(() => store.start("root", 2, oneStage, reuse, "c".repeat(40))).toThrow();
  store.start("root", 2, oneStage, reuse, base);
  expect(store.latest("root")).toBe(2);
  expect(store.queuedRuns()).toEqual([{ root: "root", revision: 2 }]);
  expect(store.view("root", 2)).toMatchObject({ stages: [{ state: "approved" }], final: "ready" });
  expect(store.history("root", 2, 1)).toEqual(store.history("root", 1, 1));
  expect(store.workerEvidence("root", 2, 1, 1)).toBe("commit abc");
  expect(store.claim("root", 2)).toMatchObject({ kind: "final" });
});

it("lets the assigned worker escalate before there is an artifact and keeps the answer scoped to that worker", () => {
  single();
  assign(1, 1, "worker", "w");
  expect(() => store.workerBlocked("root", 1, 1, 1, "other", "need input")).toThrow();
  store.workerBlocked("root", 1, 1, 1, "w", "need input");
  store.workerBlocked("root", 1, 1, 1, "w", "need input");
  expect(claim()).toMatchObject({ kind: "escalate" });
  expect(claim()).toBeNull();
  store.resume("root", 1, 1, "answer", 1);
  expect(claim()).toMatchObject({ kind: "worker", target: "w", attempt: 2 });
});

it("cannot reuse results without a pinned base", () => {
  single();
  assign(1, 1, "worker", "w");
  store.submit("root", 1, 1, 1, "w", "work");
  assign(1, 1, "reviewer", "r");
  store.review("root", 1, 1, 1, "r", "approve", "checked");
  expect(() => store.start("root", 2, brief, [{ stage: 1, sourceRevision: 1 }])).toThrow();
});
