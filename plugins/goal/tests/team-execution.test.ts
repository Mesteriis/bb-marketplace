import { afterEach, expect, it, vi } from "vitest";
import Database from "better-sqlite3";
import { createFakePluginHost, makeThreadResponse } from "@get-bb/plugin-sdk/testing";
import plugin from "../server";
import { TeamDispatch } from "../src/adapters/bb/team-dispatch";
import { sample } from "./fixture";

const worker = { providerId: "codex", model: "worker" };
const reviewer = { providerId: "codex", model: "reviewer" };
const brief = {
  ...sample,
  team: { worker, reviewer },
  stages: [
    { name: "Backend", adrs: [] },
    { name: "Frontend", adrs: [] },
    { name: "API integration", adrs: [], dependsOn: [1, 2] },
  ],
};
const sha = "a".repeat(40);
afterEach(() => vi.restoreAllMocks());

it("runs independent pairs, routes rework locally and wakes the coordinator once for integration", async () => {
  const children = new Map<string, { id: string; assignment: string }>();
  vi.spyOn(TeamDispatch.prototype, "preflight").mockResolvedValue(sha);
  const spawn = vi
    .spyOn(TeamDispatch.prototype, "spawn")
    .mockImplementation(async (_root, role, stage, revision, _model, assignment) => {
      const id = `${revision}-${stage}-${role}`;
      children.set(id, { id, assignment });
      return id;
    });
  vi.spyOn(TeamDispatch.prototype, "verifyArtifact").mockResolvedValue(undefined);
  const integrated = vi.spyOn(TeamDispatch.prototype, "verifyIntegration").mockResolvedValue(undefined);
  const send = vi.spyOn(TeamDispatch.prototype, "send").mockResolvedValue(undefined);
  const { bb, harness } = createFakePluginHost({
    pluginId: "makosh-goal",
    sdk: {
      plugins: { list: async () => ({ plugins: [] }) },
      threads: {
        experimental_listAncestors: async ({ threadIds }) => ({
          threads: threadIds.map((threadId) => ({ threadId, ancestorIds: [] })),
        }),
        get: async ({ threadId }) => makeThreadResponse({ id: threadId, projectId: "P" }),
      },
    },
  });
  const db = new Database(":memory:");
  vi.spyOn(bb.storage, "database").mockReturnValue(db);
  const tool = (name: string, input: object, threadId = "root") =>
    harness.behavior.callAgentTool(name, input, { threadId, projectId: "P" });
  const step = (stage: number, attempt: number, id = `1-${stage}-worker`) =>
    tool(
      "goal_team_step",
      {
        assignment: children.get(`1-${stage}-worker`)!.assignment,
        revision: 1,
        stage,
        attempt,
        status: "ready",
        branch: `feature/${stage}`,
        commit: sha,
        evidence: "Implemented step",
      },
      id,
    );
  const review = (stage: number, attempt: number, verdict: string, commit = sha) =>
    tool(
      "goal_team_review",
      {
        assignment: children.get(`1-${stage}-reviewer`)!.assignment,
        revision: 1,
        stage,
        attempt,
        verdict,
        commit,
        evidence: "Focused and general checks passed",
      },
      `1-${stage}-reviewer`,
    );
  try {
    plugin(bb);
    await tool("goal_revise", { expectedRevision: 0, brief });
    await Promise.all([tool("goal_execute", { revision: 1 }), tool("goal_execute", { revision: 1 })]);
    expect(spawn).toHaveBeenCalledTimes(2);
    await expect(step(1, 1, "foreign")).rejects.toThrow();
    await step(1, 1);
    await step(1, 1);
    await expect(review(1, 1, "approve", "b".repeat(40))).rejects.toThrow();
    await review(1, 1, "rework");
    expect(send.mock.calls.map(([id]) => id)).toEqual(["1-1-worker"]);
    await step(1, 2);
    await review(1, 2, "approve");
    await tool("goal_revise", { expectedRevision: 1, brief: { ...brief, questions: "Draft only" } });
    await step(2, 1);
    await review(2, 1, "approve");
    expect(children.has("1-3-worker")).toBe(true);
    await step(3, 1);
    await review(3, 1, "approve");
    await review(3, 1, "approve");
    expect(send.mock.calls.filter(([id]) => id === "root")).toHaveLength(1);
    await expect(
      tool(
        "goal_team_finish",
        { revision: 1, verdict: "accepted", commit: sha, evidence: "Suite passed" },
        "1-1-worker",
      ),
    ).rejects.toThrow();
    await tool("goal_team_finish", {
      revision: 1,
      verdict: "accepted",
      commit: sha,
      evidence: "Suite passed",
    });
    expect(integrated).toHaveBeenCalledWith("root", sha, [sha, sha, sha]);
    expect(JSON.parse(String(await tool("goal_stage_progress", { revision: 1 }))).final).toBe("accepted");
  } finally {
    await harness.lifecycle.dispose();
    db.close();
  }
});

it("escalates a repeated next-step approval of the same commit, resumes that pair, and reuses approved work on an appended plan", async () => {
  const { bb, harness } = createFakePluginHost({
    pluginId: "makosh-goal",
    sdk: {
      plugins: { list: async () => ({ plugins: [] }) },
      threads: {
        experimental_listAncestors: async ({ threadIds }) => ({
          threads: threadIds.map((threadId) => ({ threadId, ancestorIds: [] })),
        }),
      },
    },
  });
  const children = new Map<string, string>();
  const spawn = vi
    .spyOn(TeamDispatch.prototype, "spawn")
    .mockImplementation(async (_root, role, stage, rev, _model, id) => {
      const child = role + rev + "-" + stage;
      children.set(child, id);
      return child;
    });
  const send = vi.spyOn(TeamDispatch.prototype, "send").mockResolvedValue(undefined);
  vi.spyOn(TeamDispatch.prototype, "preflight").mockResolvedValue(sha);
  vi.spyOn(TeamDispatch.prototype, "verifyArtifact").mockResolvedValue(undefined);
  vi.spyOn(TeamDispatch.prototype, "verifyIntegration").mockResolvedValue(undefined);
  plugin(bb);
  const tool = (name: string, data: object, threadId = "root") =>
    harness.behavior.callAgentTool(name, data, { threadId, projectId: "P" });
  const small = { ...brief, stages: brief.stages.slice(0, 1) };
  const step = (attempt: number) =>
    tool(
      "goal_team_step",
      {
        revision: 1,
        stage: 1,
        attempt,
        assignment: children.get("worker1-1"),
        status: "ready",
        commit: sha,
        branch: "work",
        evidence: "Current result",
      },
      "worker1-1",
    );
  const check = (attempt: number, verdict: string) =>
    tool(
      "goal_team_review",
      {
        revision: 1,
        stage: 1,
        attempt,
        assignment: children.get("reviewer1-1"),
        verdict,
        commit: sha,
        evidence: "Checks passed",
      },
      "reviewer1-1",
    );
  try {
    await tool("goal_revise", { expectedRevision: 0, brief: small });
    await tool("goal_execute", { revision: 1 });
    await step(1);
    await check(1, "next");
    await step(2);
    await check(2, "next");
    await check(2, "next");
    expect(send.mock.calls.filter(([id]) => id === "root")).toHaveLength(1);
    expect(spawn).toHaveBeenCalledTimes(2);
    await tool("goal_team_resume", {
      revision: 1,
      stage: 1,
      attempt: 2,
      answer: "The result covers the stage. Confirm.",
    });
    await step(3);
    await check(3, "approve");
    await tool("goal_revise", { expectedRevision: 1, brief });
    await tool("goal_execute", { revision: 2 });
    const result = JSON.parse(String(await tool("goal_stage_progress", { revision: 2 })));
    expect(result.stages.map((s: { state: string }) => s.state)).toEqual(["approved", "working", "waiting"]);
    expect(children.has("worker2-1")).toBe(false);
    expect(children.has("worker2-2")).toBe(true);
    await expect(check(3, "approve")).rejects.toThrow(/редакция/);
    await tool("goal_revise", { expectedRevision: 2, brief: { ...small, team: undefined } });
    await tool("goal_execute", { revision: 3 });
    expect(JSON.parse(String(await tool("goal_stage_progress", { revision: 2 }))).active).toBe(false);
  } finally {
    await harness.lifecycle.dispose();
  }
});
