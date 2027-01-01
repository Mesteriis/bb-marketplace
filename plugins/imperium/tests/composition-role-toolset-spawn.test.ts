import { expect, it, vi } from "vitest";
import { createRoleToolsetLaunch } from "../src/adapters/bb/role-toolset-launch.ts";
import type { SpawnMainRequest } from "../src/core/ports/threads.ts";
import { createThreadsAdapter } from "../src/adapters/bb/threads.ts";
import { createDispatcher } from "../src/core/orchestration/dispatcher/dispatcher.ts";
import { runMigrations } from "../src/core/storage/migrate.ts";
import { MIGRATION_DEFS } from "../src/core/storage/migrations/index.ts";
import { createOutboxRepository, enqueue } from "../src/core/storage/outbox.ts";
import { createUnitOfWork } from "../src/core/storage/unit-of-work.ts";
import { createFakeBb } from "./support/fake-bb.ts";
import { createTestStorage } from "./support/sqlite-port.ts";

it.each([
  ["заморозка", false], ["сбой отметки", false], ["пауза", true], ["пауза", false], ["безопасный режим", false], ["остановка диспетчера", false],
] as const)("%s после подготовки сохраняет намерение (предыдущий busy: %s)", async (gate, busy) => {
  const db = createTestStorage();
  const fake = createFakeBb();
  let now = 100;
  let paused = false;
  const safeMode = () => gate === "безопасный режим" && paused ? "key_missing" as const : null;
  const uow = createUnitOfWork(db.port, safeMode);
  const scripted = vi.fn<NonNullable<Parameters<typeof createThreadsAdapter>[4]>>();
  if (busy) scripted.mockResolvedValueOnce("busy");
  scripted.mockImplementationOnce(async (_request, _signal, keep) => {
    if (gate === "сбой отметки") keep?.(() => {}, () => { throw Error("toolset_workspace_unavailable"); });
    else if (gate === "заморозка") uow.run(tx => tx.run(
      "INSERT INTO meta(key,value,created_at,updated_at,created_by) VALUES ('node_id','n',1,1,'fixture'),('freeze_new:node:n','1',1,1,'fixture')"));
    else if (gate === "остановка диспетчера") dispatcher.stop();
    else paused = true;
    return undefined;
  }).mockResolvedValue(undefined);
  const outbox = createOutboxRepository(uow);
  const unknown = vi.spyOn(outbox, "markUnknown");
  const calls = () => fake.calls.filter(call => call.method === "threads.spawn").length;
  const row = () => db.port.get("SELECT state,attempts,last_error FROM outbox WHERE id='spawn'");
  const dispatcher = createDispatcher({
    uow, outbox, clock: { now: () => now },
    threads: createThreadsAdapter(fake.sdk, undefined, "imperium", undefined, scripted),
    spawnClaimAtCall: true,
    federation: { sendToNode: async () => ({ ok: true, value: { delivered: true } }) },
    isReady: () => gate !== "пауза" || !paused, safeMode,
    recoverStops: () => {},
  });
  try {
    expect(runMigrations({ port: db.port, host: db.host, defs: MIGRATION_DEFS, holdBreaking: false, now: () => 1 }).ok).toBe(true);
    expect(uow.run(tx => enqueue(tx, {
      id: "spawn", dedupeKey: "fixture:spawn", kind: "thread.spawn", effectClass: "mutating", createdBy: "fixture", createdAt: 1,
      payload: { projectId: "p1", providerId: "claude-code", model: "sonnet", prompt: "пуск", title: "роль", environment: { type: "project-default" },
        metadata: { clusterId: "c", dispatchId: "d", assignmentId: "a", attemptId: "at", epoch: 1, fence: 1, payloadHash: "h" } },
    })).ok).toBe(true);
    dispatcher.start();
    if (busy) {
      expect(await dispatcher.tick()).toMatchObject({ retried: 1, unknown: 0 });
      expect(row()).toMatchObject({ state: "pending", attempts: 0 });
      expect(calls()).toBe(0);
      now = 2_000;
    }
    expect(await dispatcher.tick()).toMatchObject({ retried: 1, unknown: 0 });
    expect(row()).toMatchObject({ state: "pending", attempts: 0 });
    expect(calls()).toBe(0);
    paused = false;
    uow.run(tx => tx.run("DELETE FROM meta WHERE key='freeze_new:node:n'"));
    if (gate === "остановка диспетчера") dispatcher.start();
    now = 4_000;
    expect(await dispatcher.tick()).toMatchObject({ done: 1, unknown: 0 });
    expect(row()).toMatchObject({ state: "done", attempts: 1 });
    expect(calls()).toBe(1);
    expect(unknown).not.toHaveBeenCalled();
  } finally { dispatcher.stop(); db.close(); }
});

it("после отмены повтор ждёт исхода настоящего вызова SDK", async () => {
  const head = "0000000000000000000000000000000000000042";
  const launch = createRoleToolsetLaunch({
    create: async () => ({ id: "copy", status: "ready", path: "/fixture/copy" }),
    get: async () => undefined, find: async () => undefined, occupied: async () => false,
    head: async () => head, skills: async () => [], prepare: async () => ({ baseHead: head, missing: [] }),
    clean: async () => false, remove: async () => {}, load: () => undefined, save: () => {}, list: () => [],
    forget: () => {}, role: () => undefined, observe: () => {}, now: () => 1,
  });
  const request: SpawnMainRequest = {
    projectId: "p1", providerId: "claude-code", model: "sonnet", title: "Заявка", prompt: "Начало",
    metadata: { kind: "main", clusterId: "c1", runId: "r1" }, stopAtOnce: true,
    environment: { type: "host", hostId: "h1", workspace: { type: "managed-worktree", baseBranch: { kind: "default" } } },
  };
  const fake = createFakeBb();
  let entered!: () => void;
  let finish!: () => void;
  const started = new Promise<void>(resolve => { entered = resolve; });
  const held = new Promise<void>(resolve => { finish = resolve; });
  const spawn = vi.fn(async (args: Parameters<typeof fake.sdk.threads.spawn>[0]) => {
    entered();
    await held;
    return fake.sdk.threads.spawn(args);
  });
  const port = createThreadsAdapter({ threads: { ...fake.sdk.threads, spawn } }, undefined, "imperium", undefined, launch.prepare);
  const cancel = new AbortController();
  const first = port.spawnThread(request, { signal: cancel.signal });
  await started;
  try {
    cancel.abort();
    expect(await first).toMatchObject({ ok: false, error: { code: "AdapterUnknownOutcome" } });
    expect(await port.spawnThread(request)).toMatchObject({
      ok: false, error: { code: "AdapterUnknownOutcome" },
    });
    expect(spawn).toHaveBeenCalledTimes(1);
  } finally { finish(); }
});
