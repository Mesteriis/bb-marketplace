// P3D-11: реестр постоянных идентификаторов исполнителей, закрепление за попыткой и порт для транспорта. Ожидания —
// литералы карточки и D924; база и миграции настоящие, запись события `executor.assigned` — подмена той же формы.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { seedLaunchWorld, seedRevision, type RevisionOver } from "../../../../tests/support/launch-world.ts";
import { createTestStorage, type TestStorage } from "../../../../tests/support/sqlite-port.ts";
import { appendEvent } from "../../storage/journal.ts";
import { runMigrations } from "../../storage/migrate.ts";
import { MIGRATION_DEFS } from "../../storage/migrations/index.ts";
import { createUnitOfWork, type Tx, type UnitOfWork } from "../../storage/unit-of-work.ts";
import { bindInTx, checkObservedModel, registerDispatchInTx, type DispatchDeps } from "../dispatch/registry.ts";
import { runSpawnInTx } from "../dispatch/spawn-flow.ts";
import { spawnPayloadHash } from "../dispatch/payload-hash.ts";
import { executorActorId, executorBlocked, executorPin, resolveExecutor, type PinLink, type RecordExecutor } from "./executor-identity.ts";

const MODEL = "claude-sonnet-5-5";
const KEY = `["n1","claude-code","${MODEL}"]`;

let st: TestStorage;
let uow: UnitOfWork;
let ids: number;

const run = <T>(fn: (tx: Tx) => T): T => {
  const done = uow.run(fn);
  if (!done.ok) throw new Error(`${done.error.code}/${done.error.reason}`);
  return done.value;
};
const exec = (sql: string, params: readonly (string | number | null)[] = []) => run((tx) => void tx.run(sql, params));
const stamp = () => ({ now: 10, actor: { kind: "user" as const, id: "owner" }, correlationId: "corr-pin", newId: () => `n-${++ids}` });
const record: RecordExecutor = (tx, event, link) => appendEvent(tx, {
  ...event, action: "executor.assigned", result: "ok", confidence: "observed", entityRefs: [{ type: "task", id: link.task_id, rev: 1 }], payload: link,
});
const pin = (over: Partial<PinLink> = {}) => run((tx) => executorPin(record)(tx, stamp(), { taskId: "t1", assignmentId: "as1", attemptId: "at1", ...over }));
const attempt = (id: string, no: number) => exec(
  "INSERT INTO execution_attempt (id, task_id, assignment_id, attempt_no, node_id, host_id, fence_epoch, fence_attempt, execution_state, created_at, updated_at, created_by) VALUES (?, 't1', 'as1', ?, 'n1', 'h1', 3, ?, 'queued', 1, 1, 'seed')",
  [id, no, no],
);
const registry = () => st.port.all("SELECT actor_id, key_kind, subject_key FROM executor_identity ORDER BY actor_id");
const links = () => st.port.all<{ payload_json: string }>("SELECT payload_json FROM event WHERE action = 'executor.assigned' ORDER BY seq").map((row) => JSON.parse(row.payload_json) as object);
const facts = (model: string, nodeId = "n1") => ({ nodeId, providerId: "claude-code", model });
const resolve = (model: string, nodeId = "n1") => run((tx) => resolveExecutor(tx, facts(model, nodeId), stamp()));
/** Замена ревизии назначения другой: опубликованные неизменяемы, черновику состояние ставится при вставке. */
const useRevision = (over: RevisionOver) => {
  run((tx) => seedRevision(tx, over));
  exec("UPDATE assignment SET profile_revision_id = ? WHERE id = 'as1'", [over.id!]);
};

beforeEach(() => {
  st = createTestStorage();
  if (!runMigrations({ holdBreaking: false, port: st.port, host: st.host, defs: MIGRATION_DEFS, now: () => 0 }).ok) throw new Error("migrations");
  uow = createUnitOfWork(st.port, () => null);
  ids = 0;
  run(seedLaunchWorld);
  attempt("at1", 1);
});
afterEach(() => st.close());

describe("реестр", () => {
  it("один ключ — один идентификатор; другая модель, узел или написание — другой исполнитель", () => {
    expect([resolve("m1"), resolve("m1"), resolve("m2"), resolve("M1"), resolve("m1", "n2")]).toEqual(["exec:n-1", "exec:n-1", "exec:n-2", "exec:n-3", "exec:n-4"]);
    expect(registry()).toEqual([
      { actor_id: "exec:n-1", key_kind: "node_provider_model", subject_key: '["n1","claude-code","m1"]' },
      { actor_id: "exec:n-2", key_kind: "node_provider_model", subject_key: '["n1","claude-code","m2"]' },
      { actor_id: "exec:n-3", key_kind: "node_provider_model", subject_key: '["n1","claude-code","M1"]' },
      { actor_id: "exec:n-4", key_kind: "node_provider_model", subject_key: '["n2","claude-code","m1"]' },
    ]);
  });
});

describe("закрепление за попыткой", () => {
  it("строка реестра, связь из четырёх идентификаторов, провайдер и модель попытки", () => {
    expect(pin()).toBeUndefined();
    expect(registry()).toEqual([{ actor_id: "exec:n-1", key_kind: "node_provider_model", subject_key: KEY }]);
    expect(links()).toEqual([{ task_id: "t1", assignment_id: "as1", attempt_id: "at1", actor_id: "exec:n-1" }]);
    expect(st.port.get("SELECT provider_id, model FROM execution_attempt WHERE id = 'at1'")).toEqual({ provider_id: "claude-code", model: MODEL });
    expect(st.port.get("SELECT origin_node_id, correlation_id FROM event WHERE action = 'executor.assigned'")).toEqual({ origin_node_id: "n1", correlation_id: "corr-pin" });
  });

  const untouched = () => {
    expect([registry(), links()]).toEqual([[], []]);
    expect(st.port.get("SELECT provider_id, model FROM execution_attempt WHERE id = 'at1'")).toEqual({ provider_id: null, model: null });
  };

  const archived = { reason: "profile_archived" };
  it.each<[string, () => void, Partial<PinLink>, object]>([
    ["нет назначения", () => undefined, { assignmentId: "as9" }, {}],
    ["назначение другой задачи", () => undefined, { taskId: "t9" }, {}],
    ["в ревизии нет провайдера", () => useRevision({ id: "pr2", set: { "model.provider_id": "" } }), {}, {}],
    ["в ревизии нет модели", () => useRevision({ id: "pr2", set: { "model.model_id": "" } }), {}, {}],
    ["черновик", () => useRevision({ id: "pr2", state: "draft" }), {}, {}],
    ["проверенная, но не опубликованная", () => useRevision({ id: "pr2", state: "validated" }), {}, {}],
    ["архивная", () => useRevision({ id: "pr2", state: "archived" }), {}, archived],
  ])("%s → отказ, следов нет", (_name, spoil, over, refusal) => {
    spoil();
    expect(run((tx) => executorBlocked(tx, { taskId: "t1", assignmentId: "as1", ...over }))).toEqual(refusal);
    expect(pin(over)).toEqual(refusal);
    untouched();
  });

  it("производный идентификатор в реестре в связь не попадает", () => {
    exec("INSERT INTO executor_identity (actor_id, key_kind, subject_key, created_at, updated_at, created_by) VALUES ('attempt:att-dev', 'node_provider_model', ?, 1, 1, 'seed')", [KEY]);
    expect(run((tx) => executorBlocked(tx, { taskId: "t1", assignmentId: "as1" }))).toEqual({});
    expect(pin()).toEqual({});
    expect(links()).toEqual([]);
  });

  it("D924: новая опубликованная ревизия посреди проверки не меняет исполнителя возвращённой попытки", () => {
    expect(pin()).toBeUndefined();
    run((tx) => tx.run(
      "INSERT INTO agent_profile_revision (id, profile_id, rev_no, state, content_hash, body_json, created_at, updated_at, created_by) SELECT 'pr2', profile_id, 2, 'published', content_hash, json_set(body_json, '$.model.model_id', 'claude-opus-5-5'), 2, 2, 'seed' FROM agent_profile_revision WHERE id = 'pr1'",
    ));
    attempt("at2", 2);
    expect(pin({ attemptId: "at2" })).toBeUndefined();
    expect(links()).toEqual([
      { task_id: "t1", assignment_id: "as1", attempt_id: "at1", actor_id: "exec:n-1" },
      { task_id: "t1", assignment_id: "as1", attempt_id: "at2", actor_id: "exec:n-1" },
    ]);
    expect(st.port.get("SELECT provider_id, model FROM execution_attempt WHERE id = 'at2'")).toEqual({ provider_id: "claude-code", model: MODEL });
    expect(registry()).toHaveLength(1);
  });

  it("D924: ревизию отправили в архив — возвращённой попытке исполнитель не закрепляется", () => {
    expect(pin()).toBeUndefined();
    exec("UPDATE agent_profile_revision SET state = 'archived', updated_at = 2 WHERE id = 'pr1'");
    attempt("at2", 2);
    expect(pin({ attemptId: "at2" })).toEqual({ reason: "profile_archived" });
    expect(links()).toHaveLength(1);
  });
});

describe("порт постоянного идентификатора", () => {
  const deps = (): Omit<DispatchDeps, "uow"> => ({ clock: { now: () => 20 } as DispatchDeps["clock"], nodeId: "n1", newId: () => `d-${++ids}`, createdBy: "test" });
  const actor = (provider = "claude-code", attemptId = "at1") => run((tx) => executorActorId(tx, attemptId, provider));
  /** Запись запуска попытки `at1`, привязанный тред и наблюдение модели хостом. */
  const launched = (observed: string | null, requested = MODEL) => run((tx) => {
    const request = { projectId: "bbp1", providerId: "claude-code", model: requested, permissionMode: "accept-edits", environment: { type: "host", hostId: "h1", workspace: { type: "managed-worktree", baseBranch: { kind: "default" } } }, title: "t", prompt: "p" } as const;
    const payloadHash = spawnPayloadHash(request);
    const meta = { clusterId: "u1", dispatchId: "d1", assignmentId: "as1", attemptId: "at1", epoch: 3, fence: 1, payloadHash };
    const registered = registerDispatchInTx(tx, deps(), { dispatchId: "d1", clusterId: "u1", assignmentId: "as1", attemptId: "at1", epoch: 3, fenceEpoch: 3, fenceAttempt: 1, correlationId: "corr-d1", payloadHash, side: "executor" });
    const spawned = runSpawnInTx(tx, deps(), "d1", { ...request, metadata: meta }, { id: "at1", rev: 1 });
    if (!registered.ok || !spawned.ok) throw new Error("запуск не записан");
    bindInTx(tx, deps() as DispatchDeps, { dispatchId: "d1", threadNodeId: "n1", threadId: "thr1", source: "spawn_response", isRepeat: false, threadMetadata: { state: "absent" } });
    checkObservedModel(tx, deps() as DispatchDeps, "d1", { nodeId: "n1", threadId: "thr1" }, observed);
  });
  const observe = (observed: string | null) => run((tx) => checkObservedModel(tx, deps() as DispatchDeps, "d1", { nodeId: "n1", threadId: "thr1" }, observed));

  it("связь, тот же провайдер и подтверждённая модель → идентификатор реестра", () => {
    pin();
    launched(MODEL);
    expect(actor()).toBe("exec:n-1");
  });

  it("хост модель не отдал — значения нет; после подтверждения сверкой — есть", () => {
    pin();
    launched(null);
    expect(actor()).toBeUndefined();
    observe(MODEL);
    expect(actor()).toBe("exec:n-1");
  });

  it("другой провайдер свидетельства канала — значения нет", () => {
    pin();
    launched(MODEL);
    expect([actor("codex"), actor("claude")]).toEqual([undefined, undefined]);
  });

  it("хост отдал другую модель — значения нет, в том числе после прежнего подтверждения", () => {
    pin();
    launched(MODEL);
    observe("claude-opus-5-5");
    expect(actor()).toBeUndefined();
  });

  it("подтверждена модель, отличная от модели попытки, — значения нет", () => {
    pin();
    launched("claude-opus-5-5", "claude-opus-5-5");
    expect(actor()).toBeUndefined();
  });

  it("связи нет — значения нет", () => {
    exec("UPDATE execution_attempt SET provider_id = 'claude-code', model = ? WHERE id = 'at1'", [MODEL]);
    launched(MODEL);
    expect(actor()).toBeUndefined();
  });

  it("связь с идентификатором не из реестра — значения нет", () => {
    pin();
    launched(MODEL);
    run((tx) => record(tx, { id: "ev-x", originNodeId: "n1", sourceTs: 3, receivedTs: 3, actor: { kind: "user", id: "owner" }, correlationId: "c" }, { task_id: "t1", assignment_id: "as1", attempt_id: "at1", actor_id: "exec:forged" }));
    expect(actor()).toBeUndefined();
  });

  it("единственная связь называет не того, кто в реестре под ключом попытки, — значения нет", () => {
    resolve(MODEL);
    exec("UPDATE execution_attempt SET provider_id = 'claude-code', model = ? WHERE id = 'at1'", [MODEL]);
    launched(MODEL);
    run((tx) => record(tx, { id: "ev-x", originNodeId: "n1", sourceTs: 3, receivedTs: 3, actor: { kind: "user", id: "owner" }, correlationId: "c" }, { task_id: "t1", assignment_id: "as1", attempt_id: "at1", actor_id: "exec:forged" }));
    expect(actor()).toBeUndefined();
  });

  it("попытки нет — значения нет", () => {
    expect(actor("claude-code", "at9")).toBeUndefined();
  });
});
