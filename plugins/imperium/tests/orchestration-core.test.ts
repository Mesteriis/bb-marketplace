// P3D-01e: настоящий корень на двойниках хоста и хранилища — приём событий, сверка с драйвером, режим запуска. Ожидания —
// литералы карточки (проверки (1), (3), (4), (5), (8), (16)) и решений D815, D843.
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { startImperium, type ImperiumParts, type OperationsContext } from "../src/adapters/bb/imperium-start.ts";
import { createDelivery } from "../src/adapters/bb/orchestration-delivery.ts";
import { startReconcileDriver } from "../src/core/orchestration/dispatch/reconcile-driver.ts";
import { enqueue } from "../src/core/storage/outbox.ts";
import { createHostSql } from "../src/adapters/bb/storage.ts";
import { subjectParts } from "../src/adapters/bb/owner-subject.ts";
import { composeApplication } from "../src/composition/application.ts";
import { imperiumParts } from "../src/composition/root.ts";
import type { Application } from "../src/core/application/execute.ts";
import { createSnapshotLoader } from "../src/core/application/ops/snapshot.ts";
import { spawnPayloadHash } from "../src/core/orchestration/dispatch/payload-hash.ts";
import { registerDispatch } from "../src/core/orchestration/dispatch/registry.ts";
import { runSpawn } from "../src/core/orchestration/dispatch/spawn-flow.ts";
import { requestStop } from "../src/core/orchestration/stop/request-stop.ts";
import type { UnitOfWork } from "../src/core/storage/unit-of-work.ts";
import { createFakeBb } from "./support/fake-bb.ts";
import { createFakeCrypto } from "./support/fake-crypto.ts";
import { createFakeHostEvents } from "./support/fake-events.ts";
import { createStorageHost, disposeStorageHosts, retainForWorker, type StorageHost } from "./support/fake-storage-host.ts";
import { OPEN_LAYERS, ownerChannel } from "./support/ops-kit.ts";
import { transportSurfaces } from "./support/transport-surfaces.ts";

afterAll(() => disposeStorageHosts());

interface HostOptions {
  /** Поверхности чтения тредов нет: зонд доказывает отсутствие B2 (режим `read_only`). */
  readonly blind?: boolean;
  /** Ответ `threads.list` вместо двойника: постоянно негодный ответ хоста. */
  readonly list?: () => Promise<never>;
  /** Столько первых обращений к `sdk.providers` бросают: зонд отказывает ещё на сборке аргументов. */
  readonly providersBroken?: number;
  /** Чтения тредов ждут этого обещания. */
  readonly holdReads?: Promise<void>;
}

function createHost(storageHost: StorageHost, options: HostOptions = {}) {
  const fake = createFakeBb({ clockStart: 100_000 });
  const logs: string[] = [];
  const disposers: (() => void | Promise<void>)[] = [];
  // Сырые события SDK: двойник `fake-bb` отдаёт свою форму, адаптер приёма читает форму хоста.
  const events = createFakeHostEvents();
  const threads: Record<string, unknown> = { ...fake.sdk.threads };
  if (options.list !== undefined) threads["list"] = options.list;
  if (options.blind === true) delete threads["list"];
  if (options.holdReads !== undefined) {
    for (const name of ["get", "list"] as const) {
      const real = threads[name] as (args: never) => Promise<unknown>;
      threads[name] = async (args: never) => (await options.holdReads, real(args));
    }
  }
  let broken = options.providersBroken ?? 0;
  const bb = {
    pluginId: "imperium",
    storage: storageHost.storage,
    settings: { define: () => storageHost.settings },
    log: { error: (m: string) => void logs.push(`error:${m}`), warn: (m: string) => void logs.push(`warn:${m}`), info: (m: string) => void logs.push(`info:${m}`), debug: () => undefined },
    sdk: {
      threads, system: { config: async () => ({ serverId: "s1" }) }, hosts: { list: async () => [{ id: "h1" }] },
      get providers() {
        if (broken > 0) {
          broken -= 1;
          throw new Error("HOST-SECRET-TEXT");
        }
        return fake.sdk.providers;
      },
    },
    events: events.events,
    onDispose: (hook: () => void | Promise<void>) => void disposers.push(hook), ...transportSurfaces(),
  } as unknown as BbPluginApi;
  retainForWorker([storageHost, bb]);
  return {
    bb, fake, logs, storageHost, events,
    calls: (method: string) => fake.calls.filter((c) => c.method === method).length,
    async unload() {
      for (const hook of [...disposers].reverse()) await hook();
      disposers.length = 0;
      events.unloadPlugin();
    },
  };
}
type Host = ReturnType<typeof createHost>;

const running: Host[] = [];
afterEach(async () => {
  vi.useRealTimers();
  for (const h of running.splice(0)) await h.unload();
});
const host = (storageHost: StorageHost = createStorageHost(), options: HostOptions = {}): Host => {
  const h = createHost(storageHost, options);
  running.push(h);
  return h;
};

const sql = (h: Host) => createHostSql(h.storageHost.storage).port;
const settle = async (): Promise<void> => {
  for (let i = 0; i < 40; i += 1) await new Promise((resolve) => setImmediate(resolve));
};

async function start(h: Host, over: Partial<ImperiumParts> = {}, extra: ImperiumParts["participants"] = []) {
  let storage: OperationsContext["storage"] | undefined;
  const handle = await startImperium(h.bb, {
    ...imperiumParts, ...over,
    participants: [...imperiumParts.participants, ...extra, { section: "probe", operations: (ctx) => void (storage = ctx.storage) }],
  });
  return { handle, uow: storage!.uow };
}

const REQUEST = { projectId: "p1", prompt: "сделай", providerId: "claude-code", model: "claude-sonnet-5-5", environment: { type: "project-default" as const }, title: "t" };
const AUDIT = "created_at, updated_at, created_by";
const nodeOf = (h: Host) => sql(h).get<{ value: string }>("SELECT value FROM meta WHERE key = 'node_id'")!.value;

interface Seeded {
  readonly storageHost: StorageHost;
  readonly nodeId: string;
}

/** База прежнего запуска: задача `t1`, назначение `as1`, попытка `a1`; дальше — `extra`. */
async function seeded(extra: (uow: UnitOfWork, nodeId: string) => void, flags: { sideEffecting?: boolean; thread?: string; state?: string } = {}): Promise<Seeded> {
  const h = host();
  const { uow } = await start(h);
  const nodeId = nodeOf(h);
  const thread = flags.thread ?? null;
  const done = uow.run((tx) => {
    tx.run(`INSERT INTO campaign (id, project_id, title, state, ${AUDIT}) VALUES ('c1', 'p1', 'К', 'active', 1, 1, 'seed')`);
    tx.run(`INSERT INTO task (id, campaign_id, project_id, title, phase, availability, priority, current_assignment_id, current_attempt_id, ${AUDIT}) VALUES ('t1', 'c1', 'p1', 'З', 'work', 'runnable', 0, 'as1', 'a1', 1, 1, 'seed')`);
    tx.run(`INSERT INTO assignment (id, task_id, profile_revision_id, assignee_node_id, authority_json, state, retry_on_absence, side_effecting, epoch, ${AUDIT}) VALUES ('as1', 't1', 'rev-1', ?, '{}', 'active', 1, ?, 0, 1, 1, 'seed')`, [nodeId, flags.sideEffecting === true ? 1 : 0]);
    tx.run(`INSERT INTO execution_attempt (id, task_id, assignment_id, attempt_no, node_id, fence_epoch, fence_attempt, execution_state, thread_node_id, thread_id, ${AUDIT}) VALUES ('a1', 't1', 'as1', 1, ?, 4, 1, ?, ?, ?, 1, 1, 'seed')`, [nodeId, flags.state ?? "dispatching", thread === null ? null : nodeId, thread]);
  });
  expect(done).toMatchObject({ ok: true });
  extra(uow, nodeId);
  await h.unload();
  return { storageHost: h.storageHost, nodeId };
}

/** Выдача `d1`; `thread` — привязана к треду, иначе запуск отправлен и ответ потерян (`unknown`). */
function dispatch(uow: UnitOfWork, nodeId: string, thread?: string): void {
  let n = 0;
  const deps = { uow, clock: { now: () => 100_000 }, nodeId, newId: () => `seed-${++n}`, createdBy: "orchestration" };
  const hash = spawnPayloadHash(REQUEST);
  expect(registerDispatch(deps, { dispatchId: "d1", clusterId: "cl", assignmentId: "as1", attemptId: "a1", epoch: 0, fenceEpoch: 4, fenceAttempt: 1, correlationId: "sp", payloadHash: hash, side: "executor" }).ok).toBe(true);
  expect(runSpawn(deps, "d1", { ...REQUEST, metadata: { clusterId: "cl", dispatchId: "d1", assignmentId: "as1", attemptId: "a1", epoch: 0, fence: 1, payloadHash: hash } }).ok).toBe(true);
  expect(uow.run((tx) => {
    if (thread === undefined) {
      tx.run("UPDATE outbox SET state = 'unknown', attempts = 1 WHERE kind = 'thread.spawn'");
      tx.run("UPDATE remote_dispatch SET state = 'unknown' WHERE dispatch_id = 'd1'");
      return;
    }
    tx.run("DELETE FROM outbox WHERE kind = 'thread.spawn'");
    tx.run("UPDATE remote_dispatch SET state = 'bound', thread_node_id = ?, thread_id = ? WHERE dispatch_id = 'd1'", [nodeId, thread]);
  }).ok).toBe(true);
}

/** Остановка своей попытки `a1`: настоящая выдача участка остановки, удержание эффектов её пропускает. */
const stopIntent = (uow: UnitOfWork, nodeId: string) => expect(uow.run((tx) => void requestStop(tx, { nodeId, clock: { now: () => 100_000 }, newId: () => "q-stop" }, "a1", { kind: "internal", step: "test" })).ok).toBe(true);
const RUNNING = { thread: "th-own", state: "running" } as const;

const inboxRows = (h: Host) => sql(h).all<{ processed: number }>("SELECT processed_at IS NOT NULL AS processed FROM inbox WHERE source = 'bb'");
const event = (h: Host, name: string, threadId: string, updatedAt: number) => h.events.emit(name, { thread: { id: threadId, updatedAt } });

describe("(1) порядок старта и свой тик", () => {
  it("долгое чтение неизвестного пуска карточки не держит ready и прерывается выгрузкой", async () => {
    const before = await seeded((uow, nodeId) => {
      dispatch(uow, nodeId);
      uow.run(tx => tx.run(`INSERT INTO pipeline_card(task_id,campaign_id,stage_key,kind,round,created_at,updated_at,created_by)
        VALUES ('t1','c1','build','work',1,1,1,'seed')`));
    });
    const h = host(before.storageHost);
    const original = h.bb.sdk.threads.list.bind(h.bb.sdk.threads);
    let reading: AbortSignal | undefined;
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    h.bb.sdk.threads.list = async args => {
      if (args?.projectId !== "p1") return original(args);
      reading = args.signal;
      await held;
      return [];
    };
    const startup = start(h);
    try {
      await vi.waitFor(() => expect(reading).toBeDefined());
      let ready: string | undefined;
      void startup.then(({ handle }) => { ready = handle.status().outcome; });
      await vi.waitFor(() => expect(ready).toBe("ready"));
      await h.unload();
      expect(reading?.aborted).toBe(true);
    } finally { release(); await startup; }
  });

  it("имена событий зарегистрированы до сверки, исход ready, ждущая остановка уходит одним собственным тиком", async () => {
    const before = await seeded(stopIntent, RUNNING);
    const h = host(before.storageHost);
    const seen: unknown[] = [];
    const { handle } = await start(h, {
      reconcile: {
        attempts: async (storage) => {
          seen.push([h.events.registrations.events(), h.calls("threads.stop")]);
          await expect(h.events.emit("experimental_thread.settled", {})).resolves.toBe(5);
          expect(h.calls("threads.stop")).toBe(0);
          await imperiumParts.reconcile.attempts(storage);
        },
        artifacts: imperiumParts.reconcile.artifacts,
      },
    });
    // Собственный проход после `ready` дожидается тик за ним, а не пауза (D888).
    await handle.tick();
    expect(seen).toEqual([[[
      "thread.idle", "thread.failed", "experimental_thread.settled", "interaction.pending", "thread.active", "thread.archived", "thread.deleted",
      "message.dispatched", "thread.active",
      "experimental_thread.settled", "interaction.pending", "thread.idle", "thread.failed",
      "experimental_thread.settled",
      "experimental_thread.events",
      "thread.idle", "thread.failed", "experimental_thread.settled", "thread.archived", "thread.unarchived", "thread.deleted", "thread.created",
      "thread.active", "thread.idle", "thread.failed", "thread.archived", "thread.unarchived", "thread.deleted",
      "interaction.pending", "message.queued", "message.dispatched", "message.cancelled", "turn.failed",
      "experimental_thread.events", "experimental_thread.parentChanged", "experimental_thread.read", "experimental_thread.settled",
    ], 0]]);
    expect(handle.status()).toMatchObject({ outcome: "ready", mode: "normal", mode_held: [], steps: ["open_db", "migrate", "load_identity", "register_handlers", "reconcile"] });
    expect(h.calls("threads.stop")).toBe(1);
    await h.unload();
    expect(await h.events.emit("experimental_thread.settled", {})).toBe(0);
    expect(h.calls("threads.stop")).toBe(1);
  });
});

// P7-08b (D886): остановке значения не нужны — очередь из одних остановок настроек не перечитывает и выдачу не откладывает.
describe("очередь из одной остановки не ждёт перечитывания настроек", () => {
  it("тик выдаёт остановку, чтений настроек 0", async () => {
    const before = await seeded(() => undefined, RUNNING);
    const h = host(before.storageHost);
    const { handle, uow } = await start(h);
    await settle();
    const reads = vi.spyOn(h.storageHost.settings, "get");
    stopIntent(uow, before.nodeId);
    await handle.tick();
    expect([h.calls("threads.stop"), reads.mock.calls.length]).toEqual([1, 0]);
  });
});

describe("(3) сверка без драйвера не подключается", () => {
  it("отказ на шаге reconcile, чтений треда 0", async () => {
    const before = await seeded((uow, nodeId) => dispatch(uow, nodeId, "th-own"), { thread: "th-own" });
    const h = host(before.storageHost);
    const delivery = createDelivery({ startDriver: null });
    const { handle } = await start(h, { registerHandlers: delivery.registerHandlers, reconcile: delivery.reconcile });
    expect(handle.status()).toMatchObject({ outcome: "failed", step: "reconcile" });
    expect([h.calls("threads.get"), h.calls("threads.list")]).toEqual([0, 0]);
  });
});

describe("(4) открытый раунд сверки (D474)", () => {
  it("вопрос владельцу стоит, тик и повторная сверка состояния не меняют", async () => {
    const before = await seeded((uow, nodeId) => dispatch(uow, nodeId), { sideEffecting: true });
    const first = host(before.storageHost);
    await start(first);
    await first.unload();
    expect(sql(first).run("UPDATE meta SET value = '1' WHERE key = 'dispatch_first_miss:d1'").changes).toBe(1);
    const second = host(before.storageHost);
    const opened = await start(second);
    const snapshot = (h: Host) => ({
      questions: sql(h).all("SELECT id, status FROM question ORDER BY id"),
      outbox: sql(h).all("SELECT id, kind, state FROM outbox ORDER BY id"),
      rounds: sql(h).all("SELECT seq FROM event WHERE action = 'reconcile.opened'").length,
      task: sql(h).all("SELECT availability, block_reason FROM task"),
    });
    const round = snapshot(second);
    expect(round.questions).toEqual([{ id: "question:dispatch.unknown_attempt_state:a1", status: "open" }]);
    expect(round.rounds).toBe(1);
    expect(round.task).toEqual([{ availability: "unknown", block_reason: "unknown_attempt_state" }]);
    await opened.handle.tick();
    expect(snapshot(second)).toEqual(round);
    await second.unload();
    const third = host(before.storageHost);
    await start(third);
    expect(snapshot(third)).toEqual(round);
    expect(third.calls("threads.spawn")).toBe(0);
  });
});

describe("(5) события хоста", () => {
  it("событие своего треда — одна строка, чтения события и надзора; чужого — 0 и 0", async () => {
    const before = await seeded((uow, nodeId) => dispatch(uow, nodeId, "th-own"), { thread: "th-own" });
    const h = host(before.storageHost);
    await start(h);
    await settle();
    const reads = () => h.fake.calls.filter((c) => c.method === "threads.get").map((c) => (c.args as { threadId: string }).threadId);
    const had = reads().length;
    await event(h, "thread.archived", "th-foreign", 1);
    await settle();
    expect([inboxRows(h), reads().slice(had)]).toEqual([[], []]);
    // Попытка после сверки старта уже потеряна (треда у двойника нет), но строка события и повод прочитать остаются.
    expect(sql(h).run("UPDATE execution_attempt SET execution_state = 'running'").changes).toBe(1);
    sql(h).run("DELETE FROM question");
    await event(h, "thread.archived", "th-own", 2);
    await settle();
    expect(inboxRows(h)).toEqual([{ processed: 1 }]);
    // Второе чтение — надзор за отдельными задачами: он сверяет тред на том же такте.
    expect(reads().slice(had)).toEqual(["th-own", "th-own"]);
  });

  it("после 1000 событий своего треда обработанных строк не больше 200 и дальше не растёт (D843)", async () => {
    const before = await seeded((uow, nodeId) => dispatch(uow, nodeId, "th-own"), { thread: "th-own" });
    const h = host(before.storageHost);
    await start(h);
    for (let i = 0; i < 1000; i += 1) await event(h, "thread.archived", "th-own", i);
    await vi.waitFor(() => expect(inboxRows(h)).toEqual(Array.from({ length: 200 }, () => ({ processed: 1 }))), { timeout: 30_000, interval: 100 });
    for (let i = 1000; i < 1050; i += 1) await event(h, "thread.archived", "th-own", i);
    await vi.waitFor(() => expect(inboxRows(h)).toEqual(Array.from({ length: 200 }, () => ({ processed: 1 }))), { timeout: 30_000, interval: 100 });
  }, 90_000);
});

describe("D815: постоянно негодный тред", () => {
  it("строка диагностики появляется на третьем проходе подряд, одна на все запуски, с записью и кодом, без текста хоста", async () => {
    const before = await seeded((uow, nodeId) => dispatch(uow, nodeId), { sideEffecting: true });
    // Таймеры остановлены: проход по записи — только сверка старта, один на запуск.
    vi.useFakeTimers();
    const lines: number[] = [];
    const passes: number[] = [];
    let last: Host | undefined;
    let said: string | undefined;
    for (let pass = 1; pass <= 3; pass += 1) {
      await last?.unload();
      // Не список: адаптер отвечает `invalid_response`; сам ответ в журнал не попадает.
      last = host(before.storageHost, { list: async () => ({ text: "HOST-SECRET-TEXT" }) as never });
      await start(last);
      lines.push(last.logs.filter((line) => line.includes("dispatch.reconcile_stuck")).length);
      passes.push(sql(last).all("SELECT seq FROM event WHERE action = 'dispatch.reconcile_failed'").length);
      if (lines.at(-1) === 1) said = last.logs.find((entry) => entry.includes("dispatch.reconcile_stuck"));
    }
    // На запуск два прохода: сверка старта и первый проход драйвера. Третий — сверка второго запуска.
    expect(passes).toEqual([2, 4, 6]);
    expect(lines).toEqual([0, 1, 0]);
    const line = said!;
    expect(line).toContain("dispatch=d1");
    expect(line).toContain("code=invalid_response");
    expect(line).not.toContain("HOST-SECRET-TEXT");
  });
});

describe("(8) цикла тиков нет", () => {
  it("за 60 000 мс без команд и событий поставленное намерение не уходит", async () => {
    const before = await seeded(() => undefined, RUNNING);
    vi.useFakeTimers();
    const h = host(before.storageHost);
    const { handle, uow } = await start(h);
    expect(handle.status().outcome).toBe("ready");
    stopIntent(uow, before.nodeId);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(h.calls("threads.stop")).toBe(0);
    await handle.tick();
    expect(h.calls("threads.stop")).toBe(1);
  });
});

describe("(16) разрешённый сверкой повтор проходит ворота перед выдачей (D843)", () => {
  it("выдача начинает свежую сверку, затем повтор сам уходит за два такта", async () => {
    const before = await seeded((uow, nodeId) => dispatch(uow, nodeId));
    vi.useFakeTimers();
    const h = host(before.storageHost);
    // Получателя снятия удержания в корне нет (P3D-01d): тест подаёт свой, чтобы выдачу запуска ничто, кроме тика, не держало.
    const channel = ownerChannel();
    let application: Application | undefined;
    const { handle } = await start(h, {
      compose: (deps) => composeApplication({ ...deps, boundary: channel.boundary }),
      loadSnapshot: createSnapshotLoader({ profileLayers: () => ({ layers: OPEN_LAYERS, invariantClass: "ordinary" }) }),
      effectsRelease: { operation: "test.release", observe: (_result, release) => release() },
    }, [{ section: "release", operations: (ctx) => ctx.registerOperation("test.release", () => ({ entityRefs: [] }), "task.view"), transports: (ctx) => void (application = ctx.application) }]);
    application!.execute({ command_id: "01930000-0000-7000-8000-0000000000aa", name: "test.release", scope: {}, payload: {}, issued_at: Date.now(), correlation_id: "c" }, channel.panel());
    await vi.advanceTimersByTimeAsync(0);
    expect(handle.status()).toMatchObject({ outcome: "ready", held: false, pending: 0 });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(handle.status()).toMatchObject({ pending: 1 });
    expect(h.calls("threads.spawn")).toBe(0);
    expect(h.logs.filter((line) => line.includes("Сверка разрешила повтор запуска «d1»"))).toHaveLength(1);
    await handle.tick();
    expect(h.calls("threads.spawn")).toBe(0);
    await vi.advanceTimersByTimeAsync(2);
    expect(h.calls("threads.spawn")).toBe(1);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(h.calls("threads.spawn")).toBe(1);
  });
});

describe("(7), (16) режим read_only", () => {
  it("поверхности чтения тредов нет: сверки и выдачи нет, остановка удержана режимом и это видно", async () => {
    const before = await seeded((uow, nodeId) => { dispatch(uow, nodeId, "th-own"); stopIntent(uow, nodeId); }, RUNNING);
    const h = host(before.storageHost, { blind: true });
    const { handle } = await start(h);
    await handle.tick();
    await event(h, "thread.archived", "th-own", 1);
    await settle();
    expect(handle.status()).toMatchObject({ outcome: "ready", mode: "read_only", mode_reason: "blocked.threads_read_missing", mode_held: ["q-stop"] });
    expect([h.calls("threads.get"), h.calls("threads.stop"), h.calls("threads.spawn")]).toEqual([0, 0, 0]);
  });
});

describe("(13) без серверной криптографии проверка подписи не подаётся", () => {
  const meta = Object.entries({ instance_uuid: "i1", node_id: "n1", role: "standalone", persist_gen: "1", key_state: "ok" }).map(([key, value]) => ({ key, value }));
  const uow = { read: (run: (reader: unknown) => unknown) => run({ get: () => undefined, all: () => meta }) } as unknown as UnitOfWork;
  const context = { uow, nodeId: "n1", bootId: "b1", log: () => undefined };
  it("crypto нет — значения проверки нет; есть — есть", () => {
    expect(subjectParts(context, null, {} as never).ownerProof).toBeUndefined();
    expect(subjectParts(context, createFakeCrypto(), {} as never).ownerProof).toMatchObject({ clusterId: "i1", nodeId: "n1" });
  });
});

describe("(16) неучтённая неверная подпись — одна строка журнала хоста без значений", () => {
  it("в строке нет ни подписи, ни ключа", () => {
    const lines: string[] = [];
    const meta = Object.entries({ instance_uuid: "i1", node_id: "n1", role: "standalone", persist_gen: "1", key_state: "ok" }).map(([key, value]) => ({ key, value }));
    const uow = { read: (run: (reader: unknown) => unknown) => run({ get: () => undefined, all: () => meta }) } as unknown as UnitOfWork;
    const parts = subjectParts({ uow, nodeId: "n1", bootId: "b1", log: (line) => void lines.push(line) }, createFakeCrypto(), {} as never);
    parts.ownerProof!.notifyProofFailureUnrecorded!({ reason: "bad_signature", counter_key: "proof_failures:cred-1", correlation_id: "c-1", signature: "SIG-VALUE", public_key: "KEY-VALUE" } as never);
    expect(lines).toEqual(["Неверная подпись не учтена: bad_signature, счётчик proof_failures:cred-1, команда c-1"]);
  });
});

/** Приложение с настоящим снятием удержания: получатель и операция — тестовые (в корне их подаст P3D-01d). */
function releasing() {
  const channel = ownerChannel();
  let application: Application | undefined;
  let n = 0;
  return {
    over: {
      compose: (deps: Parameters<ImperiumParts["compose"]>[0]) => composeApplication({ ...deps, boundary: channel.boundary }),
      loadSnapshot: createSnapshotLoader({ profileLayers: () => ({ layers: OPEN_LAYERS, invariantClass: "ordinary" }) }),
      effectsRelease: { operation: "test.release", observe: (_result: unknown, release: () => void) => release() },
    } satisfies Partial<ImperiumParts>,
    extra: [{
      section: "release",
      operations: (ctx: OperationsContext) => ctx.registerOperation("test.release", () => ({ entityRefs: [] }), "task.view"),
      transports: (ctx: { application: Application }) => void (application = ctx.application),
    }] as ImperiumParts["participants"],
    release: () => application!.execute(
      { command_id: `01930000-0000-7000-8000-0000000001${String(++n).padStart(2, "0")}`, name: "test.release", scope: {}, payload: {}, issued_at: Date.now(), correlation_id: "c" }, channel.panel()),
  };
}

const bound = () => seeded((uow, nodeId) => dispatch(uow, nodeId, "th-own"), RUNNING);
const boundWithStop = () => seeded((uow, nodeId) => (dispatch(uow, nodeId, "th-own"), stopIntent(uow, nodeId)), RUNNING);
const reads = (h: Host) => h.calls("threads.get") + h.calls("threads.list");
const flood = async (h: Host, count: number) => {
  for (let i = 0; i < count; i += 1) await event(h, "thread.archived", "th-own", i);
};
const drained = (h: Host, count: number) =>
  vi.waitFor(() => expect(inboxRows(h)).toEqual(Array.from({ length: count }, () => ({ processed: 1 }))), { timeout: 30_000, interval: 100 });

describe("(D893, 1) входящие ограничены и без сверки", () => {
  it("режим read_only: после 600 событий 200 обработанных строк, чтений треда 0", async () => {
    const h = host((await bound()).storageHost, { blind: true });
    await start(h);
    await flood(h, 600);
    await drained(h, 200);
    expect(reads(h)).toBe(0);
  }, 90_000);

  it("старт отказал на шаге reconcile: подписка жива, после 600 событий 200 обработанных строк, чтений 0", async () => {
    const h = host((await bound()).storageHost);
    const delivery = createDelivery({ startDriver: null });
    const { handle } = await start(h, { registerHandlers: delivery.registerHandlers, reconcile: delivery.reconcile });
    expect(handle.status()).toMatchObject({ outcome: "failed", step: "reconcile" });
    await flood(h, 600);
    await drained(h, 200);
    expect(reads(h)).toBe(0);
  }, 90_000);

  it("отказала сама сверка (драйвер не поднялся): после 600 событий 200 обработанных строк", async () => {
    const h = host((await bound()).storageHost);
    const delivery = createDelivery({ startDriver: () => { throw new Error("driver"); } });
    const { handle } = await start(h, { registerHandlers: delivery.registerHandlers, reconcile: delivery.reconcile });
    expect(handle.status()).toMatchObject({ outcome: "failed", step: "reconcile" });
    const had = reads(h);
    await flood(h, 600);
    await drained(h, 200);
    expect(reads(h)).toBe(had);
  }, 90_000);

  it("безопасный режим хранилища: событие не принимается вовсе, состояние называет причину и держит всё", async () => {
    // Ждущая отправка: её держит удержание эффектов, а в безопасном режиме — и режим.
    const before = await seeded((uow, nodeId) => (dispatch(uow, nodeId, "th-own"), expect(uow.run((tx) => void (enqueue(tx, { id: "q-send", kind: "thread.send", effectClass: "mutating", payload: { threadId: "th-own", text: "x" }, dedupeKey: "send:safe", createdAt: 1, createdBy: "seed" }), tx.run("UPDATE outbox SET attempts = 1 WHERE id = 'q-send'"))).ok).toBe(true)), RUNNING);
    const h = host(before.storageHost);
    let safeMode: OperationsContext["storage"]["safeMode"] | undefined;
    const delivery = { section: "take", operations: (ctx: OperationsContext) => void (safeMode = ctx.storage.safeMode) };
    const gate = releasing();
    const { handle } = await start(h, gate.over, [...gate.extra, delivery]);
    await settle();
    safeMode!.enter("key_missing");
    await event(h, "thread.archived", "th-own", 1);
    await settle();
    expect(inboxRows(h)).toEqual([]);
    expect(handle.status()).toMatchObject({ storage_safe_mode: "key_missing", mode_held: ["q-send"] });
  });
});

describe("(D893, 2) режим вернулся без сверки — выдача закрыта, пока она не прошла", () => {
  /** Зонд отказывает до шага сверки: регистрация обработчиков ждёт, пока отказ применится. */
  const lateRegister: Partial<ImperiumParts> = {
    registerHandlers: async (storage, tick, handlerHost) => {
      const off = await imperiumParts.registerHandlers(storage, tick, handlerHost);
      for (let i = 0; i < 20; i += 1) await Promise.resolve();
      return off;
    },
  };

  it("на шаге сверки safe: чтений 0, снятие удержания не действует; повтор зонда сам запускает сверку, затем normal", async () => {
    const before = await boundWithStop();
    vi.useFakeTimers();
    const h = host(before.storageHost, { providersBroken: 1 });
    const gate = releasing();
    const { handle } = await start(h, { ...gate.over, ...lateRegister }, gate.extra);
    expect(handle.status()).toMatchObject({ outcome: "ready", mode: "safe", mode_reason: "blocked.capability_unknown", held: true });
    gate.release();
    await vi.advanceTimersByTimeAsync(0);
    expect([handle.status().held, reads(h), h.calls("threads.stop")]).toEqual([true, 0, 0]);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(reads(h)).toBeGreaterThan(0);
    // Сверка прошла, удерживать нечего — удержание снято само (D1181).
    expect(handle.status()).toMatchObject({ mode: "normal", mode_reason: null, mode_held: [], held: false });
  });

  it("пока сверка после возврата идёт: режим не normal, удержание не снимается, остановка своей попытки уходит", async () => {
    const before = await boundWithStop();
    vi.useFakeTimers();
    let open!: () => void;
    const h = host(before.storageHost, { providersBroken: 1, holdReads: new Promise<void>((resolve) => (open = resolve)) });
    const gate = releasing();
    const { handle } = await start(h, { ...gate.over, ...lateRegister }, gate.extra);
    await vi.advanceTimersByTimeAsync(5_000);
    gate.release();
    await handle.tick();
    expect(handle.status()).toMatchObject({ mode: "safe", held: true });
    expect([h.calls("threads.stop"), h.calls("threads.spawn")]).toEqual([1, 0]);
    open();
    await vi.advanceTimersByTimeAsync(0);
    expect(handle.status()).toMatchObject({ mode: "normal" });
  });
});

describe("(D893, 2) выгрузка во время отложенной сверки", () => {
  it("обычная выгрузка не пишет ошибку «сверка не прошла»", async () => {
    const before = await boundWithStop();
    vi.useFakeTimers();
    let open!: () => void;
    const h = host(before.storageHost, { providersBroken: 1, holdReads: new Promise<void>((resolve) => (open = resolve)) });
    await start(h, {
      registerHandlers: async (storage, tick, handlerHost) => {
        const off = await imperiumParts.registerHandlers(storage, tick, handlerHost);
        for (let i = 0; i < 20; i += 1) await Promise.resolve();
        return off;
      },
    });
    await vi.advanceTimersByTimeAsync(5_000);
    await h.unload();
    open();
    await vi.advanceTimersByTimeAsync(0);
    expect(h.logs.filter((line) => line.startsWith("error:"))).toEqual([]);
  });
});

describe("события во время самой сверки старта", () => {
  it("ждут её конца и разбираются после, без нового события", async () => {
    const before = await bound();
    let open!: () => void;
    const h = host(before.storageHost, { holdReads: new Promise<void>((resolve) => (open = resolve)) });
    const starting = start(h);
    await settle();
    await event(h, "thread.archived", "th-own", 1);
    await settle();
    expect(inboxRows(h)).toEqual([{ processed: 0 }]);
    open();
    await starting;
    await settle();
    expect(inboxRows(h)).toEqual([{ processed: 1 }]);
  });
});

describe("(D893, 3) выгрузка обрывает сверку старта", () => {
  it("после выгрузки прежний старт хост не читает и в базу не пишет, драйвер не создаётся", async () => {
    const before = await seeded((uow, nodeId) => dispatch(uow, nodeId), { sideEffecting: true });
    let open!: () => void;
    const h = host(before.storageHost, { holdReads: new Promise<void>((resolve) => (open = resolve)) });
    let drivers = 0;
    const delivery = createDelivery({ startDriver: () => ((drivers += 1), { stop: () => undefined }) });
    const starting = start(h, { registerHandlers: delivery.registerHandlers, reconcile: delivery.reconcile });
    await settle();
    const snapshot = () => ({
      events: sql(h).all("SELECT seq FROM event").length,
      outbox: sql(h).all("SELECT id, state FROM outbox ORDER BY id"),
      dispatch: sql(h).all("SELECT state, rev FROM remote_dispatch"),
      meta: sql(h).all("SELECT key, value FROM meta ORDER BY key"),
    });
    await h.unload();
    const atUnload = snapshot();
    open();
    const { handle } = await starting;
    await settle();
    expect(handle.status()).toMatchObject({ outcome: "failed", step: "reconcile" });
    expect([snapshot(), drivers]).toEqual([atUnload, 0]);
  });
});

describe("(D893, 4) выгрузка снимает подписки, таймер сверки и зонд", () => {
  it("после выгрузки: событие строки не пишет, чтений нет, таймеров не осталось", async () => {
    const before = await bound();
    vi.useFakeTimers();
    const h = host(before.storageHost);
    await start(h);
    await vi.advanceTimersByTimeAsync(10_000);
    await h.unload();
    const had = reads(h);
    await event(h, "thread.archived", "th-own", 1);
    await vi.advanceTimersByTimeAsync(3_600_000);
    expect([inboxRows(h), reads(h) - had, vi.getTimerCount()]).toEqual([[], 0, 0]);
  });

  it("зонд в повторах: после выгрузки повторов нет", async () => {
    vi.useFakeTimers();
    const h = host(createStorageHost(), { providersBroken: Number.POSITIVE_INFINITY });
    await start(h);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(vi.getTimerCount()).toBeGreaterThan(0);
    await h.unload();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("событие перед самой выгрузкой не разбирается: строка остаётся необработанной, чтений нет", async () => {
    const h = host((await bound()).storageHost);
    await start(h);
    await settle();
    const had = reads(h);
    h.events.emitSync("thread.archived", { thread: { id: "th-own", updatedAt: 7 } });
    await h.unload();
    await settle();
    expect([inboxRows(h), reads(h) - had]).toEqual([[{ processed: 0 }], 0]);
  });
});

describe("исход запуска и проверка режима драйвером", () => {
  it("исход thread.spawn доходит до ядра: после тика выдача привязана без сверки", async () => {
    const h = host();
    const gate = releasing();
    const { handle, uow } = await start(h, gate.over, gate.extra);
    gate.release();
    await settle();
    const nodeId = nodeOf(h);
    expect(uow.run((tx) => {
      tx.run(`INSERT INTO task (id, campaign_id, project_id, title, phase, availability, priority, current_assignment_id, current_attempt_id, ${AUDIT}) VALUES ('t1', 'c1', 'p1', 'З', 'work', 'runnable', 0, 'as1', 'a1', 1, 1, 'seed')`);
      tx.run(`INSERT INTO assignment (id, task_id, profile_revision_id, assignee_node_id, authority_json, state, retry_on_absence, side_effecting, epoch, ${AUDIT}) VALUES ('as1', 't1', 'rev-1', ?, '{}', 'active', 1, 0, 0, 1, 1, 'seed')`, [nodeId]);
      tx.run(`INSERT INTO execution_attempt (id, task_id, assignment_id, attempt_no, node_id, fence_epoch, fence_attempt, execution_state, ${AUDIT}) VALUES ('a1', 't1', 'as1', 1, ?, 4, 1, 'dispatching', 1, 1, 'seed')`, [nodeId]);
    }).ok).toBe(true);
    let n = 0;
    const deps = { uow, clock: { now: () => 100_000 }, nodeId, newId: () => `g-${++n}`, createdBy: "orchestration" };
    const hash = spawnPayloadHash(REQUEST);
    expect(registerDispatch(deps, { dispatchId: "d1", clusterId: "cl", assignmentId: "as1", attemptId: "a1", epoch: 0, fenceEpoch: 4, fenceAttempt: 1, correlationId: "sp", payloadHash: hash, side: "executor" }).ok).toBe(true);
    expect(runSpawn(deps, "d1", { ...REQUEST, metadata: { clusterId: "cl", dispatchId: "d1", assignmentId: "as1", attemptId: "a1", epoch: 0, fence: 1, payloadHash: hash } }).ok).toBe(true);
    await handle.tick();
    expect(h.calls("threads.spawn")).toBe(1);
    expect(sql(h).all("SELECT state, thread_id IS NOT NULL AS has FROM remote_dispatch")).toEqual([{ state: "bound", has: 1 }]);
  });

  it("режим перестал быть normal после запуска драйвера: его проходы хост не читают, вернулся — читают", async () => {
    // Запись `unknown` драйвер читает на каждом проходе.
    const before = await seeded((uow, nodeId) => dispatch(uow, nodeId), { sideEffecting: true });
    const seedHost = host(before.storageHost);
    let storage: OperationsContext["storage"] | undefined;
    await start(seedHost, { registerHandlers: () => undefined, reconcile: { attempts: async () => undefined, artifacts: async () => undefined } },
      [{ section: "take", operations: (ctx) => void (storage = ctx.storage) }]);
    vi.useFakeTimers();
    let writable = true;
    const delivery = createDelivery({ startDriver: startReconcileDriver });
    const off = delivery.registerHandlers(storage!, async () => undefined, { bb: seedHost.bb, nodeId: before.nodeId, clock: { now: () => Date.now() }, writable: () => writable, log: seedHost.bb.log });
    await delivery.reconcile.attempts(storage!);
    await vi.advanceTimersByTimeAsync(1_000);
    writable = false;
    const had = reads(seedHost);
    await vi.advanceTimersByTimeAsync(300_000);
    expect(reads(seedHost) - had).toBe(0);
    writable = true;
    await vi.advanceTimersByTimeAsync(120_000);
    expect(reads(seedHost) - had).toBeGreaterThan(0);
    off();
  });
});

describe("строка о готовности", () => {
  const ready = (h: Host) => h.logs.filter((line) => line.startsWith("info:Империум готов"));

  it("готовность запускает пробу Claude в фоне, её отказ не меняет готовность", async () => {
    const h = host();
    let reject!: (reason: Error) => void;
    const probe = new Promise((_, no) => { reject = no; });
    const call = vi.fn(() => probe);
    Object.assign(h.bb, { hosts: { experimental_client: () => ({ call }) } });
    Object.assign(h.bb.sdk.hosts, { list: async () => [{ id: "h1", status: "connected" }] });
    const { handle } = await start(h);
    await vi.waitFor(() => expect(call.mock.calls).toEqual([
      ["warmClaudeProbe", {}, { hostId: "h1", signal: expect.any(AbortSignal) }],
    ]));
    expect(handle.status().outcome).toBe("ready");
    reject(new Error("Claude недоступен"));
    await settle();
    expect(handle.status().outcome).toBe("ready");
  });

  it("одна строка после ready: сколько намерений удержано и режим, без идентификаторов", async () => {
    const before = await seeded((uow) => expect(uow.run((tx) => void (enqueue(tx, { id: "q-send", kind: "thread.send", effectClass: "mutating", payload: { threadId: "th-own", text: "x" }, dedupeKey: "send:ready", createdAt: 1, createdBy: "seed" }), tx.run("UPDATE outbox SET attempts = 1 WHERE id = 'q-send'"))).ok).toBe(true));
    const h = host(before.storageHost);
    await start(h);
    expect(ready(h)).toEqual(["info:Империум готов: удержано намерений 1, режим normal"]);
  });

  it("в режиме read_only держится всё, остановка тоже", async () => {
    const h = host((await boundWithStop()).storageHost, { blind: true });
    await start(h);
    expect(ready(h)).toEqual(["info:Империум готов: удержано намерений 1, режим read_only"]);
  });

  it("старт не дошёл до ready — строки нет", async () => {
    const h = host((await bound()).storageHost);
    const delivery = createDelivery({ startDriver: null });
    await start(h, { registerHandlers: delivery.registerHandlers, reconcile: delivery.reconcile });
    expect(ready(h)).toEqual([]);
  });
});

describe("признак «сверка этого запуска пройдена» для участков (D893)", () => {
  const taking = () => {
    let reconciled: (() => boolean) | undefined;
    const seen: boolean[] = [];
    const extra: ImperiumParts["participants"] = [{ section: "take-flag", operations: (ctx) => void ((reconciled = ctx.reconciled), seen.push(ctx.reconciled())) }];
    return { extra, seen, now: () => reconciled!() };
  };

  it("при регистрации участка — ещё нет, после ready — да", async () => {
    const flag = taking();
    await start(host((await bound()).storageHost), {}, flag.extra);
    expect([flag.seen, flag.now()]).toEqual([[false], true]);
  });

  it("после выгрузки прежний запуск отвечает «нет», пока новый на той же базе ещё сверяется", async () => {
    // Запись с побочным эффектом без треда: сверка каждого запуска читает хост.
    const before = await seeded((uow, nodeId) => dispatch(uow, nodeId), { sideEffecting: true });
    const first = taking();
    const old = host(before.storageHost);
    await start(old, {}, first.extra);
    await settle();
    expect(first.now()).toBe(true);
    await old.unload();
    expect(first.now()).toBe(false);
    let open!: () => void;
    const second = taking();
    const starting = start(host(before.storageHost, { holdReads: new Promise<void>((resolve) => (open = resolve)) }), {}, second.extra);
    await settle();
    expect([first.now(), second.now()]).toEqual([false, false]);
    open();
    await starting;
    expect([first.now(), second.now()]).toEqual([false, true]);
  });

  it("после выгрузки команда прежнему приложению удержание не снимает", async () => {
    // Намерение в очереди: само удержание после сверки не снимается (D1181).
    const before = await seeded((uow) => expect(uow.run((tx) => void (enqueue(tx, { id: "q-send", kind: "thread.send", effectClass: "mutating", payload: { threadId: "th-own", text: "x" }, dedupeKey: "send:unload", createdAt: 1, createdBy: "seed" }), tx.run("UPDATE outbox SET attempts = 1 WHERE id = 'q-send'"))).ok).toBe(true));
    const h = host(before.storageHost);
    const gate = releasing();
    const { handle } = await start(h, gate.over, gate.extra);
    await h.unload();
    gate.release();
    expect(handle.status().held).toBe(true);
  });

  it("режим read_only: сверки не было — нет", async () => {
    const flag = taking();
    const { handle } = await start(host((await bound()).storageHost, { blind: true }), {}, flag.extra);
    expect([handle.status().outcome, flag.now()]).toEqual(["ready", false]);
  });
});
