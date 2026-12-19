// P3D-02: последовательность spawn (ADR-0005 §1 п.3–6) поверх настоящего диспетчера P3D-01 и хранилища в памяти.
// Хост — двойник, считающий вызовы; он читает БД внутри вызова. Ожидания — литералы из карточки и ADR-0005.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createTestStorage, type TestStorage } from "../../../../tests/support/sqlite-port.ts";
import { adapterError, type AdapterResult, type ThreadSnapshot, type ThreadsPort } from "../../ports/index.ts";
import { runMigrations } from "../../storage/migrate.ts";
import { MIGRATION_DEFS } from "../../storage/migrations/index.ts";
import { createOutboxRepository } from "../../storage/outbox.ts";
import { createUnitOfWork, type UnitOfWork } from "../../storage/unit-of-work.ts";
import { createDispatcher, type Dispatcher } from "../dispatcher/dispatcher.ts";
import { spawnPayloadHash } from "./payload-hash.ts";
import { bindObservedThread, registerDispatch, type DispatchDeps } from "./registry.ts";
import { createSpawnOutcomeHandler, recoverSpawningDispatches, runSpawn } from "./spawn-flow.ts";
import { createOutboxRepository as outboxRepo } from "../../storage/outbox.ts";

let st: TestStorage;
let uow: UnitOfWork;
let deps: DispatchDeps;
let seq: number;
let live: Dispatcher | undefined;
const calls: string[] = [];
const seenInCall: string[] = [];
let reply: () => AdapterResult<ThreadSnapshot>;

const REQUEST = { projectId: "p1", prompt: "сделай", providerId: "claude-code", model: "claude-sonnet-5-5", environment: { type: "project-default" as const }, title: "t" };
const HASH = spawnPayloadHash(REQUEST);
const META = { clusterId: "c1", dispatchId: "d1", assignmentId: "as1", attemptId: "at1", epoch: 3, fence: 1, payloadHash: HASH };
const FULL = { ...REQUEST, metadata: META };
const snap = (over: Partial<ThreadSnapshot> = {}): ThreadSnapshot => ({
  id: "th1", projectId: "p1", parentThreadId: null, lifecycleOwnerThreadId: null, providerId: "claude-code", model: "claude-sonnet-5-5", status: "starting",
  failedTurn: null, title: "t", visibility: "visible", environmentId: null, archivedAt: null, deletedAt: null, imperium: { state: "dispatch", value: META }, ...over,
});

const threads = {
  spawnThread: async () => {
    calls.push("spawn");
    seenInCall.push(st.port.get<{ state: string }>("SELECT state FROM remote_dispatch WHERE dispatch_id = 'd1'")?.state ?? "нет строки");
    return reply();
  },
  stopThread: async () => (calls.push("stop"), { ok: true, value: { status: "stopping" } }),
} as unknown as ThreadsPort;

const row = () => st.port.get<{ state: string; thread_id: string | null; thread_node_id: string | null; rev: number; last_error_code: string | null }>(
  "SELECT state, thread_id, thread_node_id, rev, last_error_code FROM remote_dispatch WHERE dispatch_id = 'd1'",
);
const attempt = () => st.port.get<{ execution_state: string; thread_id: string | null }>("SELECT execution_state, thread_id FROM execution_attempt WHERE id = 'at1'");
const task = () => st.port.get<{ availability: string; block_reason: string | null }>("SELECT availability, block_reason FROM task WHERE id = 't1'");
const outbox = () => st.port.all<{ kind: string; state: string; dedupe_key: string; payload_json: string }>("SELECT kind, state, dedupe_key, payload_json FROM outbox ORDER BY created_at, id");
const events = () => st.port.all<{ action: string; result: string }>("SELECT action, result FROM event ORDER BY origin_seq").map((e) => `${e.action}:${e.result}`);

const outboxId = (): string => st.port.get<{ id: string }>("SELECT id FROM outbox WHERE kind = 'thread.spawn'")?.id ?? "";

const mkDispatcher = (): Dispatcher => {
  const handler = createSpawnOutcomeHandler(deps);
  live = createDispatcher({
    uow, outbox: createOutboxRepository(uow), clock: deps.clock, threads, federation: { sendToNode: async () => ({ ok: true, value: { delivered: true } }) },
    isReady: () => true, safeMode: () => null, onOutcome: handler,
  });
  live.start();
  return live;
};

beforeEach(() => {
  st = createTestStorage();
  expect(runMigrations({ port: st.port, host: st.host, defs: MIGRATION_DEFS, now: () => 0 }).ok).toBe(true);
  uow = createUnitOfWork(st.port, () => null);
  seq = 0; calls.length = 0; seenInCall.length = 0; live = undefined;
  reply = () => ({ ok: true, value: snap() });
  deps = { uow, clock: { now: () => 10_000 }, nodeId: "n1", newId: () => `id-${++seq}`, createdBy: "orchestration" };
  st.port.run("INSERT INTO task (id, campaign_id, project_id, title, phase, availability, current_attempt_id, created_at, updated_at, created_by) VALUES ('t1', 'cm1', 'p1', 'т', 'work', 'runnable', 'at1', 1, 1, 'x')");
  st.port.run("INSERT INTO execution_attempt (id, task_id, assignment_id, attempt_no, node_id, fence_epoch, fence_attempt, execution_state, created_at, updated_at, created_by) VALUES ('at1', 't1', 'as1', 1, 'n1', 3, 1, 'dispatching', 1, 1, 'x')");
  expect(registerDispatch(deps, { dispatchId: "d1", clusterId: "c1", assignmentId: "as1", attemptId: "at1", epoch: 3, fenceEpoch: 3, fenceAttempt: 1, correlationId: "cr1", payloadHash: HASH, side: "executor" }).ok).toBe(true);
});
afterEach(() => { live?.stop(); st.close(); });

describe("runSpawn", () => {
  it("(1) в момент вызова spawn строка remote_dispatch уже закоммичена в spawning; после ответа — bound с парой треда", async () => {
    expect(runSpawn(deps, "d1", FULL)).toEqual({ ok: true, value: { state: "spawning", enqueued: true, thread: null } });
    expect(row()).toMatchObject({ state: "spawning", rev: 2 });
    expect(calls).toEqual([]);
    const d = mkDispatcher();
    expect(await d.tick()).toMatchObject({ claimed: 1, done: 1, errors: [] });
    expect(calls).toEqual(["spawn"]);
    expect(seenInCall).toEqual(["spawning"]);
    expect(row()).toMatchObject({ state: "bound", thread_id: "th1", thread_node_id: "n1", rev: 3 });
    expect(attempt()).toEqual({ execution_state: "dispatching", thread_id: "th1" });
    expect(events()).toEqual(["dispatch.registered:ok", "dispatch.spawning:ok", "dispatch.bound:ok"]);
  });

  it("(2) повторный runSpawn не создаёт второго намерения и не вызывает хост; возвращает ссылку", async () => {
    runSpawn(deps, "d1", FULL);
    const d = mkDispatcher();
    await d.tick();
    expect(runSpawn(deps, "d1", FULL)).toEqual({ ok: true, value: { state: "bound", enqueued: false, thread: { nodeId: "n1", threadId: "th1" } } });
    await d.tick();
    await d.tick();
    expect(calls).toEqual(["spawn"]);
    expect(outbox().filter((o) => o.kind === "thread.spawn")).toHaveLength(1);
  });

  it("(2) другой запрос под тем же dispatch_id — DispatchConflict, намерения нет, состояние не меняется", () => {
    const other = { ...FULL, prompt: "другое задание" };
    expect(runSpawn(deps, "d1", other)).toEqual({ ok: false, error: { code: "DispatchConflict" } });
    expect(outbox()).toEqual([]);
    expect(row()).toMatchObject({ state: "registered", rev: 1 });
  });

  it("метаданные запроса должны совпадать с записью (dispatchId, попытка, хэш) — metadata_mismatch", () => {
    for (const metadata of [{ ...META, dispatchId: "d9" }, { ...META, attemptId: "at9" }, { ...META, payloadHash: "other" }, { ...META, epoch: 4 }, { ...META, fence: 2 }, { ...META, clusterId: "c9" }, { ...META, assignmentId: "as9" }]) {
      expect(runSpawn(deps, "d1", { ...FULL, metadata })).toEqual({ ok: false, error: { code: "metadata_mismatch" } });
    }
    expect(outbox()).toEqual([]);
  });

  it("неизвестный dispatch_id — dispatch_not_found", () => {
    expect(runSpawn(deps, "zz", FULL)).toEqual({ ok: false, error: { code: "dispatch_not_found" } });
  });

  it("намерение: mutating, ключ дедупликации dispatch:spawn:<id>, payload без времени и идентификатора строки", () => {
    runSpawn(deps, "d1", FULL);
    const [o] = outbox();
    expect(o).toMatchObject({ kind: "thread.spawn", state: "pending", dedupe_key: "dispatch:spawn:d1" });
    expect(JSON.parse(o?.payload_json ?? "{}")).toEqual(FULL);
    expect(st.port.get("SELECT effect_class FROM outbox")).toEqual({ effect_class: "mutating" });
  });
});

describe("М-2: сторона записи", () => {
  it("запись стороны controller запускать нельзя: wrong_side, намерения нет", () => {
    const meta = { ...META, dispatchId: "d2", attemptId: "at2" };
    expect(registerDispatch(deps, { dispatchId: "d2", clusterId: "c1", assignmentId: "as1", attemptId: "at2", epoch: 3, fenceEpoch: 3, fenceAttempt: 1, correlationId: "cr2", payloadHash: HASH, side: "controller" }).ok).toBe(true);
    expect(runSpawn(deps, "d2", { ...REQUEST, metadata: meta })).toEqual({ ok: false, error: { code: "wrong_side" } });
    expect(outbox()).toEqual([]);
  });
});

describe("(3) ModelMismatch", () => {
  it("модель opus при запрошенной sonnet → stopped, ModelMismatch, model_unavailable, stop в outbox, тред привязан", async () => {
    reply = () => ({ ok: true, value: snap({ model: "claude-opus-5-5" }) });
    runSpawn(deps, "d1", FULL);
    const d = mkDispatcher();
    await d.tick();
    expect(attempt()).toEqual({ execution_state: "stopped", thread_id: "th1" });
    expect(task()).toEqual({ availability: "blocked", block_reason: "model_unavailable" });
    expect(row()).toMatchObject({ state: "bound", thread_id: "th1", last_error_code: "ModelMismatch" });
    expect(events()).toContain("dispatch.model_mismatch:ModelMismatch");
    const stop = outbox().find((o) => o.kind === "thread.stop");
    expect(stop).toMatchObject({ dedupe_key: "dispatch:stop:d1" });
    expect(JSON.parse(stop?.payload_json ?? "{}")).toEqual({ threadId: "th1" });
    await d.tick();
    expect(calls).toEqual(["spawn", "stop"]);
  });

  it("модель не отдана хостом (null) — расхождения нет, попытка не останавливается", async () => {
    reply = () => ({ ok: true, value: snap({ model: null }) });
    runSpawn(deps, "d1", FULL);
    await mkDispatcher().tick();
    expect(attempt()?.execution_state).toBe("dispatching");
    expect(task()).toEqual({ availability: "runnable", block_reason: null });
    expect(outbox().filter((o) => o.kind === "thread.stop")).toEqual([]);
    // С-2: молчаливого пропуска нет — определённый результат «модель не наблюдена» с запрошенной моделью (проверка позже по getThread/событию хода)
    expect(events()).toContain("dispatch.model_unverified:model_not_observed");
    expect(st.port.get<{ payload_json: string }>("SELECT payload_json FROM event WHERE action = 'dispatch.model_unverified'")).toEqual({ payload_json: '{"requested":"claude-sonnet-5-5"}' });
  });

  it("модель совпала — события model_unverified нет", async () => {
    runSpawn(deps, "d1", FULL);
    await mkDispatcher().tick();
    expect(events().filter((e) => e.includes("model_unverified"))).toEqual([]);
  });
});

describe("(4) thread.created раньше ответа spawn и после него — один bound", () => {
  const event = () => bindObservedThread(deps, { dispatchId: "d1", threadNodeId: "n1", threadId: "th1", threadProjectId: "p1", source: "event", observedRev: 1, threadMetadata: { state: "dispatch", value: META } });

  it("событие раньше ответа", async () => {
    runSpawn(deps, "d1", FULL);
    expect(event()).toMatchObject({ ok: true, value: { outcome: "bound" } });
    await mkDispatcher().tick();
    expect(row()).toMatchObject({ state: "bound", thread_id: "th1", rev: 3 });
    expect(events().filter((e) => e.startsWith("dispatch.bound"))).toHaveLength(1);
  });

  it("событие после ответа", async () => {
    runSpawn(deps, "d1", FULL);
    await mkDispatcher().tick();
    expect(event()).toMatchObject({ ok: true, value: { outcome: "already_bound", changed: false } });
    expect(row()).toMatchObject({ state: "bound", rev: 3 });
    expect(events().filter((e) => e.startsWith("dispatch.bound"))).toHaveLength(1);
  });

  it("событие раньше ответа не отменяет проверку модели: ответ с чужой моделью всё равно останавливает", async () => {
    reply = () => ({ ok: true, value: snap({ model: "claude-opus-5-5" }) });
    runSpawn(deps, "d1", FULL);
    event();
    await mkDispatcher().tick();
    expect(attempt()?.execution_state).toBe("stopped");
    expect(outbox().filter((o) => o.kind === "thread.stop")).toHaveLength(1);
  });
});

describe("исходы без треда", () => {
  it("(5) AdapterRejected beforeCreation=true (502 dispatch_hook_failed) → rejected, не unknown; попытка не трогается", async () => {
    reply = () => ({ ok: false, error: adapterError("AdapterRejected", "dispatch_hook_failed", { beforeCreation: true, reason: "dispatch_hook_failed" }) });
    runSpawn(deps, "d1", FULL);
    await mkDispatcher().tick();
    expect(row()).toMatchObject({ state: "rejected", thread_id: null });
    expect(row()?.last_error_code).toContain("AdapterRejected");
    expect(attempt()?.execution_state).toBe("dispatching");
    expect(events()).toContain("dispatch.rejected:rejected");
  });

  it("потерянный ответ (таймаут) → unknown, не stopped; три tick() — один вызов spawn", async () => {
    reply = () => ({ ok: false, error: adapterError("AdapterTimeout", "timeout") });
    runSpawn(deps, "d1", FULL);
    const d = mkDispatcher();
    await d.tick(); await d.tick(); await d.tick();
    expect(calls).toEqual(["spawn"]);
    expect(row()).toMatchObject({ state: "unknown", thread_id: null });
    expect(attempt()).toEqual({ execution_state: "unknown", thread_id: null });
    expect(outbox().find((o) => o.kind === "thread.spawn")?.state).toBe("unknown");
    expect(events()).toContain("dispatch.unknown:unknown");
  });

  it("успех без id треда — не bound, а unknown (bound без thread_id невозможен)", async () => {
    reply = () => ({ ok: true, value: {} as ThreadSnapshot });
    runSpawn(deps, "d1", FULL);
    await mkDispatcher().tick();
    expect(row()).toMatchObject({ state: "unknown", thread_id: null });
  });

  it("Б-2: ответ собственного spawn с метаданными чужого ключа привязывается по ответу вызова (не unknown), с событием аномалии; повторного spawn нет", async () => {
    reply = () => ({ ok: true, value: snap({ imperium: { state: "dispatch", value: { ...META, payloadHash: "forged" } } }) });
    runSpawn(deps, "d1", FULL);
    const d = mkDispatcher();
    await d.tick(); await d.tick();
    expect(row()).toMatchObject({ state: "bound", thread_id: "th1" });
    expect(events()).toContain("dispatch.metadata_anomaly:forged_or_invalid");
    expect(calls).toEqual(["spawn"]);
  });
});

describe("Б-1: подделка метаданных треда агентом", () => {
  const forgedEvent = (over: Record<string, unknown>) => bindObservedThread(deps, { dispatchId: "d1", threadNodeId: "n1", threadId: "evil", threadProjectId: "p1", source: "event", observedRev: 1, threadMetadata: { state: "dispatch", value: { ...META, ...over } } });

  it("проба ревьюера P1: событие с верным dispatchId, но чужими payloadHash, attemptId и epoch не привязывает чужой тред; ответ spawn привязывает наш", async () => {
    runSpawn(deps, "d1", FULL);
    expect(forgedEvent({ payloadHash: "evil", attemptId: "evil", epoch: 99 })).toEqual({ ok: true, value: { outcome: "thread_not_owned", changed: false, mismatch: "attemptId" } });
    await mkDispatcher().tick();
    expect(row()).toMatchObject({ state: "bound", thread_id: "th1" });
    expect(JSON.stringify(st.port.all("SELECT entity_refs_json FROM event"))).not.toContain("evil");
  });

  it("полная подделка (все ключи верны) успела раньше ответа: запись привязана к evil, а наш th1 не теряется — binding_conflict с обеими ссылками, второго spawn нет", async () => {
    runSpawn(deps, "d1", FULL);
    expect(forgedEvent({})).toMatchObject({ ok: true, value: { outcome: "bound" } });
    const d = mkDispatcher();
    await d.tick(); await d.tick();
    expect(calls).toEqual(["spawn"]);
    expect(row()).toMatchObject({ state: "bound", thread_id: "evil" });
    const refs = st.port.all<{ entity_refs_json: string }>("SELECT entity_refs_json FROM event WHERE action = 'dispatch.binding_conflict'").map((e) => e.entity_refs_json).join("");
    expect(refs).toContain("n1:th1");
    expect(refs).toContain("n1:evil");
  });
});

describe("С-1: потеря записи исхода", () => {
  const failingHandler = () => { throw new Error("busy"); };
  const tickWith = async (onOutcome: () => void | Promise<void>) => {
    live = createDispatcher({ uow, outbox: createOutboxRepository(uow), clock: deps.clock, threads, federation: { sendToNode: async () => ({ ok: true, value: { delivered: true } }) }, isReady: () => true, safeMode: () => null, onOutcome });
    live.start();
    return live.tick();
  };

  it("сбой записи исхода (outbox=done, реестр=spawning): восстановление переводит запись и попытку в unknown, событие reconciled; spawn не повторяется", async () => {
    runSpawn(deps, "d1", FULL);
    expect(await tickWith(failingHandler)).toMatchObject({ done: 1, errors: [expect.stringContaining("onOutcome")] });
    expect(row()).toMatchObject({ state: "spawning" });
    expect(attempt()?.execution_state).toBe("dispatching");
    expect(recoverSpawningDispatches(deps)).toEqual({ ok: true, value: { toUnknown: 1, toRejected: 0 } });
    expect(row()).toMatchObject({ state: "unknown", thread_id: null });
    expect(attempt()?.execution_state).toBe("unknown");
    expect(st.port.get("SELECT confidence FROM event WHERE action = 'dispatch.unknown'")).toEqual({ confidence: "reconciled" });
    expect(recoverSpawningDispatches(deps)).toEqual({ ok: true, value: { toUnknown: 0, toRejected: 0 } });
    await live?.tick(); await live?.tick();
    expect(calls).toEqual(["spawn"]);
  });

  it("падение процесса: намерение inflight, при старте P3D-01 → unknown, затем восстановление реестра → unknown", () => {
    runSpawn(deps, "d1", FULL);
    expect(outboxRepo(uow).claim(10_000, 1)).toMatchObject({ ok: true });
    expect(outboxRepo(uow).recoverOnStart(10_001)).toEqual({ ok: true, value: { toUnknown: 1, toPending: 0 } });
    expect(row()?.state).toBe("spawning");
    expect(recoverSpawningDispatches(deps)).toEqual({ ok: true, value: { toUnknown: 1, toRejected: 0 } });
    expect(row()?.state).toBe("unknown");
  });

  it("намерение failed без записи исхода → rejected; ещё не исполненное (pending) и уже привязанные записи не трогаются", () => {
    runSpawn(deps, "d1", FULL);
    expect(recoverSpawningDispatches(deps)).toEqual({ ok: true, value: { toUnknown: 0, toRejected: 0 } });
    expect(row()?.state).toBe("spawning");
    st.port.run("UPDATE outbox SET state = 'failed'");
    expect(recoverSpawningDispatches(deps)).toEqual({ ok: true, value: { toUnknown: 0, toRejected: 1 } });
    expect(row()?.state).toBe("rejected");
  });
});

describe("прочее", () => {
  it("чужие виды намерений обработчик не трогает", async () => {
    const handler = createSpawnOutcomeHandler(deps);
    await handler({ id: "x", kind: "thread.send", effectClass: "mutating", targetNodeId: null, payload: {}, dedupeKey: "k", correlationId: null, causationId: null, state: "inflight", attempts: 1, nextAt: null }, { status: "done", value: {} });
    expect(row()).toMatchObject({ state: "registered", rev: 1 });
  });
});

describe("QA M05: повторный runSpawn не ставит второго намерения и не зовёт хост", () => {
  it.each([["spawning"], ["unknown"], ["rejected"], ["absent_confirmed"], ["bound"], ["terminal"], ["duplicate_fenced"]])("из состояния %s", async (state) => {
    runSpawn(deps, "d1", FULL);
    st.port.run("UPDATE remote_dispatch SET state = ? WHERE dispatch_id = 'd1'", [state]);
    const rev = row()?.rev;
    expect(runSpawn(deps, "d1", FULL)).toEqual({ ok: true, value: { state, enqueued: false, thread: null } });
    expect(runSpawn(deps, "d1", FULL)).toMatchObject({ ok: true, value: { enqueued: false } });
    expect(outbox().filter((o) => o.kind === "thread.spawn")).toHaveLength(1);
    expect(row()).toMatchObject({ state, rev });
    st.port.run("UPDATE outbox SET state = 'done'");
    await mkDispatcher().tick();
    expect(calls).toEqual([]);
  });
});

describe("QA D4: определённый отказ spawn различается с неопределённым, а не по флагу beforeCreation", () => {
  // ADR-0004 §2а.5а N5: у изменяющего вызова AdapterRejected и AdapterUnsupported — определённый отказ «до действия» независимо от поля;
  // диспетчер (classifyAdapterError) относит их к failed, неопределённый — только AdapterTimeout/Unavailable/UnknownOutcome без beforeCreation.
  it.each([
    ["AdapterRejected без beforeCreation", adapterError("AdapterRejected", "x", { reason: "invalid_request" }), "rejected"],
    ["AdapterUnsupported", adapterError("AdapterUnsupported", "x"), "rejected"],
    ["AdapterTimeout с beforeCreation", adapterError("AdapterTimeout", "x", { beforeCreation: true }), "rejected"],
    ["AdapterUnavailable с beforeCreation", adapterError("AdapterUnavailable", "x", { beforeCreation: true }), "rejected"],
    ["AdapterUnknownOutcome", adapterError("AdapterUnknownOutcome", "x"), "unknown"],
    ["AdapterUnavailable без beforeCreation", adapterError("AdapterUnavailable", "x"), "unknown"],
  ])("%s → %s", async (_n, error, expected) => {
    reply = () => ({ ok: false, error });
    runSpawn(deps, "d1", FULL);
    const d = mkDispatcher();
    await d.tick(); await d.tick();
    expect(calls).toEqual(["spawn"]);
    expect(row()?.state).toBe(expected);
    expect(row()?.thread_id).toBeNull();
  });
});

describe("Р2-2: отменённое намерение", () => {
  it("cancelled (вызова хоста не было) → rejected с причиной spawn_intent_cancelled; хост не вызывается", async () => {
    runSpawn(deps, "d1", FULL);
    expect(createOutboxRepository(uow).cancel(outboxId(), { now: 10_000, error: "владелец отменил" })).toMatchObject({ ok: true });
    expect(recoverSpawningDispatches(deps)).toEqual({ ok: true, value: { toUnknown: 0, toRejected: 1 } });
    expect(row()).toMatchObject({ state: "rejected", last_error_code: "spawn_intent_cancelled" });
    await mkDispatcher().tick();
    expect(calls).toEqual([]);
  });
});

describe("Р2-3: сбой записи исхода не теряет идентификатор треда", () => {
  it("кандидат записывается отдельной единицей, а пара «узел:тред» входит в текст ошибки", async () => {
    runSpawn(deps, "d1", FULL);
    let failFirst = true;
    const flaky = { ...uow, run: <T,>(fn: Parameters<UnitOfWork["run"]>[0]) => (failFirst ? ((failFirst = false), { ok: false as const, error: { code: "busy" as const } }) : uow.run(fn)) } as unknown as UnitOfWork;
    const handler = createSpawnOutcomeHandler({ ...deps, uow: flaky });
    const [claimed] = (() => { const r = outboxRepo(uow).claim(10_000, 1); return r.ok ? r.value : []; })();
    await expect(handler(claimed!, { status: "done", value: snap() })).rejects.toThrow(/spawn_outcome_not_recorded: busy.*n1:th1/);
    expect(row()?.state).toBe("spawning");
    const ev = st.port.all<{ result: string; entity_refs_json: string }>("SELECT result, entity_refs_json FROM event WHERE action = 'dispatch.thread_candidate'");
    expect(ev).toHaveLength(1);
    expect(ev[0]?.result).toBe("outcome_not_recorded");
    expect(ev[0]?.entity_refs_json).toContain("n1:th1");
  });
});
