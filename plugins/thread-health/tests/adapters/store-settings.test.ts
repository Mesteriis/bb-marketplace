import { describe, expect, it } from "vitest";
import { settingDescriptors, toThresholds } from "../../src/adapters/bb/settings.ts";
import { createStore } from "../../src/adapters/bb/store.ts";
import { DEFAULT_THRESHOLDS } from "../../src/core/thresholds.ts";

function memoryKv() {
  const data = new Map<string, unknown>();
  return {
    data,
    kv: {
      get: async <T>(key: string) => data.get(key) as T | undefined,
      set: async (key: string, value: unknown) => void data.set(key, value),
      delete: async (key: string) => void data.delete(key),
      list: async (prefix = "") => [...data.keys()].filter((key) => key.startsWith(prefix)),
    },
  };
}

const state = {
  threadId: "thr_old",
  step: "moved" as const,
  route: "old-agent" as const,
  newThreadId: "thr_new",
  handoffPath: "/s/old/handoff.md",
  digestPath: null,
  blockedBy: ["Автоархивация выключена"],
  error: null,
  startedAt: 1,
  copyDeadlineAt: 2,
};

describe("store", () => {
  it("keeps transfer state and the dismissed level under their keys", async () => {
    const { data, kv } = memoryKv();
    const store = createStore(kv);
    expect(await store.load("thr_old")).toBeNull();
    await store.save(state);
    expect([...data.keys()]).toEqual(["transfer:thr_old"]);
    expect(await store.load("thr_old")).toEqual(state);
    expect(await store.loadDismissed("thr_old")).toBeNull();
    await store.saveDismissed("thr_old", 21);
    expect([...data.keys()]).toEqual(["transfer:thr_old", "dismissed:thr_old"]);
    expect(await store.loadDismissed("thr_old")).toBe(21);
  });

  it("treats a damaged record as absent", async () => {
    const { data, kv } = memoryKv();
    data.set("transfer:thr_old", { step: "nonsense" });
    data.set("dismissed:thr_old", "x");
    const store = createStore(kv);
    expect(await store.load("thr_old")).toBeNull();
    expect(await store.loadDismissed("thr_old")).toBeNull();
  });
});

describe("settings", () => {
  it("defaults equal the core thresholds", () => {
    const defaults = Object.fromEntries(
      Object.entries(settingDescriptors)
        .filter(([key]) => key in DEFAULT_THRESHOLDS)
        .map(([key, descriptor]) => [key, descriptor.default]),
    );
    expect(defaults).toEqual({
      heavyWarnBytes: 8_000_000,
      heavyCriticalBytes: 32_000_000,
      dropsWarn: 3,
      failedTurnsCritical: 2,
      contextWarnPct: 85,
      contextCriticalPct: 95,
      compactionRecentTurns: 5,
      slowStartMs: 45_000,
      slowStartTurns: 2,
    });
  });

  it("falls back to the default for a value that is not a positive number", () => {
    expect(toThresholds({ heavyWarnBytes: 100, dropsWarn: 0, slowStartMs: -5, contextWarnPct: Number.NaN })).toEqual({
      ...DEFAULT_THRESHOLDS,
      heavyWarnBytes: 100,
    });
  });
});
