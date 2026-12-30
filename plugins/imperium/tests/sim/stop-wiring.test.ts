// P3D-05b: остановка и заморозка на штатных путях — настоящий корень, `composeApplication`, настоящий диспетчер, fake-bb.
// Перед командой никаких проверок вручную не вызывается. Ожидания — литералы карточки и D801.
import { afterAll, afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { startImperium, type ImperiumHandle, type ImperiumParts, type OperationsContext, type Participant } from "../../src/adapters/bb/imperium-start.ts";
import { startStorage } from "../../src/adapters/bb/storage-start.ts";
import { createHostSql } from "../../src/adapters/bb/storage.ts";
import { composeApplication } from "../../src/composition/application.ts";
import { imperiumParts, registerImperium } from "../../src/composition/root.ts";
import { freezeRules, stopParticipant } from "../../src/composition/stop.ts";
import type { Application } from "../../src/core/application/execute.ts";
import { authorizeWithGuard, createTaskCampaignOperations, registerCatalogOperations } from "../../src/core/application/ops/register.ts";
import { createSnapshotLoader } from "../../src/core/application/ops/snapshot.ts";
import type { CommandScope } from "../../src/core/application/envelope.ts";
import { createThreadsAdapter } from "../../src/adapters/bb/threads.ts";
import { reconcile } from "../../src/core/orchestration/dispatch/reconcile.ts";
import { stopRefused } from "../../src/core/orchestration/stop/refusals.ts";
import { spawnPayloadHash } from "../../src/core/orchestration/dispatch/payload-hash.ts";
import { registerDispatch } from "../../src/core/orchestration/dispatch/registry.ts";
import { runSpawn } from "../../src/core/orchestration/dispatch/spawn-flow.ts";
import { MIGRATION_DEFS } from "../../src/core/storage/migrations/index.ts";
import { enqueue } from "../../src/core/storage/outbox.ts";
import type { UnitOfWork } from "../../src/core/storage/unit-of-work.ts";
import { ru } from "../../src/ui/i18n/ru.ts";
import { createFakeBb, FakeBbHttpError } from "../support/fake-bb.ts";
import { createStorageHost, disposeStorageHosts, retainForWorker, type StorageHost } from "../support/fake-storage-host.ts";
import { agent, createTestEvidence, OPEN_LAYERS, OWNER, PINNED } from "../support/ops-kit.ts";
import { transportSurfaces } from "../support/transport-surfaces.ts";
import { attemptProgress } from "../../src/core/orchestration/dispatch/attempt-progress.ts";

afterAll(() => disposeStorageHosts());

/** Подпись владельца для команд: один издатель на хранилище — перезагрузки проверяют тем же ключом. */
const issuers = new WeakMap<StorageHost, ReturnType<typeof createTestEvidence>>();
function issuerOf(storageHost: StorageHost) {
  const known = issuers.get(storageHost) ?? createTestEvidence({ port: createHostSql(storageHost.storage).port }, {}, { get now() { return Date.now(); } });
  issuers.set(storageHost, known);
  return known;
}

const registerStorage: ImperiumParts["registerStorage"] = (bb, register, quarantine) => {
  const sql = createHostSql(bb.storage);
  return startStorage({ port: sql.port, host: sql.host, defs: MIGRATION_DEFS, now: () => Date.now(), backup: null, quarantine, register });
};

function createHost(storageHost: StorageHost = createStorageHost()) {
  const fake = createFakeBb({ clockStart: 100_000 });
  const disposers: (() => void | Promise<void>)[] = [];
  const bb = {
    storage: storageHost.storage, settings: { define: () => storageHost.settings },
    log: { error: () => undefined, warn: () => undefined, info: () => undefined, debug: () => undefined },
    sdk: fake.sdk, onDispose: (hook: () => void | Promise<void>) => void disposers.push(hook), ...transportSurfaces(),
  } as unknown as BbPluginApi;
  retainForWorker([storageHost, bb]);
  return {
    bb, fake, storageHost,
    calls: (method: string) => fake.calls.filter((c) => c.method === method).length,
    async unload() {
      for (const hook of [...disposers].reverse()) await hook();
      disposers.length = 0;
    },
  };
}
type Host = ReturnType<typeof createHost>;
const running: Host[] = [];
afterEach(async () => {
  for (const h of running.splice(0)) await h.unload();
});

interface World {
  readonly host: Host;
  readonly handle: ImperiumHandle;
  readonly uow: UnitOfWork;
  readonly app: Application;
  readonly issuer: ReturnType<typeof createTestEvidence>;
  readonly nodeId: string;
}

async function start(storageHost?: StorageHost, over: Partial<ImperiumParts> = {}, prepare: (host: Host) => void = () => undefined): Promise<World> {
  const host = createHost(storageHost);
  running.push(host);
  prepare(host);
  const issuer = issuerOf(host.storageHost);
  let storage: OperationsContext["storage"] | undefined;
  let app: Application | undefined;
  const tasks: Participant = {
    section: "tasks",
    operations: (ctx) => registerCatalogOperations(ctx, createTaskCampaignOperations({
      authorize: authorizeWithGuard(ctx.permissions.forExecute), profileIdOf: () => "prof", freeze: freezeRules, attempts: attemptProgress, executorPin: PINNED,
    })),
  };
  /** Забирает базу и приложение при любых участках и даёт команду снятия удержания. */
  const probe: Participant = {
    section: "probe",
    operations: (ctx) => {
      storage = ctx.storage;
      ctx.registerOperation("test.release", () => ({ entityRefs: [] }), "task.view");
    },
    transports: (ctx) => void (app = ctx.application),
  };
  const handle = await startImperium(host.bb, {
    registerStorage,
    compose: (deps) => composeApplication({ ...deps, boundary: issuer.subjects.boundary, ownerProof: issuer.subjects.ownerProof, ownerConfigured: () => true, ownerProofEnabled: true }),
    loadSnapshot: createSnapshotLoader({ profileLayers: () => ({ layers: OPEN_LAYERS, invariantClass: "ordinary" }) }),
    registerHandlers: () => undefined,
    reconcile: { attempts: async () => undefined, artifacts: async () => undefined },
    diagnostics: [],
    effectsRelease: { operation: "test.release", observe: (_result, release) => release() },
    ...over,
    participants: [...(over.participants ?? [stopParticipant, tasks]), probe],
  });
  const uow = storage!.uow;
  const nodeId = uow.read((rd) => rd.get<{ value: string }>("SELECT value FROM meta WHERE key = 'node_id'"))!.value;
  return { host, handle, uow, app: app!, nodeId, issuer };
}

let commands = 0;
const command = (name: string, scope: CommandScope, payload: unknown = {}, expected?: number) => ({
  command_id: `01930000-0000-7000-8000-${String(++commands).padStart(12, "0")}`, name, scope, payload, issued_at: Date.now(), correlation_id: `cr-${commands}`,
  ...(expected === undefined ? {} : { expected_rev: expected }),
});
const send = (w: World, envelope: ReturnType<typeof command>) => w.app.execute(envelope, w.issuer.evidence(OWNER, envelope));
const run = (w: World, name: string, scope: CommandScope, payload: unknown = {}, expected?: number) => send(w, command(name, scope, payload, expected));
const rows = <T = Record<string, unknown>>(w: World, sql: string, params: (string | number)[] = []) => w.uow.read((rd) => rd.all<T>(sql, params));
const write = (w: World, sql: string, params: (string | number | null)[] = []) => {
  const r = w.uow.run((tx) => void tx.run(sql, params));
  if (!r.ok) throw new Error(r.error.code);
};
const AUDIT = "created_at, updated_at, created_by";

/** Проекты p1/p2, кампании c1/c2, задачи t1/t2 в фазе ready. */
function seed(w: World) {
  for (const n of ["1", "2"]) {
    write(w, `INSERT INTO project (id, name, ${AUDIT}) VALUES (?, 'п', 1, 1, 'seed')`, [`p${n}`]);
    write(w, `INSERT INTO campaign (id, project_id, title, state, ${AUDIT}) VALUES (?, ?, 'к', 'active', 1, 1, 'seed')`, [`c${n}`, `p${n}`]);
    write(w, `INSERT INTO task (id, campaign_id, project_id, title, phase, availability, priority, ${AUDIT}) VALUES (?, ?, ?, 'з', 'ready', 'runnable', 0, 1, 1, 'seed')`, [`t${n}`, `c${n}`, `p${n}`]);
  }
}
const assignTo = (w: World, task: string, node: string) => run(w, "task.assign", { task }, { profile_revision_id: "rev-1", assignee_node_id: node }, 1);
const code = (r: { status: string; error?: { code: string } }) => r.error?.code ?? r.status;
const assignments = (w: World) => rows(w, "SELECT id FROM assignment").length;

describe("(1) заморозка новых назначений", () => {
  it.each([
    (w: World): CommandScope => ({ node: w.nodeId }),
    (): CommandScope => ({ project: "p1" }),
    (): CommandScope => ({ campaign: "c1" }),
  ])("владелец снимает заморозку своей области после перезапуска, повторы безопасны", async (scopeOf) => {
    const first = await start();
    seed(first);
    const scope = scopeOf(first);
    expect(run(first, "freeze_new", scope).status).toBe("ok");
    await first.host.unload();
    const w = await start(first.host.storageHost);
    expect(code(assignTo(w, "t1", w.nodeId))).toBe("frozen");
    const thaw = command("launch.unfreeze", scope);
    const tried = command("launch.unfreeze", scope);
    expect(w.app.execute(tried, w.issuer.evidence(agent("tester"), tried)).status).toBe("rejected");
    expect(code(assignTo(w, "t1", w.nodeId))).toBe("frozen");
    const done = send(w, thaw);
    expect(done.status).toBe("ok");
    expect(send(w, thaw).event_id).toBe(done.event_id);
    expect(run(w, "launch.unfreeze", scope).status).toBe("ok");
    expect(code(assignTo(w, "t1", w.nodeId))).toBe("ok");
    expect(rows(w, "SELECT id FROM assignment WHERE task_id = 't1'")).toHaveLength(1);
  });

  it.each([
    ["campaign", (): CommandScope => ({ campaign: "c1" })],
    ["project", (): CommandScope => ({ project: "p1" })],
    ["node", (w: World): CommandScope => ({ node: w.nodeId })],
  ] as const)("%s: ok с событием confirmed; назначение → frozen, строк +0, ревизия прежняя; соседняя область → ok", async (kind, scopeOf) => {
    const w = await start();
    seed(w);
    const frozen = run(w, "freeze_new", scopeOf(w));
    expect(frozen.status).toBe("ok");
    const event = rows<{ action: string; payload_json: string }>(w, "SELECT action, payload_json FROM event WHERE id = ?", [frozen.event_id!])[0]!;
    expect([event.action, JSON.parse(event.payload_json).outcome]).toEqual(["freeze_new", "confirmed"]);
    expect(code(assignTo(w, "t1", w.nodeId))).toBe("frozen");
    expect([assignments(w), rows(w, "SELECT rev FROM task WHERE id = 't1'")]).toEqual([0, [{ rev: 1 }]]);
    expect(code(kind === "node" ? assignTo(w, "t1", "node-other") : assignTo(w, "t2", w.nodeId))).toBe("ok");
    expect(assignments(w)).toBe(1);
  });

  it.each([
    [{}, "invalid_payload"], [{ campaign: "c1", project: "p1" }, "invalid_payload"], [{ task: "t1" }, "invalid_payload"], [{ project: "p1", task: "t1" }, "invalid_payload"],
    [{ project: "ghost" }, "scope_mismatch"], [{ node: "ghost" }, "scope_mismatch"],
  ])("область %j → %s, заморозок 0", async (scope, expected) => {
    const w = await start();
    seed(w);
    expect(code(run(w, "freeze_new", scope))).toBe(expected);
    expect(rows(w, "SELECT key FROM meta WHERE key LIKE 'freeze_new:%'")).toEqual([]);
  });

  it("заморозка — последний отказ: чужая область и старая ревизия отвечают как без неё", async () => {
    const w = await start();
    seed(w);
    run(w, "freeze_new", { project: "p1" });
    const payload = { profile_revision_id: "rev-1", assignee_node_id: w.nodeId };
    expect(code(run(w, "task.assign", { task: "t1", project: "p2" }, payload, 1))).toBe("scope_mismatch");
    expect(code(run(w, "task.assign", { task: "t1" }, payload, 0))).toBe("rev_conflict");
    expect(assignments(w)).toBe(0);
  });

  it("expected_rev у заморозки нет → rev_unchecked; тело непустое → invalid_payload", async () => {
    const w = await start();
    seed(w);
    expect(code(run(w, "freeze_new", { project: "p1" }, {}, 1))).toBe("rev_unchecked");
    expect(code(run(w, "freeze_new", { project: "p1" }, { extra: 1 }))).toBe("invalid_payload");
    expect(rows(w, "SELECT key FROM meta WHERE key LIKE 'freeze_new:%'")).toEqual([]);
  });
});

/** Задача t1 с назначением и попыткой `a1`; `thread` — привязанный тред либо ничего. */
function attempt(w: World, thread: string | null = "th1", state = "running") {
  seed(w);
  write(w, `INSERT INTO assignment (id, task_id, profile_revision_id, assignee_node_id, authority_json, state, ${AUDIT}) VALUES ('as1', 't1', 'rev-1', ?, '{}', 'active', 1, 1, 'seed')`, [w.nodeId]);
  write(w, `INSERT INTO execution_attempt (id, task_id, assignment_id, attempt_no, node_id, fence_epoch, fence_attempt, execution_state, thread_node_id, thread_id, ${AUDIT}) VALUES ('a1', 't1', 'as1', 1, ?, 4, 1, ?, ?, ?, 1, 1, 'seed')`, [w.nodeId, state, thread === null ? null : w.nodeId, thread]);
  write(w, "UPDATE task SET phase = 'work', current_attempt_id = 'a1', current_assignment_id = 'as1' WHERE id = 't1'");
}
const stops = (w: World) => rows<{ state: string }>(w, "SELECT state FROM outbox WHERE kind = 'thread.stop'").map((r) => r.state);
const obligations = (w: World) => rows(w, "SELECT id FROM event WHERE action = 'stop.requested'").length;

describe("request_stop", () => {
  it("ok; одно обязательство без смены фазы; повтор безопасен; один вызов остановки при включённом удержании", async () => {
    const asked: string[] = [];
    const w = await start(undefined, {}, scripted(asked, "stopping"));
    attempt(w);
    const first = run(w, "request_stop", { task: "t1" }, { attempt_id: "a1" }, 1);
    expect(first.status).toBe("ok");
    const payload = rows<{ payload_json: string }>(w, "SELECT payload_json FROM event WHERE id = ?", [first.event_id!])[0]!;
    expect(JSON.parse(payload.payload_json)).toEqual({ attempt_id: "a1", outcome: "unconfirmed" });
    expect(rows(w, "SELECT phase FROM task WHERE id = 't1'")).toEqual([{ phase: "work" }]);
    const rev = rows<{ rev: number }>(w, "SELECT rev FROM task WHERE id = 't1'")[0]!.rev;
    expect(run(w, "request_stop", { task: "t1" }, { attempt_id: "a1" }, rev).status).toBe("ok");
    await w.handle.tick();
    await w.handle.tick();
    expect([obligations(w), stops(w).length, asked.length]).toEqual([1, 1, 1]);
    // Хост ответил `stopping`: доставка остановки не доказывает.
    expect(rows(w, "SELECT execution_state FROM execution_attempt")).toEqual([{ execution_state: "stop_requested" }]);
  });

  it("происхождение остановки — команда владельца, не родитель и не внутренний шаг (D810)", async () => {
    const w = await start();
    attempt(w);
    const sent = command("request_stop", { task: "t1" }, { attempt_id: "a1" }, 1);
    expect(send(w, sent).status).toBe("ok");
    expect(rows(w, "SELECT o.origin_kind, o.subject_kind, o.subject_id, o.command_id, o.step FROM outbox_origin o JOIN outbox b ON b.id = o.outbox_id WHERE b.kind = 'thread.stop'")).toEqual([
      { origin_kind: "command", subject_kind: "user", subject_id: "owner", command_id: sent.command_id, step: null },
    ]);
  });

  it("исход idle идёт обработчику участка: попытка stopped с подтверждённым событием", async () => {
    const w = await start(undefined, {}, (host) => {
      host.fake.sdk.threads.stop = async () => ({ ok: true, progress: "complete", status: "idle" }) as never;
    });
    attempt(w);
    run(w, "request_stop", { task: "t1" }, { attempt_id: "a1" }, 1);
    await w.handle.tick();
    expect(rows(w, "SELECT execution_state FROM execution_attempt")).toEqual([{ execution_state: "stopped" }]);
    expect(rows(w, "SELECT result, confidence FROM event WHERE action = 'thread_status'")).toEqual([{ result: "confirmed", confidence: "observed" }]);
  });

  it.each([
    ["чужая попытка", { task: "t1" }, { attempt_id: "ghost" }, 1, "scope_mismatch"],
    ["попытка не этой задачи", { task: "t2" }, { attempt_id: "a1" }, 1, "scope_mismatch"],
    ["старая ревизия", { task: "t1" }, { attempt_id: "a1" }, 0, "rev_conflict"],
    ["без ревизии", { task: "t1" }, { attempt_id: "a1" }, undefined, "invalid_payload"],
    ["без задачи", {}, { attempt_id: "a1" }, 1, "scope_required"],
    ["без попытки в теле", { task: "t1" }, {}, 1, "invalid_payload"],
  ])("%s → отказ, обязательств и вызовов 0", async (_name, scope, payload, expected, outcome) => {
    const w = await start();
    attempt(w);
    expect(code(run(w, "request_stop", scope, payload, expected))).toBe(outcome);
    await w.handle.tick();
    expect([obligations(w), stops(w), w.host.calls("threads.stop")]).toEqual([0, [], 0]);
  });
});

describe("(3) восстановление отмены", () => {
  it("I13: попытка с чужим назначением → task.cancel без request_stop", async () => {
    const w = await start();
    attempt(w);
    write(w, "UPDATE execution_attempt SET assignment_id = 'ghost'");
    run(w, "task.cancel", { task: "t1" }, {}, 1);
    await w.handle.tick();
    expect(rows(w, "SELECT kind FROM outbox")).toEqual([]);
  });

  it("G08: отмена до привязки → accepted_pending; рестарт → 1 pending, 0 failed; привязка, повтор и рестарт → 1 намерение и 1 вызов", async () => {
    const before = await start();
    attempt(before, null, "dispatching");
    expect(run(before, "task.cancel", { task: "t1" }, {}, 1).status).toBe("accepted_pending");
    await before.handle.tick();
    await before.host.unload();
    const w = await start(before.host.storageHost);
    await w.handle.tick();
    expect(rows(w, "SELECT state, COUNT(*) AS n FROM outbox GROUP BY state")).toEqual([{ state: "pending", n: 1 }]);
    write(w, "UPDATE execution_attempt SET thread_node_id = ?, thread_id = 'th1'", [w.nodeId]);
    await w.handle.tick();
    await w.handle.tick();
    await w.host.unload();
    const again = await start(w.host.storageHost);
    await again.handle.tick();
    expect([stops(again).length, w.host.calls("threads.stop") + again.host.calls("threads.stop")]).toEqual([1, 1]);
  });

  it("обязательство разворачивается при старте до готовности, до первого тика", async () => {
    const before = await start();
    attempt(before, null, "dispatching");
    run(before, "task.cancel", { task: "t1" }, {}, 1);
    await before.host.unload();
    const storage = createHostSql(before.host.storageHost.storage).port;
    storage.run("UPDATE execution_attempt SET thread_node_id = node_id, thread_id = 'th1'");
    const seen: string[][] = [];
    const w = await start(before.host.storageHost, {
      reconcile: {
        attempts: async (s) => void seen.push(s.uow.read((rd) => rd.all<{ kind: string }>("SELECT kind FROM outbox WHERE state = 'pending' ORDER BY kind").map((r) => r.kind))),
        artifacts: async () => undefined,
      },
    });
    expect([w.handle.status().outcome, seen]).toEqual(["ready", [["thread.stop"]]]);
  });

  it("сбой разбора при старте → готовности нет", async () => {
    const before = await start();
    attempt(before);
    write(before, "INSERT INTO event (id, origin_node_id, origin_seq, source_ts, received_ts, confidence, action, correlation_id, entity_refs_json, result, payload_json, created_at, updated_at, created_by) VALUES ('bad', ?, 999999, 1, 1, 'observed', 'stop.requested', 'x', '[]', 'unconfirmed', '{', 1, 1, 'x')", [before.nodeId]);
    await before.host.unload();
    const w = await start(before.host.storageHost);
    expect(w.handle.status()).toMatchObject({ outcome: "failed", step: "register_handlers", substep: "handlers" });
    expect((await w.handle.tick()).claimed).toBe(0);
  });

  it("порченое тело одной строки отмены не держит выдачу: остановка другой задачи уходит", async () => {
    const asked: string[] = [];
    const w = await start(undefined, {}, (host) => {
      host.fake.sdk.threads.stop = async (args) => (asked.push(args.threadId), { ok: true, progress: "in-progress", status: "stopping" }) as never;
    });
    attempt(w);
    write(w, `INSERT INTO assignment (id, task_id, profile_revision_id, assignee_node_id, authority_json, state, ${AUDIT}) VALUES ('as2', 't2', 'rev-1', ?, '{}', 'active', 1, 1, 'seed')`, [w.nodeId]);
    write(w, `INSERT INTO execution_attempt (id, task_id, assignment_id, attempt_no, node_id, fence_epoch, fence_attempt, execution_state, thread_node_id, thread_id, ${AUDIT}) VALUES ('a2', 't2', 'as2', 1, ?, 4, 1, 'running', ?, 'th2', 1, 1, 'seed')`, [w.nodeId, w.nodeId]);
    write(w, "UPDATE task SET phase = 'work', current_attempt_id = 'a2', current_assignment_id = 'as2' WHERE id = 't2'");
    run(w, "request_stop", { task: "t1" }, { attempt_id: "a1" }, 1);
    const rev = rows<{ rev: number }>(w, "SELECT rev FROM task WHERE id = 't1'")[0]!.rev;
    run(w, "task.cancel", { task: "t1" }, {}, rev);
    write(w, "UPDATE outbox SET payload_json = 'x' WHERE kind = 'request_stop'");
    run(w, "request_stop", { task: "t2" }, { attempt_id: "a2" }, 1);
    const tick = await w.handle.tick();
    expect([tick.errors, asked]).toEqual([[], ["th2"]]);
  });

  it("отказ записи при разборе на старте → готовности нет и названа причина", async () => {
    const before = await start();
    attempt(before, null, "dispatching");
    run(before, "task.cancel", { task: "t1" }, {}, 1);
    await before.host.unload();
    const storage = createHostSql(before.host.storageHost.storage).port;
    storage.run("UPDATE execution_attempt SET thread_node_id = node_id, thread_id = 'th1'");
    storage.run("CREATE TRIGGER no_stop BEFORE INSERT ON outbox WHEN NEW.kind = 'thread.stop' BEGIN SELECT RAISE(ABORT, 'нет'); END");
    const w = await start(before.host.storageHost);
    expect(w.handle.status()).toMatchObject({ outcome: "failed", step: "register_handlers", reason: "step_exception/stops_constraint_violation" });
  });

  it("порченое тело строки отмены своей задачи: request_stop отвечает ok, а не internal_error", async () => {
    const w = await start();
    attempt(w);
    run(w, "task.cancel", { task: "t1" }, {}, 1);
    write(w, "UPDATE outbox SET payload_json = 'x' WHERE kind = 'request_stop'");
    const rev = rows<{ rev: number }>(w, "SELECT rev FROM task WHERE id = 't1'")[0]!.rev;
    expect(code(run(w, "request_stop", { task: "t1" }, { attempt_id: "a1" }, rev))).toBe("ok");
  });

  it("настоящий корень подключает участок остановки", async () => {
    const operations = vi.spyOn(stopParticipant, "operations");
    const host = createHost();
    running.push(host);
    await registerImperium(host.bb);
    expect(operations).toHaveBeenCalledTimes(1);
    operations.mockRestore();
  });

  it("сбой разбора → выдач 0", async () => {
    const w = await start();
    attempt(w);
    run(w, "request_stop", { task: "t1" }, { attempt_id: "a1" }, 1);
    write(w, "INSERT INTO event (id, origin_node_id, origin_seq, source_ts, received_ts, confidence, action, correlation_id, entity_refs_json, result, payload_json, created_at, updated_at, created_by) VALUES ('bad', ?, 999999, 1, 1, 'observed', 'stop.requested', 'x', '[]', 'unconfirmed', '{', 1, 1, 'x')", [w.nodeId]);
    const tick = await w.handle.tick();
    expect([tick.claimed, tick.errors.length > 0, w.host.calls("threads.stop")]).toEqual([0, true, 0]);
  });
});

describe("остановка перевыдана по обязательству (D807)", () => {
  const asked: string[] = [];
  /** Хост принимает остановку и отвечает `stopping`: подтверждения нет. */
  const accepting = (host: Host) => {
    host.fake.sdk.threads.stop = async (args) => (asked.push(args.threadId), { ok: true, progress: "in-progress", status: "stopping" }) as never;
  };
  /** Выдача остановки `a1` с порченым ключом; у `t2` своя бегущая попытка без обязательства. */
  async function damaged() {
    asked.length = 0;
    const w = await start(undefined, {}, accepting);
    attempt(w);
    write(w, `INSERT INTO assignment (id, task_id, profile_revision_id, assignee_node_id, authority_json, state, ${AUDIT}) VALUES ('as2', 't2', 'rev-1', ?, '{}', 'active', 1, 1, 'seed')`, [w.nodeId]);
    write(w, `INSERT INTO execution_attempt (id, task_id, assignment_id, attempt_no, node_id, fence_epoch, fence_attempt, execution_state, thread_node_id, thread_id, ${AUDIT}) VALUES ('a2', 't2', 'as2', 1, ?, 4, 1, 'running', ?, 'th2', 1, 1, 'seed')`, [w.nodeId, w.nodeId]);
    write(w, "UPDATE task SET current_attempt_id = 'a2', current_assignment_id = 'as2' WHERE id = 't2'");
    run(w, "request_stop", { task: "t1" }, { attempt_id: "a1" }, 1);
    // Тик после команды ещё не начался: порча успевает раньше выдачи.
    write(w, "UPDATE outbox SET dedupe_key = X'7b7d' WHERE kind = 'thread.stop'");
    return w;
  }
  it("ровно один вызов при любом числе тиков и перезагрузок; порченая строка не исполнена и видна; чужой попытке 0", async () => {
    const first = await damaged();
    for (let i = 0; i < 3; i += 1) await first.handle.tick();
    await first.host.unload();
    const second = await start(first.host.storageHost, {}, accepting);
    for (let i = 0; i < 3; i += 1) await second.handle.tick();
    await second.host.unload();
    const third = await start(first.host.storageHost, {}, accepting);
    await third.handle.tick();
    expect(asked).toEqual(["th1"]);
    expect(stops(third).sort()).toEqual(["done", "pending"]);
    expect(rows(third, "SELECT state, attempts FROM outbox WHERE typeof(dedupe_key) = 'blob'")).toEqual([{ state: "pending", attempts: 0 }]);
    expect(third.handle.status().unreadable).toHaveLength(1);
  });
});

const REQUEST = { projectId: "p1", prompt: "сделай", providerId: "claude-code", model: "claude-sonnet-5-5", environment: { type: "project-default" as const }, title: "t" };

/** Запись `spawning` и намерение `thread.spawn` для попытки `a1` в очереди. */
function queued(w: World) {
  attempt(w, null, "dispatching");
  let n = 0;
  const deps = { uow: w.uow, clock: { now: () => 100_000 }, nodeId: w.nodeId, newId: () => `d-${++n}`, createdBy: "orchestration" };
  const hash = spawnPayloadHash(REQUEST);
  const registered = registerDispatch(deps, { dispatchId: "d1", clusterId: "cl", assignmentId: "as1", attemptId: "a1", epoch: 0, fenceEpoch: 4, fenceAttempt: 1, correlationId: "sp", payloadHash: hash, side: "executor" });
  expect(registered.ok).toBe(true);
  expect(runSpawn(deps, "d1", { ...REQUEST, metadata: { clusterId: "cl", dispatchId: "d1", assignmentId: "as1", attemptId: "a1", epoch: 0, fence: 1, payloadHash: hash } }).ok).toBe(true);
}
const spawnState = (w: World) => ({
  row: rows(w, "SELECT state, last_error FROM outbox WHERE kind = 'thread.spawn'"),
  dispatch: rows(w, "SELECT state, last_error_code FROM remote_dispatch"),
  attempt: rows(w, "SELECT execution_state FROM execution_attempt"),
});

describe("заморозка перед созданием треда", () => {
  it.each([
    ["кампании", (): CommandScope => ({ campaign: "c1" })], ["проекта", (): CommandScope => ({ project: "p1" })], ["узла", (w: World): CommandScope => ({ node: w.nodeId })],
  ])("намерение поставлено до заморозки %s → дожидается снятия и уходит ровно раз", async (_name, scopeOf) => {
    const w = await start();
    queued(w);
    expect(run(w, "freeze_new", scopeOf(w)).status).toBe("ok");
    run(w, "test.release", {});
    await w.handle.tick();
    expect(w.host.calls("threads.spawn")).toBe(0);
    expect(spawnState(w).row).toEqual([{ state: "pending", last_error: null }]);
    expect(run(w, "launch.unfreeze", scopeOf(w)).status).toBe("ok");
    await w.handle.tick();
    await w.handle.tick();
    expect(w.host.calls("threads.spawn")).toBe(1);
    expect(spawnState(w).row).toEqual([{ state: "done", last_error: null }]);
  });

  it("чужая заморозка запуск не держит: один вызов создания", async () => {
    const w = await start();
    queued(w);
    run(w, "freeze_new", { project: "p2" });
    run(w, "test.release", {});
    await w.handle.tick();
    expect(w.host.calls("threads.spawn")).toBe(1);
  });

  it("заморозка во время вызова хоста: запуск уже выдан — один вызов, тред привязывать нечему отменять", async () => {
    let answer: () => void = () => undefined;
    const w = await start(undefined, {}, (host) => {
      const spawn = host.fake.sdk.threads.spawn.bind(host.fake.sdk.threads);
      host.fake.sdk.threads.spawn = async (args) => {
        await new Promise<void>((resolve) => (answer = resolve));
        return spawn(args);
      };
    });
    queued(w);
    run(w, "test.release", {});
    const tick = w.handle.tick();
    await new Promise<void>((resolve) => setTimeout(resolve, 20));
    run(w, "freeze_new", { project: "p1" });
    answer();
    await tick;
    await w.handle.tick();
    expect(w.host.calls("threads.spawn")).toBe(1);
    expect(spawnState(w).row).toEqual([{ state: "done", last_error: null }]);
  });
});

const taskRev = (w: World) => rows<{ rev: number }>(w, "SELECT rev FROM task WHERE id = 't1'")[0]!.rev;
const cancel = (w: World) => expect(run(w, "task.cancel", { task: "t1" }, {}, taskRev(w)).status).toBe("accepted_pending");
const freezeProject = (w: World) => expect(run(w, "freeze_new", { project: "p1" }).status).toBe("ok");
const askStop = (w: World) => {
  const answer = run(w, "request_stop", { task: "t1" }, { attempt_id: "a1" }, taskRev(w));
  expect(answer.status).toBe("ok");
  return JSON.parse(rows<{ payload_json: string }>(w, "SELECT payload_json FROM event WHERE id = ?", [answer.event_id!])[0]!.payload_json) as unknown;
};
const obligation = (w: World) => rows(w, "SELECT state, last_error FROM outbox WHERE kind = 'request_stop'");
/** Запуск снят до отправки: одно и то же, кто бы ни снял. */
const withdrawn = (reason: string) => ({
  row: [{ state: "cancelled", last_error: reason }], dispatch: [{ state: "rejected", last_error_code: reason }], attempt: [{ execution_state: "failed_infra" }],
});
/** Тики до и после перезагрузки: вызовов создания всего. */
async function acrossRestart(w: World) {
  run(w, "test.release", {});
  await w.handle.tick();
  await w.handle.tick();
  await w.host.unload();
  const again = await start(w.host.storageHost);
  run(again, "test.release", {});
  await again.handle.tick();
  return { again, spawns: w.host.calls("threads.spawn") + again.host.calls("threads.spawn") };
}

describe("T1420-r1: отмена вместе с заморозкой, хост не вызывался (находка 2)", () => {
  it.each([
    ["отмена, затем заморозка", async (w: World) => (cancel(w), freezeProject(w))],
    ["заморозка, затем отмена", async (w: World) => (freezeProject(w), cancel(w))],
    ["заморозка, тик, затем отмена", async (w: World) => (freezeProject(w), void (await w.handle.tick()), cancel(w))],
  ])("%s → попытка и родитель закрыты, требований 0 и после рестарта", async (_order, act) => {
    const w = await start();
    queued(w);
    await act(w);
    const { again, spawns } = await acrossRestart(w);
    expect(spawnState(again)).toEqual(withdrawn("stop_before_send"));
    expect([obligation(again), again.handle.status().stop_requests, spawns]).toEqual([[{ state: "cancelled", last_error: "expanded_request_stop" }], 0, 0]);
  });
});

describe("T1420-r1: остановка запуска, который хосту ещё не отправлялся (пункт 5)", () => {
  it("request_stop → confirmed, запуск снят, повтор безопасен, создания 0 и после рестарта", async () => {
    const w = await start();
    queued(w);
    expect(askStop(w)).toEqual({ attempt_id: "a1", outcome: "confirmed" });
    expect(askStop(w)).toEqual({ attempt_id: "a1", outcome: "confirmed" });
    const { again, spawns } = await acrossRestart(w);
    expect(spawnState(again)).toEqual(withdrawn("stop_before_send"));
    expect([spawns, w.host.calls("threads.stop")]).toEqual([0, 0]);
  });

  it("task.cancel → запуск снят, родитель закрыт, создания 0", async () => {
    const w = await start();
    queued(w);
    cancel(w);
    const { again, spawns } = await acrossRestart(w);
    expect(spawnState(again)).toEqual(withdrawn("stop_before_send"));
    expect([obligation(again), again.handle.status().stop_requests, spawns]).toEqual([[{ state: "cancelled", last_error: "expanded_request_stop" }], 0, 0]);
  });

  it("повтор после вызова хоста: намерение снято, запись в unknown, обязательство ждёт привязки (D852)", async () => {
    const w = await start();
    queued(w);
    write(w, "UPDATE outbox SET attempts = 1 WHERE kind = 'thread.spawn'");
    expect(askStop(w)).toEqual({ attempt_id: "a1", outcome: "unconfirmed" });
    expect(spawnState(w)).toEqual({
      row: [{ state: "cancelled", last_error: "stop_requested" }], dispatch: [{ state: "unknown", last_error_code: "stop_requested" }], attempt: [{ execution_state: "unknown" }],
    });
  });

  it("у попытки уже есть тред → при сомнении вызов был: запуск не объявляется несуществующим", async () => {
    const w = await start();
    queued(w);
    write(w, "UPDATE execution_attempt SET thread_node_id = node_id, thread_id = 'th1'");
    askStop(w);
    // Ждущий запуск снят (D852), но отказом «треда не будет» это не записано.
    expect(spawnState(w).dispatch).toEqual([{ state: "unknown", last_error_code: "stop_requested" }]);
  });

  it("две записи запуска разных сторон, одна без строки очереди → попытка не объявляется остановленной", async () => {
    const w = await start();
    queued(w);
    const deps = { uow: w.uow, clock: { now: () => 100_000 }, nodeId: w.nodeId, newId: () => "x-1", createdBy: "orchestration" };
    expect(registerDispatch(deps, { dispatchId: "d2", clusterId: "cl", assignmentId: "as1", attemptId: "a1", epoch: 0, fenceEpoch: 4, fenceAttempt: 1, correlationId: "sp2", payloadHash: spawnPayloadHash(REQUEST), side: "controller" }).ok).toBe(true);
    expect(askStop(w)).toEqual({ attempt_id: "a1", outcome: "unconfirmed" });
    expect(attemptState(w)).toBe("stop_requested");
    // Свой ждущий запуск всё равно не уходит.
    expect(rows(w, "SELECT state, last_error FROM outbox WHERE kind = 'thread.spawn'")).toEqual([{ state: "cancelled", last_error: "stop_requested" }]);
  });

  it("запись реестра уже не spawning → при сомнении вызов был: rejected не пишется", async () => {
    const w = await start();
    queued(w);
    write(w, "UPDATE remote_dispatch SET state = 'unknown'");
    freezeProject(w);
    await w.handle.tick();
    expect(spawnState(w)).toEqual({
      row: [{ state: "cancelled", last_error: "frozen" }], dispatch: [{ state: "unknown", last_error_code: null }], attempt: [{ execution_state: "dispatching" }],
    });
  });
});

describe("T1420-r1: область запуска не определяется (находка 3)", () => {
  const DAMAGE = [
    ["в теле чужой dispatchId", "UPDATE outbox SET payload_json = json_set(payload_json, '$.metadata.dispatchId', 'ghost') WHERE kind = 'thread.spawn'"],
    ["записи реестра нет", "DELETE FROM remote_dispatch"],
    ["ключ строки не того запуска", "UPDATE outbox SET dedupe_key = 'dispatch:spawn:other' WHERE kind = 'thread.spawn'"],
  ] as const;

  it.each(DAMAGE)("%s и есть заморозка → не выдаётся", async (_name, damage) => {
    const w = await start();
    queued(w);
    write(w, damage);
    run(w, "freeze_new", { project: "p2" });
    run(w, "test.release", {});
    await w.handle.tick();
    expect(w.host.calls("threads.spawn")).toBe(0);
    expect(spawnState(w).row).toEqual([{ state: "cancelled", last_error: "frozen_scope_unknown" }]);
  });

  it.each(DAMAGE)("%s без заморозок → поведение прежнее: один вызов", async (_name, damage) => {
    const w = await start();
    queued(w);
    write(w, damage);
    run(w, "test.release", {});
    await w.handle.tick();
    expect(w.host.calls("threads.spawn")).toBe(1);
  });
});

describe("D807: порча посторонней строки очереди не закрывает остановку неотменённой задачи", () => {
  const OTHERS = [
    ["thread.stop", "attempt.stop:ghost", { threadId: "other", ref: { attempt_id: "ghost" } }], ["request_stop", "request_stop:t2", { task_id: "t2" }],
    ["thread.spawn", "dispatch:spawn:ghost", { metadata: { dispatchId: "ghost" } }], ["thread.send", "send:ghost", { threadId: "other", text: "т" }],
  ] as const;

  it.each([
    ["payload_json", "'порча'"], ["payload_json", "CAST(payload_json AS BLOB)"], ["dedupe_key", "CAST(dedupe_key AS BLOB)"], ["kind", "CAST(kind AS BLOB)"],
    ["id", "CAST(id AS BLOB)"], ["target_node_id", "X'7b7d'"], ["correlation_id", "X'7b7d'"], ["causation_id", "X'7b7d'"], ["attempts", "'порча'"], ["next_at", "'порча'"],
  ])("%s = %s у чужих строк → своя остановка уходит один раз", async (column, value) => {
    const asked: string[] = [];
    const w = await start(undefined, {}, (host) => {
      host.fake.sdk.threads.stop = async (args) => (asked.push(args.threadId), { ok: true, progress: "in-progress", status: "stopping" }) as never;
    });
    attempt(w);
    expect(w.uow.run((tx) => OTHERS.forEach(([kind, dedupeKey, payload], n) => void enqueue(tx, {
      id: `other-${n}`, kind, effectClass: kind === "request_stop" ? "idempotent" : "mutating", payload, dedupeKey, createdAt: 1, createdBy: "seed",
    }))).ok).toBe(true);
    write(w, `UPDATE outbox SET ${column} = ${value} WHERE id LIKE 'other-%'`);
    run(w, "freeze_new", { project: "p2" });
    askStop(w);
    const first = await w.handle.tick();
    await w.handle.tick();
    expect([first.errors, asked]).toEqual([[], ["th1"]]);
  });
});

/** Хост отвечает на остановки по очереди: код отказа HTTP, статус треда либо обрыв; последний ответ повторяется. */
type Answer = 400 | 404 | 409 | "route" | "stopping" | "idle" | "timeout";
const HOST_TEXT = "SECRET-HOST-TEXT";
function scripted(asked: string[], ...answers: Answer[]) {
  return (host: Host) => {
    host.fake.sdk.threads.stop = async (args) => {
      asked.push(args.threadId);
      const answer = answers[Math.min(asked.length, answers.length) - 1]!;
      if (answer === "timeout") throw new Error(HOST_TEXT);
      if (answer === "route") throw new FakeBbHttpError(404, "route_not_found", HOST_TEXT);
      if (typeof answer === "number") throw new FakeBbHttpError(answer, answer === 404 ? "not_found" : "conflict", HOST_TEXT);
      return { ok: true, progress: answer === "idle" ? "complete" : "in-progress", status: answer } as never;
    };
  };
}
async function refusing(...answers: Answer[]) {
  const asked: string[] = [];
  const w = await start(undefined, {}, scripted(asked, ...answers));
  attempt(w);
  return { w, asked };
}
const stopRows = (w: World) => rows<{ state: string }>(w, "SELECT state FROM outbox WHERE kind = 'thread.stop' ORDER BY rowid").map((r) => r.state);
const refusals = (w: World) => rows<{ payload_json: string }>(w, "SELECT payload_json FROM event WHERE action = 'stop.refused' ORDER BY seq").map((r) => JSON.parse(r.payload_json) as { code: string });
const attemptState = (w: World) => rows<{ execution_state: string }>(w, "SELECT execution_state FROM execution_attempt")[0]!.execution_state;
const REFUSED = { outcome: "refused", code: "AdapterRejected" };

describe("P3D-05e: повторная остановка после определённого отказа хоста", () => {
  it("сквозной литерал: 409 → отказ виден; новая команда → вторая выдача и второй вызов; idle → stopped, отказов 0", async () => {
    const { w, asked } = await refusing(409, "idle");
    expect(askStop(w)).toEqual({ attempt_id: "a1", outcome: "unconfirmed" });
    await w.handle.tick();
    const first = rows<{ id: string }>(w, "SELECT id FROM outbox WHERE kind = 'thread.stop'")[0]!.id;
    expect([stopRows(w), refusals(w)]).toEqual([["failed"], [{ attempt_id: "a1", outbox_id: first, code: "AdapterRejected" }]]);
    expect(w.handle.status().refused_stops).toEqual([{ attempt_id: "a1", code: "AdapterRejected", at: expect.any(Number) }]);
    // Это же видит вкладка «Задача» (D1047): чтение задачи называет отказ по её текущей попытке.
    expect([w.uow.read((rd) => stopRefused(rd, "t1")), w.uow.read((rd) => stopRefused(rd, "t9"))]).toEqual([true, false]);

    expect(askStop(w)).toEqual({ attempt_id: "a1", outcome: "unconfirmed", previous: REFUSED });
    expect([stopRows(w), w.handle.status().refused_stops]).toEqual([["failed", "pending"], []]);
    expect(w.uow.read((rd) => stopRefused(rd, "t1"))).toBe(false);
    await w.handle.tick();
    expect([asked, stopRows(w), attemptState(w), w.handle.status().refused_stops]).toEqual([["th1", "th1"], ["failed", "done"], "stopped", []]);
  });

  it("отказ по попытке, переставшей быть текущей, в refused_stops не считается", async () => {
    const { w } = await refusing(409);
    askStop(w);
    await w.handle.tick();
    expect(w.handle.status().refused_stops).toHaveLength(1);
    write(w, `INSERT INTO execution_attempt (id, task_id, assignment_id, attempt_no, node_id, fence_epoch, fence_attempt, execution_state, ${AUDIT}) VALUES ('a2', 't1', 'as1', 2, ?, 4, 2, 'queued', 1, 1, 'seed')`, [w.nodeId]);
    write(w, "UPDATE task SET current_attempt_id = 'a2' WHERE id = 't1'");
    expect([attemptState(w), w.handle.status().refused_stops]).toEqual(["stop_requested", []]);
  });

  it("происхождение новой выдачи — новая команда; отказавшая строка не переписана", async () => {
    const { w } = await refusing(409, "stopping");
    askStop(w);
    await w.handle.tick();
    const failed = rows(w, "SELECT * FROM outbox WHERE kind = 'thread.stop'");
    const sent = command("request_stop", { task: "t1" }, { attempt_id: "a1" }, taskRev(w));
    expect(send(w, sent).status).toBe("ok");
    expect(rows(w, "SELECT * FROM outbox WHERE kind = 'thread.stop' ORDER BY rowid LIMIT 1")).toEqual(failed);
    expect(rows(w, "SELECT o.origin_kind, o.command_id FROM outbox_origin o JOIN outbox b ON b.id = o.outbox_id WHERE b.kind = 'thread.stop' AND b.state = 'pending'")).toEqual([
      { origin_kind: "command", command_id: sent.command_id },
    ]);
  });

  it("повтор той же команды после отказа → прежний результат, выдач +0, вызов 1", async () => {
    const { w, asked } = await refusing(409);
    const sent = command("request_stop", { task: "t1" }, { attempt_id: "a1" }, 1);
    const first = send(w, sent);
    await w.handle.tick();
    expect(send(w, sent)).toEqual(first);
    await w.handle.tick();
    expect([stopRows(w), asked.length]).toEqual([["failed"], 1]);
  });

  it("строка ждёт выдачи → новая команда выдач не прибавляет", async () => {
    const { w } = await refusing("stopping");
    askStop(w);
    expect(askStop(w)).toEqual({ attempt_id: "a1", outcome: "unconfirmed" });
    expect(stopRows(w)).toEqual(["pending"]);
  });

  it("вызов идёт (inflight) → новая команда выдач не прибавляет", async () => {
    let answer: () => void = () => undefined;
    const w = await start(undefined, {}, (host) => {
      host.fake.sdk.threads.stop = async () => {
        await new Promise<void>((resolve) => (answer = resolve));
        return { ok: true, progress: "in-progress", status: "stopping" } as never;
      };
    });
    attempt(w);
    askStop(w);
    const tick = w.handle.tick();
    await new Promise<void>((resolve) => setTimeout(resolve, 20));
    expect(askStop(w)).toEqual({ attempt_id: "a1", outcome: "unconfirmed" });
    expect(stopRows(w)).toEqual(["inflight"]);
    answer();
    await tick;
  });

  it("неясный исход → пять новых команд: строка одна, вызовы только по политике повтора", async () => {
    const { w, asked } = await refusing("timeout");
    askStop(w);
    await w.handle.tick();
    for (let i = 0; i < 5; i += 1) askStop(w);
    await w.handle.tick();
    expect([stopRows(w), asked.length, refusals(w)]).toEqual([["pending"], 1, []]);
  });

  it("восстановление при старте поверх отказа новую выдачу не ставит", async () => {
    const { w, asked } = await refusing(409);
    askStop(w);
    await w.handle.tick();
    await w.handle.tick();
    await w.host.unload();
    const again = await start(w.host.storageHost, {}, scripted(asked, 409));
    await again.handle.tick();
    expect([stopRows(again), asked.length]).toEqual([["failed"], 1]);
    expect(again.handle.status().refused_stops).toEqual([{ attempt_id: "a1", code: "AdapterRejected", at: expect.any(Number) }]);
  });

  it("десять новых команд поверх одного отказа до тика → живая строка одна", async () => {
    const { w, asked } = await refusing(409, "stopping");
    askStop(w);
    await w.handle.tick();
    for (let i = 0; i < 10; i += 1) {
      askStop(w);
      expect(stopRows(w)).toEqual(["failed", "pending"]);
    }
    await w.handle.tick();
    expect(asked.length).toBe(2);
  });

  it("два отказа подряд → две строки failed, два события, отказанная попытка одна", async () => {
    const { w, asked } = await refusing(409);
    askStop(w);
    await w.handle.tick();
    askStop(w);
    await w.handle.tick();
    expect([asked.length, stopRows(w), refusals(w).map((r) => r.code)]).toEqual([2, ["failed", "failed"], ["AdapterRejected", "AdapterRejected"]]);
    expect(w.handle.status().refused_stops).toHaveLength(1);
  });

  it("404: треда у хоста нет → попытка stopped, не ждёт вечно; новая команда confirmed без вызова (D841)", async () => {
    const { w, asked } = await refusing(404);
    askStop(w);
    await w.handle.tick();
    // Проверка (3) карточки: остановка состоялась, это не отказ — событий `stop.refused` нет.
    expect([attemptState(w), refusals(w), w.handle.status().refused_stops]).toEqual(["stopped", [], []]);
    expect(askStop(w)).toEqual({ attempt_id: "a1", outcome: "confirmed" });
    await w.handle.tick();
    expect([asked.length, stopRows(w)]).toEqual([1, ["failed"]]);
  });

  it("404 по треду, переставшему быть тредом попытки: stopped не объявляется, отказ записан, остановка уходит на новый тред", async () => {
    const asked: string[] = [];
    let rebind = () => undefined as void;
    const w = await start(undefined, {}, (host) => {
      scripted(asked, 404, "stopping")(host);
      const inner = host.fake.sdk.threads.stop;
      host.fake.sdk.threads.stop = async (args) => { rebind(); return inner(args); };
    });
    attempt(w);
    rebind = () => { rebind = () => undefined; write(w, "UPDATE execution_attempt SET thread_id = 'th-other' WHERE id = 'a1'"); };
    askStop(w);
    for (let i = 0; i < 3; i += 1) await w.handle.tick();
    const first = rows<{ id: string }>(w, "SELECT id FROM outbox WHERE kind = 'thread.stop' ORDER BY rowid")[0]!.id;
    expect([attemptState(w), asked, stopRows(w)[0]]).toEqual(["stop_requested", ["th1", "th-other"], "failed"]);
    expect(refusals(w)).toEqual([{ attempt_id: "a1", outbox_id: first, code: "thread_not_found" }]);
  });

  it.each([["route", "AdapterUnsupported"], [400, "invalid_request"]] as const)("отказ %s не доказывает отсутствие треда: попытка ждёт, отказ виден", async (answer, code_) => {
    const { w } = await refusing(answer);
    askStop(w);
    await w.handle.tick();
    expect([attemptState(w), refusals(w).map((r) => r.code), w.handle.status().refused_stops?.map((r) => r.code)]).toEqual(["stop_requested", [code_], [code_]]);
  });

  it("404 у попытки не в stop_requested: остановленной не объявляется (правило P3D-03f)", async () => {
    const asked: string[] = [];
    const w = await start(undefined, {}, scripted(asked, 404));
    attempt(w, "th1", "lost");
    askStop(w);
    await w.handle.tick();
    expect([attemptState(w), asked.length]).toEqual(["lost", 1]);
  });

  it("исчерпанные повторы видны в состоянии; новая команда перевыдаёт и называет причину", async () => {
    const { w, asked } = await refusing("timeout");
    askStop(w);
    write(w, "UPDATE outbox SET attempts = 4 WHERE kind = 'thread.stop'");
    await w.handle.tick();
    expect([asked.length, stopRows(w), refusals(w).map((r) => r.code)]).toEqual([1, ["failed"], ["retries_exhausted"]]);
    expect(w.handle.status().refused_stops).toEqual([{ attempt_id: "a1", code: "retries_exhausted", at: expect.any(Number) }]);
    expect(askStop(w)).toEqual({ attempt_id: "a1", outcome: "unconfirmed", previous: { outcome: "refused", code: "retries_exhausted" } });
    expect([stopRows(w), w.handle.status().refused_stops]).toEqual([["failed", "pending"], []]);
  });

  it.each([
    ["тред сменился", "UPDATE execution_attempt SET thread_id = 'th2'"],
    ["fence сменился", "UPDATE execution_attempt SET fence_epoch = 5"],
    ["попытка уже не текущая", "UPDATE task SET current_attempt_id = NULL WHERE id = 't1'"],
  ])("404 относится только к привязанному треду: за время вызова %s → не остановлена", async (_name, change) => {
    let world: World | undefined;
    let calls = 0;
    const w = await start(undefined, {}, (host) => {
      host.fake.sdk.threads.stop = async () => {
        // 404 только на первую выдачу; повторная, уже по новому адресу, ответа об отсутствии не получает.
        if ((calls += 1) > 1) return { ok: true, progress: "in-progress", status: "stopping" } as never;
        write(world!, change);
        throw new FakeBbHttpError(404, "not_found", HOST_TEXT);
      };
    });
    world = w;
    attempt(w);
    askStop(w);
    await w.handle.tick();
    expect([attemptState(w), rows(w, "SELECT id FROM event WHERE action = 'thread_status'")]).toEqual(["stop_requested", []]);
  });

  it("каждая новая команда поверх отказа — своя выдача: три отказа, три строки", async () => {
    const { w, asked } = await refusing(409);
    for (let i = 0; i < 3; i += 1) {
      askStop(w);
      await w.handle.tick();
    }
    expect([asked.length, stopRows(w)]).toEqual([3, ["failed", "failed", "failed"]]);
  });

  it("текста ошибки хоста нет ни в событии отказа, ни в результате команды, ни в status()", async () => {
    const { w } = await refusing(409, 409);
    askStop(w);
    await w.handle.tick();
    const answer = askStop(w);
    const events = rows(w, "SELECT payload_json FROM event WHERE action IN ('stop.refused', 'request_stop')");
    expect(JSON.stringify([events, answer, w.handle.status()])).not.toContain(HOST_TEXT);
  });

  it("запуск отклонён хостом → request_stop закрывает попытку: треда не будет", async () => {
    const w = await start(undefined, {}, (host) => {
      host.fake.sdk.threads.spawn = async () => {
        throw new FakeBbHttpError(409, "conflict", HOST_TEXT);
      };
    });
    queued(w);
    run(w, "test.release", {});
    await w.handle.tick();
    // Обработчика исхода запуска в корне ещё нет: запись ждёт сверки, отказ виден по строке очереди.
    expect(spawnState(w)).toMatchObject({ row: [{ state: "failed" }], dispatch: [{ state: "spawning" }], attempt: [{ execution_state: "dispatching" }] });
    expect(askStop(w)).toEqual({ attempt_id: "a1", outcome: "confirmed" });
    expect(spawnState(w)).toMatchObject({ dispatch: [{ state: "rejected", last_error_code: "spawn_intent_failed" }], attempt: [{ execution_state: "failed_infra" }] });
  });
});

describe("D881: отправка после «Остановить» через настоящий корень", () => {
  const queueSend = (w: World) => expect(w.uow.run((tx) => void enqueue(tx, {
    id: "m1", kind: "thread.send", effectClass: "mutating", payload: { threadId: "th1", text: "продолжай" }, dedupeKey: "send:m1", createdAt: 1, createdBy: "seed",
  })).ok).toBe(true);

  it("request_stop, затем снятие удержания → отправки 0, причина видна в status()", async () => {
    const { w } = await refusing("stopping");
    queueSend(w);
    askStop(w);
    run(w, "test.release", {});
    await w.handle.tick();
    expect([w.host.calls("threads.send"), w.handle.status().refused_sends]).toEqual([0, [{ id: "m1", reason: "attempt_stop_requested" }]]);
  });

  it("без остановки та же отправка уходит один раз", async () => {
    const { w } = await refusing("stopping");
    queueSend(w);
    run(w, "test.release", {});
    await w.handle.tick();
    expect([w.host.calls("threads.send"), w.handle.status().refused_sends]).toEqual([1, []]);
  });
});

describe("D847: заморозка действует на task.assign через настоящий корень", () => {
  it.each([
    ["campaign", (): CommandScope => ({ campaign: "c1" })],
    ["project", (): CommandScope => ({ project: "p1" })],
    ["node", (w: World): CommandScope => ({ node: w.nodeId })],
  ] as const)("%s: участки корня как есть → frozen, строк assignment 0; соседняя область → ok", async (kind, scopeOf) => {
    const asked = vi.spyOn(freezeRules, "assignmentFrozen");
    try {
      const w = await start(undefined, { participants: imperiumParts.participants });
      seed(w);
      expect(run(w, "freeze_new", scopeOf(w)).status).toBe("ok");
      expect(code(assignTo(w, "t1", w.nodeId))).toBe("frozen");
      expect(assignments(w)).toBe(0);
      expect(code(kind === "node" ? assignTo(w, "t1", "node-other") : assignTo(w, "t2", w.nodeId))).toBe("ok");
      // Один экземпляр правил: назначение спрашивает тот самый объект, которым связан участок остановки.
      expect(asked.mock.calls.length).toBe(2);
    } finally {
      asked.mockRestore();
    }
  });
});

describe("(4) подписи", () => {
  it.each(["orchestration.stop.confirmed", "orchestration.stop.stopping", "orchestration.stop.unconfirmed", "orchestration.revocation_unconfirmed", "error.frozen"])(
    "%s разрешается в русскую подпись", (key) => {
      expect(ru[key]).toMatch(/[а-яё]/i);
    });
});

// P3D-03f + P3D-05b (D858): остановку просили, а треда уже нет — проверка присутствия пишет то же доказательство, что и P3D-05.
// D888: порядок «тред пропал до взятия строки остановки» и «после взятия» задаёт тест, а не гонка с собственным проходом старта.
describe("D858: тред пропал после запроса остановки", () => {
  /** Ворота вызова хоста: вход виден тесту, ответ ждёт `open`. */
  function gate() {
    let open!: () => void;
    let entered = 0;
    const passed = new Promise<void>((resolve) => (open = resolve));
    return { open, entered: () => entered, pass: async () => ((entered += 1), await passed) };
  }
  type Threads = Host["fake"]["sdk"]["threads"];
  /** Старт с воротами на отправке и на остановке; `stopNow` — настоящий вызов хоста мимо ворот. */
  async function gated() {
    const send = gate();
    const stop = gate();
    let stopNow!: Threads["stop"];
    // Упавший тест не должен оставить проход висеть: выгрузка его ждёт.
    onTestFinished(() => (send.open(), stop.open()));
    const w = await start(undefined, {}, (host) => {
      const real = { send: host.fake.sdk.threads.send, stop: host.fake.sdk.threads.stop };
      stopNow = real.stop;
      host.fake.sdk.threads.send = async (args) => (await send.pass(), real.send(args));
      host.fake.sdk.threads.stop = async (args) => (await stop.pass(), real.stop(args));
    });
    return { w, send, stop, stopNow: (threadId: string) => stopNow({ threadId }) };
  }
  type Gated = Awaited<ReturnType<typeof gated>>;

  /** Выдача `d1`, привязанная к настоящему треду двойника. */
  async function bound(w: World, beforeBinding: (w: World) => unknown = () => undefined, state = "running") {
    attempt(w, null, state);
    await beforeBinding(w);
    const spawned = await w.host.fake.sdk.threads.spawn({ projectId: "p1", prompt: "x", providerId: "claude-code", model: "m", environment: { type: "project-default" } } as never) as { id: string };
    const deps = { uow: w.uow, clock: { now: () => 100_000 }, nodeId: w.nodeId, newId: () => `dg-${++commands}`, createdBy: "orchestration" };
    expect(registerDispatch(deps, { dispatchId: "d1", clusterId: "cl", assignmentId: "as1", attemptId: "a1", epoch: 0, fenceEpoch: 4, fenceAttempt: 1, correlationId: "sp", payloadHash: spawnPayloadHash(REQUEST), side: "executor" }).ok).toBe(true);
    write(w, "UPDATE remote_dispatch SET state = 'bound', thread_node_id = ?, thread_id = ? WHERE dispatch_id = 'd1'", [w.nodeId, spawned.id]);
    write(w, "UPDATE execution_attempt SET thread_node_id = ?, thread_id = ? WHERE id = 'a1'", [w.nodeId, spawned.id]);
    return { thread: spawned.id, deps };
  }
  type Bound = Awaited<ReturnType<typeof bound>>;
  const pass = async (w: World, deps: Bound["deps"]) =>
    reconcile({ ...deps, pluginId: "imperium", threads: createThreadsAdapter({ threads: w.host.fake.sdk.threads, defaultTimeoutMs: 1000 }) }, "d1");
  const proofs = (w: World) => rows(w, "SELECT result, confidence, correlation_id, json_extract(payload_json,'$.status') AS status FROM event WHERE action = 'thread_status'");
  const stopRows = (w: World) => rows<{ id: string; state: string }>(w, "SELECT id, state FROM outbox WHERE kind = 'thread.stop'");
  const attemptState = (w: World) => rows(w, "SELECT execution_state FROM execution_attempt");

  /** Общий итог обоих порядков: stopped, одно подтверждение, требований 0, вызовов не прибавилось, после рестарта то же. */
  async function settles(w: World, proof: { correlation_id: string; status: string }, rowsAfter: readonly string[], calls: number) {
    expect(attemptState(w)).toEqual([{ execution_state: "stopped" }]);
    expect(proofs(w)).toEqual([{ result: "confirmed", confidence: "reconciled", ...proof }]);
    expect(rows(w, "SELECT id FROM question")).toEqual([]);
    await w.handle.tick();
    await w.handle.tick();
    const view = (v: World) => ({ parent: obligation(v), stops: stopRows(v).map((r) => r.state), proofs: proofs(v).length });
    const first = view(w);
    expect([first.stops, first.proofs]).toEqual([rowsAfter, 1]);
    expect(first.parent.every((r) => (r as { state: string }).state === "cancelled")).toBe(true);
    expect([w.handle.status().stop_requests, w.host.calls("threads.stop")]).toEqual([0, calls]);

    await w.host.unload();
    const again = await start(w.host.storageHost);
    run(again, "test.release", {});
    await again.handle.tick();
    expect(view(again)).toEqual(first);
    expect([again.handle.status().stop_requests, again.host.calls("threads.stop")]).toEqual([0, 0]);
  }

  // Двойник на удалённый тред отвечает «не найден», как хост; `after` — чем кончается уже выданный вызов остановки.
  const gone = [
    ["удалён", "not_found", "failed", (g: Gated, th: string) => g.w.host.fake.controls.deleteThread(th)],
    // T1560: архив ход сразу не останавливает — доказательство он только после того, как BB закончил ход.
    ["в архиве", "archived", "done", (g: Gated, th: string) => (g.w.host.fake.controls.confirmStop(th), g.w.host.fake.controls.archiveThread(th))],
    ["останавливается", "stopping", "done", async (g: Gated, th: string) => void (await g.stopNow(th))],
  ] as const;
  const commandsOfStop = [
    ["request_stop", (w: World) => void askStop(w)],
    ["task.cancel", (w: World) => void cancel(w)],
  ] as const;

  describe.each(commandsOfStop)("%s", (_command, ask) => {
    it.each(gone)("тред %s ДО взятия строки остановки: строка снята, вызовов 0", async (_name, status, _after, lose) => {
      const g = await gated();
      const { w } = g;
      const { thread, deps } = await bound(w);
      run(w, "test.release", {});
      await w.handle.tick();
      // В очереди отправка раньше остановки: проход разворачивает остановку, берёт сначала отправку и висит на ней.
      write(w, "INSERT INTO outbox (id, kind, effect_class, payload_json, dedupe_key, state, attempts, next_at, created_at, updated_at, created_by) VALUES ('busy', 'thread.send', 'mutating', ?, 'busy', 'pending', 0, 0, 1, 1, 'x')", [JSON.stringify({ threadId: "th-busy", text: "x" })]);
      ask(w);
      await vi.waitFor(() => expect(g.send.entered()).toBe(1));
      const before = stopRows(w);
      expect(before.map((r) => r.state)).toEqual(["pending"]);
      await lose(g, thread);
      const own = w.host.calls("threads.stop");
      expect((await pass(w, deps)).ok).toBe(true);
      g.stop.open();
      g.send.open();
      await w.handle.tick();
      await settles(w, { correlation_id: before[0]!.id, status }, ["cancelled"], own);
    });

    it.each(gone)("тред %s ПОСЛЕ взятия строки остановки: вызов один, подтверждение одно", async (_name, status, after, lose) => {
      const g = await gated();
      const { w } = g;
      const { thread, deps } = await bound(w);
      ask(w);
      // Проход после команды берёт строку и висит на вызове остановки; ещё один тик встаёт за ним.
      const issued = w.handle.tick();
      await vi.waitFor(() => expect(g.stop.entered()).toBe(1));
      const before = stopRows(w);
      expect(before.map((r) => r.state)).toEqual(["inflight"]);
      await lose(g, thread);
      // Свой вызов ещё висит за воротами: хост получит ровно его один.
      const own = w.host.calls("threads.stop");
      expect((await pass(w, deps)).ok).toBe(true);
      g.stop.open();
      await issued;
      await settles(w, { correlation_id: before[0]!.id, status }, [after], own + 1);
    });
  });

  it.each(gone)("task.cancel до привязки треда (строки остановки нет), тред %s: требование закрывает подтверждение, вызовов 0", async (_name, status, _after, lose) => {
    const g = await gated();
    const { w } = g;
    const { thread, deps } = await bound(w, async (x) => { cancel(x); await x.handle.tick(); }, "dispatching");
    expect([attemptState(w), stopRows(w)]).toEqual([[{ execution_state: "stop_requested" }], []]);
    await lose(g, thread);
    const own = w.host.calls("threads.stop");
    expect((await pass(w, deps)).ok).toBe(true);
    await settles(w, { correlation_id: "sp", status }, [], own);
  });
});
