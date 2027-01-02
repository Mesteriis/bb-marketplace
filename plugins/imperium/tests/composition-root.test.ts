// P3D-01c: старт Империума на двойниках хоста и хранилища. Ожидания — литералы карточки (редакция ced93a810) и ответы D727.
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { createFakeBb } from "./support/fake-bb.ts";
import { createStorageHost, disposeStorageHosts, retainForWorker, type StorageHost } from "./support/fake-storage-host.ts";
import { OPEN_LAYERS, ownerChannel, ownerEvidence } from "./support/ops-kit.ts";
import { buildProof, KDF, ownerKey, PHRASE_2, type Env } from "./support/assurance-kit.ts";
import type { SubjectBoundary } from "../src/core/application/transports/actor-resolution.ts";
import { createFakeCrypto } from "./support/fake-crypto.ts";
import { readdirSync, readFileSync } from "node:fs";
import { ownerSubject } from "../src/composition/owner-wiring.ts";
import { checkPrepare } from "../src/composition/checks.ts";
import { composeApplication } from "../src/composition/application.ts";
import { imperiumParts, registerImperium } from "../src/composition/root.ts";
import { nodeLocalSection } from "../src/composition/node-local.ts";
import { registerStorage } from "../src/composition/storage.ts";
import { modelCatalog } from "../src/composition/roster.ts";
import { nodeIdentity } from "../src/composition/node-local.ts";
import { putMeta } from "../src/core/storage/meta.ts";
import { bindCleaner, cleanerOf } from "../src/core/storage/sanitizer.ts";
import {
  startImperium, type ImperiumParts, type OperationsContext, type TransportRegistrationContext, type TransportsContext,
} from "../src/adapters/bb/imperium-start.ts";
import { startStorage } from "../src/adapters/bb/storage-start.ts";
import { createHostSql } from "../src/adapters/bb/storage.ts";
import { createSnapshotLoader } from "../src/core/application/ops/snapshot.ts";
import type { Application } from "../src/core/application/execute.ts";
import type { CommandActor } from "../src/core/application/envelope.ts";
import type { SubjectConfig } from "../src/core/application/subject.ts";
import { launchAttestedProviders } from "../src/core/application/team/team-limits.ts";
import { giveOwnerKey } from "./support/owner-key.ts";
import { createUnitOfWork } from "../src/core/storage/unit-of-work.ts";
import { requestStop } from "../src/core/orchestration/stop/request-stop.ts";
import { MIGRATION_DEFS } from "../src/core/storage/migrations/index.ts";
import { enqueue } from "../src/core/storage/outbox.ts";
import type { Tx } from "../src/core/storage/unit-of-work.ts";
import { transportSurfaces } from "./support/transport-surfaces.ts";

afterAll(() => disposeStorageHosts());

const SPAWN = {
  projectId: "p1", prompt: "сделай", providerId: "claude-code", model: "claude-sonnet-5-5", environment: { type: "project-default" }, title: "t",
  metadata: { clusterId: "c", dispatchId: "d1", assignmentId: "as", attemptId: "at", epoch: 1, fence: 1, payloadHash: "h" },
};

/** Двойник хоста: одно хранилище переживает перезагрузки, `onDispose` и журнал — на каждый запуск свои. */
function createHost(storageHost: StorageHost = createStorageHost()) {
  const fake = createFakeBb({ clockStart: 100_000 });
  const logs: string[] = [];
  const disposers: (() => void | Promise<void>)[] = [];
  let spawnGate: Promise<void> | undefined;
  const threads = {
    ...fake.sdk.threads,
    spawn: async (args: Parameters<typeof fake.sdk.threads.spawn>[0]) => {
      await spawnGate;
      return fake.sdk.threads.spawn(args);
    },
  };
  /** Серверные чтения участка preflight: сколько раз спрошены и чем держится ответ. */
  const reads = { config: 0, hosts: 0 };
  let configGate: Promise<void> | undefined;
  const system = {
    config: async () => ((reads.config += 1), await configGate, { serverId: "s1" }),
    executionOptions: async ({ providerId }: { providerId?: string } = {}) => ({
      providers: [{ id: "claude-code", available: true }], modelLoadError: null,
      models: providerId === "claude-code" ? [{ id: "claude-sonnet-5-6", model: "claude-sonnet-5-6" }] : [],
    }),
  };
  const hosts = { list: async () => ((reads.hosts += 1), [{ id: "h1" }]) };
  const bb = {
    storage: storageHost.storage,
    settings: { define: () => storageHost.settings },
    log: { error: (m: string) => void logs.push(`error:${m}`), warn: (m: string) => void logs.push(`warn:${m}`), info: () => undefined, debug: () => undefined },
    sdk: { threads, system, hosts },
    events: fake.bbEvents,
    onDispose: (hook: () => void | Promise<void>) => void disposers.push(hook), ...transportSurfaces(),
  } as unknown as BbPluginApi;
  retainForWorker([storageHost, bb]);
  return {
    bb, fake, logs, storageHost, reads,
    holdConfig(): () => void {
      let open = (): void => undefined;
      configGate = new Promise<void>((resolve) => (open = resolve));
      return open;
    },
    holdSpawn(): () => void {
      let open = (): void => undefined;
      spawnGate = new Promise<void>((resolve) => (open = resolve));
      return open;
    },
    calls: (method: string) => fake.calls.filter((c) => c.method === method).map((c) => c.args),
    hostWrites: () => fake.calls.filter((c) => /^threads\.(spawn|send|stop|archive)$/.test(c.method)).length,
    async unload() {
      for (const hook of [...disposers].reverse()) await hook();
      disposers.length = 0;
    },
    reload() {
      return createHost(storageHost);
    },
  };
}

type Host = ReturnType<typeof createHost>;
const running: Host[] = [];
const host = (storageHost?: StorageHost) => {
  const h = createHost(storageHost);
  running.push(h);
  return h;
};
afterEach(async () => {
  for (const h of running.splice(0)) await h.unload();
});

/** Граница теста: участки подают её свидетельство панели. Рабочий корень участкам способности выдавать их не даёт. */
const channel = ownerChannel();
const OWNER = channel.panel();
const compose: ImperiumParts["compose"] = (deps) => composeApplication({ ...deps, boundary: channel.boundary });

const openLayers = createSnapshotLoader({ profileLayers: () => ({ layers: OPEN_LAYERS, invariantClass: "ordinary" }) });

const parts = (over: Partial<ImperiumParts> = {}): ImperiumParts => ({
  registerStorage,
  compose,
  loadSnapshot: openLayers,
  registerHandlers: () => undefined,
  reconcile: { attempts: async () => undefined, artifacts: async () => undefined },
  participants: [],
  diagnostics: [],
  effectsRelease: null,
  ...over,
});

const command = (name: string, id = "01930000-0000-7000-8000-0000000000aa") => ({ command_id: id, name, scope: {}, payload: {}, issued_at: 1, correlation_id: "c" });

const sql = (h: Host) => createHostSql(h.storageHost.storage).port;
const rows = (h: Host) => sql(h).all<{ id: string; state: string; attempts: number }>("SELECT id, state, attempts FROM outbox ORDER BY id");
const state = (h: Host, id: string) => rows(h).find((r) => r.id === id);

/** Подтверждённая попытка `a1` в треде `th1` и обязательство её остановки. */
function attemptStop(tx: Tx, nodeId: string): void {
  tx.run("INSERT INTO campaign (id, project_id, title, state, created_at, updated_at, created_by) VALUES ('c1', 'p1', 'К', 'active', 1, 1, 'seed')");
  tx.run("INSERT INTO task (id, campaign_id, project_id, title, phase, availability, priority, created_at, updated_at, created_by) VALUES ('t1', 'c1', 'p1', 'З', 'work', 'runnable', 0, 1, 1, 'seed')");
  tx.run("INSERT INTO assignment (id, task_id, profile_revision_id, assignee_node_id, authority_json, state, created_at, updated_at, created_by) VALUES ('as1', 't1', 'rev-1', ?, '{}', 'active', 1, 1, 'seed')", [nodeId]);
  tx.run("INSERT INTO execution_attempt (id, task_id, assignment_id, attempt_no, node_id, fence_epoch, fence_attempt, execution_state, thread_node_id, thread_id, created_at, updated_at, created_by) VALUES ('a1', 't1', 'as1', 1, ?, 4, 1, 'running', ?, 'th1', 1, 1, 'seed')", [nodeId, nodeId]);
  tx.run("UPDATE task SET current_attempt_id = 'a1', current_assignment_id = 'as1' WHERE id = 't1'");
  requestStop(tx, { nodeId, clock: { now: () => 100_000 }, newId: () => "q3-stop" }, "a1", { kind: "internal", step: "test" });
}

/** Строки прежнего запуска: подтверждённая попытка `a1` в треде `th1` с остановкой, запуск и сообщение в очереди. */
async function seeded(h: Host, extra: (tx: Tx, nodeId: string) => void = () => undefined): Promise<Host> {
  let storage: OperationsContext["storage"] | undefined;
  await startImperium(h.bb, parts({ participants: [{ section: "seed", operations: (ctx) => void (storage = ctx.storage) }] }));
  const uow = storage!.uow;
  const nodeId = uow.read((rd) => rd.get<{ value: string }>("SELECT value FROM meta WHERE key = 'node_id'"))!.value;
  const done = uow.run((tx) => {
    enqueue(tx, { id: "q1-spawn", kind: "thread.spawn", effectClass: "mutating", payload: SPAWN, dedupeKey: "dispatch:d1", createdAt: 1, createdBy: "seed" });
    enqueue(tx, { id: "q2-send", kind: "thread.send", effectClass: "mutating", payload: { threadId: "th-other", text: "продолжай" }, dedupeKey: "send:1", createdAt: 1, createdBy: "seed" });
    attemptStop(tx, nodeId);
    // Запуск и сообщение уже брали в выдачу: их повтор опасен, и они ждут владельца.
    tx.run("UPDATE outbox SET attempts = 1 WHERE id IN ('q1-spawn', 'q2-send')");
    extra(tx, nodeId);
  });
  expect(done).toMatchObject({ ok: true });
  await h.unload();
  return h.reload();
}

describe("сквозной литерал старта", () => {
  const setup = () => {
    const journal: string[] = [];
    const seen: { b?: Application; c?: Application; composed: number; release?: () => void } = { composed: 0 };
    const participants: ImperiumParts["participants"] = [
      {
        section: "a",
        operations: (ctx: OperationsContext) => {
          journal.push("a.operations");
          ctx.registerOperation("test.echo", () => ({ entityRefs: [] }), "task.view");
          ctx.registerOperation("test.release", () => ({ entityRefs: [] }), "task.view");
        },
      },
      {
        section: "b",
        transports: (ctx: TransportsContext) => {
          journal.push("b.transports");
          seen.b = ctx.application;
          ctx.declare("rpc", "test.echo");
        },
      },
      {
        section: "c",
        operations: () => void journal.push("c.operations"),
        transports: (ctx: TransportsContext) => {
          journal.push("c.transports");
          seen.c = ctx.application;
          ctx.declare("tool", "test.echo");
        },
      },
    ];
    const over: Partial<ImperiumParts> = {
      participants,
      compose: (deps) => {
        seen.composed += 1;
        const composed = compose(deps);
        return { ...composed, ready: () => { journal.push("seal"); composed.ready(); } };
      },
      effectsRelease: { operation: "test.release", observe: (result, release) => { if (result.status === "ok") { seen.release = release; release(); } } },
    };
    return { journal, seen, over };
  };

  it("шаги, подшаги, порядок участков, один экземпляр приложения и вызов операции через чужой транспорт", async () => {
    const { journal, seen, over } = setup();
    const h = host();
    const imperium = await startImperium(h.bb, parts(over));
    expect(imperium.status()).toMatchObject({
      outcome: "ready", held: false,
      steps: ["open_db", "migrate", "load_identity", "register_handlers", "reconcile"],
      substeps: ["application", "operations", "seal", "transports", "handlers"],
      operations: 2, transports: { rpc: 1, cli: 0, tool: 1 }, pending: 0, unknown: 0,
      declared: [{ channel: "rpc", operation: "test.echo" }, { channel: "tool", operation: "test.echo" }],
      pending_held: [], pending_hash: "4f53cda18c2baa0c0354bb5f9a3ecbe5ed12ab4d8e11ba873c2f11161202b945",
    });
    expect(journal).toEqual(["a.operations", "c.operations", "seal", "b.transports", "c.transports"]);
    expect([seen.composed, seen.b === seen.c]).toEqual([1, true]);
    expect(seen.b!.execute(command("test.echo"), OWNER).status).toBe("ok");
  });

  it("строки прежнего запуска: остановка своей попытки исполняется, запуск и сообщение удержаны до снятия; перезагрузка без намерений удержание снимает сама", async () => {
    const h = await seeded(host());
    running.push(h);
    const { seen, over } = setup();
    const imperium = await startImperium(h.bb, parts(over));
    await imperium.tick();
    await imperium.tick();
    await imperium.tick();
    expect([h.calls("threads.spawn").length, h.calls("threads.send").length]).toEqual([0, 0]);
    expect(h.calls("threads.stop")).toEqual([expect.objectContaining({ threadId: "th1" })]);
    expect([state(h, "q1-spawn"), state(h, "q2-send")]).toEqual([{ id: "q1-spawn", state: "pending", attempts: 1 }, { id: "q2-send", state: "pending", attempts: 1 }]);
    expect(imperium.status()).toMatchObject({ pending: 2, pending_held: ["q1-spawn", "q2-send"] });
    expect(seen.b!.execute(command("test.release"), OWNER).status).toBe("ok");
    await imperium.tick();
    expect([h.calls("threads.spawn").length, h.calls("threads.send").length]).toEqual([1, 1]);
    expect(imperium.status()).toMatchObject({ held: false, pending_held: [] });
    await h.unload();
    const again = h.reload();
    running.push(again);
    const second = await startImperium(again.bb, parts());
    expect(second.status()).toMatchObject({ outcome: "ready", held: false, pending_held: [] });
    expect(second.status().boot_id).not.toBe(imperium.status().boot_id);
  });

  it("остановки, архив, чтение и ни разу не отправленные пуск и сообщение прошлого запуска уходят сами, без «Продолжить»", async () => {
    const h = await seeded(host(), (tx) => {
      tx.run("UPDATE outbox SET attempts = 0 WHERE id IN ('q1-spawn', 'q2-send')");
      enqueue(tx, { id: "q4-double", kind: "thread.stop", effectClass: "idempotent", payload: { threadId: "th1" }, dedupeKey: "watch.stop:a1", createdAt: 1, createdBy: "seed" });
      enqueue(tx, { id: "q5-archive", kind: "thread.archive", effectClass: "idempotent", payload: { threadId: "th1" }, dedupeKey: "archive:1", createdAt: 1, createdBy: "seed" });
    });
    running.push(h);
    const imperium = await startImperium(h.bb, parts());
    expect(imperium.status()).toMatchObject({ held: false, pending_held: [] });
    await imperium.tick();
    expect([h.calls("threads.spawn").length, h.calls("threads.send").length, h.calls("threads.stop").length, h.calls("threads.archive").length]).toEqual([1, 1, 2, 1]);
  });

  it("накопленные пуски уходят не пачкой: пять сразу, остальные — сами через 5 с", async () => {
    const h = await seeded(host(), (tx) => {
      tx.run("UPDATE outbox SET state = 'cancelled' WHERE id IN ('q1-spawn', 'q2-send')");
      for (let i = 1; i <= 7; i += 1) enqueue(tx, { id: `s${i}`, kind: "thread.spawn", effectClass: "mutating", payload: SPAWN, dedupeKey: `dispatch:s${i}`, createdAt: 1, createdBy: "seed" });
    });
    running.push(h);
    const imperium = await startImperium(h.bb, parts());
    await imperium.tick();
    expect(h.calls("threads.spawn")).toHaveLength(5);
    await vi.waitFor(() => expect(h.calls("threads.spawn")).toHaveLength(7), { timeout: 9_000, interval: 200 });
  }, 15_000);

  it("запуск, созданный после старта, не ждёт вместе с опасным остатком прошлого (живая база 27.12)", async () => {
    const h = await seeded(host(), (tx) => void enqueue(tx, { id: "q4-double", kind: "thread.stop", effectClass: "idempotent", payload: { threadId: "th1" }, dedupeKey: "watch.stop:a1", createdAt: 1, createdBy: "seed" }));
    running.push(h);
    let storage: OperationsContext["storage"] | undefined;
    const imperium = await startImperium(h.bb, parts({
      participants: [{ section: "seed", operations: (ctx) => void (storage = ctx.storage) }],
      // Новый пуск встаёт в очередь, пока сверка ещё идёт.
      reconcile: {
        attempts: async () => void storage!.uow.run((tx) => enqueue(tx, { id: "q9-new", kind: "thread.spawn", effectClass: "mutating", payload: SPAWN, dedupeKey: "dispatch:d9", createdAt: 9, createdBy: "pipeline" })),
        artifacts: async () => undefined,
      },
    }));
    expect(imperium.status()).toMatchObject({ held: true, pending_held: ["q1-spawn", "q2-send"] });
    await imperium.tick();
    expect([state(h, "q9-new")!.state === "pending", state(h, "q4-double")!.state === "pending", h.calls("threads.send").length]).toEqual([false, false, 0]);
    expect(h.calls("threads.spawn")).toHaveLength(1);
  });

  it("D727: чужая попытка не останавливается", async () => {
    const h = await seeded(host(), (tx) => {
      enqueue(tx, { id: "q4-double", kind: "thread.stop", effectClass: "idempotent", payload: { threadId: "th1" }, dedupeKey: "dispatch:stop:d1", createdAt: 1, createdBy: "seed" });
      enqueue(tx, { id: "q5-archive", kind: "thread.archive", effectClass: "idempotent", payload: { threadId: "th1" }, dedupeKey: "archive:1", createdAt: 1, createdBy: "seed" });
      enqueue(tx, { id: "q6-get", kind: "thread.get", effectClass: "read", payload: { threadId: "th1" }, dedupeKey: "get:1", createdAt: 1, createdBy: "seed" });
      enqueue(tx, { id: "q7-foreign", kind: "thread.stop", effectClass: "idempotent", payload: { threadId: "th-other", ref: { attempt_id: "zzz", thread_id: "th-other" } }, dedupeKey: 'attempt.stop:["zzz"]', createdAt: 1, createdBy: "seed" });
    });
    running.push(h);
    const imperium = await startImperium(h.bb, parts());
    await imperium.tick();
    expect(h.calls("threads.stop")).toEqual([expect.objectContaining({ threadId: "th1" }), expect.objectContaining({ threadId: "th1" })]);
    expect([h.calls("threads.archive").length, h.calls("threads.get").length]).toEqual([1, 1]);
    expect([h.calls("threads.spawn").length, h.calls("threads.send").length]).toEqual([0, 0]);
    expect(state(h, "q7-foreign")!.state).toBe("failed");
  });

  it("остановка прошлого запуска, оставшаяся в inflight, возвращается в pending и проходит после ready; запуск в inflight уходит в unknown и не повторяется", async () => {
    const h = await seeded(host(), (tx) => {
      tx.run("UPDATE outbox SET state = 'inflight', attempts = 1 WHERE id IN ('q1-spawn', 'q3-stop')");
    });
    running.push(h);
    const { seen, over } = setup();
    const imperium = await startImperium(h.bb, parts(over));
    await imperium.tick();
    expect(state(h, "q1-spawn")!.state).toBe("unknown");
    expect(h.calls("threads.stop")).toHaveLength(1);
    seen.b!.execute(command("test.release"), OWNER);
    await imperium.tick();
    expect(h.calls("threads.spawn")).toEqual([]);
    expect(imperium.status()).toMatchObject({ unknown: 1 });
  });
});

describe("таблица исходов старта", () => {
  const withReader = (over: Partial<ImperiumParts> = {}) => {
    const reader: { status?: () => unknown } = {};
    return { reader, parts: parts({ diagnostics: [({ status }) => void (reader.status = status)], ...over }) };
  };

  it("(1) отказ миграции: failed на шаге migrate, участки не вызваны, в журнале имя и код без текста исключения", async () => {
    const h = host();
    const boom = Object.assign(new Error("секрет-в-тексте"), { name: "SqliteError", code: "SQLITE_CORRUPT" });
    (h.storageHost.storage as { migrate: unknown }).migrate = () => { throw boom; };
    const journal: string[] = [];
    const t = withReader({ participants: [{ section: "a", operations: () => void journal.push("a") }] });
    const imperium = await startImperium(h.bb, t.parts);
    expect(t.reader.status!()).toMatchObject({ outcome: "failed", step: "migrate", pending: null, unknown: null, pending_held: null, pending_hash: null, operations: 0 });
    expect(journal).toEqual([]);
    expect(h.logs).toContain("error:Раннер миграций: исключение name=SqliteError code=SQLITE_CORRUPT");
    expect(h.logs.join("\n")).not.toContain("секрет-в-тексте");
    expect(await imperium.tick()).toMatchObject({ skipped: "not_started" });
  });

  it("(2)(3) чужое зеркало при непустой базе: quarantined, разрушающая миграция не применена, ни приложения, ни обработчиков; читатель отвечает", async () => {
    const h = await seeded(host());
    running.push(h);
    await h.bb.storage.kv.set("imperium.persist_gen", { instance_uuid: "другой", gen: 0 });
    const version = Math.max(...MIGRATION_DEFS.map((d) => d.version)) + 1;
    const withBreaking: ImperiumParts["registerStorage"] = (bb, register, quarantine) => {
      const s = createHostSql(bb.storage);
      return startStorage({ port: s.port, host: s.host, defs: [...MIGRATION_DEFS, { logical: "9999", version, group: "breaking", statements: ["CREATE TABLE probe_breaking (x INTEGER)"] }], now: () => 0, backup: null, quarantine, register });
    };
    const calls: string[] = [];
    const t = withReader({
      registerStorage: withBreaking,
      registerHandlers: () => void calls.push("handlers"),
      compose: (deps) => (calls.push("compose"), composeApplication(deps)),
      participants: [{ section: "b", transports: (ctx) => void (calls.push("transports"), ctx) }],
    });
    const imperium = await startImperium(h.bb, t.parts);
    expect(t.reader.status!()).toMatchObject({ outcome: "quarantined", reason: "instance_mismatch", step: "load_identity", operations: 0, held: true });
    expect(calls).toEqual([]);
    expect(sql(h).get("SELECT name FROM sqlite_master WHERE name = 'probe_breaking'")).toBeUndefined();
    expect(h.logs.filter((l) => l.includes("quarantined"))).toEqual(["warn:Запуск остановлен: quarantined (instance_mismatch); изменения отключены до решения владельца"]);
    expect(await imperium.tick()).toMatchObject({ skipped: "not_started" });
    expect(h.hostWrites()).toBe(0);
  });

  it("(4) участок бросил в operations: failed с именем участка, транспортов нет, реестр не закрыт", async () => {
    const h = host();
    const journal: string[] = [];
    const t = withReader({
      compose: (deps) => {
        const composed = compose(deps);
        return { ...composed, ready: () => void journal.push("seal") };
      },
      participants: [
        { section: "a", operations: () => { throw new Error("секрет участка"); } },
        { section: "b", transports: () => void journal.push("b.transports") },
      ],
    });
    await startImperium(h.bb, t.parts);
    expect(t.reader.status!()).toMatchObject({ outcome: "failed", step: "register_handlers", substep: "operations", participant: "a", substeps: ["application", "operations"] });
    expect(journal).toEqual([]);
    expect(h.logs).toContain("error:Старт остановлен: подшаг operations, участок a, код step_exception");
    expect(h.logs.join("\n")).not.toContain("секрет участка");
  });

  it("(5) участок бросил в transports: подписок нет, диспетчера нет, вызовов хоста 0 после тика", async () => {
    const h = await seeded(host());
    running.push(h);
    const calls: string[] = [];
    const t = withReader({ registerHandlers: () => void calls.push("handlers"), participants: [{ section: "b", transports: () => { throw new Error("x"); } }] });
    const imperium = await startImperium(h.bb, t.parts);
    expect(await imperium.tick()).toMatchObject({ skipped: "not_started" });
    expect(t.reader.status!()).toMatchObject({ outcome: "failed", substep: "transports", participant: "b" });
    expect([calls, h.hostWrites()]).toEqual([[], 0]);
  });

  it("(6) сверка отказала: failed на шаге reconcile, диспетчер не исполняет ничего, включая остановку", async () => {
    const h = await seeded(host());
    running.push(h);
    const t = withReader({ reconcile: { attempts: async () => { throw new Error("reconcile_not_implemented"); }, artifacts: async () => undefined } });
    const imperium = await startImperium(h.bb, t.parts);
    // остановка своей попытки ждёт вместе с прочими, но в списке удержанных её нет; отпечаток — sha256 строки ["q1-spawn","q2-send"]
    expect(t.reader.status!()).toMatchObject({
      outcome: "failed", step: "reconcile", held: true, pending: 3, pending_held: ["q1-spawn", "q2-send"],
      pending_hash: "6c52e5a8510341a550e9933fd372946f38ebbf1c3c501347c4daa5885bd83760",
    });
    expect(await imperium.tick()).toMatchObject({ skipped: "not_ready" });
    expect(h.hostWrites()).toBe(0);
  });
});

describe("регистрация, выгрузка и удержание", () => {
  it.each([
    ["без порта слоёв профиля — permission_denied, слой role", createSnapshotLoader({}), { status: "rejected", error: { code: "permission_denied", params: { layer: "role" } } }],
    ["с портом слоёв — исполнена", openLayers, { status: "ok" }],
  ])("(16) команда владельца %s", async (_label, loadSnapshot, expected) => {
    const h = host();
    let application: Application | undefined;
    await startImperium(h.bb, parts({
      loadSnapshot,
      participants: [
        { section: "a", operations: (ctx) => ctx.registerOperation("test.echo", () => ({ entityRefs: [] }), "task.view") },
        { section: "b", transports: (ctx) => void (application = ctx.application) },
      ],
    }));
    expect(application!.execute(command("test.echo"), OWNER)).toMatchObject(expected);
  });

  it("(17) объявленную пару отдаёт status()", async () => {
    const h = host();
    const imperium = await startImperium(h.bb, parts({
      participants: [
        { section: "a", operations: (ctx) => ctx.registerOperation("test.echo", () => ({ entityRefs: [] }), "task.view") },
        { section: "b", transports: (ctx) => ctx.declare("rpc", "test.echo") },
      ],
    }));
    expect(imperium.status()).toMatchObject({ declared: [{ channel: "rpc", operation: "test.echo" }], transports: { rpc: 1, cli: 0, tool: 0 } });
  });

  it("(15) обработчик исхода получает строку своего вида один раз; вид без обработчика исполняется без ошибки", async () => {
    const h = await seeded(host());
    running.push(h);
    let application: Application | undefined;
    const seen: unknown[] = [];
    const imperium = await startImperium(h.bb, parts({
      participants: [
        {
          section: "a",
          operations: (ctx) => {
            ctx.registerOperation("test.release", () => ({ entityRefs: [] }), "task.view");
            ctx.outcomes.on("thread.spawn", (row, outcome) => void seen.push([row.id, row.kind, outcome.status]));
          },
        },
        { section: "b", transports: (ctx) => void (application = ctx.application) },
      ],
      effectsRelease: { operation: "test.release", observe: (_result, release) => release() },
    }));
    application!.execute(command("test.release"), OWNER);
    expect(await imperium.tick()).toMatchObject({ errors: [] });
    expect(seen).toEqual([["q1-spawn", "thread.spawn", "done"]]);
    expect(h.calls("threads.send")).toHaveLength(1);
  });

  it("(15) второй обработчик того же вида — отказ запуска на подшаге operations", async () => {
    const h = host();
    const t: { status?: () => unknown } = {};
    await startImperium(h.bb, parts({
      diagnostics: [({ status }) => void (t.status = status)],
      participants: [
        { section: "a", operations: (ctx) => ctx.outcomes.on("thread.spawn", () => undefined) },
        { section: "b", operations: (ctx) => ctx.outcomes.on("thread.spawn", () => undefined) },
      ],
    }));
    expect(t.status!()).toMatchObject({ outcome: "failed", substep: "operations", participant: "b" });
  });

  it("(4) регистрация после закрытия реестра — отказ; у второй фазы нет registerOperation и функции снятия", async () => {
    const h = host();
    let late: OperationsContext["registerOperation"] | undefined;
    const contexts: Record<string, unknown>[] = [];
    let refused: unknown;
    const imperium = await startImperium(h.bb, parts({
      participants: [{
        section: "c",
        operations: (ctx) => { late = ctx.registerOperation; contexts.push(ctx as unknown as Record<string, unknown>); },
        transports: (ctx) => {
          contexts.push(ctx as unknown as Record<string, unknown>);
          try {
            late!("test.late", () => ({ entityRefs: [] }), "task.view");
          } catch (error) {
            refused = error;
          }
        },
      }],
    }));
    expect((refused as Error).message).toContain("Регистрация закрыта");
    expect(contexts[1]!.bootId).toBe(imperium.status().boot_id);
    expect(Object.keys(contexts[0]!).sort()).toEqual(["clock", "effects", "outcomes", "permissions", "reconciled", "registerOperation", "startup", "stops", "storage"]);
    expect(Object.keys(contexts[1]!).sort()).toEqual(["application", "bb", "bootId", "clock", "declare", "effects", "ideasDirectory", "nodeId", "ownerProofEnabled", "permissions", "presence", "reconciled", "status", "stopping", "storage", "tidyEnabled", "trackKeys", "wake"]);
    expect(contexts[1]!.storage).toBe(contexts[0]!.storage);
    expect(contexts[1]!.nodeId).toBe(sql(h).get<{ value: string }>("SELECT value FROM meta WHERE key = 'node_id'")!.value);
    expect(Object.keys(contexts[0]!.effects as object).sort()).toEqual(["counts", "held", "holds"]);
    expect(Object.keys(contexts[1]!.effects as object).sort()).toEqual(["counts", "held", "holds"]);
  });

  it.each([
    ["незнакомая операция", (ctx: TransportsContext) => ctx.declare("rpc", "test.unknown")],
    ["повтор пары", (ctx: TransportsContext) => (ctx.declare("rpc", "test.echo"), ctx.declare("rpc", "test.echo"))],
  ])("declare: %s → старт остановлен на подшаге transports", async (_label, transports) => {
    const h = host();
    const t: { status?: () => unknown } = {};
    await startImperium(h.bb, parts({
      diagnostics: [({ status }) => void (t.status = status)],
      participants: [
        { section: "a", operations: (ctx) => ctx.registerOperation("test.echo", () => ({ entityRefs: [] }), "task.view") },
        { section: "b", transports },
      ],
    }));
    expect(t.status!()).toMatchObject({ outcome: "failed", substep: "transports", participant: "b" });
  });

  it("определённый отказ node.send: адаптера федерации нет, строка failed, повтора нет", async () => {
    const h = await seeded(host(), (tx) => {
      enqueue(tx, { id: "q8-node", kind: "node.send", effectClass: "mutating", targetNodeId: "n2", payload: { envelope: { kind: "remote.dispatch", payload: "{}" } }, dedupeKey: "node:1", createdAt: 1, createdBy: "seed" });
    });
    running.push(h);
    let application: Application | undefined;
    const imperium = await startImperium(h.bb, parts({
      participants: [
        { section: "a", operations: (ctx) => ctx.registerOperation("test.release", () => ({ entityRefs: [] }), "task.view") },
        { section: "b", transports: (ctx) => void (application = ctx.application) },
      ],
      effectsRelease: { operation: "test.release", observe: (_result, release) => release() },
    }));
    application!.execute(command("test.release"), OWNER);
    await imperium.tick();
    expect(sql(h).get("SELECT state, last_error, attempts FROM outbox WHERE id = 'q8-node'")).toEqual({ state: "failed", last_error: "AdapterUnsupported: federation_unavailable", attempts: 1 });
  });

  it("получатель снятия вызывается только для команды со своим именем операции, после её результата", async () => {
    const h = host();
    let application: Application | undefined;
    const seen: string[] = [];
    await startImperium(h.bb, parts({
      participants: [
        {
          section: "a",
          operations: (ctx) => {
            ctx.registerOperation("test.echo", () => ({ entityRefs: [] }), "task.view");
            ctx.registerOperation("test.release", () => ({ entityRefs: [] }), "task.view");
          },
        },
        { section: "b", transports: (ctx) => void (application = ctx.application) },
      ],
      effectsRelease: { operation: "test.release", observe: (result) => void seen.push(result.status) },
    }));
    application!.execute(command("test.echo"), OWNER);
    expect(seen).toEqual([]);
    application!.execute(command("test.release", "01930000-0000-7000-8000-0000000000ab"), OWNER);
    expect(seen).toEqual(["ok"]);
  });

  it("(3) effectsRelease = null: снять удержание нечем", async () => {
    const h = await seeded(host());
    running.push(h);
    let application: Application | undefined;
    const imperium = await startImperium(h.bb, parts({
      participants: [
        { section: "a", operations: (ctx) => ctx.registerOperation("test.release", () => ({ entityRefs: [] }), "task.view") },
        { section: "b", transports: (ctx) => void (application = ctx.application) },
      ],
    }));
    expect(application!.execute(command("test.release"), OWNER).status).toBe("ok");
    await imperium.tick();
    expect(imperium.status()).toMatchObject({ held: true, pending_held: ["q1-spawn", "q2-send"] });
    expect(h.calls("threads.spawn")).toEqual([]);
  });

  it("(7) выгрузка во время тика: тик завершён, повторный старт в том же процессе независим", async () => {
    const h = await seeded(host(), (tx) => {
      tx.run("DELETE FROM outbox WHERE id IN ('q2-send', 'q3-stop')");
    });
    running.push(h);
    const open = h.holdSpawn();
    let application: Application | undefined;
    const imperium = await startImperium(h.bb, parts({
      participants: [
        { section: "a", operations: (ctx) => ctx.registerOperation("test.release", () => ({ entityRefs: [] }), "task.view") },
        { section: "b", transports: (ctx) => void (application = ctx.application) },
      ],
      effectsRelease: { operation: "test.release", observe: (_result, release) => release() },
    }));
    application!.execute(command("test.release"), OWNER);
    // тик после команды уже внутри вызова хоста
    await new Promise((resolve) => setTimeout(resolve, 0));
    let unloaded = false;
    const unloading = h.unload().then(() => void (unloaded = true));
    await Promise.resolve();
    expect(unloaded).toBe(false);
    open();
    await unloading;
    expect(state(h, "q1-spawn")!.state).toBe("done");
    expect(await imperium.tick()).toMatchObject({ skipped: "not_started" });
    const again = h.reload();
    running.push(again);
    const second = await startImperium(again.bb, parts());
    expect(second.status()).toMatchObject({ outcome: "ready", held: false });
    expect(await second.tick()).toMatchObject({ claimed: 0 });
  });

  it("(8) события чужого треда до готовности и после неё не пишут inbox", async () => {
    const h = host();
    await startImperium(h.bb, parts());
    const foreign = h.fake.controls.seedForeignThread({ projectId: "p1", originPluginId: null });
    h.fake.controls.activateThread(foreign);
    expect(sql(h).all("SELECT * FROM inbox")).toEqual([]);
  });

  it("корень registerImperium на пустой базе: настоящая сверка проходит, отказа старта нет, вызовов хоста, меняющих состояние, 0", async () => {
    const h = host();
    await registerImperium(h.bb);
    expect(h.logs.filter((line) => line.includes("Запуск остановлен"))).toEqual([]);
    expect(h.hostWrites()).toBe(0);
  });
});

const settle = async (): Promise<void> => {
  for (let i = 0; i < 20; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
};
/** До миграций таблицы событий нет. */
const preflightEvents = (h: Host) =>
  sql(h).get("SELECT name FROM sqlite_master WHERE name = 'event'") === undefined
    ? []
    : sql(h).all<{ result: string; correlation_id: string }>("SELECT result, correlation_id FROM event WHERE action = 'environment.preflight' ORDER BY seq");

describe("участки корня (T1437: projects, environment)", () => {
  const READY = { attempts: async () => undefined, artifacts: async () => undefined };

  it("перечень корня литералом: участки по порядку со своими фазами, один читатель состояния, получатель снятия — один", () => {
    expect(imperiumParts.participants.map((p) => [p.section, Object.keys(p).filter((key) => key !== "section")])).toEqual([
      ["projects", ["operations"]],
      ["environment", ["transports"]],
      ["task-ops", ["operations"]],
      ["campaigns", ["operations"]],
      ["stop", ["operations"]],
      ["node-local", ["operations", "transports"]],
      ["orchestration", ["operations"]],
      ["team", ["operations"]],
      ["launch", ["operations", "transports"]],
      ["effects", ["operations"]],
      ["checks", ["operations", "transports"]],
      ["roster", ["operations", "transports"]],
      ["pipeline-runs", ["operations"]],
      ["pipeline-def", ["operations"]],
      ["pipeline-seed", ["transports"]],
      ["pipeline", ["transports"]],
      ["transports", ["publicTransports"]],
    ]);
    expect([imperiumParts.diagnostics.length, imperiumParts.effectsRelease?.operation]).toEqual([1, "effects.release"]);
  });

  it("настоящие участки: порядок фаз, регистрация операций и готовность приложения", async () => {
    const h = host();
    const journal: string[] = [];
    const traced = imperiumParts.participants.map((p) => ({
      section: p.section,
      ...(p.operations === undefined ? {} : { operations: (ctx: OperationsContext) => (journal.push(`${p.section}.operations`), p.operations!(ctx)) }),
      ...(p.transports === undefined ? {} : { transports: (ctx: TransportsContext) => (journal.push(`${p.section}.transports`), p.transports!(ctx)) }),
      ...(p.publicTransports === undefined ? {} : { publicTransports: (ctx: TransportRegistrationContext) => (journal.push(`${p.section}.publicTransports`), p.publicTransports!(ctx)) }),
    }));
    const imperium = await startImperium(h.bb, {
      ...imperiumParts, reconcile: READY, participants: traced,
      compose: (deps) => {
        const composed = composeApplication(deps);
        return { ...composed, ready: () => (journal.push("seal"), composed.ready()) };
      },
    });
    expect(journal).toEqual([
      "projects.operations", "task-ops.operations", "campaigns.operations", "stop.operations", "node-local.operations", "orchestration.operations", "team.operations", "launch.operations", "effects.operations", "checks.operations", "roster.operations", "pipeline-runs.operations", "pipeline-def.operations", "seal",
      "environment.transports", "node-local.transports", "launch.transports", "checks.transports", "roster.transports", "pipeline-seed.transports", "pipeline.transports", "transports.publicTransports",
    ]);
    expect(imperium.status()).toMatchObject({
      outcome: "ready", held: false, operations: 64, transports: { rpc: 56, cli: 1, tool: 3 },
      substeps: ["application", "operations", "seal", "transports", "handlers"], ownerProofEnabled: true,
    });
  });

  it("registerImperium: preflight запущен, старт его не ждёт; запись текущего запуска появляется после старта", async () => {
    const h = host();
    const release = h.holdConfig();
    await registerImperium(h.bb);
    expect([h.reads.config, preflightEvents(h).length]).toEqual([1, 0]);
    release();
    await settle();
    expect(preflightEvents(h)).toEqual([{ result: "ok", correlation_id: expect.stringMatching(/^[0-9a-f-]{36}$/) }]);
    expect(sql(h).all("SELECT host_id, env_mode, isolation FROM host_environment")).toEqual([{ host_id: "h1", env_mode: "P", isolation: "gateway_only" }]);
    expect(h.hostWrites()).toBe(0);
  });

  it("выгрузка до ответа сбора: записей нет; перезагрузка пишет под новым идентификатором запуска", async () => {
    const h = host();
    const release = h.holdConfig();
    await registerImperium(h.bb);
    await h.unload();
    release();
    await settle();
    expect(preflightEvents(h)).toEqual([]);
    const again = h.reload();
    running.push(again);
    await registerImperium(again.bb);
    await settle();
    expect(preflightEvents(again)).toHaveLength(1);
  });

  it("выгрузка видна участку сразу, даже пока хук соседа ждёт, а свой ещё в очереди", async () => {
    const h = host();
    let stopping: (() => boolean) | undefined;
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    await startImperium(h.bb, parts({ participants: [
      { section: "first", transports: (ctx) => void (stopping = ctx.stopping) },
      { section: "slow", transports: (ctx) => ctx.bb.onDispose(() => held) },
    ] }));
    expect(stopping!()).toBe(false);
    const unloading = h.unload();
    expect(stopping!()).toBe(true);
    release();
    await unloading;
  });

  it("выгрузка останавливает диспетчер сразу, пока хук участка ещё ждёт", async () => {
    const h = host();
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    const imperium = await startImperium(h.bb, parts({ participants: [{ section: "slow", transports: (ctx) => ctx.bb.onDispose(() => held) }] }));
    const unloading = h.unload();
    const skipped = (await imperium.tick()).skipped;
    release();
    await unloading;
    expect(skipped).toBe("not_started");
  });

  it("выгрузка после любого числа шагов очереди микрозадач: после неё preflight не пишет", async () => {
    const after = (left: number, act: () => void): void => (left === 0 ? act() : queueMicrotask(() => after(left - 1, act)));
    const broken: number[] = [];
    let started = 0;
    // Каждая микрозадача: окно записи после выгрузки — ровно одна, при шаге 7 в него можно не попасть.
    for (let point = 0; point < 400 && broken.length === 0; point += 1) {
      const h = createHost();
      let atUnload = -1;
      let unloading: Promise<void> | undefined;
      const boot = registerImperium(h.bb);
      after(point, () => {
        atUnload = preflightEvents(h).length;
        unloading = h.unload();
      });
      await boot.catch(() => undefined);
      await settle();
      if (unloading === undefined) break;
      await unloading;
      started += 1;
      if (preflightEvents(h).length !== atUnload) broken.push(point);
      await h.unload();
    }
    expect(broken).toEqual([]);
    expect(started).toBeGreaterThan(5);
  }, 120_000);
});

// Проверка (21). Границу субъекта, проверку подписи и признак ключа в приложение подаёт P3D-01e; здесь их подставляет тест,
// чтобы путь настройки дошёл до настоящей проверки права.
describe("операции владельца открыты без переключателя (D1181), проверка (21)", () => {
  const admin = { section: "admin", operations: (ctx: OperationsContext) => ctx.registerOperation("test.admin", () => ({ entityRefs: [] }), "owner.rotate") };
  const OWNER_A2: CommandActor = { kind: "user", id: "owner", via: "ui", assurance: "A2" };
  const UNSIGNED: CommandActor = { kind: "user", id: "owner", via: "ui", assurance: "A0" };

  /** Хост с настроенным ключом владельца в его собственной базе. */
  async function owned() {
    const first = host();
    let storage: OperationsContext["storage"] | undefined;
    await startImperium(first.bb, parts({ participants: [{ section: "seed", operations: (ctx) => void (storage = ctx.storage) }] }));
    let seq = 0;
    const env: Env = {
      st: { port: sql(first) } as Env["st"], uow: createUnitOfWork(sql(first), () => null), crypto: createFakeCrypto(),
      clock: { now: Date.now() }, envMode: "P", seq: 0, newId: () => `own-${++seq}`, keys: new Map(),
    };
    const key = ownerKey(env);
    giveOwnerKey(env.uow, key.public_key, KDF, env.clock.now);
    await first.unload();
    const h = first.reload();
    running.push(h);
    return { h, env, key };
  }

  async function started(h: Host, env: Env) {
    const issuer = ownerEvidence(env);
    let application: Application | undefined;
    const imperium = await startImperium(h.bb, parts({
      participants: [admin, { section: "probe", transports: (ctx) => void (application = ctx.application) }],
      compose: (deps) => composeApplication({ ...deps, boundary: issuer.subjects.boundary, ownerProof: issuer.subjects.ownerProof, ownerConfigured: () => true }),
    }));
    let n = 0;
    const run = (actor: CommandActor) => {
      const envelope = { ...command("test.admin", `01930000-0000-7000-8000-${String(++n).padStart(12, "0")}`), issued_at: env.clock.now };
      return application!.execute(envelope, issuer.evidence(actor, envelope));
    };
    return { imperium, run };
  }

  const approval = { error: { params: { reason: "approval_required" } } };
  const events = (h: Host) => sql(h).all("SELECT seq FROM event WHERE action = 'test.admin'").length;

  it("без единой настройки: с подписью проходит, без подписи и чужим ключом — нет; агент не получает", async () => {
    const { h, env, key } = await owned();
    const { imperium, run } = await started(h, env);
    expect(imperium.status().ownerProofEnabled).toBe(true);
    expect(run(OWNER_A2)).toMatchObject({ status: "ok" });
    const before = events(h);
    expect(run(UNSIGNED)).toMatchObject(approval);
    expect(run({ kind: "agent", id: "a1", via: "tool", assurance: "A1attested", attempt_id: "x" })).toMatchObject({ error: { params: { reason: "unknown_action_for_subject" } } });
    env.keys!.set(key.public_key, ownerKey({ ...env, keys: new Map() }, PHRASE_2));
    expect(run(OWNER_A2)).toMatchObject({ error: { params: { reason: "bad_signature" } } });
    expect(events(h)).toBe(before);
  });

  // Участок `projects` из корня: источника фактов (P3C-09) и границы субъекта (P3D-01e) ещё нет, границу подставляет тест.
  it("project.bind из корня зарегистрирована: с подписью без источника фактов — repo_facts_unavailable, без подписи — отказ права", async () => {
    const { h, env } = await owned();
    const issuer = ownerEvidence(env);
    let application: Application | undefined;
    await startImperium(h.bb, {
      ...imperiumParts, reconcile: { attempts: async () => undefined, artifacts: async () => undefined }, loadSnapshot: openLayers,
      participants: [...imperiumParts.participants, { section: "probe", transports: (ctx) => void (application = ctx.application) }],
      compose: (deps) => composeApplication({ ...deps, boundary: issuer.subjects.boundary, ownerProof: issuer.subjects.ownerProof, ownerConfigured: () => true }),
    });
    const nodeId = sql(h).get<{ value: string }>("SELECT value FROM meta WHERE key = 'node_id'")!.value;
    let n = 0;
    const bind = (actor: CommandActor, node: string) => {
      const envelope = {
        ...command("project.bind", `01930000-0000-7000-8000-${String(++n).padStart(12, "0")}`), issued_at: env.clock.now, expected_rev: 0,
        payload: { new_project_name: "web", node_id: node, bb_project_id: "bb-web" },
      };
      return application!.execute(envelope, issuer.evidence(actor, envelope));
    };
    expect(bind(OWNER_A2, nodeId).error?.code).toBe("repo_facts_unavailable");
    expect(bind(OWNER_A2, "other-node").error?.code).toBe("node_not_bindable");
    expect(bind(UNSIGNED, nodeId).error?.params).toMatchObject({ reason: "assurance_too_low" });
    expect(sql(h).all("SELECT id FROM project_binding")).toEqual([]);
  });
});

// P3D-01e: корень с настоящей фабрикой `subject` и настоящей сверкой — проверки карточки (2), (6), (11)–(13), (15).
describe("P3D-01e: проводка владельца и сверки в настоящем корне", () => {
  const READY = { attempts: async () => undefined, artifacts: async () => undefined };
  /** Свидетельство из выдачи границы; отказ выдачи — отказ теста. */
  const issued = (issue: ReturnType<SubjectBoundary["evidence"]>) => {
    if (!issue.ok) throw new Error(issue.error.code);
    return issue.evidence;
  };
  /** Операции среза под действиями словаря прав; обработчики только считают вызовы. */
  const handled: string[] = [];
  // Участки без допуска узла (P31-05b) — и без транспортов: его пару объявить тогда нечему.
  const rootWithoutNodeLocal = imperiumParts.participants.filter((p) => p.section !== "node-local" && p.section !== "transports");
  const probeOps = {
    section: "probe-ops",
    operations: (ctx: OperationsContext) => {
      ctx.registerOperation("test.admit_local", () => (handled.push("test.admit_local"), { entityRefs: [] }), "node.admit");
    },
  };
  afterEach(() => void handled.splice(0));
  /** Настроенный ключ владельца; `crypto` — серверная часть тестовой обвязки либо «нет», как в корне сегодня. */
  async function booted(options: {
    enabled?: boolean; crypto?: boolean; providers?: readonly string[] | SubjectConfig["attestedProviders"]; actorId?: string;
    /** Строки первого запуска: второй их уже застаёт. */
    seed?: (tx: Tx, nodeId: string) => void;
    reconcile?: ImperiumParts["reconcile"];
    /** Получатель снятия удержания; по умолчанию — получатель корня. */
    receiver?: ImperiumParts["effectsRelease"];
    probe?: (ctx: OperationsContext) => void;
    compose?: (deps: Parameters<ImperiumParts["compose"]>[0]) => Parameters<ImperiumParts["compose"]>[0];
  } = {}) {
    const first = host();
    let boundary: SubjectBoundary | undefined;
    let storage: OperationsContext["storage"] | undefined;
    const probe = (ctx: { application?: Application; boundary?: SubjectBoundary }) => void (boundary = ctx.boundary);
    await startImperium(first.bb, { ...imperiumParts, participants: [{ section: "seed", operations: (ctx) => void (storage = ctx.storage) }, { section: "take", transports: probe }] });
    let seq = 0;
    const env: Env = {
      st: { port: sql(first) } as Env["st"], uow: storage!.uow, crypto: createFakeCrypto(),
      clock: { now: Date.now() }, envMode: "P", seq: 0, newId: () => `own-${++seq}`, keys: new Map(),
    };
    const key = ownerKey(env);
    const nodeId = sql(first).get<{ value: string }>("SELECT value FROM meta WHERE key = 'node_id'")!.value;
    // Настоящая одиночная база: `cluster_id` нет, подпись привязана к идентификатору экземпляра (D867).
    const clusterId = sql(first).get<{ value: string }>("SELECT value FROM meta WHERE key = 'instance_uuid'")!.value;
    expect(sql(first).all("SELECT value FROM meta WHERE key = 'cluster_id'")).toEqual([]);
    giveOwnerKey(env.uow, key.public_key, KDF, env.clock.now);
    if (options.seed !== undefined) expect(env.uow.run((tx) => options.seed!(tx, nodeId))).toMatchObject({ ok: true });
    await first.unload();
    const h = first.reload();
    running.push(h);
    let n = 0;
    const attach = async (h: Host) => {
    let application: Application | undefined;
    let composed: SubjectBoundary | undefined;
    let live: OperationsContext["storage"] | undefined;
    const subject = options.crypto === true || options.providers !== undefined
      ? ownerSubject({ crypto: options.crypto === true ? env.crypto : null, actorIdOf: options.actorId === undefined ? undefined : () => options.actorId, attestedProviders: typeof options.providers === "function" ? options.providers : () => (options.providers as readonly string[] | undefined) ?? [] })
      : imperiumParts.subject!;
    const imperium = await startImperium(h.bb, {
      ...imperiumParts, subject, reconcile: options.reconcile ?? READY, loadSnapshot: openLayers,
      effectsRelease: options.receiver ?? imperiumParts.effectsRelease,
      compose: (deps) => ((composed = deps.boundary), composeApplication(options.compose?.(deps) ?? deps)),
      participants: [...imperiumParts.participants, probeOps, {
        section: "take", operations: (ctx) => options.probe?.(ctx), transports: (ctx) => ((application = ctx.application), (live = ctx.storage), void (boundary = ctx.boundary)),
      }],
    });
    const envelope = (name: string, over: Record<string, unknown> = {}) => ({ ...command(name, `01930000-0000-7000-8000-${String(++n).padStart(12, "0")}`), issued_at: env.clock.now, ...over });
    const credentialId = sql(h).get<{ id: string }>("SELECT id FROM owner_credential WHERE revoked_at IS NULL")!.id;
    const signed = (body: ReturnType<typeof envelope>, cluster: string = clusterId) =>
      issued(boundary!.evidence("rpc", { proof: buildProof(env, key, body as Parameters<typeof buildProof>[2], { credentialId, cluster, node: nodeId, nonce: `n-${++n}` }) }));
    return { h, env, imperium, storage: live!, application: application!, boundary: boundary!, composed: composed!, envelope, signed, issued, clusterId, nodeId };
    };
    type Launched = Awaited<ReturnType<typeof attach>> & {
      /** Перезагрузка плагина; `between` пишет в базу, пока ни один запуск не работает. */
      restart(between?: (next: Host) => void): Promise<Launched>;
    };
    const launch = async (h: Host): Promise<Launched> => ({
      ...(await attach(h)),
      restart: async (between = () => undefined) => {
        await h.unload();
        const next = h.reload();
        running.push(next);
        between(next);
        return launch(next);
      },
    });
    return launch(h);
  }
  const denied = (reason: string) => ({ status: "rejected", error: { code: "permission_denied", params: { reason } } });

  it("(2) сквозной литерал с настоящей сверкой: ready; из трёх ждущих уходит только остановка", async () => {
    const h = await seeded(host());
    running.push(h);
    let status: (() => unknown) | undefined;
    const imperium = await startImperium(h.bb, { ...imperiumParts, diagnostics: [(context) => void (status = context.status)] });
    // Собственный проход после `ready` дожидается тик за ним, а не пауза (D888).
    await imperium.tick();
    expect(imperium.status()).toMatchObject({ outcome: "ready", mode: "normal" });
    expect(status!()).toMatchObject({ outcome: "ready" });
    expect([h.calls("threads.spawn").length, h.calls("threads.send").length, h.calls("threads.stop").length]).toEqual([0, 0, 1]);
  });

  it("(11), (12) граница одна: ею пользуются compose и транспорт; свидетельство другого экземпляра — отказ до обработчика", async () => {
    const t = await booted();
    expect(t.composed).toBe(t.boundary);
    const own = t.envelope("test.admit_local");
    expect(t.application.execute(own, t.issued(t.boundary.evidence("rpc", {})))).toMatchObject({ status: "ok" });
    const foreign = ownerChannel();
    expect(t.application.execute(t.envelope("test.admit_local"), foreign.panel())).toMatchObject({ status: "rejected", error: { code: "invalid_envelope", params: { field: "actor" } } });
    expect(handled).toEqual(["test.admit_local"]);
    const sources = readdirSync(new URL("../src/", import.meta.url), { recursive: true, encoding: "utf8" }).filter((file) => file.endsWith(".ts") && !file.endsWith(".test.ts") && file !== "composition/application.ts");
    const calls = sources.map((file) => readFileSync(new URL(`../src/${file}`, import.meta.url), "utf8").split("composeSubjectBoundary(").length - 1);
    expect(calls.reduce((sum, count) => sum + count, 0)).toBe(1);
  });

  it("(13) после смены экземпляра подпись под прежним идентификатором не годится, под новым — проходит", async () => {
    const t = await booted({ crypto: true });
    await t.h.unload();
    // Новый экземпляр на той же базе: идентификатор и его зеркало вне базы меняются вместе, иначе старт уходит в карантин.
    sql(t.h).run("UPDATE meta SET value = '01930000-0000-7000-8000-00000000beef' WHERE key = 'instance_uuid'");
    await t.h.bb.storage.kv.set("imperium.persist_gen", { instance_uuid: "01930000-0000-7000-8000-00000000beef", gen: 0 });
    const h = t.h.reload();
    running.push(h);
    let application: Application | undefined;
    let boundary: SubjectBoundary | undefined;
    await startImperium(h.bb, {
      ...imperiumParts, subject: ownerSubject({ crypto: t.env.crypto, actorIdOf: undefined, attestedProviders: () => [] }), reconcile: READY, loadSnapshot: openLayers,
      participants: [...rootWithoutNodeLocal, probeOps, { section: "take", transports: (ctx) => ((application = ctx.application), void (boundary = ctx.boundary)) }],
    });
    const node = sql(h).get<{ value: string }>("SELECT value FROM meta WHERE key = 'node_id'")!.value;
    const credentialId = sql(h).get<{ id: string }>("SELECT id FROM owner_credential WHERE revoked_at IS NULL")!.id;
    const key = [...t.env.keys!.values()][0]!;
    // Подпись проверяют у приёмки в режиме фразы.
    sql(h).run("INSERT INTO meta (key, value, created_at, updated_at, created_by) VALUES ('owner.confirm_mode', 'phrase', 1, 1, 'seed')");
    const run = (cluster: string, id: string) => {
      const body = { ...command("task.accept", id), scope: { project: "p1", campaign: "c1", task: "нет" }, expected_rev: 1, issued_at: t.env.clock.now };
      const proof = buildProof(t.env, key, body as Parameters<typeof buildProof>[2], { credentialId, cluster, node, nonce: id });
      return application!.execute(body, issued(boundary!.evidence("rpc", { proof })));
    };
    expect(application).toBeDefined();
    expect(run(t.clusterId, "01930000-0000-7000-8000-0000000000b1")).toMatchObject({ error: { params: { reason: "payload_mismatch" } } });
    // Под новым идентификатором подпись принята: дальше отвечает уже проверка права (задачи нет).
    expect(run("01930000-0000-7000-8000-00000000beef", "01930000-0000-7000-8000-0000000000b2")).toMatchObject({ error: { params: { reason: "snapshot_unavailable" } } });
  });

  /** Уровень исполнителя своей попытки, как его устанавливает граница корня. */
  function executorOf(t: Awaited<ReturnType<typeof booted>>, provider: string) {
    const established = createUnitOfWork(sql(t.h), () => null).read((rd) => t.boundary.establish(rd, t.issued(t.boundary.evidence("tool", { threadId: "th-exec", provider }))));
    return (established as { ok: true; subject: { actor: CommandActor } }).subject.actor;
  }
  function seedExecutor(t: Awaited<ReturnType<typeof booted>>) {
    const nodeId = sql(t.h).get<{ value: string }>("SELECT value FROM meta WHERE key = 'node_id'")!.value;
    const port = sql(t.h);
    port.run("INSERT INTO campaign (id, project_id, title, state, created_at, updated_at, created_by) VALUES ('c1', 'p1', 'К', 'active', 1, 1, 'seed')");
    port.run("INSERT INTO task (id, campaign_id, project_id, title, phase, availability, priority, current_assignment_id, current_attempt_id, created_at, updated_at, created_by) VALUES ('t1', 'c1', 'p1', 'З', 'work', 'runnable', 0, 'as1', 'a1', 1, 1, 'seed')");
    port.run("INSERT INTO assignment (id, task_id, profile_revision_id, assignee_node_id, authority_json, state, created_at, updated_at, created_by) VALUES ('as1', 't1', 'rev-1', ?, '{}', 'active', 1, 1, 'seed')", [nodeId]);
    port.run("INSERT INTO execution_attempt (id, task_id, assignment_id, attempt_no, node_id, fence_epoch, fence_attempt, execution_state, thread_node_id, thread_id, created_at, updated_at, created_by) VALUES ('a1', 't1', 'as1', 1, ?, 4, 1, 'running', ?, 'th-exec', 1, 1, 'seed')", [nodeId, nodeId]);
  }

  it("(15) перечень не сохранён — claude-code подтверждён (D1181); сохранён пустой — claimed; агенту настройка сама по себе ничего не даёт", async () => {
    const t = await booted();
    seedExecutor(t);
    expect(executorOf(t, "claude-code")).toMatchObject({ assurance: "A1attested", attempt_id: "a1" });
    sql(t.h).run("INSERT INTO meta (key, value, created_at, updated_at, created_by) VALUES ('launch.attested_providers', '[]', 1, 1, 'seed')");
    expect(executorOf(t, "claude-code")).toMatchObject({ assurance: "A1claimed" });
    const tool = () => t.issued(t.boundary.evidence("tool", { threadId: "th-exec", provider: "claude-code" }));
    const meta = () => sql(t.h).all("SELECT key FROM meta ORDER BY key").length;
    const before = meta();
    const review = t.envelope("task.transition", { scope: { task: "t1" }, payload: { to: "review" }, expected_rev: 1 });
    expect(t.application.execute(review, tool())).toMatchObject(denied("claimed_closed_set"));
    for (const name of ["launch.settings.set", "test.admit_local"]) {
      expect(t.application.execute(t.envelope(name), tool()).error?.code).toBe("permission_denied");
    }
    expect([handled, meta()]).toEqual([[], before]);
  });

  it.each([["claude-code", "A1attested"], ["acp-x", "A1claimed"]])("(15) перечень [claude-code] с постоянным идентификатором: %s — %s", async (provider, assurance) => {
    const t = await booted({ providers: ["claude-code"], actorId: "exec-7" });
    seedExecutor(t);
    expect(executorOf(t, provider)).toMatchObject({ id: "exec-7", assurance, id_permanent: true });
  });

  it("D843: граница самого корня читает сохранённый перечень на каждом вызове, без перезагрузки; негодное значение — claimed", async () => {
    const t = await booted();
    seedExecutor(t);
    const store = (value: string) => sql(t.h).run(
      "INSERT INTO meta (key, value, created_at, updated_at, created_by) VALUES ('launch.attested_providers', ?, 1, 1, 'seed') ON CONFLICT(key) DO UPDATE SET value = excluded.value", [value],
    );
    const levels = ['["claude-code"]', "[]", '["claude-code"]', '["claude-code","codex"]', "x", '["claude-code"]']
      .map((value) => (store(value), executorOf(t, "claude-code").assurance));
    expect(levels).toEqual(["A1attested", "A1claimed", "A1attested", "A1attested", "A1claimed", "A1attested"]);
    expect(executorOf(t, "codex")).toMatchObject({ assurance: "A1claimed" });
  });

  it("D843: снятый подписанной командой провайдер теряет attested на следующей же команде и возвращает его так же", async () => {
    const t = await booted({ crypto: true, actorId: "exec-7", providers: launchAttestedProviders });
    seedExecutor(t);
    const settings = (attestedProviders: readonly string[], seen: readonly string[]) => {
      const body = t.envelope("launch.settings.set", {
        payload: {
          permissionMode: "accept-edits", allowedProjects: [], attestedProviders,
          expected: { permissionMode: "accept-edits", allowedProjects: [], attestedProviders: seen },
        },
      });
      return t.application.execute(body, t.signed(body)).status;
    };
    const tool = () => t.issued(t.boundary.evidence("tool", { threadId: "th-exec", provider: "claude-code" }));
    const review = () => t.application.execute(t.envelope("task.transition", { scope: { task: "t1" }, payload: { to: "review" }, expected_rev: 1 }), tool());
    const attempts = () => sql(t.h).all("SELECT * FROM execution_attempt ORDER BY id");
    expect(settings(["claude-code"], ["claude-code", "codex"])).toBe("ok");
    expect(executorOf(t, "claude-code")).toMatchObject({ id: "exec-7", assurance: "A1attested" });
    expect(settings([], ["claude-code"])).toBe("ok");
    const before = attempts();
    expect(review()).toMatchObject(denied("claimed_closed_set"));
    expect(executorOf(t, "claude-code")).toMatchObject({ id: "exec-7", assurance: "A1claimed" });
    const report = t.envelope("result.report", { scope: { task: "t1" }, payload: { result: "pass" }, expected_rev: 1 });
    expect(t.application.execute(report, tool())).toMatchObject({ status: "ok" });
    expect(attempts()).toEqual(before);
    expect(settings(["claude-code"], [])).toBe("ok");
    expect(review()).toMatchObject({ status: "ok" });
  });

  it("P6A-10b: роль, агент и публикация в настоящем корне — запись среды этого запуска, каталог моделей и подтверждение владельца", async () => {
    const t = await booted({ crypto: true });
    await vi.waitFor(() => expect(preflightEvents(t.h)).toHaveLength(1));
    const ids = (result: ReturnType<Application["execute"]>) => (expect(result).toMatchObject({ status: "ok" }), result.entity_refs.map((ref) => ref.id));
    const signedRun = (name: string, payload: object, over: object = {}) => {
      const body = t.envelope(name, { payload, ...over });
      return t.application.execute(body, t.signed(body));
    };
    const secret = `ghp_${"a1B2".repeat(9)}`;
    const rolePayload = { department: "mechanicus", permissions: ["task.view", "workspace.write"] };
    const unsafe = signedRun("role.create", { ...rolePayload, name: `Исполнитель ${secret}` });
    expect(unsafe).toMatchObject({ status: "rejected", error: { code: "invalid_argument", params: { reason: "sensitive_payload" } } });
    expect(sql(t.h).all("SELECT name FROM agent_role WHERE name LIKE 'Исполнитель%'")).toEqual([]);
    const [roleId] = ids(signedRun("role.create", { ...rolePayload, name: "Исполнитель" }));
    expect(signedRun("profile.create", { name: `Механик ${secret}`, role_id: roleId, model: { provider_id: "claude-code", model_id: "claude-sonnet-5-6" }, tools: ["result.report"] }))
      .toMatchObject({ status: "rejected", error: { code: "invalid_argument", params: { reason: "sensitive_payload" } } });
    const [profileId, revisionId] = ids(signedRun("profile.create", { name: "Механик-1", role_id: roleId, model: { provider_id: "claude-code", model_id: "claude-sonnet-5-6" }, tools: ["result.report", "task.transition"] }));
    const publish = async (grant?: object) => {
      const body = t.envelope("profile.publish", { payload: { profile_id: profileId, revision_id: revisionId, ...(grant === undefined ? {} : { grant }) }, expected_rev: 1 });
      return modelCatalog.execute(body, t.signed(body));
    };
    // Без каталога в ячейке команда публикации не проходит.
    expect(signedRun("profile.publish", { profile_id: profileId, revision_id: revisionId }, { expected_rev: 1 })).toMatchObject({ error: { code: "catalog_unavailable" } });
    const refusal = await publish();
    expect(refusal).toMatchObject({ error: { code: "grant_expand_required" } });
    const params = refusal.error!.params as { content_hash: string; widened_json: string };
    expect(await publish({ content_hash: params.content_hash, widened: JSON.parse(params.widened_json) as string[] })).toMatchObject({ status: "ok" });
    expect(sql(t.h).all("SELECT state FROM agent_profile_revision WHERE id = ?", [revisionId])).toEqual([{ state: "published" }]);
    const role = sql(t.h).get<{ name: string; name_key: string }>("SELECT name, name_key FROM agent_role WHERE id = ?", [roleId])!;
    expect([role.name.includes(secret), role.name_key.includes(secret.toLowerCase())]).toEqual([false, false]);
    const body = sql(t.h).get<{ body_json: string }>("SELECT body_json FROM agent_profile_revision WHERE id = ?", [revisionId])!.body_json;
    expect([body.includes(secret), (JSON.parse(body) as { role: { purpose: string } }).role.purpose]).toEqual([false, "Исполнитель"]);
    // Настоящий шаблон ведомства (P3B-12) вмещает права обоих инструментов.
    expect((JSON.parse(body) as { authority: { permissions: { action: string }[] } }).authority.permissions.map((p) => p.action))
      .toEqual(["task.view", "workspace.write", "result.report", "task.update", "review.request"]);
    expect(await modelCatalog.models()).toEqual({ models: [{ providerId: "claude-code", modelId: "claude-sonnet-5-6" }], unreadable: [] });
  });

  describe("P3D-01d: снятие удержания эффектов командой владельца", () => {
    const ONLY_O1 = "915ca4cf87b8e7a7cfaf2295a7015100ec1677560b4b535bbc208a4e668a2832";
    const spawnRow = (tx: Tx, id = "o1") => {
      enqueue(tx, { id, kind: "thread.spawn", effectClass: "mutating", payload: SPAWN, dedupeKey: `dispatch:${id}`, createdAt: 1, createdBy: "seed" });
      // Пуск уже брали в выдачу: его повтор опасен, и он ждёт владельца.
      tx.run("UPDATE outbox SET attempts = 1 WHERE id = ?", [id]);
    };
    type Booted = Awaited<ReturnType<typeof booted>>;
    const nodeScope = (t: Booted) => ({ node: t.nodeId });

    /** Дожидается самодопуска собственного узла этим запуском. */
    async function admitted(t: Booted): Promise<Booted> {
      await vi.waitFor(() => expect(nodeIdentity.diagnostics().admitted).toBe(true));
      return t;
    }
    const releaseBody = (t: Booted, over: { boot_id?: string; pending_hash?: string } = {}) =>
      t.envelope("effects.release", { scope: nodeScope(t), payload: { boot_id: t.imperium.status().boot_id, pending_hash: t.imperium.status().pending_hash, ...over } });
    const release = (t: Booted, body = releaseBody(t)) => t.application.execute(body, t.signed(body));
    const events = (t: Booted) => sql(t.h).all<{ payload_json: string }>("SELECT payload_json FROM event WHERE action = 'effects.release'").map((row) => JSON.parse(row.payload_json));
    const spawned = async (t: Booted) => (await t.imperium.tick(), await t.imperium.tick(), t.h.calls("threads.spawn").length);
    const refused = (code: string, retryable = false, params: object = {}) => ({ status: "rejected", error: { code, retryable, params } });
    const start = (options: Parameters<typeof booted>[0] = {}) => booted({ crypto: true, seed: (tx) => spawnRow(tx), ...options });

    it("(1) литерал: список владельца ровно [o1]; до команды запуска нет, после неё — один, событие несёт запуск и числа", async () => {
      const t = await admitted(await start());
      expect(t.imperium.status()).toMatchObject({ outcome: "ready", held: true, pending_held: ["o1"], pending_hash: ONLY_O1 });
      expect(await spawned(t)).toBe(0);
      expect(release(t)).toMatchObject({ status: "ok" });
      expect(events(t)).toEqual([{ boot_id: t.imperium.status().boot_id, pending_hash: ONLY_O1, pending: 1, unknown: 0 }]);
      expect(await spawned(t)).toBe(1);
      expect(t.imperium.status()).toMatchObject({ held: false, pending_held: [] });
    });

    it("(1б) остановка в очереди, которую удержание уже не держит, в отпечаток команды не входит", async () => {
      // Срок выдачи остановки далеко: она ещё в очереди, когда владелец продолжает.
      const later = (tx: Tx) => (spawnRow(tx), void enqueue(tx, { id: "s1", kind: "thread.stop", effectClass: "idempotent", payload: { threadId: "th1" }, dedupeKey: "watch.stop:a1", nextAt: 9_000_000_000_000, createdAt: 1, createdBy: "seed" }));
      const t = await admitted(await start({ seed: later }));
      expect(t.imperium.status()).toMatchObject({ held: true, pending_held: ["o1"], pending_hash: ONLY_O1 });
      expect(release(t)).toMatchObject({ status: "ok" });
    });

    it("(2) сверяется отпечаток, а не число: вместо o1 в очереди o2 — pending_changed; пустой список — отпечаток записи []", async () => {
      // o2 тоже из прошлого запуска: строка, появившаяся после старта, в удержанные не попадает.
      const t = await admitted(await start({ seed: (tx) => (spawnRow(tx), spawnRow(tx, "o2")) }));
      sql(t.h).run("DELETE FROM outbox WHERE id = 'o1'");
      expect(release(t, releaseBody(t, { pending_hash: ONLY_O1 }))).toMatchObject(refused("pending_changed", false,
        { pending_hash: "eded40ddfbef6ffb01fa402f53d281ab04bb51e98064f3f6bbb87c2315f0e4ae", pending: 1 }));
      expect(await spawned(t)).toBe(0);
      sql(t.h).run("DELETE FROM outbox WHERE id = 'o2'");
      expect(release(t, releaseBody(t, { pending_hash: ONLY_O1 }))).toMatchObject(refused("pending_changed", false,
        { pending_hash: "4f53cda18c2baa0c0354bb5f9a3ecbe5ed12ab4d8e11ba873c2f11161202b945", pending: 0 }));
      expect([t.imperium.status().held, events(t)]).toEqual([true, []]);
    });

    it("(3) агент и канал инструментов — отказ; удержание включено", async () => {
      const t = await admitted(await start());
      expect(t.application.execute(releaseBody(t), t.issued(t.boundary.evidence("tool", { threadId: "th-1", provider: "claude-code" }))))
        .toMatchObject({ status: "rejected", error: { code: "permission_denied" } });
      expect([await spawned(t), t.imperium.status().held, events(t)]).toEqual([0, true, []]);
    });

    it("(4) безопасный режим после старта — safe_mode до обработчика; сверка отказала — not_ready", async () => {
      const t = await admitted(await start());
      t.storage.safeMode.enter("key_missing");
      expect(release(t)).toMatchObject({ status: "rejected", error: { code: "safe_mode" } });
      expect([await spawned(t), t.imperium.status().held]).toEqual([0, true]);

      // Диспетчер в процессе один: прежний запуск выгружается.
      await t.h.unload();
      const failed = await start({ reconcile: { attempts: async () => { throw new Error("boom"); }, artifacts: async () => undefined } });
      expect(failed.imperium.status()).toMatchObject({ outcome: "failed", step: "reconcile" });
      expect(release(failed)).toMatchObject(refused("not_ready", true));
      expect([await spawned(failed), failed.imperium.status().held]).toEqual([0, true]);
    });

    it("(5) вторая команда после успеха — already_released, событие одно; повтор той же — сохранённый ok", async () => {
      const t = await admitted(await start());
      const body = releaseBody(t);
      expect(release(t, body)).toMatchObject({ status: "ok" });
      expect(release(t)).toMatchObject(refused("already_released"));
      expect(release(t, body)).toMatchObject({ status: "ok" });
      expect(events(t)).toHaveLength(1);
    });

    it("D1018: повтор успешной команды восстанавливает снятие после сбоя наблюдателя", async () => {
      const observe = imperiumParts.effectsRelease!.observe;
      let first = true;
      const t = await admitted(await start({
        receiver: {
          operation: "effects.release",
          observe: (...args) => {
            if (first) {
              first = false;
              throw new Error("Сбой после фиксации");
            }
            observe(...args);
          },
        },
      }));
      const body = releaseBody(t);
      expect(release(t, body).status).toBe("ok");
      expect([events(t).length, t.imperium.status().held]).toEqual([1, true]);
      expect(release(t, body).status).toBe("ok");
      expect([events(t).length, t.imperium.status().held, await spawned(t)]).toEqual([1, false, 1]);
    });

    it("(6) перезагрузка снова удерживает: повтор старого command_id — сохранённый ok без снятия; прежний boot_id — boot_changed", async () => {
      const t = await admitted(await start());
      const body = releaseBody(t);
      expect(release(t, body)).toMatchObject({ status: "ok" });
      expect(await spawned(t)).toBe(1);
      const next = await t.restart((h) => void expect(createUnitOfWork(sql(h), () => null).run((tx) => spawnRow(tx, "o2"))).toMatchObject({ ok: true }));
      expect(next.imperium.status()).toMatchObject({ held: true, pending_held: ["o2"] });
      expect(next.imperium.status().boot_id).not.toBe((body.payload as { boot_id: string }).boot_id);
      expect(release(next, body)).toMatchObject({ status: "ok" });
      expect([next.imperium.status().held, await spawned(next)]).toEqual([true, 0]);
      expect(release(next, releaseBody(next, { boot_id: (body.payload as { boot_id: string }).boot_id }))).toMatchObject(refused("boot_changed"));
    });

    it("(7) сбой фиксации — результат не ok, события нет, удержание включено, запусков нет", async () => {
      const commit = { broken: false };
      const t = await admitted(await start({
        compose: (deps) => {
          const uow = {
            ...deps.uow,
            read: deps.uow.read.bind(deps.uow),
            run: ((fn, options) => deps.uow.run((tx) => {
              const value = fn(tx);
              if (commit.broken) throw new Error("COMMIT refused");
              return value;
            }, options)) as typeof deps.uow.run,
          };
          // Очистка привязана к самому объекту хранилища (P7-08b): обёртке её передают явно.
          bindCleaner(uow, cleanerOf(deps.uow));
          return { ...deps, uow };
        },
      }));
      commit.broken = true;
      expect(release(t)).toMatchObject({ status: "unknown", error: { code: "transaction_aborted" } });
      expect([events(t), t.imperium.status().held, await spawned(t)]).toEqual([[], true, 0]);
    });

    // D939, D956: получатель, снимающий удержание без своих проверок; держит только сам запуск.
    it("повтор записанной команды и снятие после выгрузки удержание не снимают, даже если получатель просит", async () => {
      const asked: (() => void)[] = [];
      const t = await admitted(await start({ receiver: { operation: "effects.release", observe: (_result, release) => void asked.push(release) } }));
      const body = releaseBody(t);
      expect([release(t, body).status, release(t, body).status]).toEqual(["ok", "ok"]);
      expect(asked).toHaveLength(2);
      asked[1]!();
      expect(t.imperium.status().held).toBe(true);
      await t.h.unload();
      asked[0]!();
      expect(t.imperium.status().held).toBe(true);
    });

    it("то же снятие до выгрузки проходит; после выгрузки запуск сверенным не считается", async () => {
      const asked: (() => void)[] = [];
      let reconciled: (() => boolean) | undefined;
      const t = await admitted(await start({
        receiver: { operation: "effects.release", observe: (_result, release) => void asked.push(release) },
        probe: (ctx) => void (reconciled = ctx.reconciled),
      }));
      expect(release(t).status).toBe("ok");
      expect([t.imperium.status().held, reconciled!()]).toEqual([true, true]);
      asked[0]!();
      expect(t.imperium.status().held).toBe(false);
      await t.h.unload();
      expect(reconciled!()).toBe(false);
    });

    it("(10) узел не допущен либо строка допуска не сходится с идентичностью старта — node_not_admitted", async () => {
      const t = await admitted(await start());
      sql(t.h).run("UPDATE cluster_node SET admission = 'pending'");
      expect(release(t)).toMatchObject(refused("node_not_admitted"));
      expect([await spawned(t), t.imperium.status().held]).toEqual([0, true]);
      sql(t.h).run("UPDATE cluster_node SET admission = 'admitted', key_fingerprint = ?", ["0".repeat(64)]);
      expect(release(t)).toMatchObject(refused("node_not_admitted"));
      expect([await spawned(t), t.imperium.status().held, events(t)]).toEqual([0, true, []]);
    });

    it("D821 и (8): журнал down — journal_down, удержание включено, запусков нет; остановка своей попытки уходит и в список не входит", async () => {
      const t = await admitted(await start({
        seed: (tx, nodeId) => {
          spawnRow(tx);
          enqueue(tx, { id: "s1", kind: "thread.stop", effectClass: "mutating", payload: { threadId: "th1" }, dedupeKey: "dispatch:stop:d1", createdAt: 1, createdBy: "seed" });
          attemptStop(tx, nodeId);
          putMeta(tx, "journal_verified_seq:ghost", '{"hash":"00","seq":1}', { now: 1, createdBy: "seed" });
        },
      }));
      expect(t.imperium.status()).toMatchObject({
        journal: "down", pending_held: ["o1", "s1"], pending_hash: "1ec8db8a7ff5c5a11e8332685de10ad27e3c738fc30fb034c83355d5983eed46",
      });
      expect(release(t)).toMatchObject(refused("journal_down", true));
      expect([events(t), t.imperium.status().held, await spawned(t)]).toEqual([[], true, 0]);
      expect(t.h.calls("threads.stop")).toEqual([expect.objectContaining({ threadId: "th1" })]);
    });
  });

  it("P7-14: check.run через настоящий корень — инструменту отказ без чтений, командой панели запуск записан", async () => {
    const t = await booted({ crypto: true });
    seedExecutor(t);
    const port = sql(t.h);
    port.run("UPDATE task SET phase = 'review', created_by = 'owner' WHERE id = 't1'");
    port.run("UPDATE campaign SET contract_rev_id = 'cr1' WHERE id = 'c1'");
    port.run("INSERT INTO requirement (id, campaign_id, code, text, status, created_at, updated_at, created_by) VALUES ('rq1', 'c1', 'R1', 'т', 'active', 1, 1, 'seed')");
    port.run("INSERT INTO criterion (id, task_id, text, version, mandatory, created_at, updated_at, created_by) VALUES ('k1', 't1', 'Файл есть', 1, 1, 1, 1, 'seed')");
    port.run("INSERT INTO criterion_check (criterion_id, criterion_version, path, expect_kind, expect_value, created_at, updated_at, created_by) VALUES ('k1', 1, 'A.md', 'exists', NULL, 1, 1, 'seed')");
    const body = () => t.envelope("check.run", { scope: { task: "t1" }, expected_rev: 1 });
    const reads = () => t.h.calls("threads.get").length;
    const before = reads();
    const tool = t.issued(t.boundary.evidence("tool", { threadId: "th-other", provider: "claude-code" }));
    expect(await checkPrepare.execute(body(), tool)).toMatchObject({ status: "rejected", error: { code: "permission_denied" } });
    expect(reads()).toBe(before);
    const command = body();
    expect(await checkPrepare.execute(command, t.issued(t.boundary.evidence("rpc", {})))).toMatchObject({ status: "ok", new_rev: 2 });
    // Треда двойник хоста не знает: окружения нет — итог blocked, доказательств нет.
    expect(reads()).toBe(before + 1);
    expect(port.all("SELECT result, reason FROM check_result")).toEqual([{ result: "blocked", reason: "workspace_unavailable" }]);
    expect(port.all("SELECT id FROM evidence")).toEqual([]);
  });
});
