// P7-08b: каждый приёмник — на настоящей базе и настоящем очистителе. Контрольные значения выдуманы.
import { readdirSync, readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cleanLog, safeLog } from "../../src/adapters/bb/events.ts";
import { createEstimateOperations } from "../../src/core/application/forecast/estimate-ops.ts";
import { registerCatalogOperations } from "../../src/core/application/ops/register.ts";
import { createOperationRegistry } from "../../src/core/application/registry.ts";
import { createApplication } from "../../src/core/application/execute.ts";
import { OperationError, operationError } from "../../src/core/application/errors.ts";
import { buildBundle } from "../../src/core/context/bundle/build.ts";
import { prepareText } from "../../src/core/context/outgoing.ts";
import { createSanitizer } from "../../src/core/context/sanitizer.ts";
import { openQuestion } from "../../src/core/observability/attention/questions.ts";
import { spawnPayloadHash } from "../../src/core/orchestration/dispatch/payload-hash.ts";
import { raiseQuestion, registerDispatch, restoreDuplicateQuestion, type DispatchDeps } from "../../src/core/orchestration/dispatch/registry.ts";
import { createSpawnOutcomeHandler, runSpawn } from "../../src/core/orchestration/dispatch/spawn-flow.ts";
import { guardDuplicates } from "../../src/core/orchestration/dispatch/duplicate-guard.ts";
import { escalateUnknownAttempt, reconcile } from "../../src/core/orchestration/dispatch/reconcile.ts";
import { countReadFailure } from "../../src/core/orchestration/dispatch/read-failures.ts";
import { checkThreadPresence } from "../../src/core/orchestration/dispatch/thread-presence.ts";
import { createDispatcher } from "../../src/core/orchestration/dispatcher/dispatcher.ts";
import { adapterError, type ThreadsPort } from "../../src/core/ports/index.ts";
import { findCommand, recordCommand } from "../../src/core/storage/command-log.ts";
import { markInboxProcessed, putInbox } from "../../src/core/storage/inbox.ts";
import { appendEvent, verifyJournal } from "../../src/core/storage/journal.ts";
import { runMigrations } from "../../src/core/storage/migrate.ts";
import { MIGRATION_DEFS } from "../../src/core/storage/migrations/index.ts";
import { createOutboxRepository, enqueue, type OutboxIntent } from "../../src/core/storage/outbox.ts";
import { createUnitOfWork, type Tx, type UnitOfWork } from "../../src/core/storage/unit-of-work.ts";
import type { SecretEntry } from "../../src/core/context/sensitive/value-ref.ts";
import { createOpsKit, createTestEvidence, OPEN_LAYERS, OWNER, REAL_FREEZE, agent, type Kit, PINNED } from "../support/ops-kit.ts";
import { composeApplication } from "../../src/composition/application.ts";
import { freezeRules, stopParticipant } from "../../src/composition/stop.ts";
import { createSnapshotLoader } from "../../src/core/application/ops/snapshot.ts";
import { authorizeWithGuard } from "../../src/core/application/ops/register.ts";
import type { Application } from "../../src/core/application/execute.ts";
import { createTestStorage, type TestStorage } from "../support/sqlite-port.ts";
import { createStorageHost, disposeStorageHosts } from "../support/fake-storage-host.ts";
import { createTestSubjects } from "../support/ops-kit.ts";
import { registerStorage } from "../../src/composition/storage.ts";
import { imperiumParts } from "../../src/composition/root.ts";
import { startImperium, type ImperiumParts } from "../../src/adapters/bb/imperium-start.ts";
import { createFakeBb } from "../support/fake-bb.ts";
import { createProjectsKit, NODE } from "../support/projects-kit.ts";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { cleanerOf } from "../../src/core/storage/sanitizer.ts";
import { registerComponent, type Write } from "../../src/core/upstreams/component.ts";
import { recordCandidates } from "../../src/core/upstreams/candidate.ts";
import { recordDecision } from "../../src/core/upstreams/decision.ts";
import { recordSnapshot } from "../../src/core/capabilities/effective/store.ts";
import { writeBundle } from "../../src/core/context/bundle/store.ts";
import { startOrchestration, type StorageStarter } from "../../src/adapters/bb/orchestration-start.ts";
import { createSensitiveSnapshot } from "../../src/adapters/bb/sensitive-snapshot.ts";
import { createHostSql } from "../../src/adapters/bb/storage.ts";
import { createReadyGate } from "../../src/core/orchestration/dispatcher/startup.ts";
import { createTaskCampaignOperations } from "../../src/core/application/ops/register.ts";
import { PERMISSION_ACTIONS } from "../../src/core/application/permissions/vocab.ts";
import { draftContract, acceptContract, type Caller } from "../../src/core/planning/contract.ts";
import { withdrawRequirement } from "../../src/core/planning/decisions.ts";
import { addRequirement } from "../../src/core/planning/requirements.ts";
import { writeCriterionChange } from "../../src/core/quality/criterion-write.ts";
import { attemptProgress } from "../../src/core/orchestration/dispatch/attempt-progress.ts";

const [C1, C2, C3] = ["SECRET-CANARY-1", "SECRET-CANARY-2", "SECRET-CANARY-3"] as const;
const REF1 = "credential_ref:mcp_token";

let st: TestStorage;
let uow: UnitOfWork;
let known: SecretEntry[];
beforeEach(() => {
  st = createTestStorage();
  expect(runMigrations({ holdBreaking: false, port: st.port, host: st.host, defs: MIGRATION_DEFS, now: () => 0 }).ok).toBe(true);
  known = [{ ref: "mcp_token", value: C1 }, { ref: "node_transport_token", value: C2 }, { ref: "node_key", value: C3 }];
  uow = createUnitOfWork(st.port, () => null, createSanitizer(() => known));
});
afterEach(() => st.close());

const value = <T>(fn: (tx: Tx) => T): T => {
  const done = uow.run(fn);
  if (!done.ok) throw new Error(`${done.error.code}/${done.error.reason}`);
  return done.value;
};
const refusal = (fn: (tx: Tx) => unknown) => {
  const done = uow.run(fn);
  return done.ok ? "ok" : `${done.error.code}/${done.error.reason}`;
};
const cell = (sql: string): string => Object.values(st.port.get<Record<string, string>>(sql) ?? {})[0] as string;
const count = (table: string): number => Number(cell(`SELECT COUNT(*) AS n FROM ${table}`));

describe("event: журнал", () => {
  const event = (over: object) => ({
    id: "e1", originNodeId: "n1", sourceTs: 1, receivedTs: 1, confidence: "observed" as const, actor: { kind: "user", id: "u1" },
    action: "task.update", correlationId: "c1", entityRefs: [{ type: "task", id: "t1", rev: 2 }], result: "ok", ...over,
  });

  it("payload, reason, permission и actor очищены до записи и до хэша цепочки", () => {
    value((tx) => appendEvent(tx, event({
      payload: { password: "x9", note: "ok", body: `значение ${C1}` }, reason: `из-за ${C2}`, permission: { via: C3 }, actor: { kind: "user", id: "u1", via: C1 },
    })));
    expect(cell("SELECT payload_json FROM event")).toBe(`{"body":"значение ${REF1}","note":"ok","password":"[redacted]"}`);
    expect(cell("SELECT reason FROM event")).toBe("из-за credential_ref:node_transport_token");
    expect(cell("SELECT permission_json FROM event")).toBe('{"via":"credential_ref:node_key"}');
    expect(cell("SELECT actor_json FROM event")).toBe(`{"id":"u1","kind":"user","via":"${REF1}"}`);
    expect(verifyJournal(uow, { full: true }).ok).toBe(true);
  });

  it("строка 262145 байт — метка, остальная запись цела", () => {
    value((tx) => appendEvent(tx, event({ payload: { id: "t1", body: "a".repeat(262_145) } })));
    expect(cell("SELECT payload_json FROM event")).toBe('{"body":"[redacted:oversize 262145]","id":"t1"}');
  });

  it("представимость проверяется на исходном: непредставимый payload по-прежнему отказ", () => {
    expect(refusal((tx) => appendEvent(tx, event({ payload: { at: new Date(0) } })))).toBe("invalid_argument/payload_not_canonical");
    expect(count("event")).toBe(0);
  });
});

describe("command_log: исход и автор", () => {
  const envelope = { commandId: "cmd1", name: "task.update", actor: { kind: "user", id: "u1", via: C1 }, issuedAt: 1 };

  it("записано очищенное; возвращённый исход равен сохранённому", () => {
    const first = value((tx) => recordCommand(tx, envelope, { request_hash: "h", result: { status: "failed", params: { message: C2 } } }));
    const stored = uow.read((rd) => findCommand(rd, "cmd1"));
    expect(first).toEqual({ recorded: true, outcome: { request_hash: "h", result: { status: "failed", params: { message: "credential_ref:node_transport_token" } } } });
    expect(stored?.outcome).toEqual(first.outcome);
    expect(stored?.actor).toEqual({ kind: "user", id: "u1", via: REF1 });
    const repeat = value((tx) => recordCommand(tx, envelope, { other: true }));
    expect(repeat).toEqual({ recorded: false, outcome: first.outcome });
  });
});

describe("inbox: текст", () => {
  const input = (payload: unknown) => ({ id: "i1", source: "bb", sourceKey: "bb:k:t:1", payload, receivedTs: 1 });

  it("значение — ссылкой; поле token с обычным идентификатором не меняется", () => {
    value((tx) => putInbox(tx, input({ token: "thr_abc123", body: `ключ ${C1}` })));
    expect(cell("SELECT payload_json FROM inbox")).toBe(`{"body":"ключ ${REF1}","token":"thr_abc123"}`);
  });

  it("строка сверх предела — отказ, строк 0", () => {
    expect(refusal((tx) => putInbox(tx, input({ body: "a".repeat(262_145) })))).toBe("invalid_argument/sensitive_payload");
    expect(count("inbox")).toBe(0);
  });
});

describe("outbox: сторож, повтор, last_error", () => {
  const intent = (over: Partial<OutboxIntent> = {}): OutboxIntent => ({
    id: "o1", kind: "spawn", effectClass: "mutating", payload: { task: "t1" }, dedupeKey: "spawn:t1:1", createdAt: 1, createdBy: "orchestration", ...over,
  });

  it("неподготовленный текст — отказ sensitive_payload, строк 0", () => {
    expect(refusal((tx) => enqueue(tx, intent({ payload: { task: `ключ ${C1}` } })))).toBe("invalid_argument/sensitive_payload");
    expect(count("outbox")).toBe(0);
  });

  it("остановка ставится всегда: даже когда идентификатор совпал с известным значением", () => {
    value((tx) => enqueue(tx, intent({ kind: "thread.stop", effectClass: "idempotent", payload: { threadId: C1 } })));
    expect(count("outbox")).toBe(1);
  });

  it("обычный текст со словами token и password — побайтно", () => {
    const task = "const token = parse(next)\nif (token === null) return\nПоле password: z.string().min(8) не менять";
    value((tx) => enqueue(tx, intent({ payload: { task } })));
    expect(cell("SELECT payload_json FROM outbox")).toBe(JSON.stringify({ task }));
  });

  it("добавление в список значения, которого нет в тексте, повтор не меняет", () => {
    value((tx) => enqueue(tx, intent()));
    known.push({ ref: "extra", value: "SECRET-CANARY-9" });
    expect(value((tx) => enqueue(tx, intent({ id: "o2" })))).toEqual({ id: "o1", duplicate: true });
  });

  it("значение стало известным после постановки: повтор с подготовленным текстом — прежняя строка, она не переписана", () => {
    known = [];
    value((tx) => enqueue(tx, intent({ payload: { task: `ключ ${C2}` } })));
    known = [{ ref: "node_transport_token", value: C2 }];
    expect(value((tx) => enqueue(tx, intent({ id: "o2", payload: { task: "ключ credential_ref:node_transport_token" } })))).toEqual({ id: "o1", duplicate: true });
    expect(cell("SELECT payload_json FROM outbox")).toBe(JSON.stringify({ task: `ключ ${C2}` }));
    expect(refusal((tx) => enqueue(tx, intent({ id: "o3", payload: { task: "другое" } })))).toBe("invalid_argument/dedupe_conflict");
  });

  it("текст ошибки очищен при failed, release и cancel", () => {
    const outbox = createOutboxRepository(uow);
    value((tx) => {
      enqueue(tx, intent({ id: "f", dedupeKey: "f" }));
      enqueue(tx, intent({ id: "r", dedupeKey: "r", effectClass: "read" }));
      enqueue(tx, intent({ id: "c", dedupeKey: "c", nextAt: 9 }));
    });
    outbox.claim(1, 10);
    outbox.markFailed("f", { now: 2, error: `отказ ${C3}` });
    outbox.release("r", { now: 2, nextAt: 3, error: `отказ ${C3}` });
    outbox.cancel("c", { now: 2, error: `отказ ${C3}` });
    expect(st.port.all("SELECT id, last_error FROM outbox ORDER BY id")).toEqual(["c", "f", "r"].map((id) => ({ id, last_error: "отказ credential_ref:node_key" })));
  });
});

describe("orchestration: запуск треда, выдача, вопросы", () => {
  let deps: DispatchDeps;
  let calls: number;
  let stops: number;
  let fail: string;
  const ghp = "ghp_" + "A1b2C3d4".repeat(5);
  const request = (prompt: string) => ({ projectId: "p1", prompt, providerId: "claude-code", model: "claude-sonnet-5-5", environment: { type: "project-default" as const }, title: "t" });
  const full = (prompt: string, hash = spawnPayloadHash(request(prompt))) => ({
    ...request(prompt), metadata: { clusterId: "c1", dispatchId: "d1", assignmentId: "as1", attemptId: "at1", epoch: 3, fence: 1, payloadHash: hash },
  });
  const register = (prompt: string) =>
    expect(registerDispatch(deps, { dispatchId: "d1", clusterId: "c1", assignmentId: "as1", attemptId: "at1", epoch: 3, fenceEpoch: 3, fenceAttempt: 1, correlationId: "cr1", payloadHash: spawnPayloadHash(request(prompt)), side: "executor" }).ok).toBe(true);
  const dispatcher = (fresh?: () => Promise<boolean>) => {
    const threads = {
      spawnThread: async () => (calls++, { ok: false, error: adapterError("AdapterRejected", fail) }),
      stopThread: async () => (stops++, { ok: true, value: { status: "stopping" } }),
    } as unknown as ThreadsPort;
    const live = createDispatcher({ recoverStops: () => undefined,
      uow, outbox: createOutboxRepository(uow), clock: deps.clock, threads, federation: { sendToNode: async () => ({ ok: true, value: { delivered: true } }) },
      isReady: () => true, safeMode: () => null, onOutcome: createSpawnOutcomeHandler(deps), ...(fresh === undefined ? {} : { fresh }),
    });
    live.start();
    running = live;
    return live;
  };
  let running: ReturnType<typeof createDispatcher> | undefined;
  afterEach(() => running?.stop());
  const prepared = (text: string): string => {
    const out = prepareText(text, known);
    if (!out.ok) throw new Error(out.code);
    return out.text;
  };

  beforeEach(() => {
    let seq = 0;
    calls = 0;
    stops = 0;
    fail = "отказ";
    deps = { uow, clock: { now: () => 10_000 }, nodeId: "n1", newId: () => `id-${++seq}`, createdBy: "orchestration" };
    st.port.run("INSERT INTO task (id, campaign_id, project_id, title, phase, availability, current_assignment_id, current_attempt_id, created_at, updated_at, created_by) VALUES ('t1', 'cm1', 'p1', 'т', 'work', 'runnable', 'as1', 'at1', 1, 1, 'x')");
    st.port.run("INSERT INTO assignment (id, task_id, profile_revision_id, assignee_node_id, authority_json, state, epoch, created_at, updated_at, created_by) VALUES ('as1', 't1', 'pr1', 'n1', '{}', 'active', 3, 1, 1, 'x')");
    st.port.run("INSERT INTO execution_attempt (id, task_id, assignment_id, attempt_no, node_id, fence_epoch, fence_attempt, execution_state, created_at, updated_at, created_by) VALUES ('at1', 't1', 'as1', 1, 'n1', 3, 1, 'dispatching', 1, 1, 'x')");
  });

  it("подготовленное до регистрации поручение запускается: ссылка вместо значения, отметка вместо токена", () => {
    const prompt = prepared(`ключ ${C1}, токен ${ghp}, const token = parse(next)`);
    register(prompt);
    expect(runSpawn(deps, "d1", full(prompt))).toMatchObject({ ok: true, value: { enqueued: true } });
    expect(JSON.parse(cell("SELECT payload_json FROM outbox")).prompt).toBe(`ключ ${REF1}, токен [redacted], const token = parse(next)`);
    expect(cell("SELECT payload_hash FROM remote_dispatch")).toBe(spawnPayloadHash(request(prompt)));
  });

  it("замена после регистрации невозможна: хэш исходного, подан подготовленный — DispatchConflict", () => {
    register(`ключ ${C1}`);
    const late = prepared(`ключ ${C1}`);
    expect(runSpawn(deps, "d1", full(late))).toMatchObject({ ok: false, error: { code: "DispatchConflict" } });
    expect(count("outbox")).toBe(0);
  });

  it("неподготовленный текст в runSpawn — sensitive_payload, строк 0, состояние прежнее", () => {
    register(`ключ ${C1}`);
    expect(runSpawn(deps, "d1", full(`ключ ${C1}`))).toEqual({ ok: false, error: { code: "sensitive_payload" } });
    expect([count("outbox"), cell("SELECT state FROM remote_dispatch")]).toEqual([0, "registered"]);
  });

  it("значение стало известным после постановки: выдача — failed sensitive_payload, вызовов порта 0", async () => {
    known = [];
    register(`ключ ${C2}`);
    runSpawn(deps, "d1", full(`ключ ${C2}`));
    known = [{ ref: "node_transport_token", value: C2 }];
    expect(await dispatcher().tick()).toMatchObject({ claimed: 1, failed: 1, errors: [] });
    expect(calls).toBe(0);
    expect(st.port.get("SELECT state, last_error FROM outbox")).toEqual({ state: "failed", last_error: "sensitive_payload" });
    expect(cell("SELECT last_error_code FROM remote_dispatch")).toBe("sensitive_payload");
  });

  it.each([["без конфликта привязки", false], ["с конфликтом привязки — вопрос владельцу", true]])(
    "D873: дубль без списка значений, %s: лишний тред остановлен и убран в архив", async (_, conflict) => {
      register("работа");
      runSpawn(deps, "d1", full("работа"));
      st.port.run("UPDATE remote_dispatch SET state = 'bound', thread_node_id = 'n1', thread_id = 'th1'");
      st.port.run("UPDATE outbox SET state = 'done'");
      if (conflict) {
        value((tx) => appendEvent(tx, {
          id: "conflict", originNodeId: "n1", sourceTs: 1, receivedTs: 1, confidence: "observed", actor: { kind: "system", id: "orchestration" },
          action: "dispatch.binding_conflict", result: "other_thread_bound", correlationId: "cr1",
          entityRefs: [{ type: "remote_dispatch", id: "d1", rev: 1 }, { type: "thread", id: "n1:th3", rev: 0 }],
        }));
      }
      const meta = full("работа").metadata;
      const listed = ["th1", "th2"].map((id) => ({ id, projectId: "p1", deletedAt: null, imperium: { state: "dispatch" as const, value: meta } }));
      const blind = createUnitOfWork(st.port, () => null, createSanitizer(() => null));
      const done: string[] = [];
      const threads = {
        listThreads: async () => ({ ok: true, value: listed }),
        stopThread: async ({ threadId }: { threadId: string }) => (done.push(`stop ${threadId}`), { ok: true, value: { status: "stopping" } }),
        archiveThread: async ({ threadId }: { threadId: string }) => (done.push(`archive ${threadId}`), { ok: true, value: { status: "archived" } }),
      } as unknown as ThreadsPort;
      expect(await guardDuplicates({ ...deps, uow: blind, threads, pluginId: "imperium" }, "d1")).toMatchObject({ ok: true, value: { fenced: [{ nodeId: "n1", threadId: "th2" }] } });
      const live = createDispatcher({ recoverStops: () => undefined,
        uow: blind, outbox: createOutboxRepository(blind), clock: deps.clock, threads, federation: { sendToNode: async () => ({ ok: true, value: { delivered: true } }) },
        isReady: () => true, safeMode: () => null, fresh: async () => false,
      });
      live.start();
      running = live;
      await live.tick();
      expect(done.sort()).toEqual(["archive th2", "stop th2"]);
      expect(st.port.all("SELECT text FROM question")).toEqual(conflict ? [{ text: "Возможный дубликат запуска. Проверьте треды: n1:th1, n1:th3." }] : []);
    });

  it("D873: сверка без списка значений при двух тредах одного запуска — ранний привязан, лишний остановлен и убран в архив", async () => {
    register("работа");
    runSpawn(deps, "d1", full("работа"));
    st.port.run("UPDATE outbox SET state = 'done'");
    st.port.run("UPDATE remote_dispatch SET state = 'unknown'");
    const meta = full("работа").metadata;
    const listed = ["th1", "th2"].map((id) => ({ id, projectId: "p1", model: "claude-sonnet-5-5", deletedAt: null, imperium: { state: "dispatch" as const, value: meta } }));
    const done: string[] = [];
    const threads = {
      listThreads: async () => ({ ok: true, value: listed }),
      getThread: async ({ threadId }: { threadId: string }) => ({ ok: true, value: listed.find((s) => s.id === threadId) }),
      listThreadEvents: async ({ threadId }: { threadId: string }) => ({ ok: true, value: { events: [{ at: threadId === "th1" ? 1 : 2 }] } }),
      stopThread: async ({ threadId }: { threadId: string }) => (done.push(`stop ${threadId}`), { ok: true, value: { status: "stopping" } }),
      archiveThread: async ({ threadId }: { threadId: string }) => (done.push(`archive ${threadId}`), { ok: true, value: { status: "archived" } }),
    } as unknown as ThreadsPort;
    const blind = createUnitOfWork(st.port, () => null, createSanitizer(() => null));
    expect(await reconcile({ ...deps, uow: blind, threads, pluginId: "imperium" }, "d1")).toEqual({ ok: true, value: { result: "bound", thread: { nodeId: "n1", threadId: "th1" } } });
    const live = createDispatcher({ recoverStops: () => undefined,
      uow: blind, outbox: createOutboxRepository(blind), clock: deps.clock, threads, federation: { sendToNode: async () => ({ ok: true, value: { delivered: true } }) },
      isReady: () => true, safeMode: () => null, fresh: async () => false,
    });
    live.start();
    running = live;
    await live.tick();
    expect(done.sort()).toEqual(["archive th2", "stop th2"]);
    expect(cell("SELECT text FROM question")).toBe("Найдено несколько тредов одного запуска: оставлен ранний, остальные остановлены и архивируются. Проверьте результат.");
  });

  const blindUow = () => createUnitOfWork(st.port, () => null, createSanitizer(() => null));
  const questions = () => st.port.all<{ text: string }>("SELECT text FROM question ORDER BY id").map((row) => row.text);
  const taskState = () => st.port.get("SELECT availability, block_reason FROM task WHERE id = 't1'");

  it("сверка с P3D-03f: пропавший тред без списка значений — переход попытки и вопрос записаны", async () => {
    register("работа");
    runSpawn(deps, "d1", full("работа"));
    st.port.run("UPDATE outbox SET state = 'done'");
    st.port.run("UPDATE remote_dispatch SET state = 'bound', thread_node_id = 'n1', thread_id = 'th1'");
    st.port.run("UPDATE execution_attempt SET execution_state = 'running', thread_node_id = 'n1', thread_id = 'th1'");
    const row = st.port.get<Parameters<typeof restoreDuplicateQuestion>[2]>("SELECT * FROM remote_dispatch")!;
    const threads = { getThread: async () => ({ ok: false as const, error: adapterError("AdapterRejected", "нет", { reason: "thread_not_found" }) }) };
    expect(await checkThreadPresence({ ...deps, uow: blindUow(), threads: threads as never }, row)).toEqual({ ok: true, value: "gone" });
    expect(questions()).toEqual(["orchestration.thread_gone.not_found"]);
    expect(taskState()).toEqual({ availability: "waiting_decision", block_reason: "decision_pending" });
  });

  it("сверка с P3D-03f: чтение хоста отказывает без списка значений — счёт доходит до порога и вопрос записан", () => {
    register("работа");
    const blind = blindUow();
    for (let i = 0; i < 3; i += 1) expect(countReadFailure({ ...deps, uow: blind }, "d1", { code: "timeout", threadId: "th1" })).toEqual({ ok: true, value: true });
    expect(questions()).toEqual(["orchestration.reconcile_stuck"]);
  });

  const UNKNOWN_TEXT = "Исход запуска неизвестен: тред не найден после окна сверки, повтор запрещён. Определите результат вручную.";

  it("вопрос сверки, собранный кодом, не ждёт списка значений: неизвестный исход записан вместе с блоком задачи", () => {
    register("работа");
    runSpawn(deps, "d1", full("работа"));
    st.port.run("UPDATE remote_dispatch SET state = 'unknown'");
    const row = st.port.get<Parameters<typeof restoreDuplicateQuestion>[2]>("SELECT * FROM remote_dispatch")!;
    expect(blindUow().run((tx) => escalateUnknownAttempt(tx, deps, {
      attemptId: "at1", dispatch: row, code: "dispatch.unknown_attempt_state", text: UNKNOWN_TEXT, detail: { dispatchId: "d1", sideEffecting: true },
    })).ok).toBe(true);
    expect(questions()).toEqual([UNKNOWN_TEXT]);
    expect(taskState()).toEqual({ availability: "unknown", block_reason: "unknown_attempt_state" });
  });

  it.each([
    ["поле вне схемы", { detail: { dispatchId: "d1", note: "x" } }],
    ["свободный текст на месте идентификатора", { detail: { dispatchId: "d1 и ещё" } }],
    ["свободный текст на месте идентификатора в списке", { detail: { dispatchId: "d1", threadIds: ["th1", "два слова"] } }],
    ["фраза не из перечня", { text: "Свободный текст." }],
    ["в подстановке списка не идентификатор", { text: "Возможный дубликат запуска. Проверьте треды: th1, два слова." }],
    ["в подстановке ключа не идентификатор", { text: "orchestration.thread_gone.так вышло" }],
    ["за фразой из перечня дописан текст", { text: "orchestration.reconcile_stuck и ещё" }],
    ["код не идентификатор", { code: "два слова" }],
  ])("без списка значений отказ: %s", (_name, over) => {
    const done = blindUow().run((tx) => raiseQuestion(tx, deps, { key: "k", taskId: "t1", code: "x", text: "orchestration.reconcile_stuck", detail: { dispatchId: "d1" }, ...over }));
    expect(done).toMatchObject({ ok: false, error: { reason: "sensitive_payload" } });
    expect(questions()).toEqual([]);
  });

  it("значение стало известным после постановки: thread.send и node.send — failed sensitive_payload, вызовов порта 0", async () => {
    known = [];
    value((tx) => {
      enqueue(tx, { id: "send", kind: "thread.send", effectClass: "mutating", payload: { threadId: "th1", text: C2 }, dedupeKey: "send", createdAt: 1, createdBy: "x" });
      enqueue(tx, { id: "node", kind: "node.send", effectClass: "mutating", targetNodeId: "n2", payload: { envelope: { kind: "note", payload: C2 } }, dedupeKey: "node", createdAt: 1, createdBy: "x" });
    });
    known = [{ ref: "node_transport_token", value: C2 }];
    const sent: string[] = [];
    const threads = { sendMessage: async () => (sent.push("thread"), { ok: true, value: {} }) } as unknown as ThreadsPort;
    const live = createDispatcher({ recoverStops: () => undefined,
      uow, outbox: createOutboxRepository(uow), clock: deps.clock, threads, federation: { sendToNode: async () => (sent.push("node"), { ok: true, value: { delivered: true } }) },
      isReady: () => true, safeMode: () => null,
    });
    live.start();
    running = live;
    await live.tick();
    expect(sent).toEqual([]);
    expect(st.port.all("SELECT kind, state, last_error FROM outbox ORDER BY kind")).toEqual([
      { kind: "node.send", state: "failed", last_error: "sensitive_payload" }, { kind: "thread.send", state: "failed", last_error: "sensitive_payload" },
    ]);
  });

  it("перед выдачей диспетчер ждёт свежий снимок; не получен — берёт только остановки из идентификаторов", async () => {
    register("работа");
    runSpawn(deps, "d1", full("работа"));
    value((tx) => enqueue(tx, { id: "stop", kind: "thread.stop", effectClass: "idempotent", payload: { threadId: "th1" }, dedupeKey: "stop", createdAt: 1, createdBy: "x" }));
    const rows = () => st.port.all("SELECT kind, state FROM outbox ORDER BY kind");
    expect(await dispatcher(async () => false).tick()).toMatchObject({ claimed: 1 });
    expect([calls, stops]).toEqual([0, 1]);
    expect(rows()).toEqual([{ kind: "thread.spawn", state: "pending" }, { kind: "thread.stop", state: "done" }]);
    running?.stop();
    const order: string[] = [];
    await dispatcher(async () => (order.push(cell("SELECT state FROM outbox WHERE kind = 'thread.spawn'")), true)).tick();
    expect([order, calls]).toEqual([["pending"], 1]);
  });

  it("текст ошибки из исхода очищен в last_error_code и до обрезки до 200 знаков", async () => {
    register("работа");
    runSpawn(deps, "d1", full("работа"));
    // Причина — `AdapterRejected: ` и текст: значение начинается на 190-м знаке и пересекает предел в 200.
    fail = `${"x".repeat(172)} ${C3}`;
    await dispatcher().tick();
    expect(cell("SELECT last_error_code FROM remote_dispatch")).not.toContain("SECRET");
    expect(cell("SELECT last_error FROM outbox")).not.toContain("SECRET");
  });

  it("raiseQuestion и повторное открытие дубля: текст и варианты очищены", () => {
    const question = () => st.port.get<{ text: string; options_json: string }>("SELECT text, options_json FROM question WHERE id = 'question:k'");
    value((tx) => raiseQuestion(tx, deps, { key: "k", taskId: "t1", code: "x", text: `пароль password не нужен, ключ ${C1}`, detail: { note: C2 } }));
    expect(question()).toEqual({ text: `пароль password не нужен, ключ ${REF1}`, options_json: '{"code":"x","detail":{"note":"credential_ref:node_transport_token"}}' });
    st.port.run("UPDATE question SET status = 'superseded'");
    value((tx) => raiseQuestion(tx, deps, { key: "k", taskId: "t1", code: "x", text: `снова ${C3}`, detail: { note: C3 } }));
    expect(question()).toEqual({ text: "снова credential_ref:node_key", options_json: '{"code":"x","detail":{"note":"credential_ref:node_key"}}' });
  });

  it("дубликат запуска: ссылка на тред со значением в вопросе очищена", () => {
    register("работа");
    const row = () => st.port.get<Parameters<typeof restoreDuplicateQuestion>[2]>("SELECT * FROM remote_dispatch")!;
    st.port.run("INSERT INTO outbox (id, kind, effect_class, payload_json, dedupe_key, state, attempts, next_at, created_at, updated_at, created_by) VALUES ('s', 'thread.spawn', 'mutating', '{}', 'dispatch:spawn:d1', 'done', 0, 0, 1, 1, 'x')");
    value((tx) => restoreDuplicateQuestion(tx, deps, row(), [`n1:th1`]));
    value((tx) => restoreDuplicateQuestion(tx, deps, row(), [`n1:${C1}`]));
    expect(cell("SELECT text FROM question")).toContain(`n1:${REF1}`);
    expect(cell("SELECT text FROM question")).not.toContain("SECRET");
    expect(cell("SELECT options_json FROM question")).not.toContain("SECRET");
  });

  it("вопрос из идентификаторов: короткое значение настройки ссылки на треды не переписывает", () => {
    known = [{ ref: "mcp_token", value: "th" }];
    register("работа");
    const row = st.port.get<Parameters<typeof restoreDuplicateQuestion>[2]>("SELECT * FROM remote_dispatch")!;
    st.port.run("INSERT INTO outbox (id, kind, effect_class, payload_json, dedupe_key, state, attempts, next_at, created_at, updated_at, created_by) VALUES ('s', 'thread.spawn', 'mutating', '{}', 'dispatch:spawn:d1', 'done', 0, 0, 1, 1, 'x')");
    value((tx) => restoreDuplicateQuestion(tx, deps, row, ["n1:th1", "n1:th2"]));
    expect(cell("SELECT text FROM question")).toBe("Возможный дубликат запуска. Проверьте треды: n1:th1, n1:th2.");
    expect(JSON.parse(cell("SELECT options_json FROM question")).detail.threads).toEqual(["n1:th1", "n1:th2"]);
  });

  it("openQuestion: очистка до записи, повтор того же входа — тот же вопрос, даже если значение стало известно позже", () => {
    const ctx = { now: 5, actor: { kind: "user", id: "u1" }, originNodeId: "n1", correlationId: "c1", newId: deps.newId };
    const input = {
      campaign_id: "cm1", dedupe_key: "q1", text: `взять ${C1}? поле token не менять`, blocks: ["t1"], kind: "routine" as const, recommendation: "a",
      options: [{ id: "a", label: `да ${C2}`, consequence: `ключ ${C3}` }],
    };
    known = [];
    value((tx) => openQuestion(tx, ctx, input));
    known = [{ ref: "mcp_token", value: C1 }, { ref: "node_transport_token", value: C2 }, { ref: "node_key", value: C3 }];
    expect(value((tx) => openQuestion(tx, ctx, input))).toMatchObject({ ok: true, created: false });
    expect(value((tx) => openQuestion(tx, ctx, { ...input, dedupe_key: "q2" }))).toMatchObject({ ok: true, created: true });
    const row = st.port.get<{ text: string; options_json: string }>("SELECT text, options_json FROM question WHERE id = 'ask:[\"cm1\",\"q2\"]'")!;
    expect(row.text).toBe(`взять ${REF1}? поле token не менять`);
    expect(row.options_json).not.toContain("SECRET");
  });
});

describe("тексты приложения", () => {
  let kit: Kit;
  let seq: number;
  const entries = () => [{ ref: "mcp_token", value: C1 }, { ref: "node_transport_token", value: C2 }, { ref: "node_key", value: C3 }];
  const words = "поле password и token не менять";
  const one = (sql: string) => Object.values(kit.row<Record<string, string>>(sql) ?? {})[0] as string;
  const done = <T>(fn: (tx: Tx) => T): T => {
    const run = kit.uow.run(fn);
    if (!run.ok) throw new Error(`${run.error.code}/${run.error.reason}`);
    return run.value;
  };
  beforeEach(() => {
    seq = 0;
    kit = createOpsKit({ sanitizer: createSanitizer(entries) });
    kit.seedCampaign("c1");
    kit.seedTask("t1", { phase: "work" });
    kit.seedAttempt("t1", "att-dev", "running");
  });
  afterEach(() => kit.close());

  it("task.title: создание и изменение — ссылка вместо значения, слова без значения побайтно", () => {
    const created = kit.execute("task.create", { scope: { campaign: "c1", project: "p1" }, payload: { title: `${words}: ${C1}` } });
    expect(created.status).toBe("ok");
    const id = created.entity_refs[0]!.id;
    expect(one(`SELECT title FROM task WHERE id = '${id}'`)).toBe(`${words}: ${REF1}`);
    expect(JSON.parse(one("SELECT payload_json FROM event WHERE action = 'task.create'")).title).not.toContain("SECRET");
    expect(kit.execute("task.update", { scope: { task: id }, expected_rev: 1, payload: { title: words } }).status).toBe("ok");
    expect(one(`SELECT title FROM task WHERE id = '${id}'`)).toBe(words);
    expect(kit.execute("task.update", { scope: { task: id }, expected_rev: 2, payload: { title: C2 } }).status).toBe("ok");
    expect(one(`SELECT title FROM task WHERE id = '${id}'`)).toBe("credential_ref:node_transport_token");
  });

  it("evidence.command: очищается; отчёт без команды пишет NULL", () => {
    const claimed = { ...agent("dev", "A1claimed"), id_permanent: true };
    expect(kit.execute("result.report", { scope: { task: "t1" }, actor: claimed, payload: { result: "pass", command: `run --x ${C3}`, summary: words } }).status).toBe("ok");
    expect(one("SELECT command FROM evidence")).toBe("run --x credential_ref:node_key");
    expect(kit.execute("result.report", { scope: { task: "t1" }, actor: claimed, payload: { result: "pass" } }).status).toBe("ok");
    expect(kit.row("SELECT count(*) AS n FROM evidence WHERE command IS NULL")).toEqual({ n: 1 });
  });

  it("evidence.command сверх предела — отказ, строк 0", () => {
    const claimed = { ...agent("dev", "A1claimed"), id_permanent: true };
    const result = kit.execute("result.report", { scope: { task: "t1" }, actor: claimed, payload: { result: "pass", command: "a".repeat(262_145) } });
    expect(result.status).not.toBe("ok");
    expect(kit.row("SELECT count(*) AS n FROM evidence")).toEqual({ n: 0 });
  });

  it("примечание оценки: очищено в таблице и в событии", () => {
    const registry = createOperationRegistry();
    registerCatalogOperations(registry, createEstimateOperations({ originNodeId: "node-1", authorize: () => ({ allowed: true }) }));
    const app = createApplication({
      uow: kit.uow, registry, guard: () => ({ allowed: true }), originNodeId: "node-1", now: () => 10_000, newId: () => `e-${++seq}`,
      reportPersistFailure: () => undefined, boundary: kit.subjects.boundary, ownerProof: kit.subjects.ownerProof,
    });
    const envelope = { command_id: "01930000-0000-7000-8000-00000000e001", name: "task.estimate.set", scope: { task: "t1" }, expected_rev: 0, issued_at: 1, correlation_id: "r",
      payload: { plan_rev: 0, min_s: 60, likely_s: 120, max_s: 300, hard_bounds: false, note: `${words} ${C1}` } };
    expect(app.execute(envelope, kit.subjects.rpc(kit.subjects.proof(envelope))).status).toBe("ok");
    expect(one("SELECT note FROM task_estimate")).toBe(`${words} ${REF1}`);
    expect(one("SELECT payload_json FROM event WHERE action = 'task.estimated'")).not.toContain("SECRET");
  });

  it("отказ из-за отсутствия снимка временный: та же команда после получения списка проходит; отказ по значению — нет", () => {
    let loaded = false;
    kit.close();
    kit = createOpsKit({ sanitizer: createSanitizer(() => (loaded ? entries() : null)) });
    kit.seedCampaign("c1");
    kit.seedTask("t2", { phase: "ready" });
    const command_id = "01930000-0000-7000-9000-0000000000f1";
    const create = () => kit.execute("task.create", { command_id, scope: { campaign: "c1", project: "p1" }, payload: { title: words } });
    expect(create()).toMatchObject({ status: "rejected", error: { code: "invalid_argument", params: { reason: "sensitive_payload" }, retryable: true } });
    expect(kit.row("SELECT count(*) AS n FROM command_log")).toEqual({ n: 0 });
    loaded = true;
    expect(create().status).toBe("ok");
    // Форма прав закрыта (P6A-12): секрет может прийти только идентификатором задачи поручения.
    kit.seedTask(C1);
    const assign = kit.execute("task.assign", { scope: { task: "t2" }, expected_rev: 1, payload: { profile_revision_id: "p1", assignee_node_id: "node-2", authority: { review_tasks: [C1] } } });
    expect(assign).toMatchObject({ status: "rejected", error: { params: { reason: "sensitive_payload" }, retryable: false } });
  });

  it("права назначения не переписываются: значение в них отклоняет команду", () => {
    kit.seedTask("t2", { phase: "ready" });
    kit.seedTask(C1);
    const assign = (reviewed: string) => kit.execute("task.assign", { scope: { task: "t2" }, expected_rev: 1, payload: { profile_revision_id: "p1", assignee_node_id: "node-2", authority: { review_tasks: [reviewed] } } });
    expect(assign(C1)).toMatchObject({ status: "rejected", error: { params: { reason: "sensitive_payload" } } });
    expect(kit.row("SELECT count(*) AS n FROM assignment WHERE task_id = 't2'")).toEqual({ n: 0 });
    expect(assign("t1").status).toBe("ok");
  });

  it("итог обработки входящего — запись: значение ссылкой", () => {
    done((tx) => putInbox(tx, { id: "i1", source: "bb", sourceKey: "bb:k:t:1", payload: {}, receivedTs: 1 }));
    done((tx) => markInboxProcessed(tx, "i1", { now: 2, result: `отказ ${C3}` }));
    expect(one("SELECT result FROM inbox")).toBe("отказ credential_ref:node_key");
  });

  it("первый ответ равен повтору и не содержит значения; в command_log значения нет", () => {
    const registry = createOperationRegistry();
    registry.registerOperation("task.boom", () => {
      throw new OperationError(operationError("task_closed", { phase: C2 }));
    }, "task.create");
    const app = createApplication({
      uow: kit.uow, registry, guard: () => ({ allowed: true }), originNodeId: "node-1", now: () => 10_000, newId: () => `e-${++seq}`,
      reportPersistFailure: () => undefined, boundary: kit.subjects.boundary, ownerProof: kit.subjects.ownerProof,
    });
    const envelope = { command_id: "01930000-0000-7000-8000-00000000b001", name: "task.boom", scope: { project: "p1" }, issued_at: 1, correlation_id: "r", payload: {} };
    const first = app.execute(envelope, kit.subjects.rpc(kit.subjects.proof(envelope)));
    const repeat = app.execute(envelope, kit.subjects.rpc(kit.subjects.proof(envelope)));
    expect(first.error?.params).toEqual({ phase: "credential_ref:node_transport_token" });
    expect(repeat).toEqual(first);
    expect(JSON.stringify(kit.rows("SELECT * FROM command_log"))).not.toContain("SECRET");
  });

  it("criterion.text: добавление и правка — ссылкой, в событии тоже", () => {
    const write = (n: number, change: object) => writeCriterionChange(kit.uow, {
      task_id: "t1", change, actor: { id: "qa" }, taskAuthor: { id: "dev" },
      event: { id: `cr${n}`, originNodeId: "node-1", sourceTs: n, receivedTs: n, correlationId: "r" },
    } as never);
    expect(write(1, { op: "add", criterion: { id: "k1", text: `${words} ${C1}`, mandatory: true, task_id: "t1" } })).toMatchObject({ ok: true });
    expect(one("SELECT text FROM criterion")).toBe(`${words} ${REF1}`);
    expect(write(2, { op: "edit", id: "k1", text: `новый ${C2}` })).toMatchObject({ ok: true });
    expect(one("SELECT text FROM criterion")).toBe("новый credential_ref:node_transport_token");
    expect(JSON.stringify(kit.rows("SELECT payload_json FROM event"))).not.toContain("SECRET");
  });

  it("планирование: требование, контракт и основание решения", () => {
    const caller = (expectedRev: number): Caller => ({
      campaignId: "c1", expectedRev, now: 100, actor: { kind: "user", id: "owner" }, event: { id: `p${++seq}`, originNodeId: "node-1", correlationId: "r" },
    });
    const draft = { purpose: `цель ${C1}`, scenarios: [`старт ${C2}`], configurations: [], delivery: "BB", authority: words, exclusions: [`без ${C3}`], acceptance: ["открывается"] };
    done((tx) => draftContract(tx, caller(1), { id: "r1" }, draft));
    done((tx) => addRequirement(tx, caller(2), { id: "q1" }, { draft_id: "r1", code: "R1", text: `${words} ${C1}` }));
    done((tx) => addRequirement(tx, caller(3), { id: "q2" }, { draft_id: "r1", code: "R2", text: "второе" }));
    done((tx) => withdrawRequirement(tx, caller(4), { decisionId: "d0" }, { draft_id: "r1", requirement_id: "q2", basis: `отзыв ${C2}` }));
    done((tx) => acceptContract(tx, caller(5), { decisionId: "d1", planRevisionId: "pl1" }, { draft_id: "r1", basis: `принято ${C3}` }));
    expect(one("SELECT purpose FROM product_contract_revision")).toBe(`цель ${REF1}`);
    expect(one("SELECT text FROM requirement WHERE id = 'q1'")).toBe(`${words} ${REF1}`);
    expect(kit.rows("SELECT basis FROM decision ORDER BY id")).toEqual([{ basis: "отзыв credential_ref:node_transport_token" }, { basis: "принято credential_ref:node_key" }]);
    for (const table of ["product_contract_revision", "requirement", "decision", "plan_revision", "event"]) {
      expect(JSON.stringify(kit.rows(`SELECT * FROM ${table}`)), table).not.toContain("SECRET");
    }
    expect(JSON.parse(one("SELECT scope_json FROM product_contract_revision")).authority).toBe(words);
  });
});

describe("пакет контекста: секретный путь", () => {
  const dot = ".";
  const build = (sourceUri: string, over: object = {}) => buildBundle({
    projectId: "p1", taskId: "t1", contractRevId: "r1",
    items: [{ id: "i1", kind: "doc", category: "task", scope: "p1", author: "owner", access: "project", sizeBytes: 1, sourceUri, version: "v1", ...over }],
  });

  it.each([`config/${dot}env`, "keys/id_" + "rsa", `certs/server${dot}pem`, `config/${dot}env.example`])("%s → secret_path с id пункта", (path) => {
    expect(build(path)).toEqual({ ok: false, error: { code: "secret_path", id: "i1" } });
  });
  it.each(["keys/id_" + `rsa${dot}pub`, "src/environment.ts"])("%s проходит", (path) => {
    expect(build(path)).toMatchObject({ ok: true });
  });
  it("пункт, который исключили бы по чужому проекту, тоже отклоняет сборку", () => {
    expect(build(`config/${dot}env`, { scope: "p2" })).toEqual({ ok: false, error: { code: "secret_path", id: "i1" } });
  });
});

describe("логи адаптеров", () => {
  const entries = () => [{ ref: "mcp_token", value: C1 }, { ref: "node_transport_token", value: C2 }, { ref: "node_key", value: C3 }];
  const clean = createSanitizer(entries).record;

  it("сообщение, аргумент-объект и Error: значения и поля по именам в приёмник не попадают", () => {
    const lines: string[] = [];
    safeLog((line) => lines.push(line), clean)(`старт ${C1}`, { password: "x9", note: C2 }, new Error(`отказ ${C3}`), 7);
    expect(lines).toEqual([`старт ${REF1} {"password":"[redacted]","note":"credential_ref:node_transport_token"} отказ credential_ref:node_key 7`]);
  });

  it("без списка значений работают форма и имена полей", () => {
    const lines: string[] = [];
    safeLog((line) => lines.push(line))(`ключ ${"ghp_" + "A1b2C3d4".repeat(5)}`, { token: "x9" });
    expect(lines).toEqual(['ключ [redacted] {"token":"[redacted]"}']);
  });

  it("сбой очистки или приёмника вызывающего не роняет", () => {
    expect(() => safeLog(() => { throw new Error("нет"); }, clean)("a")).not.toThrow();
    expect(() => safeLog(() => undefined, () => { throw new Error("нет"); })("a")).not.toThrow();
  });

  it("cleanLog: оба уровня очищены и вызываются на своём объекте", () => {
    const host = { lines: [] as string[], error(line: string) { this.lines.push(`e ${line}`); }, warn(line: string) { this.lines.push(`w ${line}`); } };
    const log = cleanLog(host, clean);
    log.error(C1);
    log.warn(C2);
    expect(host.lines).toEqual([`e ${REF1}`, "w credential_ref:node_transport_token"]);
  });

  it("журнал хоста берут только обёртки очистки: перечень мест литералом", () => {
    const root = new URL("../../", import.meta.url);
    const sources = readdirSync(new URL("src/", root), { recursive: true, encoding: "utf8" })
      .filter((file) => /\.tsx?$/.test(file) && !/\.test\.tsx?$/.test(file)).map((file) => `src/${file}`).concat("server.ts");
    const found = sources.flatMap((file) => {
      const code = readFileSync(new URL(file, root), "utf8").replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, "");
      const uses = code.match(/\b(bb|api)\??\.log\b.*$/gm) ?? [];
      return uses.map((use) => `${file}: ${use.trim()}`);
    });
    expect(found.sort()).toEqual([
      "src/adapters/bb/environment-preflight.ts: bb.log.warn(line))(`Preflight среды: ${what}`);",
      "src/adapters/bb/imperium-start.ts: bb.log, sensitive.sanitizer.record);",
      // Участок идентичности узла: в строке только код причины.
      "src/adapters/bb/node-identity-start.ts: bb.log.warn(line))(`Идентичность узла не получена (${state.status === \"failed\" ? state.code : state.status})`);",
      "src/adapters/bb/node-identity-start.ts: bb.log.warn(line))(`Свой узел не допущен (${failure})`);",
      "src/adapters/bb/orchestration-start.ts: api.log,",
      "src/adapters/bb/orchestration-start.ts: bb.log, sensitive.sanitizer.record);",
      // Посев конвейера: в строке только коды причины, имена семейств моделей и прав.
      "src/adapters/bb/pipeline-seed.ts: bb.log[done?.ok === true ? \"info\" : \"warn\"](text))(line);",
      "src/adapters/bb/pipeline-ticks.ts: bb.log.warn(line));",
      "src/adapters/bb/plugin-registrations.ts: bb.log.error(line))(`Регистрация «${name}» не выполнена: ${codeOf(error)}`);",
      'src/adapters/bb/rpc-card-interactions.ts: bb.log.warn(line))("Не удалось записать факт ответа на запрос треда.");',
      'src/adapters/bb/tools.ts: bb.log.warn(line))("Не удалось сохранить запоздалый отчёт попытки.");',
    ]);
  });
});

describe("сквозной путь: настоящий старт, все приёмники, дамп всех таблиц и журнала", () => {
  afterEach(() => disposeStorageHosts());

  it("ни одного вхождения трёх контрольных значений; обычный текст на месте", async () => {
    const host = createStorageHost({ settings: { mcp_token: C1, node_transport_token: C2 } });
    const logs: string[] = [];
    const sink = { error: (line: string) => void logs.push(line), warn: (line: string) => void logs.push(line) };
    const sensitive = createSensitiveSnapshot();
    let store!: UnitOfWork;
    const starter: StorageStarter = (bb, register, quarantine, sanitizer) => {
      const started = registerStorage(bb, register, quarantine, sanitizer);
      if (started.ok) store = started.value.uow;
      return started;
    };
    const started = await startOrchestration(
      { storage: host.storage, settings: { define: () => host.settings }, log: sink },
      { gate: createReadyGate(), sensitive, registerHandlers: () => undefined, reconcile: { attempts: async () => undefined, artifacts: async () => undefined } },
      starter,
    );
    expect(started.outcome.status).toBe("ready");
    expect((await started.secrets.port.writeNodeKey(C3)).ok).toBe(true);

    const port = createHostSql(host.storage).port;
    let seq = 0;
    const newId = () => `01930000-0000-7000-8000-${String(++seq).padStart(12, "0")}`;
    const run = <T>(fn: (tx: Tx) => T): T => {
      const done = store.run(fn);
      if (!done.ok) throw new Error(`${done.error.code}/${done.error.reason}`);
      return done.value;
    };
    const plain = "поле password и token не менять";
    const dirty = `${plain}: ${C1} ${C2} ${C3}`;

    // Поручение: подготовка у вызывающего, регистрация, запуск, отказ хоста с текстом ошибки.
    const deps: DispatchDeps = { uow: store, clock: { now: () => 10_000 }, nodeId: "n1", newId, createdBy: "orchestration" };
    port.run("INSERT INTO campaign (id, project_id, title, state, created_at, updated_at, created_by) VALUES ('c1', 'p1', 'к', 'active', 1, 1, 'seed')");
    port.run("INSERT INTO task (id, campaign_id, project_id, title, phase, availability, current_assignment_id, current_attempt_id, created_at, updated_at, created_by) VALUES ('t1', 'c1', 'p1', 'т', 'work', 'runnable', 'as1', 'at1', 1, 1, 'seed')");
    port.run("INSERT INTO assignment (id, task_id, profile_revision_id, assignee_node_id, authority_json, state, epoch, created_at, updated_at, created_by) VALUES ('as1', 't1', 'pr1', 'n1', '{}', 'active', 3, 1, 1, 'seed')");
    port.run("INSERT INTO execution_attempt (id, task_id, assignment_id, attempt_no, node_id, fence_epoch, fence_attempt, execution_state, created_at, updated_at, created_by) VALUES ('at1', 't1', 'as1', 1, 'n1', 3, 1, 'dispatching', 1, 1, 'seed')");
    const prompt = prepareText(dirty, sensitive.known());
    if (!prompt.ok) throw new Error(prompt.code);
    const request = { projectId: "p1", prompt: prompt.text, providerId: "claude-code", model: "claude-sonnet-5-5", environment: { type: "project-default" as const }, title: "t" };
    const hash = spawnPayloadHash(request);
    expect(registerDispatch(deps, { dispatchId: "d1", clusterId: "c1", assignmentId: "as1", attemptId: "at1", epoch: 3, fenceEpoch: 3, fenceAttempt: 1, correlationId: "cr1", payloadHash: hash, side: "executor" }).ok).toBe(true);
    expect(runSpawn(deps, "d1", { ...request, metadata: { clusterId: "c1", dispatchId: "d1", assignmentId: "as1", attemptId: "at1", epoch: 3, fence: 1, payloadHash: hash } }).ok).toBe(true);
    const threads = { spawnThread: async () => ({ ok: false, error: adapterError("AdapterRejected", `отказ ${dirty}`) }) } as unknown as ThreadsPort;
    const dispatcher = createDispatcher({ recoverStops: () => undefined,
      uow: store, outbox: createOutboxRepository(store), clock: deps.clock, threads, federation: { sendToNode: async () => ({ ok: true, value: { delivered: true } }) },
      isReady: () => true, safeMode: () => null, onOutcome: createSpawnOutcomeHandler(deps), fresh: () => sensitive.refresh(),
    });
    dispatcher.start();
    expect(await dispatcher.tick()).toMatchObject({ claimed: 1, failed: 1, errors: [] });
    dispatcher.stop();
    // Отказ хоста закрыл попытку (P3D-10); отчёту исполнителя ниже нужна идущая.
    port.run("UPDATE execution_attempt SET execution_state = 'running' WHERE id = 'at1'");

    // Входящие и вопросы.
    run((tx) => putInbox(tx, { id: "i1", source: "bb", sourceKey: "bb:k:t:1", payload: { body: dirty }, receivedTs: 1 }));
    run((tx) => raiseQuestion(tx, deps, { key: "k", taskId: "t1", code: "x", text: dirty, detail: { note: dirty } }));
    run((tx) => openQuestion(tx, { now: 5, actor: { kind: "user", id: "u1" }, originNodeId: "n1", correlationId: "c1", newId }, {
      campaign_id: "c1", dedupe_key: "q1", text: dirty, blocks: ["t1"], kind: "routine", options: [{ id: "a", label: dirty, consequence: dirty }],
    }));

    // Команды приложения: задача, отчёт, оценка, отказ с параметрами.
    const subjects = createTestSubjects({ port }, {}, { now: 10_000 });
    const registry = createOperationRegistry({ actions: PERMISSION_ACTIONS });
    registerCatalogOperations(registry, createTaskCampaignOperations({ authorize: () => ({ allowed: true }), profileIdOf: () => "prof", freeze: REAL_FREEZE, attempts: attemptProgress, executorPin: PINNED }));
    registerCatalogOperations(registry, createEstimateOperations({ originNodeId: "n1", authorize: () => ({ allowed: true }) }));
    const app = createApplication({
      uow: store, registry, guard: () => ({ allowed: true }), originNodeId: "n1", now: () => 10_000, newId,
      reportPersistFailure: () => undefined, boundary: subjects.boundary, ownerProof: subjects.ownerProof,
    });
    const command = (name: string, input: object) => ({ command_id: newId(), name, issued_at: 1, correlation_id: "r", payload: {}, ...input });
    const owner = (envelope: ReturnType<typeof command>) => app.execute(envelope, subjects.rpc(subjects.proof(envelope as never)));
    const created = owner(command("task.create", { scope: { campaign: "c1", project: "p1" }, payload: { title: dirty } }));
    expect(created.status).toBe("ok");
    expect(owner(command("task.update", { scope: { task: created.entity_refs[0]!.id }, expected_rev: 1, payload: { title: dirty } })).status).toBe("ok");
    expect(owner(command("task.estimate.set", { scope: { task: "t1" }, expected_rev: 0, payload: { plan_rev: 0, min_s: 60, likely_s: 120, max_s: 300, hard_bounds: false, note: dirty } })).status).toBe("ok");
    expect(owner(command("task.create", { scope: { campaign: "c1", project: "p1" }, payload: { title: "x", [C1]: C2 } })).status).not.toBe("ok");
    subjects.bindThread("at1", "th-dev");
    subjects.permanent("at1", "dev");
    expect(app.execute(command("result.report", { scope: { task: "t1" }, payload: { result: "pass", command: dirty, summary: dirty } }), subjects.tool("th-dev")).status).toBe("ok");

    // Критерии, планирование, проект.
    expect(writeCriterionChange(store, {
      task_id: "t1", actor: { id: "qa" }, taskAuthor: { id: "dev" }, event: { id: "cr1", originNodeId: "n1", sourceTs: 1, receivedTs: 1, correlationId: "r" },
      change: { op: "add", criterion: { id: "k1", task_id: "t1", mandatory: true, text: dirty } },
    } as never)).toMatchObject({ ok: true });
    const caller = (expectedRev: number): Caller => ({ campaignId: "c1", expectedRev, now: 100, actor: { kind: "user", id: "owner" }, event: { id: newId(), originNodeId: "n1", correlationId: "r" } });
    const rev = () => store.read((rd) => rd.get<{ rev: number }>("SELECT rev FROM campaign WHERE id = 'c1'")!.rev);
    run((tx) => draftContract(tx, caller(rev()), { id: "r1" }, { purpose: dirty, scenarios: [dirty], configurations: [], delivery: "BB", authority: plain, exclusions: [dirty], acceptance: [dirty] }));
    run((tx) => addRequirement(tx, caller(rev()), { id: "q1" }, { draft_id: "r1", code: "R1", text: dirty }));
    run((tx) => acceptContract(tx, caller(rev()), { decisionId: "d1", planRevisionId: "pl1" }, { draft_id: "r1", basis: dirty }));

    cleanLog(sink, sensitive.sanitizer.record).error(dirty, { note: dirty }, new Error(dirty));

    const tables = port.all<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table'").map((row) => row.name);
    const dump = tables.map((table) => JSON.stringify(port.all(`SELECT * FROM ${table}`))).join("\n") + logs.join("\n");
    expect(dump.match(/SECRET-CANARY/g) ?? []).toEqual([]);
    expect(dump).toContain(plain);
    for (const [table, filled] of Object.entries({
      outbox: 1, remote_dispatch: 1, inbox: 1, question: 2, task: 2, task_estimate: 1, evidence: 1, criterion: 1, requirement: 1, product_contract_revision: 1, decision: 1,
    })) {
      expect(port.get(`SELECT COUNT(*) AS n FROM ${table}`), table).toEqual({ n: filled });
    }
  });
});

describe("прочие писатели свободного текста", () => {
  const write: Write = { at: 5, actor: { kind: "user", id: "owner" }, journal: "command" };
  const component = (over: object = {}) => ({
    id: "up1", sourceUrl: "https://example.test/a.git", subdir: ".", baselineCommit: "1".repeat(40),
    license: { spdx: "MIT", fileHash: "a".repeat(64) }, importedPaths: ["lib"], variant: "mechanism" as const, localPatchesRef: null, ...over,
  });

  it("реестр заимствований: тема коммита и разбор — ссылкой; значение в адресе либо пути — отказ", () => {
    expect(refusal((tx) => registerComponent(tx, component({ importedPaths: [`lib/${C3}`] }), write))).toBe("invalid_argument/sensitive_payload");
    value((tx) => registerComponent(tx, component(), write));
    value((tx) => recordCandidates(tx, { componentId: "up1", commits: [{ commitId: "2".repeat(40), summary: `fix token: ${C1}` }] as never }, write));
    expect(cell("SELECT summary FROM upstream_candidate")).toBe(`fix token: ${REF1}`);
    value((tx) => recordDecision(tx, { componentId: "up1", candidateId: `up1@${"2".repeat(40)}`, decisionId: "dec1", decision: "deferred", analysis: `не берём ${C2}`, migration: false } as never, write));
    expect(cell("SELECT analysis_json FROM upstream_decision")).toContain("не берём credential_ref:node_transport_token");
    expect(cell("SELECT analysis_json FROM upstream_decision")).not.toContain("SECRET");
  });

  it("снимок действующей конфигурации: значение — отказ, без него запись прежняя", () => {
    const ctx = { eventId: "ev1", originNodeId: "n1", sourceTs: 1, receivedTs: 1, correlationId: "r", actor: { kind: "identity", id: "executor" } };
    const snapshot = (note: string) => ({ id: "ec1", attempt_id: "at1", config_hash: "h", requested: { note }, applied: {}, diff: {} }) as never;
    expect(refusal((tx) => recordSnapshot(tx, ctx, snapshot(C1)))).toBe("invalid_argument/sensitive_payload");
    value((tx) => recordSnapshot(tx, ctx, snapshot("поле token")));
    expect(count("effective_agent_config")).toBe(1);
  });

  it("пункты пакета контекста: значение в поле пункта — отказ", () => {
    st.port.run("INSERT INTO task (id, campaign_id, project_id, title, phase, availability, created_at, updated_at, created_by) VALUES ('t1', 'cm1', 'p1', 'т', 'work', 'runnable', 1, 1, 'x')");
    let seq = 0;
    const save = (author: string) => {
      const built = buildBundle({ projectId: "p1", taskId: "t1", contractRevId: "r1", items: [{ id: "i1", kind: "doc", category: "task", scope: "p1", author, access: "project", sizeBytes: 1, sourceUri: "doc://i1", version: "v1" }] });
      if (!built.ok) throw new Error(built.error.code);
      return refusal((tx) => writeBundle(tx, { bundle: built.value, assignmentId: null }, {
        newId: () => `b-${++seq}`, event: { newEventId: () => `be-${++seq}`, actor: { kind: "user", id: "owner" }, originNodeId: "n1", sourceTs: 1, receivedTs: 1, correlationId: "r" },
      }));
    };
    expect(save(C2)).toBe("invalid_argument/sensitive_payload");
    expect(count("context_bundle_entry")).toBe(0);
    expect(save("owner")).toBe("ok");
    expect(count("context_bundle_entry")).toBe(1);
  });
});

describe("имя проекта", () => {
  it("привязка пишет очищенное имя", async () => {
    const k = createProjectsKit({ sanitizer: createSanitizer(() => [{ ref: "mcp_token", value: C1 }]) });
    const result = await k.call({ payload: { new_project_name: `web ${C1}`, node_id: NODE, bb_project_id: "bb-web" }, expected_rev: 0 });
    expect(result.status).toBe("ok");
    expect(k.base.row("SELECT name FROM project")).toEqual({ name: `web ${REF1}` });
    k.base.close();
  });
});

describe("старт продукта: очиститель и свежесть снимка доходят до единицы работы и диспетчера", () => {
  afterEach(() => disposeStorageHosts());

  const start = async (get: (real: () => Promise<Record<string, unknown>>) => Promise<Record<string, unknown>>) => {
    const storageHost = createStorageHost({ settings: { mcp_token: C1 } });
    const real = storageHost.settings.get.bind(storageHost.settings);
    const state = { get };
    Object.assign(storageHost.settings, { get: () => state.get(real as never) });
    const fake = createFakeBb({ clockStart: 100_000 });
    const logs: string[] = [];
    const disposers: (() => void | Promise<void>)[] = [];
    const bb = {
      storage: storageHost.storage, settings: { define: () => storageHost.settings }, sdk: fake.sdk,
      log: { error: (m: string) => void logs.push(m), warn: (m: string) => void logs.push(m), info: () => undefined, debug: () => undefined },
      onDispose: (hook: () => void | Promise<void>) => void disposers.push(hook),
    } as unknown as BbPluginApi;
    let store!: UnitOfWork;
    const parts: ImperiumParts = {
      ...imperiumParts, reconcile: { attempts: async () => undefined, artifacts: async () => undefined },
      participants: [{ section: "s", operations: (ctx) => void (store = ctx.storage.uow) }],
    };
    const handle = await startImperium(bb, parts);
    const stop = async () => {
      for (const hook of disposers.reverse()) await hook();
    };
    const spawns = () => fake.calls.filter((call) => call.method === "threads.spawn").length;
    return { handle, logs, state, spawns, stop, store: () => store };
  };
  const spawn = (task: string) => ({
    id: "o1", kind: "thread.spawn", effectClass: "mutating" as const, dedupeKey: "k", createdAt: 1, createdBy: "x",
    payload: { projectId: "p1", prompt: task, providerId: "claude-code", model: "claude-sonnet-5-5", environment: { type: "project-default" }, title: "t",
      metadata: { clusterId: "c", dispatchId: "d1", assignmentId: "as", attemptId: "at", epoch: 1, fence: 1, payloadHash: "h" } },
  });
  const text = (store: UnitOfWork, value: string) => store.run((tx) => cleanerOf(tx)!.text(value));

  it("настройки не прочитаны при старте: код в журнале, записи текстов закрыты до тика, который перечитал", async () => {
    const h = await start(() => Promise.reject(new Error(C1)));
    expect(h.logs).toContain("Снимок известных значений не получен: sensitive_unavailable");
    expect(h.logs.join("\n")).not.toContain("SECRET");
    expect(text(h.store(), "обычный")).toMatchObject({ ok: false, error: { reason: "sensitive_payload" } });
    h.state.get = (real) => real();
    await h.handle.tick();
    expect(text(h.store(), C1)).toEqual({ ok: true, value: REF1 });
    await h.stop();
  });

  it("тик перечитывает значения, когда есть что выдавать (смена без onChange), и не перечитывает без очереди", async () => {
    const h = await start((real) => real());
    await h.handle.tick();
    h.state.get = async (real) => ({ ...(await real()), node_transport_token: C2 });
    await h.handle.tick();
    expect(text(h.store(), C2)).toEqual({ ok: true, value: C2 });
    expect(h.store().run((tx) => enqueue(tx, spawn("работа"))).ok).toBe(true);
    await h.handle.tick();
    expect(text(h.store(), C2)).toEqual({ ok: true, value: "credential_ref:node_transport_token" });
    // Удержание после сверки снято само (D1181): запуск уходит — уже после перечитывания значений.
    expect(h.spawns()).toBe(1);
    await h.stop();
  });
});

describe("D859 (2): копия либо обёртка tx — связи с очистителем нет, свободный текст не пишется", () => {
  const writes: ReadonlyArray<readonly [string, (tx: Tx) => unknown]> = [
    ["event", (tx) => appendEvent(tx, {
      id: "e1", originNodeId: "n1", sourceTs: 1, receivedTs: 1, confidence: "observed", actor: { kind: "user", id: "u1" },
      action: "a", correlationId: "c1", entityRefs: [{ type: "task", id: "t1", rev: 1 }], result: "ok", payload: { note: C1 },
    })],
    ["command_log", (tx) => recordCommand(tx, { commandId: "c1", name: "n", actor: { kind: "user", id: "u1" }, issuedAt: 1 }, { note: C1 })],
    ["inbox", (tx) => putInbox(tx, { id: "i1", source: "bb", sourceKey: "bb:k:t:1", payload: { body: C1 }, receivedTs: 1 })],
    ["outbox", (tx) => enqueue(tx, { id: "o1", kind: "thread.send", effectClass: "mutating", payload: { threadId: "th1", text: C1 }, dedupeKey: "k", createdAt: 1, createdBy: "x" })],
  ];
  const wrappers: ReadonlyArray<readonly [string, (tx: Tx) => Tx]> = [["копия", (tx) => ({ ...tx })], ["прокси", (tx) => new Proxy(tx, {})]];
  const cases = writes.flatMap(([table, write]) => wrappers.map(([how, wrap]) => [table, how, write, wrap] as const));

  it.each(cases)("%s через обёртку (%s): отказ, строк 0", (table, _, write, wrap) => {
    expect(refusal((tx) => write(wrap(tx)))).toBe("invalid_argument/sensitive_payload");
    expect(count(table)).toBe(0);
  });

  it.each(writes)("%s через саму tx: пишется очищенным либо отклоняется сторожем", (table, write) => {
    uow.run((tx) => write(tx));
    expect(JSON.stringify(st.port.all(`SELECT * FROM ${table}`))).not.toContain("SECRET");
  });

  it("обёртка единицы работы: сторож считает значение непроверенным", () => {
    expect(cleanerOf({ ...uow })!.dirty({ threadId: "th1" })).toBe(true);
    expect(cleanerOf(uow)!.dirty({ threadId: "th1" })).toBe(false);
  });
});

describe("D859 (2): запись защищённого перехода (P3B-13) очищается", () => {
  it("автор сдачи в событии — ссылкой; значения в базе нет", () => {
    const k = createOpsKit({
      sanitizer: createSanitizer(() => [{ ref: "mcp_token", value: C1 }]),
      profile: () => ({ layers: OPEN_LAYERS, invariantClass: "ordinary", profileId: `prof ${C1}` }),
    });
    k.seedCampaign("c1");
    k.seedTask("t1", { phase: "work" });
    k.seedAttempt("t1", "att-dev", "running");
    expect(k.execute("task.transition", { scope: { task: "t1" }, actor: agent("dev"), expected_rev: 1, payload: { to: "review" } }).status).toBe("ok");
    const event = k.row<{ payload_json: string }>("SELECT payload_json FROM event WHERE action = 'task.transition'")!;
    expect(JSON.parse(event.payload_json).author).toMatchObject({ profile_id: `prof ${REF1}`, attempt_id: "att-dev" });
    expect(JSON.stringify([k.rows("SELECT * FROM event"), k.rows("SELECT * FROM command_log")])).not.toContain("SECRET");
    k.close();
  });
});

describe("D859 (1): остановка не зависит от чтения настроек", () => {
  afterEach(() => disposeStorageHosts());

  const boot = async (storageHost: ReturnType<typeof createStorageHost>) => {
    const fake = createFakeBb({ clockStart: 100_000 });
    const disposers: (() => void | Promise<void>)[] = [];
    const logs: string[] = [];
    const bb = {
      storage: storageHost.storage, settings: { define: () => storageHost.settings }, sdk: fake.sdk,
      log: { error: (m: string) => void logs.push(m), warn: (m: string) => void logs.push(m), info: () => undefined, debug: () => undefined },
      onDispose: (hook: () => void | Promise<void>) => void disposers.push(hook),
    } as unknown as BbPluginApi;
    const port = createHostSql(storageHost.storage).port;
    const issuer = createTestEvidence({ port }, {}, { get now() { return Date.now(); } });
    let store!: UnitOfWork;
    let app!: Application;
    const handle = await startImperium(bb, {
      ...imperiumParts,
      compose: (deps) => composeApplication({ ...deps, boundary: issuer.subjects.boundary, ownerProof: issuer.subjects.ownerProof, ownerConfigured: () => true, ownerProofEnabled: true }),
      loadSnapshot: createSnapshotLoader({ profileLayers: () => ({ layers: OPEN_LAYERS, invariantClass: "ordinary" }) }),
      reconcile: { attempts: async () => undefined, artifacts: async () => undefined },
      effectsRelease: { operation: "test.release", observe: (_result, release) => release() },
      participants: [
        stopParticipant,
        { section: "tasks", operations: (ctx) => registerCatalogOperations(ctx, createTaskCampaignOperations({ authorize: authorizeWithGuard(ctx.permissions.forExecute), profileIdOf: () => "prof", freeze: freezeRules, attempts: attemptProgress, executorPin: PINNED })) },
        { section: "probe", operations: (ctx) => { store = ctx.storage.uow; ctx.registerOperation("test.release", () => ({ entityRefs: [] }), "task.view"); }, transports: (ctx) => void (app = ctx.application) },
      ],
    });
    let seq = 0;
    const run = (name: string, scope: object, payload: unknown = {}) => {
      const envelope = { command_id: `01930000-0000-7000-9000-${String(++seq).padStart(12, "0")}`, name, scope, payload, issued_at: Date.now(), correlation_id: "r" };
      return app.execute(envelope, issuer.evidence(OWNER, envelope as never));
    };
    const calls = (method: string) => fake.calls.filter((call) => call.method === method).length;
    const stop = async () => {
      for (const hook of [...disposers].reverse()) await hook();
    };
    return { handle, store, port, run, calls, stop, logs, fake };
  };

  it("настройки не читаются, есть обязательство остановки: старт ready, вызов остановки 1, запусков 0, свободный текст отклонён", async () => {
    const storageHost = createStorageHost();
    const first = await boot(storageHost);
    await first.handle.tick();
    const nodeId = first.port.get<{ value: string }>("SELECT value FROM meta WHERE key = 'node_id'")!.value;
    const audit = "created_at, updated_at, created_by";
    first.port.run(`INSERT INTO project (id, name, ${audit}) VALUES ('p1', 'п', 1, 1, 'seed')`);
    first.port.run(`INSERT INTO campaign (id, project_id, title, state, ${audit}) VALUES ('c1', 'p1', 'к', 'active', 1, 1, 'seed')`);
    first.port.run(`INSERT INTO task (id, campaign_id, project_id, title, phase, availability, current_assignment_id, current_attempt_id, ${audit}) VALUES ('t1', 'c1', 'p1', 'з', 'cancelled', 'runnable', 'as1', 'at1', 1, 1, 'seed')`);
    first.port.run(`INSERT INTO assignment (id, task_id, profile_revision_id, assignee_node_id, authority_json, state, epoch, ${audit}) VALUES ('as1', 't1', 'rev-1', ?, '{}', 'active', 0, 1, 1, 'seed')`, [nodeId]);
    first.port.run(`INSERT INTO execution_attempt (id, task_id, assignment_id, attempt_no, node_id, fence_epoch, fence_attempt, execution_state, thread_node_id, thread_id, ${audit}) VALUES ('at1', 't1', 'as1', 1, ?, 0, 1, 'running', ?, 'th-1', 1, 1, 'seed')`, [nodeId, nodeId]);
    first.port.run(`INSERT INTO task (id, campaign_id, project_id, title, phase, availability, ${audit}) VALUES ('t2', 'c1', 'p1', 'з2', 'ready', 'runnable', 1, 1, 'seed')`);
    const spawn = { projectId: "p1", prompt: "работа", providerId: "claude-code", model: "claude-sonnet-5-5", environment: { type: "project-default" }, title: "t",
      metadata: { clusterId: "c", dispatchId: "d9", assignmentId: "as9", attemptId: "at9", epoch: 1, fence: 1, payloadHash: "h" } };
    expect(first.store.run((tx) => {
      enqueue(tx, { id: "parent", kind: "request_stop", effectClass: "idempotent", payload: { task_id: "t1", attempt_id: "at1", assignment_id: "as1" }, dedupeKey: "request_stop:t1", createdAt: 1, createdBy: "owner" });
      enqueue(tx, { id: "spawn", kind: "thread.spawn", effectClass: "mutating", payload: spawn, dedupeKey: "dispatch:spawn:d9", createdAt: 1, createdBy: "x" });
    }).ok).toBe(true);
    await first.stop();

    Object.assign(storageHost.settings, { get: () => Promise.reject(new Error(C1)) });
    const h = await boot(storageHost);
    expect(h.handle.status()).toMatchObject({ outcome: "ready" });
    await h.handle.tick();
    expect([h.calls("threads.stop"), h.calls("threads.spawn")]).toEqual([1, 0]);
    expect(h.run("test.release", {})).toMatchObject({ status: "ok" });
    await h.handle.tick();
    expect([h.calls("threads.stop"), h.calls("threads.spawn")]).toEqual([1, 0]);
    expect(h.port.get("SELECT state FROM outbox WHERE id = 'spawn'")).toEqual({ state: "pending" });

    expect(h.run("task.create", { campaign: "c1", project: "p1" }, { title: "обычный текст" }).status).not.toBe("ok");
    expect(h.port.get("SELECT COUNT(*) AS n FROM task")).toEqual({ n: 2 });
    expect(h.run("task.cancel", { task: "t2" })).toMatchObject({ status: "accepted_pending" });
    expect(h.port.get("SELECT COUNT(*) AS n FROM outbox WHERE dedupe_key = 'request_stop:t2'")).toEqual({ n: 1 });
    const extra = h.store.run((tx) => enqueue(tx, { id: "x", kind: "thread.stop", effectClass: "idempotent", payload: { threadId: "th-1", note: "x" }, dedupeKey: "x", createdAt: 1, createdBy: "x" }));
    expect(!extra.ok && extra.error.reason).toBe("sensitive_payload");
    await h.stop();
  });

  // D923: короткое значение в настройках совпадает с куском любого идентификатора — остановку это не запрещает.
  it("значение из одного-двух знаков в настройках: отмена задачи ставится и остановка уходит; запуск отклоняется, как прежде", async () => {
    const storageHost = createStorageHost({ settings: { mcp_token: "1", node_transport_token: "th" } });
    const h = await boot(storageHost);
    await h.handle.tick();
    const nodeId = h.port.get<{ value: string }>("SELECT value FROM meta WHERE key = 'node_id'")!.value;
    const audit = "created_at, updated_at, created_by";
    h.port.run(`INSERT INTO project (id, name, ${audit}) VALUES ('p1', 'п', 1, 1, 'seed')`);
    h.port.run(`INSERT INTO campaign (id, project_id, title, state, ${audit}) VALUES ('c1', 'p1', 'к', 'active', 1, 1, 'seed')`);
    h.port.run(`INSERT INTO task (id, campaign_id, project_id, title, phase, availability, current_assignment_id, current_attempt_id, ${audit}) VALUES ('t1', 'c1', 'p1', 'з', 'work', 'runnable', 'as1', 'at1', 1, 1, 'seed')`);
    h.port.run(`INSERT INTO assignment (id, task_id, profile_revision_id, assignee_node_id, authority_json, state, epoch, ${audit}) VALUES ('as1', 't1', 'rev-1', ?, '{}', 'active', 0, 1, 1, 'seed')`, [nodeId]);
    h.port.run(`INSERT INTO execution_attempt (id, task_id, assignment_id, attempt_no, node_id, fence_epoch, fence_attempt, execution_state, thread_node_id, thread_id, ${audit}) VALUES ('at1', 't1', 'as1', 1, ?, 0, 1, 'running', ?, 'th-1', 1, 1, 'seed')`, [nodeId, nodeId]);

    expect(h.run("task.cancel", { task: "t1" })).toMatchObject({ status: "accepted_pending" });
    await h.handle.tick();
    await h.handle.tick();
    expect(h.calls("threads.stop")).toBe(1);
    // Вызов дошёл до хоста: ни очистка, ни сверка тела остановку не отклонили (треда на двойнике нет — это уже ответ хоста).
    expect(h.port.get("SELECT COUNT(*) AS n FROM outbox WHERE last_error IN ('sensitive_payload', 'stop_target_invalid')")).toEqual({ n: 0 });
    expect(JSON.stringify(h.port.all("SELECT payload_json FROM event WHERE action = 'stop.requested'"))).not.toContain("credential_ref");

    const spawn = h.store.run((tx) => enqueue(tx, { id: "s1", kind: "thread.spawn", effectClass: "mutating", payload: { prompt: "шаг 1", threadId: "th-1" }, dedupeKey: "s1", createdAt: 1, createdBy: "x" }));
    expect(!spawn.ok && spawn.error.reason).toBe("sensitive_payload");
    expect(h.calls("threads.spawn")).toBe(0);
    await h.stop();
  });

  // D941: значение настройки совпало с идентификатором, из которого код остановки собирает корреляцию и тело.
  it.each(["идентификатор попытки", "идентификатор треда", "attempt.stop", "идентификатор узла"])(
    "значение настройки — %s: отмена задачи проходит, остановка уходит и подтверждается", async (which) => {
      const storageHost = createStorageHost();
      const h = await boot(storageHost);
      await h.handle.tick();
      const nodeId = h.port.get<{ value: string }>("SELECT value FROM meta WHERE key = 'node_id'")!.value;
      const attemptId = "attempt-stop-000001";
      const { id: threadId } = await h.fake.sdk.threads.spawn({ projectId: "p1", prompt: "x", providerId: "claude-code", model: "m", environment: { type: "project-default" } } as never) as { id: string };
      const stop = h.fake.sdk.threads.stop.bind(h.fake.sdk.threads);
      Object.assign(h.fake.sdk.threads, { stop: async (args: never) => ({ ...await stop(args), status: "idle" }) });
      const audit = "created_at, updated_at, created_by";
      h.port.run(`INSERT INTO project (id, name, ${audit}) VALUES ('p1', 'п', 1, 1, 'seed')`);
      h.port.run(`INSERT INTO campaign (id, project_id, title, state, ${audit}) VALUES ('c1', 'p1', 'к', 'active', 1, 1, 'seed')`);
      h.port.run(`INSERT INTO task (id, campaign_id, project_id, title, phase, availability, current_assignment_id, current_attempt_id, ${audit}) VALUES ('t1', 'c1', 'p1', 'з', 'work', 'runnable', 'as1', ?, 1, 1, 'seed')`, [attemptId]);
      h.port.run(`INSERT INTO assignment (id, task_id, profile_revision_id, assignee_node_id, authority_json, state, epoch, ${audit}) VALUES ('as1', 't1', 'rev-1', ?, '{}', 'active', 0, 1, 1, 'seed')`, [nodeId]);
      h.port.run(`INSERT INTO execution_attempt (id, task_id, assignment_id, attempt_no, node_id, fence_epoch, fence_attempt, execution_state, thread_node_id, thread_id, ${audit}) VALUES (?, 't1', 'as1', 1, ?, 0, 1, 'running', ?, ?, 1, 1, 'seed')`, [attemptId, nodeId, nodeId, threadId]);
      const secret = { "идентификатор попытки": attemptId, "идентификатор треда": threadId, "attempt.stop": "attempt.stop", "идентификатор узла": nodeId }[which]!;
      await storageHost.settings.experimental_set({ mcp_token: secret });

      expect(h.run("task.cancel", { task: "t1" })).toMatchObject({ status: "accepted_pending" });
      await h.handle.tick();
      await h.handle.tick();
      expect(h.calls("threads.stop")).toBe(1);
      expect(h.port.get("SELECT execution_state FROM execution_attempt")).toEqual({ execution_state: "stopped" });
      expect(h.port.get("SELECT COUNT(*) AS n FROM event WHERE action = 'thread_status' AND result = 'confirmed'")).toEqual({ n: 1 });
      await h.stop();
    });
});
