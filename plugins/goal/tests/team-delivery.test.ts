import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { expect, it, vi } from "vitest";
import { TeamExecution } from "../src/adapters/bb/team-execution";
import { TeamDispatch } from "../src/adapters/bb/team-dispatch";
import { BriefStore } from "../src/adapters/bb/brief-store";
import { BriefExecution } from "../src/adapters/bb/execute-brief";
import { sample } from "./fixture";

it("reconciles an unacknowledged spawn and final notification without sending a second turn", async () => {
  const { bb, harness } = createFakePluginHost({ pluginId: "makosh-goal" });
  const db = bb.storage.database(),
    briefs = new BriefStore(db);
  const model = { providerId: "provider", model: "model" };
  const sha = "a".repeat(40);
  briefs.save("root", 0, {
    ...sample,
    team: { worker: model, reviewer: model },
    stages: [{ name: "Stage", adrs: [] }],
  });
  const teams = new TeamExecution(bb, briefs, new BriefExecution(db, briefs), () => {});
  const preflight = vi.spyOn(TeamDispatch.prototype, "preflight").mockResolvedValue(sha);
  const spawn = vi
    .spyOn(TeamDispatch.prototype, "spawn")
    .mockRejectedValueOnce(new Error("Missing ACK"))
    .mockResolvedValue("reviewer");
  const find = vi.spyOn(TeamDispatch.prototype, "find").mockResolvedValue("worker");
  const hasDelivery = vi.spyOn(TeamDispatch.prototype, "hasDelivery").mockResolvedValue(true);
  const send = vi.spyOn(TeamDispatch.prototype, "send").mockRejectedValue(new Error("Missing ACK"));
  vi.spyOn(TeamDispatch.prototype, "verifyArtifact").mockResolvedValue(undefined);
  vi.spyOn(TeamDispatch.prototype, "verifyIntegration").mockResolvedValue(undefined);
  try {
    await teams.start("root", 1);
    expect(teams.view("root", 1)?.issue).toContain("Missing ACK");
    await Promise.all([teams.recover("root", 1), teams.recover("root", 1)]);
    const assignment = spawn.mock.calls[0]![5];
    expect(find).toHaveBeenCalledWith("root", assignment);
    expect(spawn).toHaveBeenCalledTimes(1);
    await teams.step(
      {
        revision: 1,
        stage: 1,
        attempt: 1,
        status: "ready",
        assignment,
        commit: sha,
        branch: "worker",
        evidence: "Result",
      },
      "worker",
    );
    await teams.review(
      {
        revision: 1,
        stage: 1,
        attempt: 1,
        verdict: "approve",
        assignment: spawn.mock.calls[1]![5],
        commit: sha,
        evidence: "Checks passed",
      },
      "reviewer",
    );
    expect(teams.view("root", 1)).toMatchObject({ final: "ready", issue: "Missing ACK" });
    await teams.recover("root", 1);
    const marker = send.mock.calls[0]![1].split("\n")[0]!;
    expect(hasDelivery).toHaveBeenCalledWith("root", marker.slice("Makosh Goal · доставка ".length));
    expect(send).toHaveBeenCalledTimes(1);
    expect(teams.view("root", 1)?.issue).toBeNull();
    expect(preflight).toHaveBeenCalledTimes(1);
  } finally {
    vi.restoreAllMocks();
    await harness.lifecycle.dispose();
  }
});
