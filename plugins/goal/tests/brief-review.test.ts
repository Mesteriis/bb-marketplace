import { it, expect, vi } from "vitest";
import {
  createFakePluginHost,
  makeThreadResponse,
} from "@get-bb/plugin-sdk/testing";
import { BriefStore } from "../src/adapters/bb/brief-store";
import { Reviews } from "../src/adapters/bb/review-thread";
import { sample } from "./fixture";

const placement = {
  projects: { list: async () => [{ id: "PERSONAL", kind: "personal" }] },
  environments: { get: async () => ({ hostId: "H" }) },
  system: {
    executionOptions: async () => ({
      providers: [{ id: "codex", available: true }],
      models: [{ id: "selected-model", model: "selected-model" }],
    }),
  },
};
const report = {
  verdict: "revise" as const,
  reason: "Нужен критерий",
  gaps: ["Порог задержки"],
  counterargument: "Порог раскрыт лишь для одного режима",
  check: "Проверить при восьми агентах",
};
it("requests once and accepts only the assigned child, keeps a late review and model fallback on v1", async () => {
  const parent = makeThreadResponse({
    id: "A",
    projectId: "P",
    environmentId: "E",
  });
  const child = makeThreadResponse({
    id: "C",
    projectId: "PERSONAL",
    parentThreadId: "A",
    originPluginId: "makosh-goal",
  });
  const spawn = vi.fn(async () => child);
  const { bb, harness } = createFakePluginHost({
    pluginId: "makosh-goal",
    sdk: {
      ...placement,
      threads: {
        get: async ({ threadId }) => (threadId === "C" ? child : parent),
        spawn,
        events: {
          list: async () => [
            {
              type: "provider/modelFallback",
              data: { fallbackModel: "fallback" },
            },
          ],
        },
      },
    },
  });
  try {
    const store = new BriefStore(bb.storage.database());
    store.save("A", 0, sample);
    const reviews = new Reviews(bb, store, () => {});
    const [first] = await Promise.all([
      reviews.request("A", 1),
      reviews.request("A", 1),
    ]);
    expect(spawn).toHaveBeenCalledTimes(1);
    expect(spawn.mock.calls[0]).toMatchObject([
      {
        model: "selected-model",
        providerId: "codex",
        permissionMode: "accept-edits",
        projectId: "PERSONAL",
        environment: {
          type: "host",
          hostId: "H",
          workspace: { type: "unmanaged", path: null },
        },
        parentNotifications: "off",
        executionInputSources: { providerId: "explicit", model: "explicit" },
      },
    ]);
    store.save("A", 1, { ...sample, outcome: "Новый" });
    await expect(
      reviews.submit(first.id, 1, report, "X", "PERSONAL"),
    ).rejects.toThrow();
    await expect(
      reviews.submit(first.id, 1, report, "C", "other"),
    ).rejects.toThrow();
    await reviews.submit(first.id, 1, report, "C", "PERSONAL");
    await reviews.submit(first.id, 1, report, "C", "PERSONAL");
    await expect(
      reviews.submit(
        first.id,
        1,
        { ...report, reason: "Другой отчёт" },
        "C",
        "PERSONAL",
      ),
    ).rejects.toThrow(/уже/);
    expect(reviews.get("A", 2)).toBeNull();
    expect(reviews.get("A", 1)).toMatchObject({
      revision: 1,
      report,
      fallback: "fallback",
      threadId: "C",
    });
  } finally {
    await harness.lifecycle.dispose();
  }
});
it("recovers an uncertain spawn across archived pages without starting another child", async () => {
  const spawn = vi.fn(async () => {
    throw new Error("transport lost");
  });
  const parent = makeThreadResponse({
    id: "A",
    projectId: "P",
    environmentId: "E",
  });
  const child = makeThreadResponse({
    id: "C",
    projectId: "PERSONAL",
    parentThreadId: "A",
    originPluginId: "makosh-goal",
  });
  let assignment = "";
  const batch = Array.from({ length: 100 }, (_, i) => ({
    ...child,
    id: "old-" + i,
  }));
  const { bb, harness } = createFakePluginHost({
    pluginId: "makosh-goal",
    sdk: {
      ...placement,
      threads: {
        get: async () => parent,
        spawn,
        list: async ({ archived, offset }) =>
          archived ? (offset === 0 ? batch : [child]) : [],
        experimental_listPluginMetadata: async ({ threadIds }) => ({
          threads: threadIds.includes("C")
            ? [{ threadId: "C", metadata: { assignment, revision: 1 } }]
            : [],
        }),
      },
    },
  });
  try {
    const store = new BriefStore(bb.storage.database());
    store.save("A", 0, sample);
    const reviews = new Reviews(bb, store, () => {});
    const result = await reviews.request("A", 1);
    assignment = result.id;
    expect(result.status).toBe("uncertain");
    const reloaded = new Reviews(bb, store, () => {});
    await reloaded.recover("A", 1);
    expect(reloaded.get("A", 1)).toMatchObject({
      threadId: "C",
      status: "waiting",
    });
    await reloaded.request("A", 1);
    expect(spawn).toHaveBeenCalledTimes(1);
  } finally {
    await harness.lifecycle.dispose();
  }
});

it("keeps an edition eligible for its first review if the selected provider is temporarily unavailable", async () => {
  let available = false;
  const spawn = vi.fn(async () =>
    makeThreadResponse({ id: "C", projectId: "PERSONAL" }),
  );
  const { bb, harness } = createFakePluginHost({
    pluginId: "makosh-goal",
    sdk: {
      ...placement,
      system: {
        executionOptions: async () => ({
          providers: [{ id: "codex", available }],
          models: [{ id: "selected-model" }],
        }),
      },
      threads: {
        get: async () =>
          makeThreadResponse({ id: "A", projectId: "P", environmentId: "E" }),
        spawn,
      },
    },
  });
  try {
    const store = new BriefStore(bb.storage.database());
    store.save("A", 0, sample);
    const service = new Reviews(bb, store, () => {});
    await expect(service.request("A", 1)).rejects.toThrow(/недоступ/);
    expect(service.get("A", 1)).toBeNull();
    available = true;
    expect(await service.request("A", 1)).toMatchObject({
      status: "waiting",
      threadId: "C",
    });
    expect(spawn).toHaveBeenCalledTimes(1);
  } finally {
    await harness.lifecycle.dispose();
  }
});

it("accepts an early report only from the child carrying the assignment and revision", async () => {
  const parent = makeThreadResponse({
    id: "A",
    projectId: "P",
    environmentId: "E",
  });
  const child = makeThreadResponse({
    id: "C",
    projectId: "PERSONAL",
    parentThreadId: "A",
    originPluginId: "makosh-goal",
  });
  let finish!: () => void;
  let markStarted!: (id: string) => void;
  const started = new Promise<string>((resolve) => {
    markStarted = resolve;
  });
  const { bb, harness } = createFakePluginHost({
    pluginId: "makosh-goal",
    sdk: {
      ...placement,
      threads: {
        get: async ({ threadId }) => (threadId === "C" ? child : parent),
        spawn: async ({ pluginMetadata }) => {
          markStarted(String(pluginMetadata!.assignment));
          await new Promise<void>((r) => {
            finish = r;
          });
          return child;
        },
        getPluginMetadata: async () => ({
          assignment: await started,
          revision: 1,
        }),
        events: { list: async () => [] },
      },
    },
  });
  try {
    const store = new BriefStore(bb.storage.database());
    store.save("A", 0, sample);
    const service = new Reviews(bb, store, () => {});
    const pending = service.request("A", 1),
      id = await started;
    await expect(
      service.submit(id, 2, report, "C", "PERSONAL"),
    ).rejects.toThrow();
    await expect(
      service.submit(id, 1, report, "X", "PERSONAL"),
    ).rejects.toThrow();
    await service.submit(id, 1, report, "C", "PERSONAL");
    finish();
    expect(await pending).toMatchObject({
      threadId: "C",
      status: "reported",
      revision: 1,
      report,
    });
  } finally {
    finish?.();
    await harness.lifecycle.dispose();
  }
});

it("allows a single retry of the same assignment after BB rejects creation because the provider is disabled", async () => {
  const child = makeThreadResponse({ id: "C", projectId: "PERSONAL" });
  const refusal = Object.assign(new Error("Disabled"), {
    status: 409,
    code: "provider_disabled",
  });
  const spawn = vi.fn().mockRejectedValueOnce(refusal).mockResolvedValue(child);
  const { bb, harness } = createFakePluginHost({
    pluginId: "makosh-goal",
    sdk: {
      ...placement,
      threads: {
        get: async () =>
          makeThreadResponse({ id: "A", projectId: "P", environmentId: "E" }),
        spawn,
      },
    },
  });
  try {
    const store = new BriefStore(bb.storage.database());
    store.save("A", 0, sample);
    const service = new Reviews(bb, store, () => {});
    const rejected = await service.request("A", 1);
    expect(rejected.status).toBe("retryable");
    await service.restore();
    await Promise.all([service.request("A", 1), service.request("A", 1)]);
    expect(service.get("A", 1)).toMatchObject({
      id: rejected.id,
      status: "waiting",
      threadId: "C",
    });
    expect(spawn).toHaveBeenCalledTimes(2);
  } finally {
    await harness.lifecycle.dispose();
  }
});
