// P3D-01c, логика старта (T1369-r1): выгрузка во время старта, условия снятия, порченая строка очереди, тик после готовности.
// Приложение здесь собирается из фабрик ядра: адаптер композицию не импортирует; сквозной литерал — tests/composition-root.test.ts.
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { createFakeBb } from "../../../tests/support/fake-bb.ts";
import { createStorageHost, disposeStorageHosts, retainForWorker, type StorageHost } from "../../../tests/support/fake-storage-host.ts";
import { OPEN_LAYERS, ownerChannel } from "../../../tests/support/ops-kit.ts";
import { createApplication, type Application } from "../../core/application/execute.ts";
import { createSnapshotLoader } from "../../core/application/ops/snapshot.ts";
import { createPermissionGuard } from "../../core/application/permissions/guard.ts";
import { PERMISSION_ACTIONS } from "../../core/application/permissions/vocab.ts";
import { createOperationRegistry } from "../../core/application/registry.ts";
import type { Transport } from "../../core/application/transports/actor-resolution.ts";
import { requestStop } from "../../core/orchestration/stop/request-stop.ts";
import { MIGRATION_DEFS } from "../../core/storage/migrations/index.ts";
import { putMeta } from "../../core/storage/meta.ts";
import { enqueue, openIntentIds } from "../../core/storage/outbox.ts";
import type { Tx } from "../../core/storage/unit-of-work.ts";
import {
  startImperium, type ComposeApplication, type Declaration, type ImperiumParts, type OperationsContext, type Participant,
} from "./imperium-start.ts";
import { startStorage } from "./storage-start.ts";
import { createHostSql } from "./storage.ts";

/** Тики диспетчера, заказанные стартом и командами (проверка (18): вне `ready` — ни одного). */
const dispatcherTicks = vi.hoisted(() => ({ count: 0 }));
vi.mock("../../core/orchestration/dispatcher/dispatcher.ts", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../core/orchestration/dispatcher/dispatcher.ts")>();
  return {
    ...real,
    createDispatcher: (deps: Parameters<typeof real.createDispatcher>[0]) => {
      const dispatcher = real.createDispatcher(deps);
      return { ...dispatcher, tick: () => ((dispatcherTicks.count += 1), dispatcher.tick()) };
    },
  };
});

afterAll(() => disposeStorageHosts());

/** Граница теста: участки подают её свидетельство панели. Рабочий корень участкам способности выдавать их не даёт. */
const channel = ownerChannel();
const OWNER = channel.panel();

const compose: ComposeApplication = (deps) => {
  const registry = createOperationRegistry({ actions: PERMISSION_ACTIONS });
  const permissions = createPermissionGuard(deps);
  const application = createApplication({
    uow: deps.uow, registry, guard: permissions.forExecute, originNodeId: deps.originNodeId, now: deps.now, newId: deps.newId,
    reportPersistFailure: deps.reportPersistFailure, boundary: channel.boundary,
  });
  return { registerOperation: registry.registerOperation, ready: registry.seal, permissions, application };
};

const registerStorage: ImperiumParts["registerStorage"] = (bb, register, quarantine) => {
  const sql = createHostSql(bb.storage);
  return startStorage({ port: sql.port, host: sql.host, defs: MIGRATION_DEFS, now: () => Date.now(), backup: null, quarantine, register });
};

function createHost(storageHost: StorageHost = createStorageHost()) {
  const fake = createFakeBb({ clockStart: 100_000 });
  const logs: string[] = [];
  const disposers: (() => void | Promise<void>)[] = [];
  const bb = {
    storage: storageHost.storage,
    settings: { define: () => storageHost.settings },
    log: { error: (m: string) => void logs.push(`error:${m}`), warn: (m: string) => void logs.push(`warn:${m}`), info: () => undefined, debug: () => undefined },
    sdk: fake.sdk,
    onDispose: (hook: () => void | Promise<void>) => void disposers.push(hook),
  } as unknown as BbPluginApi;
  retainForWorker([storageHost, bb]);
  return {
    bb, logs, storageHost,
    sql: () => createHostSql(storageHost.storage).port,
    calls: (method: string, threadId?: string) => fake.calls.filter(c => c.method === method
      && (threadId === undefined || (c.args as { threadId?: string }).threadId === threadId)).length,
    hangSpawn: (): void => fake.faults.nextSpawn("hang"),
    async unload() {
      for (const hook of [...disposers].reverse()) await hook();
      disposers.length = 0;
    },
    reload: () => createHost(storageHost),
  };
}

type Host = ReturnType<typeof createHost>;
const running: Host[] = [];
const host = (): Host => {
  const h = createHost();
  running.push(h);
  return h;
};
const reloaded = (h: Host): Host => {
  const next = h.reload();
  running.push(next);
  return next;
};
afterEach(async () => {
  vi.useRealTimers();
  for (const h of running.splice(0)) await h.unload();
});

const parts = (over: Partial<ImperiumParts> = {}): ImperiumParts => ({
  registerStorage,
  compose,
  loadSnapshot: createSnapshotLoader({ profileLayers: () => ({ layers: OPEN_LAYERS, invariantClass: "ordinary" }) }),
  registerHandlers: () => undefined,
  reconcile: { attempts: async () => undefined, artifacts: async () => undefined },
  participants: [],
  diagnostics: [],
  effectsRelease: null,
  ...over,
});

const ID = "01930000-0000-7000-8000-0000000000aa";
const command = (name: string, id = ID) => ({ command_id: id, name, scope: {}, payload: {}, issued_at: 1, correlation_id: "c" });

/** Участки с операциями `test.echo` и `test.release`; приложение второй фазы — в `seen`. */
function operations(seen: { application?: Application; storage?: OperationsContext["storage"] } = {}): Participant[] {
  return [
    {
      section: "a",
      operations: (ctx) => {
        seen.storage = ctx.storage;
        ctx.registerOperation("test.echo", () => ({ entityRefs: [] }), "task.view");
        ctx.registerOperation("test.release", () => ({ entityRefs: [] }), "task.view");
      },
    },
    { section: "b", transports: (ctx) => void (seen.application = ctx.application) },
  ];
}
const releasing: ImperiumParts["effectsRelease"] = { operation: "test.release", observe: (_result, release) => release() };

const SPAWN = {
  projectId: "p1", prompt: "сделай", providerId: "claude-code", model: "claude-sonnet-5-5", environment: { type: "project-default" }, title: "t",
  metadata: { clusterId: "c", dispatchId: "d1", assignmentId: "as", attemptId: "at", epoch: 1, fence: 1, payloadHash: "h" },
};

/** Прежний запуск: запуск и сообщение в очереди и остановка подтверждённой попытки `a1` в треде `th1`. */
async function seeded(extra: (tx: Tx) => void = () => undefined): Promise<Host> {
  const first = host();
  const seen: { storage?: OperationsContext["storage"] } = {};
  await startImperium(first.bb, parts({ participants: operations(seen) }));
  const uow = seen.storage!.uow;
  const nodeId = uow.read((rd) => rd.get<{ value: string }>("SELECT value FROM meta WHERE key = 'node_id'"))!.value;
  const done = uow.run((tx) => {
    tx.run("INSERT INTO campaign (id, project_id, title, state, created_at, updated_at, created_by) VALUES ('c1', 'p1', 'К', 'active', 1, 1, 'seed')");
    tx.run("INSERT INTO task (id, campaign_id, project_id, title, phase, availability, priority, created_at, updated_at, created_by) VALUES ('t1', 'c1', 'p1', 'З', 'work', 'runnable', 0, 1, 1, 'seed')");
    tx.run("INSERT INTO assignment (id, task_id, profile_revision_id, assignee_node_id, authority_json, state, created_at, updated_at, created_by) VALUES ('as1', 't1', 'rev-1', ?, '{}', 'active', 1, 1, 'seed')", [nodeId]);
    tx.run("INSERT INTO execution_attempt (id, task_id, assignment_id, attempt_no, node_id, fence_epoch, fence_attempt, execution_state, thread_node_id, thread_id, created_at, updated_at, created_by) VALUES ('a1', 't1', 'as1', 1, ?, 4, 1, 'running', ?, 'th1', 1, 1, 'seed')", [nodeId, nodeId]);
    tx.run("UPDATE task SET current_attempt_id = 'a1', current_assignment_id = 'as1' WHERE id = 't1'");
    enqueue(tx, { id: "q1-spawn", kind: "thread.spawn", effectClass: "mutating", payload: SPAWN, dedupeKey: "dispatch:d1", createdAt: 1, createdBy: "seed" });
    enqueue(tx, { id: "q2-send", kind: "thread.send", effectClass: "mutating", payload: { threadId: "th-other", text: "продолжай" }, dedupeKey: "send:1", createdAt: 1, createdBy: "seed" });
    requestStop(tx, { nodeId, clock: { now: () => 100_000 }, newId: () => "q3-stop" }, "a1", { kind: "internal", step: "test" });
    // Запуск и сообщение уже брали в выдачу: их повтор опасен, и они ждут владельца.
    tx.run("UPDATE outbox SET attempts = 1 WHERE id IN ('q1-spawn', 'q2-send')");
    extra(tx);
  });
  expect(done).toMatchObject({ ok: true });
  await first.unload();
  return reloaded(first);
}

/** Обещание, которое держит старт в нужной точке: `reached` — дошли, `open` — отпустить. */
function barrier() {
  let open = (): void => undefined;
  let arrive = (): void => undefined;
  const gate = new Promise<void>((resolve) => (open = resolve));
  const reached = new Promise<void>((resolve) => (arrive = resolve));
  return { reached, open: () => open(), wait: () => (arrive(), gate) };
}

describe("выгрузка во время старта (находка 1)", () => {
  const subscriptions = () => {
    const count = { live: 0 };
    const register: ImperiumParts["registerHandlers"] = () => (count.live += 1, () => void (count.live -= 1));
    return { count, register };
  };

  const unloadedAt = async (h: Host, stop: ReturnType<typeof barrier>, over: Partial<ImperiumParts>) => {
    const started = startImperium(h.bb, parts(over));
    await stop.reached;
    await h.unload();
    stop.open();
    return started;
  };

  it.each(["operations", "transports"] as const)("пока участок ждёт в фазе %s: не ready, следующий участок не вызван, диспетчера и подписок нет, новый старт проходит", async (phase) => {
    const h = await seeded();
    const stop = barrier();
    const { count, register } = subscriptions();
    const next: string[] = [];
    const imperium = await unloadedAt(h, stop, {
      participants: [{ section: "w", [phase]: () => stop.wait() }, { section: "n", [phase]: () => void next.push(phase) }],
      registerHandlers: register,
    });
    expect(imperium.status()).toMatchObject({ outcome: "failed", reason: "step_exception/unloaded" });
    expect(await imperium.tick()).toMatchObject({ skipped: "not_started" });
    expect([next, count.live, h.calls("threads.stop")]).toEqual([[], 0, 0]);
    const again = reloaded(h);
    expect((await startImperium(again.bb, parts())).status()).toMatchObject({ outcome: "ready" });
  });

  it("пока ждёт registerHandlers: поздно вернувшаяся отписка вызвана сразу, сверка не начата", async () => {
    const h = await seeded();
    const stop = barrier();
    const { count, register } = subscriptions();
    const reconciled: string[] = [];
    const imperium = await unloadedAt(h, stop, {
      registerHandlers: async (storage, tick, host) => (await stop.wait(), register(storage, tick, host)),
      reconcile: { attempts: async () => void reconciled.push("attempts"), artifacts: async () => undefined },
    });
    expect([reconciled, count.live, h.calls("threads.stop")]).toEqual([[], 0, 0]);
    expect(imperium.status()).toMatchObject({ outcome: "failed", reason: "step_exception/unloaded" });
  });

  it.each(["attempts", "artifacts"] as const)("пока идёт сверка (%s): не ready, следующая не начата, подписок 0, тик not_started", async (phase) => {
    const h = await seeded();
    const stop = barrier();
    const { count, register } = subscriptions();
    const done: string[] = [];
    const step = (name: "attempts" | "artifacts") => async () => void (name === phase ? await stop.wait() : done.push(name));
    const imperium = await unloadedAt(h, stop, { registerHandlers: register, reconcile: { attempts: step("attempts"), artifacts: step("artifacts") } });
    expect(imperium.status()).toMatchObject({ outcome: "failed", step: "reconcile", reason: "step_exception/unloaded" });
    expect(await imperium.tick()).toMatchObject({ skipped: "not_started" });
    expect([done, count.live, h.calls("threads.stop")]).toEqual([phase === "attempts" ? [] : ["attempts"], 0, 0]);
  });

  it("после запуска хранилища: участки не вызываются", async () => {
    const h = host();
    const called: string[] = [];
    const imperium = await startImperium(h.bb, parts({
      registerStorage: (bb, register, quarantine) => (void h.unload(), registerStorage(bb, register, quarantine)),
      participants: [{ section: "a", operations: () => void called.push("operations") }],
    }));
    expect([called, imperium.status().reason]).toEqual([[], "step_exception/unloaded"]);
  });

  it("сразу после вызова старта: хранилище не запускается, миграции не применяются", async () => {
    const h = host();
    const started = startImperium(h.bb, parts());
    await h.unload();
    expect((await started).status()).toMatchObject({ outcome: "failed", step: "migrate", reason: "step_exception/unloaded" });
    expect(h.sql().get("SELECT name FROM sqlite_master WHERE name = 'outbox'")).toBeUndefined();
  });

  it("после готовности выгрузка снимает подписки", async () => {
    const h = host();
    const { count, register } = subscriptions();
    await startImperium(h.bb, parts({ registerHandlers: register }));
    expect(count.live).toBe(1);
    await h.unload();
    expect(count.live).toBe(0);
  });
});

describe("условия снятия удержания (находка 2)", () => {
  it("разовый сбой чтения снимка не роняет старт и оставляет опасные строки удержанными", async () => {
    const h = await seeded();
    let failures = 0;
    const imperium = await startImperium(h.bb, parts({
      registerStorage: (...args) => {
        const started = registerStorage(...args);
        if (!started.ok) return started;
        const { uow } = started.value;
        return { ...started, value: { ...started.value, uow: {
          ...uow, read: (work) => {
            if (work === openIntentIds && failures === 0) {
              failures += 1;
              throw new Error("Сбой чтения");
            }
            return uow.read(work);
          },
        } } };
      },
    }));
    await imperium.tick();
    expect(failures).toBe(1);
    expect(imperium.status()).toMatchObject({ outcome: "ready", held: true });
    expect([h.calls("threads.spawn"), h.calls("threads.send")]).toEqual([0, 0]);
    expect(h.logs).toContain("warn:Не прочитан снимок очереди при старте: оставшиеся намерения считаются прошлыми");
  });

  it("вне ready снятие не действует: сверка отказала", async () => {
    const h = await seeded();
    const seen: { application?: Application } = {};
    const imperium = await startImperium(h.bb, parts({
      participants: operations(seen), effectsRelease: releasing,
      reconcile: { attempts: async () => { throw new Error("x"); }, artifacts: async () => undefined },
    }));
    expect(seen.application!.execute(command("test.release"), OWNER).status).toBe("ok");
    expect(imperium.status().held).toBe(true);
  });

  it("команда во время сверки удержание не снимает: после готовности запуск и сообщение не уходят", async () => {
    const h = await seeded();
    const seen: { application?: Application } = {};
    const imperium = await startImperium(h.bb, parts({
      participants: operations(seen), effectsRelease: releasing,
      reconcile: { attempts: async () => void seen.application!.execute(command("test.release"), OWNER), artifacts: async () => undefined },
    }));
    await imperium.tick();
    expect(imperium.status()).toMatchObject({ outcome: "ready", held: true });
    expect([h.calls("threads.spawn"), h.calls("threads.send")]).toEqual([0, 0]);
  });

  it("наблюдатель получает команду и boot_id; результат сам по себе удержание не снимает", async () => {
    // Опасный остаток прошлого запуска: само удержание после сверки не снимается (D1181).
    const h = await seeded();
    const seen: { application?: Application; context?: unknown; status?: string; held?: boolean } = {};
    const imperium = await startImperium(h.bb, parts({
      participants: operations(seen),
      effectsRelease: { operation: "test.release", observe: (result, _release, context) => { seen.status = result.status; seen.context = context; } },
    }));
    seen.application!.execute(command("test.release"), OWNER);
    expect(seen.context).toEqual({ command: command("test.release"), bootId: imperium.status().boot_id });
    expect([seen.status, imperium.status().held]).toEqual(["ok", true]);
  });

  it("повтор старого command_id после перезагрузки удержание не снимает, новая команда снимает", async () => {
    const first = await seeded();
    const seen: { application?: Application } = {};
    await startImperium(first.bb, parts({ participants: operations(seen), effectsRelease: releasing }));
    expect(seen.application!.execute(command("test.release"), OWNER).status).toBe("ok");
    await first.unload();
    const again = reloaded(first);
    const imperium = await startImperium(again.bb, parts({ participants: operations(seen), effectsRelease: releasing }));
    expect(seen.application!.execute(command("test.release"), OWNER).status).toBe("ok");
    expect(imperium.status().held).toBe(true);
    seen.application!.execute(command("test.release", "01930000-0000-7000-8000-0000000000ab"), OWNER);
    expect(imperium.status().held).toBe(false);
  });
});

describe("порченая строка pending (находка 3)", () => {
  it("удержана и названа в диагностике; старт и status() не падают, остальные идут, после снятия она остаётся", async () => {
    const h = await seeded((tx) => void tx.run("UPDATE outbox SET payload_json = 'не json' WHERE id = 'q2-send'"));
    const seen: { application?: Application } = {};
    const imperium = await startImperium(h.bb, parts({ participants: operations(seen), effectsRelease: releasing }));
    await imperium.tick();
    expect(h.calls("threads.stop")).toBe(1);
    expect(imperium.status()).toMatchObject({ outcome: "ready", pending: 2, unreadable: ["q2-send"], pending_held: ["q1-spawn"] });
    seen.application!.execute(command("test.release"), OWNER);
    await imperium.tick();
    expect([h.calls("threads.spawn"), h.calls("threads.send")]).toEqual([1, 0]);
    expect(imperium.status()).toMatchObject({ held: false, pending: 1, unreadable: ["q2-send"], pending_held: [] });
  });
});

describe("тик после готовности (D748)", () => {
  it("уходит только остановка своей попытки — без команды и без внешнего тика", async () => {
    const h = await seeded();
    const imperium = await startImperium(h.bb, parts());
    await vi.waitFor(() => expect(h.calls("threads.stop")).toBe(1));
    expect([h.calls("threads.spawn"), h.calls("threads.send"), imperium.status().held]).toEqual([0, 0, true]);
  });

  it("отказ тика старт не роняет и уходит в журнал", async () => {
    const h = await seeded((tx) => void tx.run("CREATE TRIGGER no_claim BEFORE UPDATE ON outbox WHEN new.state = 'inflight' BEGIN SELECT RAISE(ABORT, 'секрет'); END"));
    const imperium = await startImperium(h.bb, parts());
    expect(imperium.status().outcome).toBe("ready");
    await vi.waitFor(() => expect(h.logs).toContain("error:Тик диспетчера: ошибок 1"));
    expect(h.logs.join("\n")).not.toContain("секрет");
  });
});

describe("регистрации и наблюдатель (находки 7, 8)", () => {
  it("outcomes.on после закрытия регистрации — отказ", async () => {
    const h = host();
    let outcomes: OperationsContext["outcomes"] | undefined;
    let refused: unknown;
    await startImperium(h.bb, parts({
      participants: [{
        section: "a",
        operations: (ctx) => void (outcomes = ctx.outcomes),
        transports: () => {
          try {
            outcomes!.on("thread.spawn", () => undefined);
          } catch (error) {
            refused = error;
          }
        },
      }],
    }));
    expect((refused as Error).message).toContain("Регистрация закрыта");
  });

  it("исключение наблюдателя не меняет ответ команды; сбой — в журнал без текста исключения", async () => {
    const h = host();
    const seen: { application?: Application } = {};
    await startImperium(h.bb, parts({
      participants: operations(seen),
      effectsRelease: { operation: "test.release", observe: () => { throw new Error("секрет"); } },
    }));
    expect(seen.application!.execute(command("test.release"), OWNER).status).toBe("ok");
    expect(h.logs).toContain("error:Получатель снятия удержания завершился ошибкой: test.release");
    expect(h.logs.join("\n")).not.toContain("секрет");
  });
});

describe("защиты, не покрытые раньше (находка 5)", () => {
  it("отклонённая команда тик не вызывает, исполненная — вызывает", async () => {
    const h = host();
    const seen: { application?: Application; storage?: OperationsContext["storage"] } = {};
    const imperium = await startImperium(h.bb, parts({ participants: operations(seen), effectsRelease: releasing }));
    await imperium.tick();
    seen.storage!.uow.run((tx) => void enqueue(tx, { id: "n1", kind: "thread.stop", effectClass: "idempotent", payload: { threadId: "th1" }, dedupeKey: "dispatch:stop:n1", createdAt: 1, createdBy: "t" }));
    seen.application!.execute(command("test.release"), OWNER);
    await imperium.tick();
    expect(h.calls("threads.stop")).toBe(1);
    seen.storage!.uow.run((tx) => void enqueue(tx, { id: "n2", kind: "thread.stop", effectClass: "idempotent", payload: { threadId: "th1" }, dedupeKey: "dispatch:stop:n2", createdAt: 1, createdBy: "t" }));
    expect(seen.application!.execute(command("test.nothing", "01930000-0000-7000-8000-0000000000ac"), OWNER).status).toBe("rejected");
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(h.calls("threads.stop")).toBe(1);
    seen.application!.execute(command("test.echo", "01930000-0000-7000-8000-0000000000ad"), OWNER);
    await vi.waitFor(() => expect(h.calls("threads.stop")).toBe(2));
  });

  it("безопасный режим после готовности останавливает диспетчер", async () => {
    const h = host();
    const seen: { storage?: OperationsContext["storage"] } = {};
    const imperium = await startImperium(h.bb, parts({ participants: operations(seen) }));
    seen.storage!.safeMode.enter("key_missing");
    expect(await imperium.tick()).toMatchObject({ skipped: "safe_mode" });
  });

  it("status() отдаёт копию объявленных пар", async () => {
    const h = host();
    const imperium = await startImperium(h.bb, parts({
      participants: [...operations(), { section: "c", transports: (ctx) => ctx.declare("rpc", "test.echo") }],
    }));
    (imperium.status().declared as Declaration[]).push({ channel: "cli", operation: "x" });
    expect(imperium.status().declared).toEqual([{ channel: "rpc", operation: "test.echo" }]);
  });

  it("незнакомый канал declare — отказ старта", async () => {
    const h = host();
    const imperium = await startImperium(h.bb, parts({
      participants: [...operations(), { section: "c", transports: (ctx) => ctx.declare("sms" as Transport, "test.echo") }],
    }));
    expect(imperium.status()).toMatchObject({ outcome: "failed", substep: "transports", participant: "c" });
  });

  it("вызову хоста подан предел 20 000 мс: по его истечении исход неизвестен", async () => {
    const h = await seeded((tx) => void tx.run("DELETE FROM outbox WHERE id IN ('q2-send', 'q3-stop')"));
    const seen: { application?: Application } = {};
    await startImperium(h.bb, parts({ participants: operations(seen), effectsRelease: releasing }));
    h.hangSpawn();
    vi.useFakeTimers();
    seen.application!.execute(command("test.release"), OWNER);
    const state = () => h.sql().get<{ state: string }>("SELECT state FROM outbox WHERE id = 'q1-spawn'")!.state;
    await vi.advanceTimersByTimeAsync(19_999);
    expect(state()).toBe("inflight");
    await vi.advanceTimersByTimeAsync(1);
    expect(state()).toBe("unknown");
  });

  it("безопасный режим на старте: safe_mode, обработчики и участки не вызваны, удержание включено", async () => {
    const h = await seeded();
    const version = Math.max(...MIGRATION_DEFS.map((d) => d.version)) + 1;
    const calls: string[] = [];
    const imperium = await startImperium(h.bb, parts({
      registerStorage: (bb, register, quarantine) => {
        const sql = createHostSql(bb.storage);
        const defs = [...MIGRATION_DEFS, { logical: "9999", version, group: "breaking" as const, statements: ["CREATE TABLE probe (x INTEGER)"] }];
        return startStorage({ port: sql.port, host: sql.host, defs, now: () => 0, backup: null, quarantine, register });
      },
      registerHandlers: () => void calls.push("handlers"),
      participants: [{ section: "a", operations: () => void calls.push("operations") }],
    }));
    expect(imperium.status()).toMatchObject({ outcome: "safe_mode", reason: "backup_required", held: true });
    expect([calls, h.calls("threads.stop")]).toEqual([[], 0]);
  });
});

describe("состояние журнала в status() (D750)", () => {
  /** Сохранённая точка проверки без единой записи источника: журнал источника удалён. */
  const tampered = () => seeded((tx) => putMeta(tx, "journal_verified_seq:ghost", '{"hash":"00","seq":1}', { now: 1, createdBy: "seed" }));

  it("цела — ok без кода причины", async () => {
    const h = host();
    const imperium = await startImperium(h.bb, parts());
    expect(imperium.status()).toMatchObject({ outcome: "ready", journal: "ok", journal_reason: null });
  });

  it("порча — down с кодом причины, старт доходит до ready", async () => {
    const h = await tampered();
    const imperium = await startImperium(h.bb, parts());
    expect(imperium.status()).toMatchObject({ outcome: "ready", journal: "down", journal_reason: "tamper_suspected" });
  });

  it("виден и при отказе после проверки журнала", async () => {
    const h = await tampered();
    const imperium = await startImperium(h.bb, parts({ participants: [{ section: "a", operations: () => { throw new Error("x"); } }] }));
    expect(imperium.status()).toMatchObject({ outcome: "failed", journal: "down", journal_reason: "tamper_suspected" });
  });

  it("до проверки не дошли — null", async () => {
    const h = host();
    const imperium = await startImperium(h.bb, parts({ registerStorage: () => { throw new Error("x"); } }));
    expect(imperium.status()).toMatchObject({ outcome: "failed", step: "migrate", journal: null, journal_reason: null });
  });
});

describe("перебор точек выгрузки (T1369-r3)", () => {
  /** Участки, подписка и сверка с ожиданиями: у старта есть все виды точек. */
  function busy() {
    const count = { live: 0 };
    const pause = async () => undefined;
    const over: Partial<ImperiumParts> = {
      participants: [{ section: "a", operations: pause, transports: pause }, { section: "b", operations: pause, transports: pause }],
      registerHandlers: async () => (await pause(), (count.live += 1), () => void (count.live -= 1)),
      reconcile: { attempts: pause, artifacts: pause },
    };
    return { count, over };
  }

  /** Старт, выгрузка в заданной точке и всё, что после неё обязано быть верно. */
  async function unloadedAt(arm: (h: Host, unload: () => void) => void | (() => void)): Promise<{ readonly late: boolean; readonly broken: string[] }> {
    const h = await seeded();
    const { count, over } = busy();
    let done = false;
    let callsAtUnload = -1;
    let late = false;
    let unloading: Promise<void> | undefined;
    let fired = (): void => undefined;
    const reached = new Promise<void>((resolve) => (fired = resolve));
    const hostCalls = () => h.calls("threads.stop") + h.calls("threads.spawn") + h.calls("threads.send");
    const afterCall = arm(h, () => {
      late = done;
      callsAtUnload = hostCalls();
      unloading = h.unload();
      fired();
    });
    const started = startImperium(h.bb, parts(over));
    afterCall?.();
    const imperium = await started;
    done = true;
    await Promise.race([reached, new Promise((resolve) => setTimeout(resolve, 50))]);
    // Точку не достигли: хост всё равно выгружаем, иначе его диспетчер достанется следующему прогону.
    if (unloading === undefined) return h.unload().then(() => ({ late: true, broken: [] }));
    await unloading;
    const broken: string[] = [];
    if ((await imperium.tick()).skipped !== "not_started") broken.push("диспетчер не остановлен");
    await new Promise((resolve) => setTimeout(resolve, 0));
    if (count.live !== 0) broken.push("подписка осталась");
    if (hostCalls() !== callsAtUnload) broken.push("вызов хоста после выгрузки");
    const again = reloaded(h);
    const next = (await startImperium(again.bb, parts())).status();
    if (next.outcome !== "ready") broken.push(`новый старт: ${next.outcome} ${next.reason}`);
    await again.unload();
    return { late, broken };
  }

  const afterMicrotasks = (left: number, act: () => void): void => (left === 0 ? act() : queueMicrotask(() => afterMicrotasks(left - 1, act)));

  it("после любого числа шагов очереди микрозадач", async () => {
    const broken: string[] = [];
    let points = 0;
    for (; points < 2000; points += 1) {
      const result = await unloadedAt((_h, unload) => () => afterMicrotasks(points, unload));
      broken.push(...result.broken.map((line) => `шаг ${points}: ${line}`));
      // Утёкший диспетчер остаётся в процессе и отравил бы следующие точки: останавливаемся на первой поломке.
      if (result.late || broken.length > 0) break;
    }
    expect(broken).toEqual([]);
    expect(points).toBeGreaterThan(20);
  }, 180_000);

  it("до и после ответа каждого обращения к kv", async () => {
    const broken: string[] = [];
    let points = 0;
    for (const side of ["до", "после"] as const) {
      for (let n = 1; n < 50; n += 1) {
        let calls = 0;
        const result = await unloadedAt((h, unload) => {
          const storage = h.bb.storage;
          const kv = storage.kv;
          const at = <T>(run: () => Promise<T>): Promise<T> => {
            if ((calls += 1) !== n) return run();
            if (side === "до") return unload(), run();
            return run().then((value) => (unload(), value));
          };
          (h.bb as unknown as { storage: unknown }).storage = {
            ...storage, kv: { ...kv, get: (key: string) => at(() => kv.get(key)), set: (key: string, value: unknown) => at(() => kv.set(key, value)) },
          };
        });
        if (calls < n) break;
        points += 1;
        broken.push(...result.broken.map((line) => `${side} обращения ${n}: ${line}`));
        if (broken.length > 0) break;
      }
    }
    expect(broken).toEqual([]);
    expect(points).toBeGreaterThan(1);
  }, 180_000);
});

describe("бросившая отписка (T1369-r3)", () => {
  const throwing: ImperiumParts["registerHandlers"] = () => () => {
    throw new Error("секрет");
  };

  it("не мешает остановить диспетчер: выгрузка проходит, новый старт тоже", async () => {
    const h = host();
    const imperium = await startImperium(h.bb, parts({ registerHandlers: throwing }));
    await h.unload();
    expect(await imperium.tick()).toMatchObject({ skipped: "not_started" });
    expect(h.logs).toContain("error:Отписка от событий хоста завершилась ошибкой");
    expect(h.logs.join("\n")).not.toContain("секрет");
    expect((await startImperium(reloaded(h).bb, parts())).status().outcome).toBe("ready");
  });

  it("поздняя отписка бросила: старт не отклоняется, исход — выгрузка", async () => {
    const h = host();
    const stop = barrier();
    const started = startImperium(h.bb, parts({ registerHandlers: async (storage, tick, host) => (await stop.wait(), throwing(storage, tick, host)) }));
    await stop.reached;
    await h.unload();
    stop.open();
    expect((await started).status()).toMatchObject({ outcome: "failed", reason: "step_exception/unloaded" });
    expect(h.logs).toContain("error:Отписка от событий хоста завершилась ошибкой");
  });
});

describe("собственный тик только после ready (проверка (18))", () => {
  const ticksAfter = async (over: Partial<ImperiumParts>) => {
    const h = host();
    dispatcherTicks.count = 0;
    const imperium = await startImperium(h.bb, parts(over));
    await new Promise((resolve) => setTimeout(resolve, 0));
    return [imperium.status().outcome, dispatcherTicks.count];
  };
  const refuse = async () => {
    throw new Error("x");
  };

  it("готовность — один тик", async () => {
    expect(await ticksAfter({})).toEqual(["ready", 1]);
  });

  it("отказ после создания диспетчера — ни одного", async () => {
    expect(await ticksAfter({ reconcile: { attempts: refuse, artifacts: async () => undefined } })).toEqual(["failed", 0]);
    expect(await ticksAfter({ registerHandlers: refuse })).toEqual(["failed", 0]);
  });
});

describe("порча по каждой колонке строки (D748, T1369-r3)", () => {
  // BLOB с байтами «{}»: без проверки типа он читался бы как верное тело.
  const VALUES = { blob: "X'7b7d'", number: "7", text: "'порча'", nothing: "NULL" } as const;
  type Value = keyof typeof VALUES;
  /** Значения, при которых строка порченая; `refused` — значения, которые база не принимает. */
  const COLUMNS: Readonly<Record<string, { readonly damaged: readonly Value[]; readonly refused: readonly Value[] }>> = {
    id: { damaged: ["blob", "nothing"], refused: [] },
    kind: { damaged: ["blob"], refused: ["nothing"] },
    target_node_id: { damaged: ["blob"], refused: [] },
    effect_class: { damaged: [], refused: ["blob", "number", "text", "nothing"] },
    payload_json: { damaged: ["blob", "text"], refused: ["nothing"] },
    dedupe_key: { damaged: ["blob"], refused: ["nothing"] },
    correlation_id: { damaged: ["blob"], refused: [] },
    causation_id: { damaged: ["blob"], refused: [] },
    fence_epoch: { damaged: [], refused: [] },
    fence_attempt: { damaged: [], refused: [] },
    state: { damaged: [], refused: ["blob", "number", "text", "nothing"] },
    attempts: { damaged: ["blob", "text"], refused: ["nothing"] },
    next_at: { damaged: ["blob", "text"], refused: [] },
    last_error: { damaged: [], refused: [] },
    completed_at: { damaged: [], refused: [] },
    created_at: { damaged: [], refused: ["nothing"] },
    updated_at: { damaged: [], refused: ["nothing"] },
    created_by: { damaged: [], refused: ["nothing"] },
  };

  it.each([["X'7b7d'", "x'7b7d'"], ["NULL", "null"]])("порченый идентификатор %s назван «%s»", async (value, name) => {
    const h = await seeded((tx) => void tx.run(`UPDATE outbox SET id = ${value} WHERE id = 'q2-send'`));
    expect((await startImperium(h.bb, parts())).status().unreadable).toEqual([name]);
  });

  it("перечень колонок закрыт", async () => {
    const h = host();
    await startImperium(h.bb, parts());
    expect(h.sql().all<{ name: string }>("SELECT name FROM pragma_table_info('outbox')").map((c) => c.name)).toEqual(Object.keys(COLUMNS));
  });

  it.each(Object.keys(COLUMNS))("%s: старт и status() не падают, порченая строка названа и не исполняется, остальные идут", async (column) => {
    const { damaged, refused } = COLUMNS[column]!;
    for (const value of Object.keys(VALUES) as Value[]) {
      let accepted = true;
      const h = await seeded((tx) => {
        try {
          tx.run(`UPDATE outbox SET ${column} = ${VALUES[value]} WHERE id = 'q3-stop'`);
        } catch {
          accepted = false;
        }
      });
      expect(accepted, value).toBe(!refused.includes(value));
      if (!accepted) continue;
      const seen: { application?: Application } = {};
      const imperium = await startImperium(h.bb, parts({ participants: operations(seen), effectsRelease: releasing }));
      await imperium.tick();
      expect(imperium.status().outcome, value).toBe("ready");
      expect(imperium.status().unreadable, value).toHaveLength(damaged.includes(value) ? 1 : 0);
      if (damaged.includes(value)) {
        // Остановка проходит удержание: перевыданная (dedupe_key) уходит уже здесь.
        expect([imperium.status().pending_held, h.calls("threads.stop")], value).toEqual([["q1-spawn", "q2-send"], column === "dedupe_key" ? 1 : 0]);
      }
      seen.application!.execute(command("test.release"), OWNER);
      await imperium.tick();
      expect([h.calls("threads.spawn"), h.calls("threads.send")], value).toEqual([1, 1]);
      if (damaged.includes(value)) {
        // P3D-05b (D807), «остановка перевыдана по обязательству»: с порченым ключом строка с ним больше не связана.
        const stops = column === "dedupe_key" ? 1 : 0;
        expect([h.calls("threads.stop"), imperium.status().pending_held, imperium.status().pending], value).toEqual([stops, [], 1]);
      }
      await h.unload();
    }
  }, 60_000);
});

describe("обязательство остановки в status() (D810)", () => {
  it("request_stop — отдельным числом: не в pending_held и не в отпечатке, после снятия не выдаётся", async () => {
    const h = await seeded((tx) => void enqueue(tx, {
      id: "q0-parent", kind: "request_stop", effectClass: "idempotent", payload: { task_id: "t1" }, dedupeKey: "request_stop:t1", createdAt: 1, createdBy: "seed",
    }));
    const seen: { application?: Application } = {};
    const imperium = await startImperium(h.bb, parts({ participants: operations(seen), effectsRelease: releasing }));
    await imperium.tick();
    expect(imperium.status()).toMatchObject({ pending: 3, stop_requests: 1, pending_held: ["q1-spawn", "q2-send"] });
    // sha256 канонического JSON ["q1-spawn","q2-send"]
    expect(imperium.status().pending_hash).toBe("6c52e5a8510341a550e9933fd372946f38ebbf1c3c501347c4daa5885bd83760");
    seen.application!.execute(command("test.release"), OWNER);
    await imperium.tick();
    expect(imperium.status()).toMatchObject({ held: false, pending: 1, stop_requests: 1, pending_held: [] });
  });
});

it("намерение Империума остановить дубликат не трогает главный тред", async () => {
  const h = await seeded(tx => {
    tx.run(`INSERT INTO pipeline_run (campaign_id,pipeline_id,branch,state,main_thread,created_at,updated_at,created_by)
      VALUES ('c1','test','main','stopped','th-main',1,1,'seed')`);
    tx.run(`INSERT INTO remote_dispatch (dispatch_id,cluster_id,assignment_id,attempt_id,epoch,fence_epoch,fence_attempt,correlation_id,payload_hash,side,state,created_at,updated_at,created_by)
      VALUES ('d1','c','as1','a1',4,4,1,'launch','h','executor','unknown',1,1,'seed')`);
    tx.run("UPDATE outbox SET dedupe_key = 'dispatch:spawn:d1', state = 'done' WHERE id = 'q1-spawn'");
    enqueue(tx, { id: "stop-duplicate", kind: "thread.stop", effectClass: "idempotent", payload: { threadId: "th-main" },
      dedupeKey: "dispatch:stop:d1:th-main", correlationId: "launch", createdAt: 1, createdBy: "seed",
      origin: { kind: "internal", step: "fence_duplicate", nodeId: tx.get<{ value: string }>("SELECT value FROM meta WHERE key = 'node_id'")!.value } });
  });
  const seen: { application?: Application } = {};
  const imperium = await startImperium(h.bb, parts({ participants: operations(seen), effectsRelease: releasing }));
  expect(seen.application!.execute(command("test.release"), OWNER).status).toBe("ok");
  await vi.waitFor(async () => {
    await imperium.tick();
    expect(h.sql().get("SELECT state FROM outbox WHERE id = 'stop-duplicate'")).toEqual({ state: "done" });
  });
  expect(h.calls("threads.stop", "th-main")).toBe(0);
  expect(h.sql().get("SELECT status FROM question WHERE id = 'question:binding_conflict:d1'")).toEqual({ status: "open" });
});
