// P3D-01: цикл исполнения намерений outbox. Двойник порта потоков считает вызовы; ожидания — литералы из карточки и ADR-0003 §2.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { spawnPace } from "./spawn-pace.ts";
import { createTestStorage, type TestStorage } from "../../../../tests/support/sqlite-port.ts";
import { adapterError, type AdapterResult, type FederationOut, type ThreadsPort } from "../../ports/index.ts";
import { runMigrations } from "../../storage/migrate.ts";
import { MIGRATION_DEFS } from "../../storage/migrations/index.ts";
import { createOutboxRepository, enqueue, openIntentIds, type EffectClass, type OutboxIntent } from "../../storage/outbox.ts";
import { createUnitOfWork, type UnitOfWork } from "../../storage/unit-of-work.ts";
import { createDispatcher, DispatcherAlreadyRunning, type Dispatcher } from "./dispatcher.ts";
import { createOpsKit, type Kit } from "../../../../tests/support/ops-kit.ts";
import { requestStop } from "../stop/request-stop.ts";
import { createEffectHold } from "./effect-hold.ts";

let st: TestStorage;
let uow: UnitOfWork;
let now: number;
let ready: boolean;
let mode: string | null;
let live: Dispatcher | undefined;
const calls: string[] = [];
let script: Record<string, () => Promise<AdapterResult<unknown>>>;

const SPAWN_PAYLOAD = {
  projectId: "p1", prompt: "сделай", providerId: "claude-code", model: "claude-sonnet-5-5", environment: { type: "project-default" }, title: "t",
  metadata: { clusterId: "c", dispatchId: "d1", assignmentId: "a", attemptId: "at", epoch: 1, fence: 1, payloadHash: "h" },
};
const okThread = { id: "th1" };

const threads = {
  spawnThread: async (r: unknown) => ((calls.push(`spawn`), void r), script["spawn"]?.() ?? { ok: true, value: okThread }),
  sendToThread: async (r: { text: string }) => (calls.push(`send:${r.text}`), script["send"]?.() ?? { ok: true, value: { delivery: "sent", messageSequence: 1 } }),
  stopThread: async () => (calls.push("stop"), script["stop"]?.() ?? { ok: true, value: { status: "stopping" } }),
  archiveThread: async () => (calls.push("archive"), script["archive"]?.() ?? { ok: true, value: { archived: true } }),
  getThread: async () => (calls.push("get"), script["get"]?.() ?? { ok: true, value: okThread }),
} as unknown as ThreadsPort;
const federation: FederationOut = {
  sendToNode: async (n) => {
    calls.push(`node:${n}`);
    return { ok: true, value: { delivered: true } };
  },
};

const mk = (extra: Partial<Parameters<typeof createDispatcher>[0]> = {}): Dispatcher => {
  live = createDispatcher({ recoverStops: () => undefined,
    uow, outbox: createOutboxRepository(uow), clock: { now: () => now }, threads, federation,
    isReady: () => ready, safeMode: () => mode as never, ...extra,
  });
  return live;
};
const put = (over: Partial<OutboxIntent> & { effectClass: EffectClass; kind: string }) =>
  expect(uow.run((tx) => enqueue(tx, { id: over.id ?? "o1", payload: SPAWN_PAYLOAD, dedupeKey: `dk-${over.id ?? "o1"}`, createdAt: 1, createdBy: "t", ...over }))).toMatchObject({ ok: true });
const row = (id = "o1") => st.port.get<{ state: string; attempts: number; next_at: number | null; last_error: string | null }>("SELECT state, attempts, next_at, last_error FROM outbox WHERE id = ?", [id]);

beforeEach(() => {
  st = createTestStorage();
  expect(runMigrations({ holdBreaking: false, port: st.port, host: st.host, defs: MIGRATION_DEFS, now: () => 0 }).ok).toBe(true);
  uow = createUnitOfWork(st.port, () => null);
  now = 10_000; ready = true; mode = null; calls.length = 0; script = {}; live = undefined;
});
afterEach(() => { live?.stop(); st.close(); });

describe("темп пусков", () => {
  it("двадцатая выдача исчерпала темп: шестой пуск будит таймер", async () => {
    for (let i = 0; i < 15; i++) put({ id: `a-stop-${i}`, kind: "thread.stop", effectClass: "idempotent", payload: { threadId: "th" } });
    for (let i = 1; i <= 6; i++) put({ id: `b-spawn-${i}`, kind: "thread.spawn", effectClass: "mutating" });
    const deferred: { delay: number; run: () => void }[] = [];
    const d = mk({ pace: spawnPace(() => now), defer: (delay, run) => void deferred.push({ delay, run }) });
    d.start();
    expect(await d.tick()).toMatchObject({ claimed: 20, done: 20 });
    expect(row("b-spawn-6")).toMatchObject({ state: "pending", attempts: 0 });
    expect(deferred.map(({ delay }) => delay)).toEqual([5_000]);
    now = 15_000;
    deferred[0]!.run();
    await vi.waitFor(() => expect(row("b-spawn-6")).toMatchObject({ state: "done", attempts: 1 }));
    expect(deferred).toHaveLength(1);
  });

  it("не больше пяти пусков за 5 с; прочие намерения не ждут; разбор остатка назначается сам", async () => {
    for (let i = 10; i < 22; i += 1) put({ id: `s${i}`, kind: "thread.spawn", effectClass: "mutating" });
    put({ id: "z-stop", kind: "thread.stop", effectClass: "idempotent", payload: { threadId: "th" } });
    const deferred: { delay: number; run: () => void }[] = [];
    const d = mk({ pace: spawnPace(() => now), defer: (delay, run) => void deferred.push({ delay, run }) });
    d.start();
    const sent = () => st.port.all("SELECT 1 FROM outbox WHERE kind = 'thread.spawn' AND state = 'done'").length;
    expect(await d.tick()).toMatchObject({ claimed: 6, done: 6 });
    expect([sent(), row("z-stop")!.state, deferred.map((one) => one.delay)]).toEqual([5, "done", [5_000]]);
    // Разбор по событию раньше срока новых пусков не даёт и второго таймера не заводит.
    now += 4_999;
    expect(await d.tick()).toMatchObject({ claimed: 0 });
    expect(deferred).toHaveLength(1);
    now += 1;
    deferred[0]!.run();
    await vi.waitFor(() => expect([sent(), deferred.length]).toEqual([10, 2]));
    now += 5_000;
    deferred[1]!.run();
    await vi.waitFor(() => expect(sent()).toBe(12));
    expect(deferred).toHaveLength(2);
  });
});

describe("ворота tick", () => {
  it("до start(), до ready и в безопасном режиме tick() ничего не берёт и не вызывает", async () => {
    put({ kind: "thread.spawn", effectClass: "mutating" });
    const d = mk();
    expect(await d.tick()).toMatchObject({ skipped: "not_started", claimed: 0 });
    d.start();
    ready = false;
    expect(await d.tick()).toMatchObject({ skipped: "not_ready", claimed: 0 });
    ready = true; mode = "db_rollback_detected";
    expect(await d.tick()).toMatchObject({ skipped: "safe_mode", claimed: 0 });
    expect(calls).toEqual([]);
    expect(row()?.state).toBe("pending");
    mode = null;
    expect(await d.tick()).toMatchObject({ claimed: 1, done: 1 });
    expect(calls).toEqual(["spawn"]);
  });

  it("второй start() — dispatcher_already_running, у той же и у другой копии; после stop() можно снова", () => {
    const a = mk();
    a.start();
    expect(() => a.start()).toThrow(DispatcherAlreadyRunning);
    const b = createDispatcher({ recoverStops: () => undefined, uow, outbox: createOutboxRepository(uow), clock: { now: () => now }, threads, federation, isReady: () => ready, safeMode: () => null });
    expect(() => b.start()).toThrowError(expect.objectContaining({ code: "dispatcher_already_running" }));
    a.stop();
    b.start();
    b.stop();
  });
});

describe("исход вызова", () => {
  it("определённый успех → done; результат отдан onOutcome", async () => {
    put({ kind: "thread.spawn", effectClass: "mutating" });
    const seen: string[] = [];
    const d = mk({ onOutcome: (r, o) => void seen.push(`${r.id}:${o.status}`) });
    d.start();
    expect(await d.tick()).toMatchObject({ claimed: 1, done: 1, failed: 0, unknown: 0 });
    expect(row()).toMatchObject({ state: "done", attempts: 1 });
    expect(seen).toEqual(["o1:done"]);
  });

  it("AdapterRejected → failed, повторов нет", async () => {
    put({ kind: "thread.spawn", effectClass: "mutating" });
    script["spawn"] = async () => ({ ok: false, error: adapterError("AdapterRejected", "нет модели", { beforeCreation: true, reason: "dispatch_hook_failed" }) });
    const d = mk(); d.start();
    expect(await d.tick()).toMatchObject({ failed: 1 });
    expect(row()).toMatchObject({ state: "failed", last_error: "AdapterRejected: нет модели" });
    await d.tick(); await d.tick();
    expect(calls).toEqual(["spawn"]);
  });

  it("после обычного отказа диспетчер читает только id намерения", async () => {
    put({ kind: "thread.spawn", effectClass: "mutating" });
    const readAfterCall: PropertyKey[] = [];
    let called = false;
    script["spawn"] = async () => {
      called = true;
      return { ok: false, error: adapterError("AdapterRejected", "отказ") };
    };
    const outbox = createOutboxRepository(uow);
    const d = mk({ outbox: { ...outbox, claim: (...args) => {
      const result = outbox.claim(...args);
      if (!result.ok) return result;
      return { ok: true, value: result.value.map((claimed) => new Proxy(claimed, {
        get(target, key, receiver) {
          if (called) readAfterCall.push(key);
          return Reflect.get(target, key, receiver);
        },
      })) };
    } } });
    d.start();
    expect(await d.tick()).toMatchObject({ failed: 1 });
    expect(readAfterCall).toEqual(["id"]);
    expect(row()).toMatchObject({ state: "failed", last_error: "AdapterRejected: отказ" });
  });

  it.each(["", "другая-заявка"])("обычный архив игнорирует лишнее поле campaignId=%j", async (campaignId) => {
    put({ kind: "thread.archive", effectClass: "idempotent", payload: { threadId: "th1", campaignId } });
    const sent: unknown[] = [];
    const d = mk({ threads: { ...threads, archiveThread: async (request) => {
      sent.push(request);
      return { ok: true, value: { archived: true } };
    } } });
    d.start();
    expect(await d.tick()).toMatchObject({ done: 1 });
    expect(sent).toEqual([{ threadId: "th1" }]);
  });

  it("неопределённый исход mutating (таймаут и исключение) → unknown; spawn вызван один раз после трёх tick()", async () => {
    put({ kind: "thread.spawn", effectClass: "mutating" });
    put({ id: "o2", kind: "thread.send", effectClass: "mutating", payload: { threadId: "th1", text: "привет" } });
    script["spawn"] = async () => ({ ok: false, error: adapterError("AdapterUnknownOutcome", "таймаут") });
    script["send"] = async () => { throw new Error("обрыв"); };
    const d = mk(); d.start();
    expect(await d.tick()).toMatchObject({ claimed: 2, unknown: 2 });
    await d.tick(); await d.tick();
    expect(calls.filter((c) => c === "spawn")).toHaveLength(1);
    expect(calls.filter((c) => c.startsWith("send:"))).toHaveLength(1);
    expect(row()?.state).toBe("unknown");
    expect(row("o2")).toMatchObject({ state: "unknown", last_error: "Error: обрыв" });
  });
});

describe("повтор read и idempotent", () => {
  it("read при таймауте возвращается в pending и повторяется", async () => {
    put({ kind: "thread.get", effectClass: "read", payload: { threadId: "th1" } });
    script["get"] = async () => ({ ok: false, error: adapterError("AdapterTimeout", "долго") });
    const d = mk({ retryPolicy: () => ({ maxAttempts: 3, backoffMs: [0] }) }); d.start();
    expect(await d.tick()).toMatchObject({ retried: 1 });
    expect(row()?.state).toBe("pending");
    script["get"] = async () => ({ ok: true, value: okThread });
    expect(row()?.next_at).toBe(10_001); // нулевая задержка → не раньше следующей мс, в этом же tick() строка заново не берётся
    now = 10_001;
    expect(await d.tick()).toMatchObject({ done: 1 });
    expect(calls).toEqual(["get", "get"]);
    expect(row()).toMatchObject({ state: "done", attempts: 2 });
  });

  it("idempotent: next_at на трёх неудачах = now + 1000, now + 2000, now + 4000 (политика 1000/2000/4000), затем failed", async () => {
    put({ kind: "thread.stop", effectClass: "idempotent", payload: { threadId: "th1" } });
    script["stop"] = async () => ({ ok: false, error: adapterError("AdapterUnavailable", "хост недоступен") });
    const d = mk({ retryPolicy: () => ({ maxAttempts: 4, backoffMs: [1000, 2000, 4000] }) }); d.start();
    const seen: (number | null | undefined)[] = [];
    for (const t of [10_000, 11_000, 13_000]) {
      now = t;
      await d.tick();
      seen.push(row()?.next_at);
    }
    expect(seen).toEqual([11_000, 13_000, 17_000]);
    now = 16_999;
    expect(await d.tick()).toMatchObject({ claimed: 0 });
    now = 17_000;
    expect(await d.tick()).toMatchObject({ failed: 1 });
    expect(row()).toMatchObject({ state: "failed", attempts: 4, last_error: "retries_exhausted: AdapterUnavailable: хост недоступен" });
    expect(calls).toHaveLength(4);
  });
});

describe("только через outbox (T123)", () => {
  it("без записи намерения tick() не вызывает хост; с записью — ровно один stop и один archive", async () => {
    const d = mk(); d.start();
    await d.tick();
    expect(calls).toEqual([]);
    put({ id: "s", kind: "thread.stop", effectClass: "idempotent", payload: { threadId: "th1" } });
    put({ id: "a", kind: "thread.archive", effectClass: "idempotent", payload: { threadId: "th1" } });
    await d.tick(); await d.tick();
    expect(calls.sort()).toEqual(["archive", "stop"]);
  });

  it("send идёт с маркером ⟦imperium:msg:<outbox.id>⟧, node.send — на узел из строки", async () => {
    put({ id: "m1", kind: "thread.send", effectClass: "mutating", payload: { threadId: "th1", text: "шаг" } });
    put({ id: "n1", kind: "node.send", effectClass: "mutating", targetNodeId: "node-7", payload: { envelope: { kind: "k", payload: "{}" } } });
    const d = mk(); d.start();
    await d.tick();
    expect(calls.sort()).toEqual(["node:node-7", "send:шаг\n⟦imperium:msg:m1⟧"]);
  });
});

describe("отказ без вызова хоста", () => {
  it("неизвестный вид, чужой класс эффекта и негодный payload → failed, портов не касаемся", async () => {
    put({ id: "u", kind: "что-то.чужое", effectClass: "mutating" });
    put({ id: "c", kind: "thread.spawn", effectClass: "read" });
    put({ id: "p", kind: "thread.send", effectClass: "mutating", payload: { threadId: "" } });
    const d = mk(); d.start();
    expect(await d.tick()).toMatchObject({ claimed: 3, failed: 3 });
    expect(calls).toEqual([]);
    expect([row("u")?.last_error, row("c")?.last_error, row("p")?.last_error]).toEqual(["unknown_kind", "effect_class_mismatch", "payload_invalid"]);
  });
});

describe("R-02: определённый отказ до вызова хоста", () => {
  it("текст с готовым маркером → failed, хост не вызывается", async () => {
    put({ id: "m", kind: "thread.send", effectClass: "mutating", payload: { threadId: "th1", text: "уже ⟦imperium:msg:x⟧ есть" } });
    const d = mk(); d.start();
    expect(await d.tick()).toMatchObject({ claimed: 1, failed: 1, unknown: 0 });
    expect(calls).toEqual([]);
    expect(row("m")).toMatchObject({ state: "failed", last_error: "message_marker_present" });
  });
});

describe("R-05: ворота перед каждым намерением", () => {
  it("безопасный режим включился после первой строки → вторая не взята, остаётся pending, вызовов 1", async () => {
    put({ id: "a", kind: "thread.stop", effectClass: "idempotent", payload: { threadId: "th1" } });
    put({ id: "b", kind: "thread.archive", effectClass: "idempotent", payload: { threadId: "th1" }, dedupeKey: "dk-b" });
    script["stop"] = async () => { mode = "db_rollback_detected"; return { ok: true, value: { status: "stopping" } }; };
    const d = mk(); d.start();
    expect(await d.tick()).toMatchObject({ claimed: 1, done: 1 });
    expect(calls).toEqual(["stop"]);
    expect([row("a")?.state, row("b")?.state]).toEqual(["done", "pending"]);
  });

  it("stop() посреди пакета: следующая строка не берётся", async () => {
    put({ id: "a", kind: "thread.stop", effectClass: "idempotent", payload: { threadId: "th1" } });
    put({ id: "b", kind: "thread.archive", effectClass: "idempotent", payload: { threadId: "th1" } });
    const d = mk(); d.start();
    script["stop"] = async () => { d.stop(); return { ok: true, value: { status: "stopping" } }; };
    await d.tick();
    expect(calls).toEqual(["stop"]);
    expect(row("b")?.state).toBe("pending");
  });
});

describe("R-06: сбой на одной строке", () => {
  it("бросающая политика: tick() не бросает, errors содержит литерал, следующая строка не взята", async () => {
    put({ id: "a", kind: "thread.stop", effectClass: "idempotent", payload: { threadId: "th1" } });
    put({ id: "b", kind: "thread.archive", effectClass: "idempotent", payload: { threadId: "th1" } });
    script["stop"] = async () => ({ ok: false, error: adapterError("AdapterUnavailable", "хост недоступен") });
    const d = mk({ retryPolicy: () => { throw new Error("db"); } }); d.start();
    const r = await d.tick();
    expect(r.errors).toEqual(["a: transition: Error: db"]);
    expect(calls).toEqual(["stop"]);
    expect(row("b")?.state).toBe("pending");
  });
});

describe("R-08: onOutcome не видит непрописанный переход", () => {
  it("отказ записи markDone → onOutcome не вызван, ошибка в errors", async () => {
    put({ kind: "thread.stop", effectClass: "idempotent", payload: { threadId: "th1" } });
    script["stop"] = async () => { st.port.run("UPDATE outbox SET state = 'cancelled' WHERE id = 'o1'"); return { ok: true, value: { status: "stopping" } }; };
    const seen: string[] = [];
    const d = mk({ onOutcome: (r) => void seen.push(r.id) }); d.start();
    const r = await d.tick();
    expect(r.errors).toEqual(["o1: markDone: invalid_argument/illegal_transition"]);
    expect(seen).toEqual([]);
  });
});

describe("R-12: параллельный tick", () => {
  it("два tick() без await: один пропущен как tick_in_progress, вызовов хоста 1", async () => {
    put({ kind: "thread.spawn", effectClass: "mutating" });
    const d = mk(); d.start();
    const [a, b] = await Promise.all([d.tick(), d.tick()]);
    expect([a.skipped, b.skipped]).toEqual([undefined, "tick_in_progress"]);
    expect(calls).toEqual(["spawn"]);
  });
});

describe("QA-T224-02: одновременные tick не удваивают и не теряют намерение", () => {
  it("три tick() без await на двух намерениях: каждое исполнено ровно раз и дошло до done; повторный tick пуст", async () => {
    put({ id: "a", kind: "thread.stop", effectClass: "idempotent", payload: { threadId: "th1" } });
    put({ id: "b", kind: "thread.spawn", effectClass: "mutating" });
    const d = mk(); d.start();
    const rs = await Promise.all([d.tick(), d.tick(), d.tick()]);
    expect(rs.map((r) => r.skipped)).toEqual([undefined, "tick_in_progress", "tick_in_progress"]);
    expect(rs.reduce((n, r) => n + r.claimed, 0)).toBe(2);
    expect(calls.sort()).toEqual(["spawn", "stop"]);
    expect([row("a")?.state, row("b")?.state]).toEqual(["done", "done"]);
    expect(await d.tick()).toMatchObject({ claimed: 0 });
    expect(calls).toHaveLength(2);
  });
});

describe("N4: callTimeoutMs (ADR-0003 §2 «Политика диспетчера»)", () => {
  const base = { recoverStops: () => undefined, uow: undefined as unknown as UnitOfWork, outbox: undefined as never, clock: { now: () => 1 }, threads, federation, isReady: () => true, safeMode: () => null };
  it("значение меньше 1000 мс отвергается ошибкой invalid_call_timeout; 999 — литерал", () => {
    for (const bad of [999, 0, -1, 1.5, Number.NaN]) {
      expect(() => createDispatcher({ ...base, callTimeoutMs: bad }), String(bad)).toThrowError(expect.objectContaining({ code: "invalid_call_timeout" }));
    }
  });
  it("1000 и 20000 допустимы и доходят до адаптера как timeoutMs", async () => {
    expect(() => createDispatcher({ ...base, callTimeoutMs: 1000 })).not.toThrow();
    put({ kind: "thread.stop", effectClass: "idempotent", payload: { threadId: "th1" } });
    const seen: unknown[] = [];
    const spy = { ...threads, stopThread: async (_r: unknown, o: unknown) => (seen.push(o), { ok: true as const, value: { status: "stopping" as const } }) } as unknown as ThreadsPort;
    const d = mk({ threads: spy, callTimeoutMs: 20_000 }); d.start();
    await d.tick();
    expect(seen).toEqual([{ timeoutMs: 20_000 }]);
  });
});

describe("удержание эффектов (P3D-01c)", () => {
  const stopped = () => {
    const kit = createOpsKit();
    kit.seedCampaign("c1");
    kit.seedTask("t", { phase: "work" });
    kit.seedAttempt("t", "a", "running");
    kit.st.port.run("UPDATE execution_attempt SET thread_node_id='node-2', thread_id='th'");
    return kit;
  };
  const spawns = (kit: Kit, count: number) => {
    for (let n = 0; n < count; n += 1) {
      const id = `s${String(n).padStart(2, "0")}`;
      expect(kit.uow.run((tx) => enqueue(tx, { id, kind: "thread.spawn", effectClass: "mutating", payload: SPAWN_PAYLOAD, dedupeKey: `dispatch:${id}`, createdAt: 1, createdBy: "t" }))).toMatchObject({ ok: true });
    }
  };
  const build = (kit: Kit, held: ReturnType<typeof createEffectHold>) => {
    live = createDispatcher({ recoverStops: () => undefined,
      uow: kit.uow, outbox: createOutboxRepository(kit.uow), clock: { now: () => 10_000 }, threads, federation,
      isReady: () => true, safeMode: () => null, held: held.holds,
    });
    live.start();
    return live;
  };

  it("25 удержанных запусков раньше по порядку не заслоняют остановку: один tick исполняет её, запусков 0", async () => {
    const kit = stopped();
    spawns(kit, 25);
    expect(kit.uow.run((tx) => requestStop(tx, { nodeId: "node-2", clock: { now: () => 10_000 }, newId: () => "stop-1" }, "a", { kind: "internal", step: "test" }))).toMatchObject({ ok: true });
    const hold = createEffectHold();
    const d = build(kit, hold);
    expect(await d.tick()).toMatchObject({ claimed: 1, done: 1, failed: 0, errors: [] });
    expect(calls).toEqual(["stop"]);
    expect(kit.rows("SELECT state, attempts, COUNT(*) AS n FROM outbox WHERE kind='thread.spawn' GROUP BY state, attempts")).toEqual([{ state: "pending", attempts: 0, n: 25 }]);
    d.stop();
    kit.close();
  });

  it("строка неизвестного вида удержана и остаётся pending; после release берётся", async () => {
    const hold = createEffectHold();
    put({ id: "r1", kind: "thread.rename", effectClass: "idempotent", dedupeKey: "attempt.stop:x" });
    const d = mk({ held: hold.holds }); d.start();
    expect(await d.tick()).toMatchObject({ claimed: 0 });
    expect(row("r1")).toMatchObject({ state: "pending", attempts: 0 });
    hold.release();
    expect(await d.tick()).toMatchObject({ claimed: 1, failed: 1 });
    expect(calls).toEqual([]);
  });
});

// Ревью hot3, находка 4: повторяется только напоминание и только после отказа самого вызова.
describe("напоминание надзора и определённый отказ", () => {
  const send = (id: string, dedupeKey: string, text = "шаг") => put({ id, kind: "thread.send", effectClass: "mutating", payload: { threadId: "th1", text }, dedupeKey });
  const refused = async () => ({ ok: false as const, error: adapterError("AdapterRejected", "host rejected the request: 409 conflict") });

  it("не взятая до старта строка после нынешнего отказа повторяется при включённом удержании", async () => {
    send("r", "watch.remind:at:r");
    const hold = createEffectHold();
    hold.inherit(uow.read(openIntentIds));
    hold.reconciled();
    const d = mk({ held: hold.holds });
    script["send"] = refused;
    d.start();
    expect(await d.tick()).toMatchObject({ claimed: 1, retried: 1 });
    expect(row("r")).toMatchObject({ state: "pending", attempts: 1, next_at: 11_000 });
    delete script["send"];
    now = 11_000;
    expect(await d.tick()).toMatchObject({ claimed: 1, done: 1 });
    expect(row("r")).toMatchObject({ state: "done", attempts: 2 });
  });

  it("отказ вызова: напоминание возвращается в очередь, обычное сообщение — отказ; пять выдач и конец", async () => {
    script["send"] = refused;
    send("r", "watch.remind:at:r");
    send("s", "watch.send:s");
    const d = mk(); d.start();
    expect(await d.tick()).toMatchObject({ claimed: 2, retried: 1, failed: 1, unknown: 0 });
    expect(row("r")).toMatchObject({ state: "pending", attempts: 1, next_at: 11_000 });
    expect(row("s")?.state).toBe("failed");
    for (let no = 2; no <= 5; no++) { now += 60_000; await d.tick(); }
    expect(row("r")).toMatchObject({ state: "failed", attempts: 5 });
  });

  it("отказ до вызова host повтора не даёт", async () => {
    send("m", "watch.remind:at:m", "уже ⟦imperium:msg:x⟧ есть");
    const d = mk(); d.start();
    expect(await d.tick()).toMatchObject({ claimed: 1, failed: 1, retried: 0 });
    expect(row("m")?.state).toBe("failed");
  });
});

it("делит восемь секунд подготовки между пусками и пропускает остановку вперёд", async () => {
  for (const id of ["a", "b", "c"]) put({ id, kind: "thread.spawn", effectClass: "mutating" });
  put({ id: "z", kind: "thread.stop", effectClass: "idempotent", payload: { threadId: "other" } });
  const budgets: (number | undefined)[] = [];
  const spawnThread: ThreadsPort["spawnThread"] = async (_request, options) => {
    budgets.push(options?.toolsetBudget?.());
    options?.onToolsetPreparation?.(true);
    await Promise.resolve();
    calls.push("spawn");
    options?.onToolsetPreparation?.(false);
    now += 5_500;
    return { ok: true, value: okThread as never };
  };
  const d = mk({ spawnClaimAtCall: true, threads: { ...threads, spawnThread } });
  d.start();
  await d.tick();
  expect(budgets).toEqual([8_000, 2_500, 0]);
  expect(calls).toEqual(["stop", "spawn", "spawn", "spawn"]);
  expect(row("z")?.state).toBe("done");
});

it("занятая локальная копия возвращает пуск в очередь без сверки треда", async () => {
  put({ kind: "thread.spawn", effectClass: "mutating" });
  script.spawn = async () => ({ ok: false, error: adapterError("AdapterUnavailable", "toolset_busy", { beforeCreation: true }) });
  const d = mk();
  d.start();
  expect(await d.tick()).toMatchObject({ unknown: 0, failed: 0, retried: 1 });
  expect(row()).toMatchObject({ state: "pending", next_at: 11_000 });
});

it("остановка, пришедшая во время подготовки, исполняется до её ответа", async () => {
  put({ id: "spawn", kind: "thread.spawn", effectClass: "mutating" });
  let preparing!: () => void;
  let continueSpawn!: () => void;
  const entered = new Promise<void>(resolve => { preparing = resolve; });
  const held = new Promise<void>(resolve => { continueSpawn = resolve; });
  const spawnThread: ThreadsPort["spawnThread"] = async (_request, options) => {
    options?.onToolsetPreparation?.(true);
    preparing();
    await held;
    options?.onToolsetPreparation?.(false);
    return { ok: true, value: okThread as never };
  };
  const d = mk({ spawnClaimAtCall: true, threads: { ...threads, spawnThread } });
  d.start();
  const running = d.tick();
  await entered;
  try {
    put({ id: "stop", kind: "thread.stop", effectClass: "idempotent", payload: { threadId: "other" } });
    expect(await d.stopsWhilePreparing()).toMatchObject({ done: 1 });
    expect(row("stop")?.state).toBe("done");
    expect(row("spawn")?.state).toBe("pending");
  } finally { continueSpawn(); await running; }
});

it("ждущие машину пуски не закрывают очередь пуску на доступной машине", async () => {
  for (let n = 1; n <= 25; n += 1) put({ id: `a${String(n).padStart(2, "0")}`, kind: "thread.spawn", effectClass: "mutating" });
  put({ id: "b", kind: "thread.spawn", effectClass: "mutating" });
  let n = 0;
  const spawnThread: ThreadsPort["spawnThread"] = async (_request, options) => {
    n += 1;
    if (n <= 25) return { ok: false, error: adapterError("AdapterUnavailable", "toolset_busy", { beforeCreation: true }) };
    expect(options?.refuseAfterPreparation?.()).toBeUndefined();
    return { ok: true, value: okThread as never };
  };
  const d = mk({ spawnClaimAtCall: true, threads: { ...threads, spawnThread } });
  d.start();
  await d.tick();
  expect(row("b")?.state).toBe("done");
});

it("долгая сверка повтора не задерживает пуск другой карточки", async () => {
  put({ id: "a-repeat", kind: "thread.spawn", effectClass: "mutating" });
  put({ id: "b-ordinary", kind: "thread.spawn", effectClass: "mutating", payload: { ...SPAWN_PAYLOAD, title: "Справка API" } });
  let finish!: (verdict: () => undefined) => void;
  const waiting = new Promise<() => undefined>(resolve => { finish = resolve; });
  const queued: (() => void)[] = [];
  const d = mk({
    spawnClaimAtCall: true, repeatSpawn: intent => intent.id === "a-repeat" ? () => waiting : undefined,
    defer: (_delay, run) => { queued.push(run); },
    threads: { ...threads, async spawnThread(request, options) {
      const refusal = options?.refuseAfterPreparation?.();
      if (refusal) return { ok: false, error: adapterError("AdapterRejected", refusal, { beforeCreation: true }) };
      return threads.spawnThread(request);
    } },
  });
  d.start();
  expect(await d.tick()).toMatchObject({ done: 1 });
  expect(row("a-repeat")).toMatchObject({ state: "pending", attempts: 0 });
  expect(row("b-ordinary")).toMatchObject({ state: "done", attempts: 1 });
  finish(() => undefined);
  await vi.waitFor(() => expect(queued).toHaveLength(1));
  queued[0]!();
  await vi.waitFor(() => expect(row("a-repeat")).toMatchObject({ state: "done", attempts: 1 }));
});
