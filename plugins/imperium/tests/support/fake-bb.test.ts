import { describe, expect, it } from "vitest";
import type { PluginBbSdk } from "@get-bb/plugin-sdk";
import type { ClockPort, ThreadEnvironment } from "../../src/core/ports/index.ts";
import { ImperiumMetadataFromHostSchema, threadStatusFromHost } from "../../src/core/ports/index.ts";
import { FakeBbConnectionLost, FakeBbHttpError, createFakeBb, type FakeBb } from "./fake-bb.ts";

type SpawnArgs = Parameters<PluginBbSdk["threads"]["spawn"]>[0];

const METADATA = {
  imperium: { clusterId: "c1", dispatchId: "d1", assignmentId: "a1", attemptId: "t1", epoch: 3, fence: 1, payloadHash: "h1" },
};

const spawnArgs = (over: Partial<SpawnArgs> = {}): SpawnArgs => ({
  projectId: "p1",
  prompt: "do it",
  providerId: "codex",
  model: "gpt-x",
  environment: { type: "reuse", environmentId: "env_1" },
  title: "[Империум] job",
  pluginMetadata: METADATA,
  ...over,
} as SpawnArgs);

const withDispatch = (id: string): Partial<SpawnArgs> => ({ pluginMetadata: { imperium: { ...METADATA.imperium, dispatchId: id } } });
const fail = (p: Promise<unknown>) => p.then(() => null, (e: unknown) => e);

const seenEvents = (fake: FakeBb) => {
  const seen: string[] = [];
  for (const n of ["thread.created", "thread.deleted", "thread.archived", "thread.failed", "thread.idle"] as const) {
    fake.bbEvents.on(n, (e) => seen.push(`${e.name}:${e.threadId}@${e.at}`));
  }
  return seen;
};

describe("fake-bb: spawn (T009 §3.3 п.2)", () => {
  it("without environment the host answers HTTP 400 invalid_request and keeps the original body", async () => {
    const fake = createFakeBb();
    const { environment: _e, ...noEnv } = spawnArgs() as SpawnArgs & { environment?: unknown };
    const err = await fail(fake.sdk.threads.spawn(noEnv as SpawnArgs));
    expect(err).toBeInstanceOf(FakeBbHttpError);
    expect((err as FakeBbHttpError).status).toBe(400);
    expect((err as FakeBbHttpError).code).toBe("invalid_request");
    expect((err as FakeBbHttpError).body).toBe('{"status":400,"code":"invalid_request","message":"environment is required"}');
    expect(await fake.sdk.threads.list({ includeHidden: true, limit: 50 })).toEqual([]);
  });

  it("creates a thread: origin set by the server, row has no hostId/execution, metadata read back as the same object", async () => {
    const fake = createFakeBb({ clockStart: 1_000 });
    const row = await fake.sdk.threads.spawn(spawnArgs());
    expect(row.id).toBe("thr_fake_1");
    expect(row.originPluginId).toBe("imperium");
    expect(row.title).toBe("[Империум] job");
    expect(row.providerId).toBe("codex");
    expect(row.createdAt).toBe(1_000);
    expect(row.status).toBe("starting");
    expect(row).not.toHaveProperty("hostId");
    expect(row).not.toHaveProperty("execution");
    expect(await fake.sdk.threads.getPluginMetadata({ threadId: "thr_fake_1" })).toEqual(METADATA);
    expect(fake.calls.map((c) => c.method)).toEqual(["threads.spawn", "threads.getPluginMetadata"]);
  });

  it("the spawn call records exactly the arguments it was given and takes no signal", async () => {
    const fake = createFakeBb();
    await fake.sdk.threads.spawn(spawnArgs());
    expect(fake.calls[0]).toEqual({ method: "threads.spawn", args: spawnArgs() });
    expect(fake.sdk.threads.spawn.length).toBe(1);
  });

  it("the executed model is visible in the requested-turn event and in defaultExecutionOptions", async () => {
    const fake = createFakeBb();
    const row = await fake.sdk.threads.spawn(spawnArgs({ providerId: "claude-code", model: "claude-sonnet-5-5" }));
    expect(await fake.sdk.threads.defaultExecutionOptions({ threadId: row.id })).toMatchObject({ model: "claude-sonnet-5-5" });
    const events = await fake.sdk.threads.events.list({ threadId: row.id });
    const requested = events.find((e) => e.type === "client/turn/requested");
    expect(requested && "execution" in requested.data ? requested.data.execution.model : null).toBe("claude-sonnet-5-5");
  });

  it("parentThreadId reaches the thread (needed by the local_parent_only check)", async () => {
    const fake = createFakeBb();
    const parent = fake.controls.seedForeignThread({ projectId: "p1", originPluginId: null });
    const row = await fake.sdk.threads.spawn(spawnArgs({ parentThreadId: parent }));
    expect(row.parentThreadId).toBe(parent);
    expect((await fake.sdk.threads.get({ threadId: row.id })).parentThreadId).toBe(parent);
  });
});

describe("ThreadEnvironment of the port is accepted by the SDK type (F-32)", () => {
  it("every port variant is assignable to CreateThreadRequest.environment and the double accepts it", async () => {
    const variants: ThreadEnvironment[] = [
      { type: "project-default" },
      { type: "reuse", environmentId: "env_1" },
      { type: "host", hostId: "host_fake", workspace: { type: "managed-worktree", baseBranch: { kind: "named", name: "main" } } },
      { type: "host", hostId: "host_fake", workspace: { type: "unmanaged", path: null } },
      { type: "host", hostId: "host_fake", workspace: { type: "personal" } },
    ];
    for (const environment of variants) {
      const sdkEnvironment: SpawnArgs["environment"] = environment; // compile-time: the port type fits the SDK type
      const fake = createFakeBb();
      expect((await fake.sdk.threads.spawn(spawnArgs({ environment: sdkEnvironment }))).id).toBe("thr_fake_1");
    }
  });
});

describe("fake-bb: lost answer after creation (A-2)", () => {
  it("lose-response creates the thread, fails the call with a connection error, and list sees the thread", async () => {
    const fake = createFakeBb();
    fake.faults.nextSpawn("lose-response");
    const err = await fail(fake.sdk.threads.spawn(spawnArgs()));
    expect(err).toBeInstanceOf(FakeBbConnectionLost);
    expect((err as Error).message).toBe("connection lost: ECONNRESET");
    const listed = await fake.sdk.threads.list({ originPluginId: "imperium", includeHidden: true, limit: 50 });
    expect(listed.map((t) => t.id)).toEqual(["thr_fake_1"]);
    expect(await fake.sdk.threads.getPluginMetadata({ threadId: "thr_fake_1" })).toEqual(METADATA);
  });

  it("hang-after-create: the call never answers, the thread exists", async () => {
    const fake = createFakeBb();
    fake.faults.nextSpawn("hang-after-create");
    let settled = false;
    void fake.sdk.threads.spawn(spawnArgs()).then(() => (settled = true), () => (settled = true));
    await Promise.resolve();
    expect(settled).toBe(false);
    expect((await fake.sdk.threads.list({ includeHidden: true, limit: 50 })).length).toBe(1);
  });

  it("hang (before creation): no thread yet", async () => {
    const fake = createFakeBb();
    fake.faults.nextSpawn("hang");
    void fake.sdk.threads.spawn(spawnArgs());
    await Promise.resolve();
    expect(await fake.sdk.threads.list({ includeHidden: true, limit: 50 })).toEqual([]);
    fake.controls.completeLateCreations();
    expect(await fake.sdk.threads.list({ includeHidden: true, limit: 50 })).toEqual([]);
  });

  it("hang-create-later: the host has no signal, so the thread appears after the caller gave up (ADR-0004 §2а.6 п.4)", async () => {
    const fake = createFakeBb();
    fake.faults.nextSpawn("hang-create-later");
    void fake.sdk.threads.spawn(spawnArgs());
    expect(await fake.sdk.threads.list({ includeHidden: true, limit: 50 })).toEqual([]);
    fake.controls.completeLateCreations();
    const late = await fake.sdk.threads.list({ includeHidden: true, limit: 50 });
    expect(late.map((t) => t.id)).toEqual(["thr_fake_1"]);
    expect(await fake.sdk.threads.getPluginMetadata({ threadId: "thr_fake_1" })).toEqual(METADATA);
  });

  it("a fault applies to one call only", async () => {
    const fake = createFakeBb();
    fake.faults.nextSpawn("lose-response");
    await fake.sdk.threads.spawn(spawnArgs()).catch(() => undefined);
    const second = await fake.sdk.threads.spawn(spawnArgs(withDispatch("d2")));
    expect(second.id).toBe("thr_fake_2");
  });
});

describe("fake-bb: phantom thread (T009 §3.3 п.3)", () => {
  it("hook-failed answers 502, emits created+deleted in one millisecond, leaves no listed thread and no metadata", async () => {
    const fake = createFakeBb({ clockStart: 5_000 });
    const seen = seenEvents(fake);
    fake.faults.nextSpawn("hook-failed");
    const err = await fail(fake.sdk.threads.spawn(spawnArgs()));
    expect((err as FakeBbHttpError).status).toBe(502);
    expect((err as FakeBbHttpError).code).toBe("dispatch_hook_failed");
    expect(seen).toEqual(["thread.created:thr_fake_1@5000", "thread.deleted:thr_fake_1@5000"]);
    expect(await fake.sdk.threads.list({ includeHidden: true, limit: 50 })).toEqual([]);
    expect(await fake.sdk.threads.getPluginMetadata({ threadId: "thr_fake_1" })).toEqual({});
  });

  it("a deleted thread answers HTTP 404 on get, send, stop, events and queue (QA F26)", async () => {
    const fake = createFakeBb();
    const row = await fake.sdk.threads.spawn(spawnArgs());
    fake.controls.deleteThread(row.id);
    const t = fake.sdk.threads;
    for (const call of [
      () => t.get({ threadId: row.id }),
      () => t.send({ threadId: row.id, input: [], mode: "auto" } as never),
      () => t.stop({ threadId: row.id }),
      () => t.events.list({ threadId: row.id }),
      () => t.queue.list({ threadId: row.id }),
    ]) {
      const err = await fail(call());
      expect((err as FakeBbHttpError).status).toBe(404);
    }
  });
});

describe("fake-bb: provider says available but the launch fails (T009 §3.3 п.6)", () => {
  it("spawn succeeds; the turn is rejected later with the original reason (ADR-0004 §2а.6 п.3)", async () => {
    const fake = createFakeBb({ unlaunchableProviders: ["claude-code"] });
    expect((await fake.sdk.providers.list()).find((p) => p.id === "claude-code")).toEqual({ id: "claude-code", available: true });
    const row = await fake.sdk.threads.spawn(spawnArgs({ providerId: "claude-code", model: "claude-sonnet-5-5" }));
    expect(row.status).toBe("starting");
    expect(row.failedTurn).toBeNull();
    const seen = seenEvents(fake);
    fake.controls.settleTurns();
    const after = await fake.sdk.threads.get({ threadId: row.id });
    expect(after.status).toBe("error");
    expect(after.failedTurn).toEqual({ inputAccepted: false, retryQueued: false, turnRequestId: `req_${row.id}` });
    const events = await fake.sdk.threads.events.list({ threadId: row.id });
    const last = events.at(-1);
    expect(last?.type).toBe("client/turn/rejected");
    expect(last?.type === "client/turn/rejected" ? `${last.data.reason}: ${last.data.message}` : null).toBe("command_failed: bb could not find the Claude Code CLI");
    expect(seen).toEqual([`thread.failed:${row.id}@0`]);
  });
});

describe("fake-bb: threads.list (A-3)", () => {
  it("120 plugin threads come in pages of 50, 50, 20; a bigger limit is cut to 50; filters narrow the set", async () => {
    const fake = createFakeBb();
    for (let i = 0; i < 120; i++) await fake.sdk.threads.spawn(spawnArgs(withDispatch(`d${i}`)));
    fake.controls.seedForeignThread({ projectId: "p1", originPluginId: "other-plugin" });
    fake.controls.seedForeignThread({ projectId: "p2", originPluginId: "imperium" });
    const f = { originPluginId: "imperium", projectId: "p1", includeHidden: true, limit: 50 } as const;
    const pages = [
      await fake.sdk.threads.list({ ...f, offset: 0 }),
      await fake.sdk.threads.list({ ...f, offset: 50 }),
      await fake.sdk.threads.list({ ...f, offset: 100 }),
      await fake.sdk.threads.list({ ...f, offset: 150 }),
    ];
    expect(pages.map((p) => p.length)).toEqual([50, 50, 20, 0]);
    expect(new Set(pages.flat().map((t) => t.id)).size).toBe(120);
    expect((await fake.sdk.threads.list({ ...f, limit: 500 })).length).toBe(50);
  });

  it("threadIds narrows the set (QA F23); more than 200 ids is refused with 400", async () => {
    const fake = createFakeBb();
    const a = await fake.sdk.threads.spawn(spawnArgs(withDispatch("a")));
    await fake.sdk.threads.spawn(spawnArgs(withDispatch("b")));
    const only = await fake.sdk.threads.list({ threadIds: [a.id, "nope"], limit: 50, includeHidden: true });
    expect(only.map((t) => t.id)).toEqual([a.id]);
    expect(await fake.sdk.threads.list({ threadIds: [], limit: 50 })).toEqual([]);
    const err = await fail(fake.sdk.threads.list({ threadIds: Array.from({ length: 201 }, (_, i) => `t${i}`), limit: 50 }));
    expect((err as FakeBbHttpError).status).toBe(400);
  });

  it("parentThreadId filters (QA F24)", async () => {
    const fake = createFakeBb();
    const parent = fake.controls.seedForeignThread({ projectId: "p1", originPluginId: null });
    const child = await fake.sdk.threads.spawn(spawnArgs({ parentThreadId: parent }));
    await fake.sdk.threads.spawn(spawnArgs(withDispatch("other")));
    const found = await fake.sdk.threads.list({ parentThreadId: parent, limit: 50 });
    expect(found.map((t) => t.id)).toEqual([child.id]);
  });

  it("an archived thread stays in the list (T009 evidence 22); archived:false drops it; hidden needs includeHidden", async () => {
    const fake = createFakeBb();
    const row = await fake.sdk.threads.spawn(spawnArgs());
    fake.controls.archiveThread(row.id);
    expect((await fake.sdk.threads.list({ originPluginId: "imperium", limit: 50 })).length).toBe(1);
    expect(await fake.sdk.threads.list({ originPluginId: "imperium", archived: false, limit: 50 })).toEqual([]);
    fake.controls.hideThread(row.id);
    expect(await fake.sdk.threads.list({ originPluginId: "imperium", limit: 50 })).toEqual([]);
    expect((await fake.sdk.threads.list({ originPluginId: "imperium", includeHidden: true, limit: 50 })).length).toBe(1);
  });

  it("reorderList reverses the order (the host promises none); mutateBetweenPages shifts later pages", async () => {
    const fake = createFakeBb();
    for (let i = 0; i < 3; i++) await fake.sdk.threads.spawn(spawnArgs(withDispatch(`d${i}`)));
    fake.faults.reorderList(true);
    expect((await fake.sdk.threads.list({ limit: 50 })).map((t) => t.id)).toEqual(["thr_fake_3", "thr_fake_2", "thr_fake_1"]);
    fake.faults.reorderList(false);
    const first = await fake.sdk.threads.list({ limit: 2, offset: 0 });
    fake.faults.mutateBetweenPages(() => fake.controls.deleteThread("thr_fake_1"));
    await fake.sdk.threads.list({ limit: 2, offset: 0 });
    const second = await fake.sdk.threads.list({ limit: 2, offset: 2 });
    expect(first.map((t) => t.id)).toEqual(["thr_fake_1", "thr_fake_2"]);
    expect(second).toEqual([]); // thr_fake_3 shifted into the first page and is skipped
  });
});

describe("fake-bb: events are acceleration only (T009 §3.3 п.4)", () => {
  it("dropped events never reach the handler; duplicated events arrive twice", async () => {
    const fake = createFakeBb();
    const seen = seenEvents(fake);
    fake.faults.dropEvents(["thread.created"]);
    await fake.sdk.threads.spawn(spawnArgs());
    expect(seen).toEqual([]);
    fake.faults.dropEvents([]);
    fake.faults.duplicateEvents(["thread.archived"]);
    fake.controls.archiveThread("thr_fake_1");
    expect(seen).toEqual(["thread.archived:thr_fake_1@0", "thread.archived:thr_fake_1@0"]);
  });

  it("an archive during plugin unload is lost; after reload old subscriptions are gone too; archivedAt is visible through get", async () => {
    const fake = createFakeBb({ clockStart: 10 });
    const seen = seenEvents(fake);
    const row = await fake.sdk.threads.spawn(spawnArgs());
    seen.length = 0;
    fake.controls.unloadPlugin();
    fake.clock.advance(5);
    fake.controls.archiveThread(row.id);
    fake.controls.loadPlugin();
    fake.controls.archiveThread(row.id); // after reload the plugin has not subscribed again
    expect(seen).toEqual([]);
    expect((await fake.sdk.threads.get({ threadId: row.id })).archivedAt).toBe(15);
    const again = seenEvents(fake);
    fake.controls.archiveThread(row.id);
    expect(again).toEqual([`thread.archived:${row.id}@15`]);
  });

  it("events.list works while the plugin is unloaded, carries seq, and pages by 100 with afterSeq (QA F28)", async () => {
    const fake = createFakeBb();
    const row = await fake.sdk.threads.spawn(spawnArgs());
    fake.controls.unloadPlugin();
    const events = await fake.sdk.threads.events.list({ threadId: row.id });
    expect(events.map((e) => [e.seq, e.type])).toEqual([[1, "system/thread-provisioning"], [2, "client/turn/requested"]]);
    expect((await fake.sdk.threads.events.list({ threadId: row.id, afterSeq: 1 })).map((e) => e.seq)).toEqual([2]);
    expect((await fake.sdk.threads.events.list({ threadId: row.id, limit: 1 })).map((e) => e.seq)).toEqual([1]);
    expect(((await fail(fake.sdk.threads.events.list({ threadId: row.id, limit: 101 }))) as FakeBbHttpError).status).toBe(400);
    for (let i = 0; i < 150; i++) await fake.sdk.threads.send({ threadId: row.id, input: [{ type: "text", text: `m${i}`, mentions: [] }], mode: "auto" } as never);
    const page1 = await fake.sdk.threads.events.list({ threadId: row.id });
    const page2 = await fake.sdk.threads.events.list({ threadId: row.id, afterSeq: page1.at(-1)?.seq ?? 0 });
    expect([page1.length, page2.length]).toEqual([100, 52]);
  });

  it("createdEvent after-response: thread.created is held until flushPendingEvents (A-4 order switch)", async () => {
    const fake = createFakeBb({ createdEvent: "after-response" });
    const seen = seenEvents(fake);
    await fake.sdk.threads.spawn(spawnArgs());
    expect(seen).toEqual([]);
    fake.controls.flushPendingEvents();
    expect(seen).toEqual(["thread.created:thr_fake_1@0"]);
  });
});

describe("fake-bb: send, queue, stop, archive (A-5)", () => {
  const sendArgs = (text: string) => ({ threadId: "thr_fake_1", input: [{ type: "text", text, mentions: [] }], mode: "auto" }) as never;

  it("send answers delivery sent with a sequence; the text is searchable in events", async () => {
    const fake = createFakeBb();
    const row = await fake.sdk.threads.spawn(spawnArgs());
    const res = await fake.sdk.threads.send(sendArgs("hello ⟦imperium:msg:m1⟧"));
    expect(res).toEqual({ ok: true, delivery: "sent", messageSequence: 3 });
    expect(fake.controls.sentMessages(row.id)).toEqual(["hello ⟦imperium:msg:m1⟧"]);
    const events = await fake.sdk.threads.events.list({ threadId: row.id });
    const texts = events.flatMap((e) => (e.type === "client/turn/requested" ? e.data.input.map((i) => ("text" in i ? i.text : "")) : []));
    expect(texts).toEqual(["do it", "hello ⟦imperium:msg:m1⟧"]);
  });

  it("with queueSends the message lands in queue.list", async () => {
    const fake = createFakeBb();
    const row = await fake.sdk.threads.spawn(spawnArgs());
    fake.faults.queueSends(true);
    const res = await fake.sdk.threads.send(sendArgs("later"));
    expect(res).toMatchObject({ ok: true, delivery: "queued", queuedMessage: { id: "q_fake_1" } });
    const queue = await fake.sdk.threads.queue.list({ threadId: row.id });
    expect(queue.map((q) => q.id)).toEqual(["q_fake_1"]);
    expect(fake.controls.sentMessages(row.id)).toEqual([]);
  });

  it("stop answers stopping and leaves the thread stopping until the host confirms; then idle", async () => {
    const fake = createFakeBb();
    const row = await fake.sdk.threads.spawn(spawnArgs());
    const seen = seenEvents(fake);
    expect(await fake.sdk.threads.stop({ threadId: row.id })).toEqual({ ok: true, progress: "in-progress", status: "stopping" });
    expect((await fake.sdk.threads.get({ threadId: row.id })).status).toBe("stopping");
    fake.controls.confirmStop(row.id);
    expect((await fake.sdk.threads.get({ threadId: row.id })).status).toBe("idle");
    expect(seen).toEqual([`thread.idle:${row.id}@0`]);
  });

  it("archive sets archivedAt and answers the archived ids", async () => {
    const fake = createFakeBb({ clockStart: 7 });
    const row = await fake.sdk.threads.spawn(spawnArgs());
    expect(await fake.sdk.threads.archive({ threadId: row.id })).toEqual({ ok: true, archivedThreadIds: [row.id] });
    expect((await fake.sdk.threads.get({ threadId: row.id })).archivedAt).toBe(7);
  });

  it("get/send of a missing thread is HTTP 404", async () => {
    const fake = createFakeBb();
    expect(((await fail(fake.sdk.threads.get({ threadId: "nope" }))) as FakeBbHttpError).status).toBe(404);
    expect(((await fail(fake.sdk.threads.send({ ...(sendArgs("x") as object), threadId: "nope" } as never))) as FakeBbHttpError).status).toBe(404);
  });
});

describe("fake-bb: statuses and metadata are what the ports expect", () => {
  it("every host status the double can produce maps to itself in the port vocabulary", async () => {
    const fake = createFakeBb({ unlaunchableProviders: ["codex"] });
    const row = await fake.sdk.threads.spawn(spawnArgs());
    const seenStatuses: string[] = [row.status];
    fake.controls.settleTurns();
    seenStatuses.push((await fake.sdk.threads.get({ threadId: row.id })).status);
    fake.controls.activateThread(row.id);
    seenStatuses.push((await fake.sdk.threads.get({ threadId: row.id })).status);
    await fake.sdk.threads.stop({ threadId: row.id });
    seenStatuses.push((await fake.sdk.threads.get({ threadId: row.id })).status);
    fake.controls.confirmStop(row.id);
    seenStatuses.push((await fake.sdk.threads.get({ threadId: row.id })).status);
    expect(seenStatuses).toEqual(["starting", "error", "active", "stopping", "idle"]);
    expect(seenStatuses.map(threadStatusFromHost)).toEqual(seenStatuses);
  });

  it("metadata written by the double parses into the four states", async () => {
    const fake = createFakeBb();
    const row = await fake.sdk.threads.spawn(spawnArgs());
    const mirror = fake.controls.seedForeignThread({ projectId: "p1", originPluginId: "imperium", providerId: "imperium-mirror" });
    const parse = async (id: string) => {
      const [meta, thread] = [await fake.sdk.threads.getPluginMetadata({ threadId: id }), await fake.sdk.threads.get({ threadId: id })];
      return ImperiumMetadataFromHostSchema.parse({ pluginMetadata: meta, providerId: thread.providerId }).state;
    };
    expect(await parse(row.id)).toBe("dispatch");
    fake.controls.setPluginMetadata(mirror, { imperium: { kind: "mirror" } });
    expect(await parse(mirror)).toBe("mirror");
    fake.controls.setPluginMetadata(row.id, { imperium: { kind: "mirror" } });
    expect(await parse(row.id)).toBe("invalid"); // provider is codex, not imperium-mirror
    fake.controls.setPluginMetadata(row.id, { imperium: { dispatchId: 5 } });
    expect(await parse(row.id)).toBe("invalid");
    fake.controls.setPluginMetadata(row.id, {});
    expect(await parse(row.id)).toBe("absent");
  });
});

describe("fake-bb: survivors of the second QA round (QA-T068-01)", () => {
  it("D03: events.list refuses limit 0 and a negative limit", async () => {
    const fake = createFakeBb();
    const row = await fake.sdk.threads.spawn(spawnArgs());
    expect(((await fail(fake.sdk.threads.events.list({ threadId: row.id, limit: 0 }))) as FakeBbHttpError).status).toBe(400);
    expect(((await fail(fake.sdk.threads.events.list({ threadId: row.id, limit: -1 }))) as FakeBbHttpError).status).toBe(400);
    expect((await fake.sdk.threads.events.list({ threadId: row.id, limit: 100 })).length).toBe(2);
  });

  it("D05: the hostId filter of list narrows the set (A-3 reconciliation by host)", async () => {
    const fake = createFakeBb();
    await fake.sdk.threads.spawn(spawnArgs());
    expect((await fake.sdk.threads.list({ hostId: "host_fake", limit: 50 })).length).toBe(1);
    expect(await fake.sdk.threads.list({ hostId: "host_other", limit: 50 })).toEqual([]);
  });

  it("D17: a handler subscribed while the plugin is unloaded receives nothing", async () => {
    const fake = createFakeBb();
    const row = await fake.sdk.threads.spawn(spawnArgs());
    fake.controls.unloadPlugin();
    const seen = seenEvents(fake);
    fake.controls.archiveThread(row.id);
    expect(seen).toEqual([]);
    fake.controls.loadPlugin();
    fake.controls.archiveThread(row.id);
    expect(seen).toEqual([`thread.archived:${row.id}@0`]);
  });

  it("D35: a queued message carries the model of its thread", async () => {
    const fake = createFakeBb();
    const row = await fake.sdk.threads.spawn(spawnArgs());
    fake.faults.queueSends(true);
    await fake.sdk.threads.send({ threadId: row.id, input: [{ type: "text", text: "later", mentions: [] }], mode: "auto" });
    expect((await fake.sdk.threads.queue.list({ threadId: row.id }))[0]?.model).toBe("gpt-x");
  });

  it("F-24: queue.list without threadId returns the queued rows of every thread", async () => {
    const fake = createFakeBb();
    const a = await fake.sdk.threads.spawn(spawnArgs(withDispatch("a")));
    const b = await fake.sdk.threads.spawn(spawnArgs(withDispatch("b")));
    fake.faults.queueSends(true);
    for (const id of [a.id, b.id]) await fake.sdk.threads.send({ threadId: id, input: [{ type: "text", text: `for ${id}`, mentions: [] }], mode: "auto" });
    const all = await fake.sdk.threads.queue.list();
    expect(all.map((q) => q.threadId).sort()).toEqual([a.id, b.id]);
    expect((await fake.sdk.threads.queue.list({})).length).toBe(2);
  });

  it("F-38 M10: queue.list() without threadId skips the rows of a deleted thread", async () => {
    const fake = createFakeBb();
    const a = await fake.sdk.threads.spawn(spawnArgs(withDispatch("a")));
    const b = await fake.sdk.threads.spawn(spawnArgs(withDispatch("b")));
    fake.faults.queueSends(true);
    for (const id of [a.id, b.id]) await fake.sdk.threads.send({ threadId: id, input: [{ type: "text", text: "m", mentions: [] }], mode: "auto" });
    fake.controls.deleteThread(a.id);
    expect((await fake.sdk.threads.queue.list()).map((q) => q.threadId)).toEqual([b.id]);
  });

  it("QA-T082-01: event rows carry exactly the SDK keys, no extra field", async () => {
    const fake = createFakeBb({ unlaunchableProviders: ["codex"] });
    const row = await fake.sdk.threads.spawn(spawnArgs());
    fake.controls.settleTurns();
    const events = await fake.sdk.threads.events.list({ threadId: row.id });
    expect(events.map((e) => e.type)).toEqual(["system/thread-provisioning", "client/turn/requested", "client/turn/rejected"]);
    for (const e of events) expect(Object.keys(e).sort(), e.type).toEqual(["createdAt", "data", "id", "scope", "seq", "threadId", "type"]);
    expect(Object.keys(events[2]?.data ?? {}).sort()).toEqual(["message", "reason", "requestId"]);
    expect(Object.keys(events[0]?.data ?? {}).sort()).toEqual(["entries", "environmentId", "provisioningId", "status"]);
  });

  it("events.list filters by types and refuses arguments the double does not model", async () => {
    const fake = createFakeBb();
    const row = await fake.sdk.threads.spawn(spawnArgs());
    const only = await fake.sdk.threads.events.list({ threadId: row.id, types: ["client/turn/requested"] });
    expect(only.map((e) => e.type)).toEqual(["client/turn/requested"]);
    expect(((await fail(fake.sdk.threads.events.list({ threadId: row.id, order: "desc" }))) as FakeBbHttpError).status).toBe(501);
    expect(((await fail(fake.sdk.threads.events.list({ threadId: row.id, beforeSeq: 2 }))) as FakeBbHttpError).status).toBe(501);
  });
});

describe("fake-bb: clock", () => {
  it("is a ClockPort; advance and set (also backwards) drive thread timestamps", async () => {
    const fake = createFakeBb({ clockStart: 100 });
    const port: ClockPort = fake.clock;
    expect(port.now()).toBe(100);
    fake.clock.advance(50);
    expect(port.now()).toBe(150);
    fake.clock.set(40);
    expect(port.now()).toBe(40);
    expect((await fake.sdk.threads.spawn(spawnArgs())).createdAt).toBe(40);
  });
});
