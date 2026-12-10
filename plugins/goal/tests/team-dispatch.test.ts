import { createFakePluginHost, makeThreadResponse } from "@get-bb/plugin-sdk/testing";
import { describe, expect, it, vi } from "vitest";
import { TeamDispatch } from "../src/adapters/bb/team-dispatch";

const base = "a".repeat(40);
const worker = { providerId: "p", model: "small" };
const reviewer = { providerId: "p", model: "medium" };
const team = { worker, reviewer };

function setup(kind = "standard") {
  const parent = makeThreadResponse({ id: "R", projectId: "P", environmentId: "E" });
  const child = makeThreadResponse({
    id: "C", projectId: "P", environmentId: "W", parentThreadId: "R", originPluginId: "makosh-goal",
  });
  const spawn = vi.fn(async () => child);
  const sdk = {
    threads: {
      get: async ({ threadId }: { threadId: string }) => threadId === "R" ? parent : child,
      getPluginMetadata: async () => ({ assignment: "worker-id", role: "worker", stage: 1, revision: 3 }),
      spawn,
    },
    environments: {
      get: async ({ environmentId }: { environmentId: string }) => ({
        id: environmentId, hostId: "H", projectId: "P", isGitRepo: true, status: "ready",
        path: environmentId === "E" ? "/root-checkout" : "/worker-checkout",
      }),
    },
    projects: { get: async () => ({ kind, sources: [{ hostId: "H", path: "/source" }] }) },
    system: {
      executionOptions: vi.fn(async () => ({ providers: [{id: "p"}], models: [{ id: "small" }, { id: "medium" }] })),
    },
  };
  const host = createFakePluginHost({
    pluginId: "makosh-goal", sdk, experimental_callHostRpc: () => ({ commit: base }),
  });
  return { dispatch: new TeamDispatch(host.bb), spawn, sdk, host };
}

describe("BB stage team dispatch", () => {
  it("uses a pinned worktree per worker and the assigned worker's checkout for its reviewer", async () => {
    const { dispatch, spawn, host } = setup();
    try {
      expect(await dispatch.preflight("R", team)).toBe(base);
      await dispatch.spawn("R", "worker", 1, 3, worker, "worker-id", "work", undefined, base);
      await dispatch.spawn("R", "reviewer", 1, 3, reviewer, "review-id", "review", "C", base);
      expect(spawn).toHaveBeenNthCalledWith(1, expect.objectContaining({
        parentThreadId: "R", lifecycleOwnerThreadId: "R", projectId: "P",
        originPluginId: "makosh-goal", parentNotifications: "off", ...worker,
        executionInputSources: expect.objectContaining({ providerId: "explicit", model: "explicit" }),
        environment: { type: "host", hostId: "H", workspace: { type: "managed-worktree", baseBranch: { kind: "named", name: base } } },
      }));
      expect(spawn).toHaveBeenNthCalledWith(2, expect.objectContaining({
        ...reviewer, parentNotifications: "off", environment: { type: "reuse", environmentId: "W" },
      }));
      expect(host.harness.experimental_hostRpcCalls[0]).toMatchObject({
        hostId: "H", input: { checkoutPath: "/root-checkout", sourcePath: "/source" },
      });
    } finally { await host.harness.lifecycle.dispose(); }
  });

  it("checks freshness after async placement and before creating a child", async () => {
    const { dispatch, host, spawn } = setup();
    try {
      await expect(dispatch.spawn("R", "worker", 1, 3, worker, "id", "work", undefined, base,
        () => { throw new Error("superseded"); })).rejects.toThrow("superseded");
      expect(spawn).not.toHaveBeenCalled();
      expect(host.harness.experimental_hostRpcCalls[0]).toMatchObject({ input: { pinnedBase: base } });
    } finally { await host.harness.lifecycle.dispose(); }
  });

  it("recognizes delivery only from a matching live queue entry or an accepted plugin prompt", async () => {
    const { dispatch, host } = setup();
    const marker = "Makosh Goal · доставка 1234";
    const content = [{ type: "text", text: marker + "\nbody" }];
    const owned = { threadId: "C", originPluginId: "makosh-goal" };
    const accepted = { threadId: "C", type: "turn/input/accepted", data: { clientRequestId: "request" } };
    const request = { threadId: "C", type: "client/turn/requested", data: { requestId: "request", input: content, ...owned } };
    let queue: unknown[] = [{ ...owned, content, state: "queued" }];
    let events: unknown[] = [];
    host.harness.sdk.stub("threads.queuedMessages.list", () => queue);
    host.harness.sdk.stub("threads.events.list", () => events);
    try {
      expect(await dispatch.hasDelivery("C", "1234")).toBe(true);
      expect(await dispatch.hasDelivery("C", "123")).toBe(false);
      queue = [{ ...owned, content, state: "failed_exhausted" }];
      events = [request];
      expect(await dispatch.hasDelivery("C", "1234")).toBe(false);
      events = [accepted, request];
      expect(await dispatch.hasDelivery("C", "1234")).toBe(true);
      events = [accepted, { ...request, data: { ...request.data, originPluginId: "other" } }];
      expect(await dispatch.hasDelivery("C", "1234")).toBe(false);
    } finally { await host.harness.lifecycle.dispose(); }
  });

  it("recovers a unique archived child by metadata and refuses an ambiguous result", async () => {
    const { dispatch, host, spawn } = setup();
    const child = makeThreadResponse({ id: "match", parentThreadId: "R", projectId: "P", originPluginId: "makosh-goal" });
    let second = false;
    host.harness.sdk.stub("threads.list", async ({ archived }: { archived: boolean }) =>
      archived ? [child] : second ? [{ ...child, id: "duplicate" }] : []);
    host.harness.sdk.stub("threads.experimental_listPluginMetadata", async ({ threadIds }: { threadIds: string[] }) => ({
      threads: threadIds.map(threadId => ({ threadId, metadata: { assignment: "X" } })),
    }));
    try {
      expect(await dispatch.find("R", "unknown")).toBeNull();
      expect(await dispatch.find("R", "X")).toBe("match");
      second = true;
      await expect(dispatch.find("R", "X")).rejects.toThrow(/несколько/);
      expect(spawn).not.toHaveBeenCalled();
    } finally { await host.harness.lifecycle.dispose(); }
  });

  it("refuses a personal project, a missing model, and a different worker's review without spawning", async () => {
    const personal = setup("personal");
    const standard = setup();
    try {
      await expect(personal.dispatch.preflight("R", team)).rejects.toThrow();
      await expect(standard.dispatch.preflight("R", { ...team, reviewer: { ...reviewer, model: "missing" } })).rejects.toThrow();
      await expect(standard.dispatch.spawn("R", "reviewer", 2, 3, reviewer, "review-id", "review", "C", base)).rejects.toThrow();
      expect(personal.spawn).not.toHaveBeenCalled();
      expect(standard.spawn).not.toHaveBeenCalled();
    } finally {
      await personal.host.harness.lifecycle.dispose();
      await standard.host.harness.lifecycle.dispose();
    }
  });
});
