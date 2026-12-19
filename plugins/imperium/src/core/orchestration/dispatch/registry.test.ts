// P3D-02: реестр dispatch ID (ADR-0005 §1 п.1–2, 6) и привязка треда (замена bindObservedThread из startup.ts, T237 R-11).
// Хранилище — настоящий SQL на better-sqlite3 в памяти.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createTestStorage, type TestStorage } from "../../../../tests/support/sqlite-port.ts";
import { runMigrations } from "../../storage/migrate.ts";
import { MIGRATION_DEFS } from "../../storage/migrations/index.ts";
import { createUnitOfWork, type UnitOfWork } from "../../storage/unit-of-work.ts";
import { bindInTx, bindObservedThread, registerDispatch, transitionDispatch, type DispatchDeps, type RegisterInput } from "./registry.ts";

let st: TestStorage;
let uow: UnitOfWork;
let seq: number;
let deps: DispatchDeps;

const INPUT: RegisterInput = {
  dispatchId: "d1", clusterId: "c1", assignmentId: "as1", attemptId: "at1", epoch: 3, fenceEpoch: 3, fenceAttempt: 1,
  correlationId: "cr1", payloadHash: "h1", side: "executor",
};
const META = { state: "dispatch" as const, value: { clusterId: "c1", dispatchId: "d1", assignmentId: "as1", attemptId: "at1", epoch: 3, fence: 1, payloadHash: "h1" } };
const row = () => st.port.get<{ state: string; thread_id: string | null; thread_node_id: string | null; rev: number; payload_hash: string; epoch: number; last_error_code: string | null }>(
  "SELECT state, thread_id, thread_node_id, rev, payload_hash, epoch, last_error_code FROM remote_dispatch WHERE dispatch_id = 'd1'",
);
const setState = (state: string) => st.port.run("UPDATE remote_dispatch SET state = ? WHERE dispatch_id = 'd1'", [state]);
// Намерение запуска: из него берётся ожидаемый проект (ADR-0005 §4); у записи без намерения привязка по событию невозможна.
const putIntent = () => st.port.run("INSERT OR IGNORE INTO outbox (id, kind, effect_class, payload_json, dedupe_key, state, attempts, next_at, created_at, updated_at, created_by) VALUES ('o1', 'thread.spawn', 'mutating', '{\"projectId\":\"p1\"}', 'dispatch:spawn:d1', 'done', 1, 0, 1, 1, 'x')");
const events = () => st.port.all<{ action: string; confidence: string }>("SELECT action, confidence FROM event ORDER BY origin_seq");

beforeEach(() => {
  st = createTestStorage();
  expect(runMigrations({ port: st.port, host: st.host, defs: MIGRATION_DEFS, now: () => 0 }).ok).toBe(true);
  uow = createUnitOfWork(st.port, () => null);
  seq = 0;
  deps = { uow, clock: { now: () => 6000 }, nodeId: "n1", newId: () => `id-${++seq}`, createdBy: "orchestration" };
});
afterEach(() => st.close());

describe("registerDispatch (ADR-0005 §1 п.1–2)", () => {
  it("записывает registered с payload_hash и epoch до любого вызова BB; возвращает created=true без треда", () => {
    expect(registerDispatch(deps, INPUT)).toEqual({ ok: true, value: { created: true, state: "registered", thread: null } });
    expect(row()).toMatchObject({ state: "registered", payload_hash: "h1", epoch: 3, rev: 1, thread_id: null });
    expect(events()).toEqual([{ action: "dispatch.registered", confidence: "observed" }]);
  });

  it("повтор с тем же dispatch_id и payload_hash возвращает текущее состояние и ссылку на тред, не создавая строк", () => {
    registerDispatch(deps, INPUT);
    setState("spawning");
    putIntent();
    expect(bindObservedThread(deps, { dispatchId: "d1", threadNodeId: "n1", threadId: "th1", threadProjectId: "p1", source: "event", observedRev: 1, threadMetadata: META }).ok).toBe(true);
    expect(registerDispatch(deps, INPUT)).toEqual({ ok: true, value: { created: false, state: "bound", thread: { nodeId: "n1", threadId: "th1" } } });
    expect(st.port.get("SELECT COUNT(*) AS n FROM remote_dispatch")).toEqual({ n: 1 });
  });

  it("тот же dispatch_id и другой payload_hash — DispatchConflict, строка не меняется", () => {
    registerDispatch(deps, INPUT);
    expect(registerDispatch(deps, { ...INPUT, payloadHash: "h2" })).toEqual({ ok: false, error: { code: "DispatchConflict" } });
    expect(row()).toMatchObject({ payload_hash: "h1", rev: 1 });
  });

  it("другой dispatch_id для той же пары (attempt_id, side) — attempt_side_taken", () => {
    registerDispatch(deps, INPUT);
    expect(registerDispatch(deps, { ...INPUT, dispatchId: "d2" })).toEqual({ ok: false, error: { code: "attempt_side_taken" } });
  });

  it("пустые идентификаторы и хэш отвергаются", () => {
    for (const bad of [{ dispatchId: " " }, { payloadHash: "" }, { attemptId: "" }, { epoch: -1 }, { side: "other" as never }]) {
      expect(registerDispatch(deps, { ...INPUT, ...bad })).toMatchObject({ ok: false, error: { code: "invalid_request" } });
    }
    expect(st.port.get("SELECT COUNT(*) AS n FROM remote_dispatch")).toEqual({ n: 0 });
  });
});

describe("transitionDispatch: автомат ADR-0005 §1 (литералы)", () => {
  const allowed: [string, string][] = [
    ["intent", "delivered"], ["delivered", "registered"], ["registered", "spawning"], ["spawning", "bound"], ["spawning", "unknown"],
    ["spawning", "rejected"], ["unknown", "bound"], ["unknown", "absent_confirmed"], ["absent_confirmed", "spawning"], ["bound", "terminal"],
    ["spawning", "duplicate_fenced"], ["unknown", "duplicate_fenced"], ["bound", "duplicate_fenced"],
  ];
  const refused: [string, string][] = [
    ["registered", "bound"], ["registered", "unknown"], ["spawning", "registered"], ["bound", "spawning"], ["rejected", "spawning"],
    ["terminal", "bound"], ["duplicate_fenced", "bound"], ["absent_confirmed", "bound"], ["unknown", "rejected"], ["spawning", "terminal"],
  ];
  it.each(allowed)("%s → %s допустим", (from, to) => expect(transitionDispatch(from, to)).toBe(true));
  it.each(refused)("%s → %s запрещён", (from, to) => expect(transitionDispatch(from, to)).toBe(false));
  it("неизвестное состояние не проходит", () => expect(transitionDispatch("nope", "bound")).toBe(false));
});

describe("bindObservedThread (перенесено из startup.ts, R-11)", () => {
  const dispatch = (state: string) => {
    registerDispatch(deps, INPUT);
    setState(state);
    putIntent();
  };
  const obs = (source: "event" | "reconcile") => ({ dispatchId: "d1", threadNodeId: "n1", threadId: "th1", threadProjectId: "p1", source, observedRev: 1, threadMetadata: META });

  it("(2) thread.created во время сверки и сама сверка дают один переход: bound, rev растёт один раз", () => {
    dispatch("spawning");
    const before = row()?.rev ?? 0;
    expect(bindObservedThread(deps, obs("event"))).toEqual({ ok: true, value: { outcome: "bound", changed: true } });
    expect(bindObservedThread(deps, obs("reconcile"))).toEqual({ ok: true, value: { outcome: "already_bound", changed: false } });
    expect(row()).toMatchObject({ state: "bound", thread_id: "th1", thread_node_id: "n1", rev: before + 1 });
    expect(st.port.get("SELECT COUNT(*) AS n FROM inbox")).toEqual({ n: 1 });
    expect(events().filter((e) => e.action === "dispatch.bound")).toEqual([{ action: "dispatch.bound", confidence: "observed" }]);
  });

  it("обратный порядок: сверка раньше события — тот же итог; событие приходит дважды", () => {
    dispatch("unknown");
    const before = row()?.rev ?? 0;
    expect(bindObservedThread(deps, obs("reconcile"))).toEqual({ ok: true, value: { outcome: "bound", changed: true } });
    expect(bindObservedThread(deps, obs("event")).ok).toBe(true);
    expect(bindObservedThread(deps, obs("event"))).toEqual({ ok: true, value: { outcome: "already_bound", changed: false } });
    expect(row()).toMatchObject({ state: "bound", thread_id: "th1", thread_node_id: "n1", rev: before + 1 });
    expect(events().find((e) => e.action === "dispatch.bound")).toEqual({ action: "dispatch.bound", confidence: "reconciled" });
  });

  it("терминальные и чужие состояния не трогаются", () => {
    dispatch("rejected");
    const before = row();
    expect(bindObservedThread(deps, obs("reconcile"))).toEqual({ ok: true, value: { outcome: "not_bindable", changed: false } });
    expect(row()).toEqual(before);
  });

  it("registered ещё не привязывается: spawn не вызывался", () => {
    registerDispatch(deps, INPUT);
    putIntent();
    expect(bindObservedThread(deps, obs("event"))).toEqual({ ok: true, value: { outcome: "not_bindable", changed: false } });
  });

  it("тред без наших метаданных не принадлежит записи: thread_not_owned с причиной, строка не меняется", () => {
    dispatch("spawning");
    for (const threadMetadata of [{ state: "absent" as const }, { state: "mirror" as const }, { state: "invalid" as const, raw: 1 }]) {
      expect(bindObservedThread(deps, { ...obs("event"), threadMetadata })).toEqual({ ok: true, value: { outcome: "thread_not_owned", changed: false, mismatch: "metadata" } });
    }
    expect(row()).toMatchObject({ state: "spawning", thread_id: null, rev: 1 });
  });

  // Б-1 (T269): метаданные недоверенные (ADR-0005 §4) — привязка только при совпадении ВСЕХ ключей с записью и проекта.
  const FORGED: [string, Record<string, unknown>][] = [
    ["clusterId", { clusterId: "c9" }], ["dispatchId", { dispatchId: "d9" }], ["assignmentId", { assignmentId: "as9" }], ["attemptId", { attemptId: "at9" }],
    ["epoch", { epoch: 4 }], ["fence", { fence: 2 }], ["payloadHash", { payloadHash: "h9" }],
  ];
  it.each(FORGED)("подделка поля %s в метаданных (событие и сверка): тред не привязывается, запись и журнал не меняются", (field, patch) => {
    dispatch("spawning");
    const before = row();
    const eventsBefore = events();
    for (const source of ["event", "reconcile"] as const) {
      const threadMetadata = { state: "dispatch" as const, value: { ...META.value, ...patch } };
      expect(bindObservedThread(deps, { ...obs(source), threadId: "evil", threadMetadata })).toEqual({ ok: true, value: { outcome: "thread_not_owned", changed: false, mismatch: field } });
    }
    expect(row()).toEqual(before);
    expect(events()).toEqual(eventsBefore);
  });

  it("проект треда не совпадает с проектом намерения или не передан: thread_not_owned/projectId", () => {
    dispatch("spawning");
    for (const threadProjectId of ["p9", undefined]) {
      const { threadProjectId: _drop, ...rest } = obs("event");
      const input = threadProjectId === undefined ? rest : { ...rest, threadProjectId };
      expect(bindObservedThread(deps, input)).toEqual({ ok: true, value: { outcome: "thread_not_owned", changed: false, mismatch: "projectId" } });
    }
    expect(row()).toMatchObject({ state: "spawning", thread_id: null });
  });

  it("у записи нет намерения запуска — проект сверить нечем: thread_not_owned/projectId", () => {
    registerDispatch(deps, INPUT);
    setState("spawning");
    expect(bindObservedThread(deps, obs("event"))).toEqual({ ok: true, value: { outcome: "thread_not_owned", changed: false, mismatch: "projectId" } });
  });

  const own = (o: Record<string, unknown>) => deps.uow.run((tx) => bindInTx(tx, deps, { ...o, source: "spawn_response" } as never));
  const eventRows = (action: string) => st.port.all<{ result: string; entity_refs_json: string }>("SELECT result, entity_refs_json FROM event WHERE action = ?", [action]);
  const refs = (action: string) => eventRows(action).map((e) => JSON.parse(e.entity_refs_json) as { type: string; id: string }[]);

  it("ответ собственного spawn без метаданных принимается (метаданные ещё не засеяны), аномалии нет; id треда — в ссылках события", () => {
    dispatch("spawning");
    const res = own({ ...obs("event"), threadMetadata: { state: "absent" } });
    expect(res).toEqual({ ok: true, value: { outcome: "bound", changed: true } });
    expect(events().find((e) => e.action === "dispatch.bound")).toEqual({ action: "dispatch.bound", confidence: "observed" });
    expect(refs("dispatch.bound")[0]).toContainEqual({ type: "thread", id: "n1:th1", rev: 0 });
    expect(eventRows("dispatch.metadata_anomaly")).toEqual([]);
  });

  it("Б-2: ответ собственного spawn с метаданными invalid/mirror/чужого ключа привязывается по ответу вызова, с событием аномалии", () => {
    for (const [i, threadMetadata] of [{ state: "invalid" as const, raw: 1 }, { state: "mirror" as const }, { state: "dispatch" as const, value: { ...META.value, payloadHash: "h9" } }].entries()) {
      st.port.run("DELETE FROM remote_dispatch");
      st.port.run("DELETE FROM outbox");
      dispatch("spawning");
      expect(own({ ...obs("event"), threadId: `th${i}`, threadMetadata })).toEqual({ ok: true, value: { outcome: "bound", changed: true } });
      expect(row()).toMatchObject({ state: "bound", thread_id: `th${i}` });
    }
    expect(eventRows("dispatch.metadata_anomaly")).toHaveLength(3);
  });

  it("Б-2: ответ спавна, пришедший к записи, уже привязанной к другому треду, не теряется: событие binding_conflict с обеими ссылками", () => {
    dispatch("spawning");
    bindObservedThread(deps, { ...obs("event"), threadId: "evil" });
    expect(own({ ...obs("event"), threadId: "th1" })).toEqual({ ok: true, value: { outcome: "other_thread_bound", changed: false } });
    expect(row()).toMatchObject({ state: "bound", thread_id: "evil" });
    expect(refs("dispatch.binding_conflict")[0]).toEqual(expect.arrayContaining([{ type: "thread", id: "n1:th1", rev: 0 }, { type: "thread", id: "n1:evil", rev: 0 }]));
  });

  it("Б-2: ответ спавна к записи в состоянии, не допускающем привязку, оставляет след thread_candidate с идентификатором треда", () => {
    dispatch("rejected");
    expect(own({ ...obs("event") })).toEqual({ ok: true, value: { outcome: "not_bindable", changed: false } });
    expect(refs("dispatch.thread_candidate")[0]).toContainEqual({ type: "thread", id: "n1:th1", rev: 0 });
    expect(row()).toMatchObject({ state: "rejected", thread_id: null });
  });

  it("уже привязана к другому треду: other_thread_bound, прежняя привязка цела", () => {
    dispatch("spawning");
    bindObservedThread(deps, obs("event"));
    expect(bindObservedThread(deps, { ...obs("reconcile"), threadId: "th2" })).toEqual({ ok: true, value: { outcome: "other_thread_bound", changed: false } });
    expect(row()).toMatchObject({ state: "bound", thread_id: "th1" });
  });

  it("bound без thread_id невозможен: пустой тред или узел — invalid_request, строка не меняется", () => {
    dispatch("spawning");
    for (const bad of [{ threadId: "" }, { threadNodeId: " " }]) {
      expect(bindObservedThread(deps, { ...obs("event"), ...bad })).toMatchObject({ ok: false, error: { code: "invalid_request" } });
    }
    expect(row()).toMatchObject({ state: "spawning", thread_id: null, thread_node_id: null });
  });

  it("привязка записывает пару и в execution_attempt", () => {
    st.port.run("INSERT INTO execution_attempt (id, task_id, assignment_id, attempt_no, node_id, fence_epoch, fence_attempt, execution_state, created_at, updated_at, created_by) VALUES ('at1', 't1', 'as1', 1, 'n1', 3, 1, 'dispatching', 1, 1, 'x')");
    dispatch("spawning");
    bindObservedThread(deps, obs("event"));
    expect(st.port.get("SELECT thread_node_id, thread_id, execution_state FROM execution_attempt WHERE id = 'at1'")).toEqual({ thread_node_id: "n1", thread_id: "th1", execution_state: "dispatching" });
  });
});

describe("инвариант кода: привязанная запись без идентификатора треда невозможна", () => {
  it("после любых исходов нет строк bound без пары thread_node_id/thread_id", () => {
    for (const [id, state] of [["d1", "spawning"], ["d2", "unknown"]] as const) {
      registerDispatch(deps, { ...INPUT, dispatchId: id, attemptId: `at-${id}`, payloadHash: `h-${id}` });
      st.port.run("UPDATE remote_dispatch SET state = ? WHERE dispatch_id = ?", [state, id]);
      st.port.run("INSERT INTO outbox (id, kind, effect_class, payload_json, dedupe_key, state, attempts, next_at, created_at, updated_at, created_by) VALUES (?, 'thread.spawn', 'mutating', '{\"projectId\":\"p1\"}', ?, 'done', 1, 0, 1, 1, 'x')", [`o-${id}`, `dispatch:spawn:${id}`]);
      const meta = { state: "dispatch" as const, value: { ...META.value, dispatchId: id, attemptId: `at-${id}`, payloadHash: `h-${id}` } };
      for (const bad of [{ threadId: "" }, { threadNodeId: "" }, { threadId: "th", threadMetadata: { state: "absent" as const } }]) {
        bindObservedThread(deps, { dispatchId: id, threadNodeId: "n1", threadId: "th", threadProjectId: "p1", source: "event", threadMetadata: meta, ...bad });
      }
    }
    expect(st.port.get("SELECT COUNT(*) AS n FROM remote_dispatch WHERE state = 'bound'")).toEqual({ n: 0 });
    bindObservedThread(deps, { dispatchId: "d1", threadNodeId: "n1", threadId: "th", threadProjectId: "p1", source: "event", threadMetadata: { state: "dispatch", value: { ...META.value, attemptId: "at-d1", payloadHash: "h-d1" } } });
    expect(st.port.get("SELECT COUNT(*) AS n FROM remote_dispatch WHERE state = 'bound' AND (thread_id IS NULL OR thread_node_id IS NULL)")).toEqual({ n: 0 });
    expect(st.port.get("SELECT COUNT(*) AS n FROM remote_dispatch WHERE state = 'bound'")).toEqual({ n: 1 });
  });
});

describe("QA D2: узел треда", () => {
  const dispatch = () => { registerDispatch(deps, INPUT); setState("spawning"); putIntent(); };
  const obs = (source: "event" | "reconcile") => ({ dispatchId: "d1", threadNodeId: "n1", threadId: "th1", threadProjectId: "p1", source, observedRev: 1, threadMetadata: META });

  it("тред чужого узла не привязывается ни по одному из путей: thread_not_owned/nodeId, запись не меняется", () => {
    dispatch();
    for (const source of ["event", "reconcile"] as const) {
      expect(bindObservedThread(deps, { ...obs(source), threadNodeId: "alien-node" })).toEqual({ ok: true, value: { outcome: "thread_not_owned", changed: false, mismatch: "nodeId" } });
    }
    expect(deps.uow.run((tx) => bindInTx(tx, deps, { ...obs("event"), threadNodeId: "alien-node", source: "spawn_response" }))).toEqual({ ok: true, value: { outcome: "thread_not_owned", changed: false, mismatch: "nodeId" } });
    expect(row()).toMatchObject({ state: "spawning", thread_id: null, thread_node_id: null, rev: 1 });
    expect(events().filter((e) => e.action === "dispatch.bound")).toEqual([]);
  });

  it("узел записи (локальный) принимается", () => {
    dispatch();
    expect(bindObservedThread(deps, obs("event"))).toEqual({ ok: true, value: { outcome: "bound", changed: true } });
  });
});

describe("QA D3: bindInTx без идентификатора треда", () => {
  it.each([[""], ["   "], [null], [undefined], [42]])("threadId=%j: единица работы откатывается, bound не возникает", (bad) => {
    registerDispatch(deps, INPUT);
    setState("spawning");
    putIntent();
    for (const field of ["threadId", "threadNodeId"] as const) {
      const input = { dispatchId: "d1", threadNodeId: "n1", threadId: "th1", threadProjectId: "p1", source: "event" as const, threadMetadata: META, [field]: bad };
      const res = deps.uow.run((tx) => bindInTx(tx, deps, input as never));
      expect(res).toMatchObject({ ok: false, error: { code: "invalid_argument", reason: "thread_ref_required" } });
    }
    expect(row()).toMatchObject({ state: "spawning", thread_id: null, thread_node_id: null });
    expect(st.port.get("SELECT COUNT(*) AS n FROM remote_dispatch WHERE state = 'bound'")).toEqual({ n: 0 });
  });
});

describe("Р2-1: путь «ответ собственного spawn» недоступен снаружи", () => {
  it("публичный bindObservedThread с source=spawn_response и чужими полями отказывает invalid_request и не привязывает тред", () => {
    registerDispatch(deps, INPUT);
    setState("spawning");
    putIntent();
    const forged = { dispatchId: "d1", threadNodeId: "n1", threadId: "evil", threadProjectId: "p9", source: "spawn_response" as never, threadMetadata: { state: "invalid" as const, raw: 1 } };
    expect(bindObservedThread(deps, forged)).toEqual({ ok: false, error: { code: "invalid_request" } });
    expect(bindObservedThread(deps, { ...forged, source: "other" as never })).toEqual({ ok: false, error: { code: "invalid_request" } });
    expect(row()).toMatchObject({ state: "spawning", thread_id: null, rev: 1 });
    expect(events().filter((e) => e.action !== "dispatch.registered")).toEqual([]);
  });
});
