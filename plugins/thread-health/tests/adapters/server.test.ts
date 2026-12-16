import { createFakePluginHost, makeThreadResponse } from "@get-bb/plugin-sdk/testing";
import { describe, expect, it, vi } from "vitest";
import { createPlugin } from "../../src/adapters/bb/server.ts";

const SESSION = "0199aaaa-bbbb-cccc-dddd-eeeeffff0001";
const WEIGHT = (totalBytes: number) => ({
  totalBytes,
  audio: { count: 1, bytes: totalBytes },
  image: { count: 0, bytes: 0 },
  other: { count: 0, bytes: 0 },
});

interface Row {
  seq: number;
  createdAt: number;
  type: string;
  data: Record<string, unknown>;
}
const row = (seq: number, type: string, data: Record<string, unknown>): Row => ({ seq, createdAt: seq, type, data });

// Everything the fake BB answers, in one mutable place that each test adjusts.
function makeWorld() {
  const world = {
    clock: 1_000_000,
    providerId: "codex",
    rows: [row(1, "thread/identity", { providerThreadId: SESSION })] as Row[],
    attachments: WEIGHT(54) as ReturnType<typeof WEIGHT> | null,
    scanFails: false,
    files: new Set<string>(),
    written: [] as { path: string; text: string; storageRoot: string }[],
    verify: { ok: true, problems: [] as string[], skipped: [] as { path: string; bytes: number }[] },
    cascade: ["thr_old"],
    environmentThreads: ["thr_old", "thr_new"],
    threads: new Map<string, ReturnType<typeof makeThreadResponse>>([
      ["thr_old", makeThreadResponse({ id: "thr_old", projectId: "proj_1", environmentId: "env_1", providerId: "codex", title: "Старый" })],
    ]),
    waitGate: null as Promise<void> | null,
    waitResult: "matched" as "matched" | "no-match",
    onSend: null as (() => void) | null,
    onStop: null as (() => void) | null,
  };
  return world;
}
type World = ReturnType<typeof makeWorld>;

async function load(world: World, settings: Record<string, string | number | boolean> = {}) {
  const { bb, harness } = createFakePluginHost({
    pluginId: "makosh-thread-health",
    settings,
    sdk: {
      threads: {
        get: async ({ threadId }: { threadId: string }) => {
          const thread = world.threads.get(threadId);
          if (thread === undefined) throw new Error(`no thread ${threadId}`);
          return { ...thread, providerId: threadId === "thr_old" ? world.providerId : thread.providerId };
        },
        defaultExecutionOptions: async () => ({
          model: "gpt-x",
          permissionMode: "auto",
          reasoningLevel: "high",
          serviceTier: "default",
          source: "client/thread/start",
        }),
        storageLocation: async ({ threadId }: { threadId: string }) => ({ hostId: "host_a", storageRootPath: `/s/${threadId}` }),
        timeline: async () => ({ maxSeq: 100 }),
        events: {
          wait: async (args: { waitMs: string }) => {
            await world.waitGate;
            if (world.waitResult === "no-match") {
              world.clock += Number(args.waitMs);
              return null;
            }
            return { id: "e200", scope: { kind: "thread" }, threadId: "thr_old", seq: 200, createdAt: 200, type: "turn/completed", data: { status: "completed", providerThreadId: null } };
          },
          list: async (args: { types?: readonly string[]; order?: string; limit?: string; beforeSeq?: string }) => {
            const before = args.beforeSeq === undefined ? Number.POSITIVE_INFINITY : Number(args.beforeSeq);
            return world.rows
              .filter((r) => (args.types ?? []).includes(r.type) && r.seq < before)
              .sort((a, b) => (args.order === "desc" ? b.seq - a.seq : a.seq - b.seq))
              .slice(0, Number(args.limit))
              .map((r) => ({ id: `e${r.seq}`, scope: { kind: "thread" }, threadId: "thr_old", ...r }));
          },
        },
        send: async () => {
          world.onSend?.();
          return { delivery: "sent", ok: true };
        },
        wait: async () => {
          await world.waitGate;
          return world.waitResult === "matched" ? { matched: true, target: { kind: "status", status: "idle" }, threadId: "thr_old" } : {};
        },
        stop: async () => {
          world.onStop?.();
          return { ok: true };
        },
        spawn: async (args: { title: string }) => {
          const created = makeThreadResponse({ id: "thr_new", projectId: "proj_1", environmentId: "env_1", providerId: "codex", title: args.title });
          world.threads.set("thr_new", created);
          return created;
        },
        list: async (args: { environmentId?: string }) =>
          (args.environmentId === undefined ? [] : world.environmentThreads).map((id) => makeThreadResponse({ id })),
        update: async () => makeThreadResponse(),
        experimental_listCascade: async ({ threadIds }: { threadIds: string[] }) => ({
          threads: [{ threadId: threadIds[0], cascadeThreadIds: world.cascade }],
        }),
        archive: async ({ threadId }: { threadId: string }) => ({ archivedThreadIds: [threadId], ok: true }),
      },
      environments: { get: async () => ({ id: "env_1", hostId: "host_a" }) },
    } as never,
    experimental_callHostRpc: async (call) => {
      const input = call.input as { path?: string; text?: string; storageRoot?: string };
      switch (call.method) {
        case "scanSession":
          if (world.scanFails) throw new Error("machine unreachable");
          return { found: world.attachments !== null, attachments: world.attachments };
        case "exists":
          return { exists: world.files.has(input.path ?? "") };
        case "writeText":
          world.written.push({ path: input.path ?? "", text: input.text ?? "", storageRoot: input.storageRoot ?? "" });
          return { ok: true };
        case "verifyCopies":
          return world.verify;
        default:
          throw new Error(`unexpected host call ${call.method}`);
      }
    },
  });
  await createPlugin({ now: () => world.clock })(bb);
  const call = (method: string, threadId = "thr_old") => harness.behavior.callRpc(method, { threadId });
  const savedStep = async () => ((await bb.storage.kv.get("transfer:thr_old")) as { step?: string } | undefined)?.step;
  return { bb, harness, call, savedStep };
}

const hostCalls = (h: Awaited<ReturnType<typeof load>>, method: string) =>
  h.harness.inspection.experimental_hostRpcCalls.filter((c) => c.method === method);

const sign = (result: unknown, id: string) =>
  (result as { diagnosis: { signs: { id: string; severity: string; value: number | null }[] } }).diagnosis.signs.find((s) => s.id === id);

const criticalContractRows = [
  row(2, "thread/compacted", { providerThreadId: "p" }),
  row(3, "turn/started", { providerThreadId: "p" }),
  row(4, "thread/contextWindowUsage/updated", {
    providerThreadId: "p",
    contextWindowUsage: { estimated: false, modelContextWindow: 258400, usedTokens: 250000 },
  }),
];

describe("health.get", () => {
  it("diagnoses a codex thread from its events and session file", async () => {
    const world = makeWorld();
    world.rows.push(
      row(2, "turn/started", { providerThreadId: "p" }),
      row(3, "thread/contextWindowUsage/updated", {
        providerThreadId: "p",
        contextWindowUsage: { estimated: false, modelContextWindow: 258400, usedTokens: 201240 },
      }),
    );
    const h = await load(world);
    const result = await h.call("health.get");
    expect(result).toMatchObject({
      attachments: WEIGHT(54),
      transfer: null,
      bannerHidden: false,
      newThreadTitle: null,
      diagnosis: { status: "healthy", showBanner: false },
    });
    expect(sign(result, "context-limit")).toMatchObject({ severity: "ok", value: 77 });
    expect(sign(result, "heavy-history")).toMatchObject({ severity: "ok", value: 54 });
    expect(hostCalls(h, "scanSession")[0]).toMatchObject({
      hostId: "host_a",
      input: { sessionId: SESSION, codexHome: null },
    });
    await h.harness.lifecycle.dispose();
  });

  it("answers with attachments null when the machine cannot be reached", async () => {
    const world = makeWorld();
    world.scanFails = true;
    const h = await load(world);
    const result = await h.call("health.get");
    expect(result).toMatchObject({ attachments: null });
    expect(sign(result, "heavy-history")).toMatchObject({ severity: "unknown", value: null });
    await h.harness.lifecycle.dispose();
  });

  it("does not scan a thread of another provider", async () => {
    const world = makeWorld();
    world.providerId = "claude-code";
    const h = await load(world);
    expect(await h.call("health.get")).toMatchObject({ attachments: null });
    expect(hostCalls(h, "scanSession")).toHaveLength(0);
    await h.harness.lifecycle.dispose();
  });

  it("answers with attachments null when the thread has no identity event", async () => {
    const world = makeWorld();
    world.rows = [];
    const h = await load(world);
    expect(await h.call("health.get")).toMatchObject({ attachments: null });
    expect(hostCalls(h, "scanSession")).toHaveLength(0);
    await h.harness.lifecycle.dispose();
  });

  it("reuses a scan for sixty seconds", async () => {
    const world = makeWorld();
    const h = await load(world);
    await h.call("health.get");
    world.clock += 59_000;
    await h.call("health.get");
    expect(hostCalls(h, "scanSession")).toHaveLength(1);
    world.clock += 2_000;
    await h.call("health.get");
    expect(hostCalls(h, "scanSession")).toHaveLength(2);
    await h.harness.lifecycle.dispose();
  });

  it("takes the thresholds from the settings", async () => {
    const world = makeWorld();
    const h = await load(world, { heavyWarnBytes: 50 });
    expect(sign(await h.call("health.get"), "heavy-history")).toMatchObject({ severity: "warn", value: 54 });
    await h.harness.lifecycle.dispose();
  });
});

describe("health.dismiss", () => {
  it("hides the banner at the same severity and shows it again when it gets worse", async () => {
    const world = makeWorld();
    world.rows.push(...criticalContractRows);
    const h = await load(world);
    expect(await h.call("health.get")).toMatchObject({ bannerHidden: false, diagnosis: { showBanner: true } });
    expect(await h.call("health.dismiss")).toEqual({ ok: true });
    expect(await h.bb.storage.kv.get("dismissed:thr_old")).toBe(10);
    expect(await h.call("health.get")).toMatchObject({ bannerHidden: true });
    // A warning appears next to the critical sign: 1 critical and 1 warning is 11, above the stored 10.
    world.attachments = WEIGHT(9_000_000);
    world.clock += 61_000;
    expect(await h.call("health.get")).toMatchObject({ bannerHidden: false });
    await h.harness.lifecycle.dispose();
  });
});

describe("events", () => {
  it("invalidates the health read of the thread that changed", async () => {
    const world = makeWorld();
    const h = await load(world);
    await h.harness.behavior.emitThreadEvent("experimental_thread.events", {
      thread: makeThreadResponse({ id: "thr_old" }),
      sequence: 5,
    });
    expect(h.harness.inspection.experimental_rpcInvalidations).toEqual([["health:thr_old"]]);
    await h.harness.lifecycle.dispose();
  });
});

describe("transfer.start", () => {
  it("answers before the old agent has finished and carries on in the background", async () => {
    const world = makeWorld();
    let release: () => void = () => undefined;
    world.waitGate = new Promise<void>((resolve) => {
      release = resolve;
    });
    world.files.add("/s/thr_old/handoff-1000000.md");
    const h = await load(world);
    const first = await h.call("transfer.start");
    expect(first).toMatchObject({ threadId: "thr_old", step: "asking-old", route: "old-agent", handoffPath: "/s/thr_old/handoff-1000000.md" });
    expect(await h.savedStep()).toBe("asking-old");
    expect(h.harness.inspection.experimental_rpcInvalidations).toContainEqual(["health:thr_old"]);

    release();
    await vi.waitFor(async () => expect(await h.savedStep()).toBe("waiting-copy"));
    const spawns = h.harness.inspection.sdk.callsTo("threads.spawn");
    expect(spawns).toHaveLength(1);
    expect(spawns[0]?.[0]).toMatchObject({
      environment: { type: "reuse", environmentId: "env_1" },
      projectId: "proj_1",
      providerId: "codex",
      model: "gpt-x",
      title: "Старый (продолжение)",
    });
    expect(spawns[0]?.[0]).not.toHaveProperty("lifecycleOwnerThreadId");
    expect(spawns[0]?.[0]).not.toHaveProperty("sourceThreadId");
    await h.harness.lifecycle.dispose();
  });

  it("does nothing more after the plugin is disposed while the old agent is still working", async () => {
    const world = makeWorld();
    let release: () => void = () => undefined;
    world.waitGate = new Promise<void>((resolve) => {
      release = resolve;
    });
    world.files.add("/s/thr_old/handoff-1000000.md");
    const h = await load(world);
    await h.call("transfer.start");
    const invalidations = h.harness.inspection.experimental_rpcInvalidations.length;
    await h.harness.lifecycle.dispose();
    release();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(h.harness.inspection.sdk.callsTo("threads.spawn")).toHaveLength(0);
    expect(h.harness.inspection.experimental_rpcInvalidations).toHaveLength(invalidations);
  });

  it("runs two simultaneous starts as one transfer", async () => {
    const world = makeWorld();
    world.files.add("/s/thr_old/handoff-1000000.md");
    const h = await load(world);
    const [a, b] = await Promise.all([h.call("transfer.start"), h.call("transfer.start")]);
    expect(a).toMatchObject({ threadId: "thr_old", step: "asking-old" });
    expect(b).toMatchObject({ threadId: "thr_old", step: "asking-old" });
    await vi.waitFor(async () => expect(await h.savedStep()).toBe("waiting-copy"));
    expect(h.harness.inspection.sdk.callsTo("threads.spawn")).toHaveLength(1);
    expect(h.harness.inspection.sdk.callsTo("threads.send")).toHaveLength(1);
    await h.harness.lifecycle.dispose();
  });

  it("goes to the new agent route and writes the digest when the thread has a critical history", async () => {
    const world = makeWorld();
    world.attachments = WEIGHT(40_000_000);
    world.rows.push(row(2, "provider/error", { message: "stream closed", providerThreadId: "p" }));
    const h = await load(world);
    const state = await h.call("transfer.start");
    expect(state).toMatchObject({ route: "new-agent", step: "spawning", handoffPath: null });
    await vi.waitFor(async () => expect(await h.savedStep()).toBe("waiting-copy"));
    expect(world.written).toHaveLength(1);
    expect(world.written[0]).toMatchObject({ path: "/s/thr_old/thread-health/digest.md", storageRoot: "/s/thr_old" });
    expect(world.written[0]?.text).toContain("stream closed");
    expect(h.harness.inspection.sdk.callsTo("threads.send")).toHaveLength(0);
    await h.harness.lifecycle.dispose();
  });

  it("refuses a thread that is running a turn", async () => {
    const world = makeWorld();
    world.threads.set("thr_old", { ...world.threads.get("thr_old")!, status: "active" });
    const h = await load(world);
    expect(await h.call("transfer.start")).toMatchObject({
      step: "failed",
      error: "Тред выполняет ход. Остановите его и повторите.",
    });
    expect(h.harness.inspection.sdk.callsTo("threads.send")).toHaveLength(0);
    await h.harness.lifecycle.dispose();
  });

  it("stops an old agent that does not finish and falls back to the new agent route", async () => {
    const world = makeWorld();
    world.waitResult = "no-match";
    // The prompt starts a turn that never ends: the thread is active when the wait gives up.
    world.onSend = () => world.threads.set("thr_old", { ...world.threads.get("thr_old")!, status: "active" });
    world.onStop = () => world.threads.set("thr_old", { ...world.threads.get("thr_old")!, status: "idle" });
    const h = await load(world);
    await h.call("transfer.start");
    await vi.waitFor(async () => expect(await h.savedStep()).toBe("waiting-copy"));
    expect(h.harness.inspection.sdk.callsTo("threads.stop")).toEqual([[{ threadId: "thr_old" }]]);
    expect(await h.bb.storage.kv.get("transfer:thr_old")).toMatchObject({ route: "new-agent", handoffPath: null });
    expect(world.written).toHaveLength(1);
    await h.harness.lifecycle.dispose();
  });

  it("spawns nothing while the stopped old agent is still running", async () => {
    const world = makeWorld();
    world.waitResult = "no-match";
    world.files.add("/s/thr_old/handoff-1000000.md");
    world.onSend = () => world.threads.set("thr_old", { ...world.threads.get("thr_old")!, status: "active" });
    const h = await load(world);
    await h.call("transfer.start");
    await vi.waitFor(async () => expect(await h.savedStep()).toBe("failed"));
    expect(await h.bb.storage.kv.get("transfer:thr_old")).toMatchObject({
      error: "Старый тред не остановился. Дождитесь остановки и повторите перенос.",
      newThreadId: null,
    });
    expect(h.harness.inspection.sdk.callsTo("threads.spawn")).toHaveLength(0);
    await h.harness.lifecycle.dispose();
  });
});

describe("resume", () => {
  const savedState = (step: string) => ({
    threadId: "thr_old",
    step,
    route: "new-agent",
    newThreadId: null,
    handoffPath: null,
    digestPath: null,
    blockedBy: [],
    error: null,
    startedAt: 900_000,
    copyDeadlineAt: null,
  });

  it("picks up a saved spawning state on the next health.get", async () => {
    const world = makeWorld();
    const h = await load(world);
    await h.bb.storage.kv.set("transfer:thr_old", savedState("spawning"));
    const result = await h.call("health.get");
    expect(result).toMatchObject({ transfer: { step: "spawning" } });
    await vi.waitFor(async () => expect(await h.savedStep()).toBe("waiting-copy"));
    expect(h.harness.inspection.sdk.callsTo("threads.spawn")).toHaveLength(1);
    // A second read while nothing is running must not start another spawn.
    await h.call("health.get");
    expect(h.harness.inspection.sdk.callsTo("threads.spawn")).toHaveLength(1);
    await h.harness.lifecycle.dispose();
  });

  it("does not resend the prompt to the old agent when resuming asking-old", async () => {
    const world = makeWorld();
    const h = await load(world);
    await h.bb.storage.kv.set("transfer:thr_old", { ...savedState("asking-old"), route: "old-agent", handoffPath: "/s/thr_old/handoff.md" });
    await h.call("health.get");
    await vi.waitFor(async () => expect(await h.savedStep()).toBe("waiting-copy"));
    expect(h.harness.inspection.sdk.callsTo("threads.send")).toHaveLength(0);
    await h.harness.lifecycle.dispose();
  });

  it("checks the copy on health.get while waiting for it", async () => {
    const world = makeWorld();
    world.files.add("/s/thr_new/handoff-copied.json");
    world.threads.set("thr_new", makeThreadResponse({ id: "thr_new", environmentId: "env_1", providerId: "codex", title: "Новый" }));
    const h = await load(world);
    await h.bb.storage.kv.set("transfer:thr_old", {
      ...savedState("waiting-copy"),
      newThreadId: "thr_new",
      copyDeadlineAt: 5_000_000,
    });
    const result = await h.call("health.get");
    expect(result).toMatchObject({
      transfer: { step: "moved", blockedBy: ["Автоархивация выключена"] },
      newThreadTitle: "Новый",
    });
    expect(h.harness.inspection.sdk.callsTo("threads.archive")).toHaveLength(0);
    await h.harness.lifecycle.dispose();
  });
});

describe("transfer.archive", () => {
  const moved = {
    threadId: "thr_old",
    step: "moved",
    route: "old-agent",
    newThreadId: "thr_new",
    handoffPath: "/s/thr_old/handoff.md",
    digestPath: null,
    blockedBy: ["Автоархивация выключена"],
    error: null,
    startedAt: 900_000,
    copyDeadlineAt: 5_000_000,
  };

  it("archives the old thread when nothing else goes with it", async () => {
    const world = makeWorld();
    const h = await load(world);
    await h.bb.storage.kv.set("transfer:thr_old", moved);
    expect(await h.call("transfer.archive")).toMatchObject({ step: "archived", blockedBy: [] });
    expect(h.harness.inspection.sdk.callsTo("threads.archive")).toEqual([[{ threadId: "thr_old" }]]);
    await h.harness.lifecycle.dispose();
  });

  it("does not archive when the cascade takes another thread along", async () => {
    const world = makeWorld();
    world.cascade = ["thr_old", "thr_other"];
    const h = await load(world);
    await h.bb.storage.kv.set("transfer:thr_old", moved);
    expect(await h.call("transfer.archive")).toMatchObject({
      step: "moved",
      blockedBy: ["Архивация заберёт другие треды: 1"],
    });
    expect(h.harness.inspection.sdk.callsTo("threads.archive")).toHaveLength(0);
    await h.harness.lifecycle.dispose();
  });

  it("archives once when two requests arrive together", async () => {
    const world = makeWorld();
    const h = await load(world);
    await h.bb.storage.kv.set("transfer:thr_old", moved);
    await Promise.all([h.call("transfer.archive"), h.call("transfer.archive")]);
    expect(h.harness.inspection.sdk.callsTo("threads.archive")).toHaveLength(1);
    await h.harness.lifecycle.dispose();
  });
});

describe("settings", () => {
  it("declares autoArchive off, with the reason", async () => {
    const world = makeWorld();
    const h = await load(world);
    const descriptors = h.harness.inspection.registrations.settingsDescriptors;
    expect(descriptors.autoArchive).toMatchObject({ type: "boolean", default: false });
    expect(Object.keys(descriptors)).toEqual([
      "heavyWarnBytes",
      "heavyCriticalBytes",
      "dropsWarn",
      "failedTurnsCritical",
      "contextWarnPct",
      "contextCriticalPct",
      "compactionRecentTurns",
      "slowStartMs",
      "slowStartTurns",
      "codexHome",
      "autoArchive",
    ]);
    expect(descriptors.heavyWarnBytes).toMatchObject({ default: 8_000_000 });
    expect(descriptors.contextCriticalPct).toMatchObject({ default: 95 });
    expect(descriptors.codexHome).toMatchObject({ type: "string", default: "" });
    await h.harness.lifecycle.dispose();
  });

  it("registers no agent tool", async () => {
    const world = makeWorld();
    const h = await load(world);
    expect(h.harness.inspection.registrations.rpcMethods).toEqual([
      "health.get",
      "health.dismiss",
      "transfer.start",
      "transfer.archive",
    ]);
    await h.harness.lifecycle.dispose();
  });
});
