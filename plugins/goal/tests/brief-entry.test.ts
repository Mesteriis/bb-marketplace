import { it, expect, vi } from "vitest";
import Database from "better-sqlite3";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import {
  createFakePluginHost,
  makeThreadResponse,
} from "@get-bb/plugin-sdk/testing";
import plugin, { type rpcContract } from "../server";
import { BriefStore } from "../src/adapters/bb/brief-store";
import { sample } from "./fixture";

// SDK 0.6.216's harness supports only an unscoped client. Supply the panel
// context at the registered handler boundary, as a supporting BB host would.
function registerPanel(bb: BbPluginApi) {
  const registration = vi.spyOn(bb.rpc, "register");
  plugin(bb);
  const handlers = registration.mock.calls[0]![1];
  return async (
    threadId: string,
    method: keyof typeof rpcContract,
    input: unknown,
  ) => {
    const context = {
      experimental_threadPanel: { threadId },
      experimental_caller: { kind: "client" as const },
      experimental_signal: new AbortController().signal,
    };
    return handlers[method]!(input, context);
  };
}

it("creates from chat or panel, checks UltraGoal on ancestors and scopes chat edits to the caller", async () => {
  let occupied = true;
  const send = vi.fn(async () => ({ ok: true, delivery: "queued" }));
  const { bb, harness } = createFakePluginHost({
    pluginId: "makosh-goal",
    sdk: {
      threads: {
        send,
        get: async ({ threadId }) =>
          makeThreadResponse({ id: threadId, projectId: "P" }),
        experimental_listAncestors: async ({ threadIds }) => ({
          threads: threadIds.map((threadId) => ({
            threadId,
            ancestorIds: ["parent"],
          })),
        }),
      },
      plugins: {
        list: async () => ({ plugins: [{ id: "ultragoal", enabled: true }] }),
        callRpc: async ({ input }) => ({
          goal:
            occupied && (input as { threadId: string }).threadId === "parent"
              ? { status: "paused" }
              : null,
        }),
      },
    },
  });
  try {
    const call = registerPanel(bb);
    await expect(
      call("A", "save", { threadId: "A", expectedRevision: 0, brief: sample }),
    ).rejects.toThrow(/UltraGoal/);
    occupied = false;
    const agent = { threadId: "A", projectId: "P" };
    const first = { expectedRevision: 0, brief: sample };
    await harness.behavior.callAgentTool("goal_revise", first, agent);
    await expect(call("A", "read", { threadId: "A" })).resolves.toMatchObject({
      current: { revision: 1, brief: { outcome: "Первый результат" } },
    });
    await expect(harness.behavior.callAgentTool("goal_revise", {
      ...first, brief: { ...sample, outcome: "Параллельная запись" },
    }, agent)).rejects.toThrow(/Конфликт/);
    await expect(call("B", "read", { threadId: "B" })).resolves.toMatchObject({
      current: null,
    });
    await expect(
      harness.behavior.callAgentTool(
        "goal_revise",
        { expectedRevision: 1, brief: sample },
        { threadId: "B", projectId: "P" },
      ),
    ).rejects.toThrow();
    await harness.behavior.callAgentTool(
      "goal_revise",
      { expectedRevision: 1, brief: { ...sample, outcome: "Правка агента" } },
      { threadId: "A", projectId: "P" },
    );
    await expect(call("A", "read", { threadId: "A" })).resolves.toMatchObject({
      current: { revision: 2, brief: { outcome: "Правка агента" } },
    });
    const panelEdit = { ...sample, outcome: "Правка агента", criteria: "Владелец уточнил в панели" };
    await call("A", "save", { threadId: "A", expectedRevision: 2, brief: panelEdit });
    await expect(harness.behavior.callAgentTool("goal_revise", {
      expectedRevision: 2, brief: sample,
    }, agent)).rejects.toThrow(/Конфликт/);
    const latest = JSON.parse(String(await harness.behavior.callAgentTool("goal_brief", {}, agent)));
    expect(latest).toMatchObject({ revision: 3, brief: { criteria: "Владелец уточнил в панели" } });
    await expect(call("A", "execute", { threadId: "A", revision: 2 })).rejects.toThrow(/устарела/);
    await call("A", "execute", { threadId: "A", revision: 3 });
    await call("A", "execute", { threadId: "A", revision: 3 });
    const report = { revision: 3, stage: 1, attempt: 1, verdict: "rework", evidence: "Одна проверка упала" };
    const submit = (data: typeof report, threadId = "A") =>
      harness.behavior.callAgentTool("goal_stage_report", data, { ...agent, threadId });
    await expect(submit(report, "B")).rejects.toThrow();
    await expect(submit({ ...report, stage: 2 })).rejects.toThrow();
    await submit(report);
    await submit(report); // Delivery retry.
    await expect(submit({ ...report, verdict: "approve" })).rejects.toThrow();
    await submit({ ...report, attempt: 2, verdict: "approve", evidence: "Все проверки прошли" });
    await expect(call("A", "read", { threadId: "A" })).resolves.toMatchObject({
      progress: [{ stage: 1, name: "Правка агента", attempt: 2, verdict: "approve", evidence: "Все проверки прошли" }],
    });
    await expect(submit({ ...report, attempt: 3 })).rejects.toThrow();
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith(expect.objectContaining({
      threadId: "A", mode: "queue-if-active",
      input: [expect.objectContaining({ text: expect.stringContaining("Выполняй бриф v3") })],
    }));
    expect(harness.inspection.sdk.callsTo("threads.spawn")).toHaveLength(0);
  } finally {
    await harness.lifecycle.dispose();
  }
});

it("rejects foreign and unscoped panel calls before reading goal data or starting work", async () => {
  const spawn = vi.fn(async () => makeThreadResponse({ id: "review-B" }));
  const { bb, harness } = createFakePluginHost({
    pluginId: "makosh-goal",
    sdk: {
      plugins: { list: async () => ({ plugins: [] }) },
      projects: { list: async () => [{ id: "personal", kind: "personal" }] },
      environments: { get: async () => ({ hostId: "host" }) },
      system: {
        executionOptions: async () => ({
          providers: [{ id: "codex", available: true }],
          models: [{ id: "selected-model", model: "selected-model" }],
        }),
      },
      threads: {
        spawn,
        get: async () => makeThreadResponse({ id: "B", environmentId: "env-B" }),
        experimental_listAncestors: async () => ({
          threads: [{ threadId: "B", ancestorIds: [] }],
        }),
      },
    },
  });
  const db = new Database(":memory:");
  vi.spyOn(bb.storage, "database").mockReturnValue(db);
  try {
    const call = registerPanel(bb);
    const store = new BriefStore(db);
    store.save("A", 0, sample);
    store.save("B", 0, { ...sample, outcome: "Другая цель" });
    const sql = vi.spyOn(db, "prepare");
    const scopedMethods = {
      read: {},
      save: { expectedRevision: 1, brief: sample },
      card: { revision: 1, id: "adr" },
      models: {},
      present: { revision: 1 },
      execute: { revision: 1 },
      resumeTeam: { revision: 1 },
      resumeStage: { revision: 1, stage: 1, attempt: 1, answer: "Решение владельца" },
      requestReview: { revision: 1 },
      reconcile: { revision: 1 },
    } satisfies Record<Exclude<keyof typeof rpcContract, "adrs">, unknown>;
    for (const [name, params] of Object.entries(scopedMethods)) {
      const method = name as keyof typeof scopedMethods;
      const input = { ...params, threadId: "B" };
      await expect(call("A", method, input), method).rejects.toMatchObject({
        code: "forbidden",
      });
      await expect(
        harness.behavior.callRpc(method, input),
        method,
      ).rejects.toThrow(/панел/i);
    }
    expect(sql).not.toHaveBeenCalled();
    expect(harness.inspection.sdk.calls).toHaveLength(0);
    expect(spawn).not.toHaveBeenCalled();
    expect(store.read("B")).toMatchObject({
      revision: 1,
      brief: { outcome: "Другая цель" },
    });
    await expect(
      call("B", "requestReview", { threadId: "B", revision: 1 }),
    ).resolves.toMatchObject({ status: "waiting", threadId: "review-B" });
    expect(spawn).toHaveBeenCalledTimes(1);
    expect(spawn).toHaveBeenCalledWith(expect.objectContaining({ parentThreadId: "B" }));
  } finally {
    await harness.lifecycle.dispose();
    db.close();
  }
});
