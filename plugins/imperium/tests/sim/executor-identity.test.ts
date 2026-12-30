// P3D-11: от пуска до инструмента исполнителя — настоящие `execute`, пуск, возврат на доработку, диспетчер, разбор исхода и
// граница субъекта; двойник — только хост BB. Ожидания — литералы карточки и D924.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { snapshotRights } from "../../src/composition/launch.ts";
import { createLaunchPrepare } from "../../src/adapters/bb/launch-prepare.ts";
import { createThreadsAdapter } from "../../src/adapters/bb/threads.ts";
import type { CommandActor } from "../../src/core/application/envelope.ts";
import { recordExecutor } from "../../src/core/application/ops/authors.ts";
import { authorizeWithGuard, createLaunchOperations, createTaskCampaignOperations, registerCatalogOperations } from "../../src/core/application/ops/register.ts";
import { createPermissionGuard } from "../../src/core/application/permissions/guard.ts";
import { PERMISSION_ACTIONS } from "../../src/core/application/permissions/vocab.ts";
import { createOperationRegistry } from "../../src/core/application/registry.ts";
import { createSubjectBoundary } from "../../src/core/application/transports/actor-resolution.ts";
import { executorActorId, executorPin } from "../../src/core/orchestration/assignment/executor-identity.ts";
import { launchAttempt, type LaunchDeps } from "../../src/core/orchestration/dispatch/launch.ts";
import { checkObservedModel } from "../../src/core/orchestration/dispatch/registry.ts";
import { createSpawnOutcomeHandler } from "../../src/core/orchestration/dispatch/spawn-flow.ts";
import { createDispatcher } from "../../src/core/orchestration/dispatcher/dispatcher.ts";
import type { ThreadsPort } from "../../src/core/ports/index.ts";
import { createOutboxRepository } from "../../src/core/storage/outbox.ts";
import { createFakeBb, type FakeBb } from "../support/fake-bb.ts";
import { seedAssignedTask, seedLaunchWorld, seedRevision } from "../support/launch-world.ts";
import { createOpsKit, OPEN_LAYERS, OWNER, REAL_FREEZE, type Kit } from "../support/ops-kit.ts";
import { attemptProgress } from "../../src/core/orchestration/dispatch/attempt-progress.ts";

const MODEL = "claude-sonnet-5-5";

let k: Kit;
let fake: FakeBb;
let threads: ThreadsPort;
/** Модель, которую хост отдаёт о созданном треде; `undefined` — ту, что отдаёт двойник. */
let hostModel: string | null | undefined;
let ids: number;
let commands: number;
let running: ReturnType<typeof createDispatcher> | undefined;

const newId = () => `01930000-0000-7000-810d-${String(++ids).padStart(12, "0")}`;
const sql = (statement: string, params: readonly (string | number)[] = []) => k.st.port.run(statement, params);
const one = <T = Record<string, unknown>>(statement: string) => k.st.port.get<T & object>(statement) as T;
const all = (statement: string) => k.st.port.all(statement);

beforeEach(() => {
  k = createOpsKit();
  if (!k.uow.run(seedLaunchWorld).ok) throw new Error("seed");
  fake = createFakeBb({ clockStart: 100_000 });
  const real = createThreadsAdapter({ threads: fake.sdk.threads, defaultTimeoutMs: 1000 });
  hostModel = undefined;
  ids = 0;
  commands = 0;
  threads = {
    ...real,
    spawnThread: async (request, options) => {
      const spawned = await real.spawnThread(request, options);
      return spawned.ok && hostModel !== undefined ? { ok: true, value: { ...spawned.value, model: hostModel } } : spawned;
    },
  };
});
afterEach(() => {
  running?.stop();
  running = undefined;
  k.close();
});

function plugin() {
  const guard = createPermissionGuard({
    loadSnapshot: () => ({ layers: OPEN_LAYERS, invariantClass: "ordinary" }), ownerConfigured: () => true, ownerProofEnabled: true,
  }).forExecute;
  const prepare = createLaunchPrepare({ createPorts: () => ({ providers: fake.ports.providers, skills: fake.ports.skills }) });
  const pinExecutor = executorPin(recordExecutor);
  const deps: LaunchDeps = {
    settings: { concurrentAttempts: () => 9, concurrentReviews: () => 9, permissionMode: () => "accept-edits", allowedProjects: () => ["bbp1"], attestedProviders: () => ["claude-code"] },
    nodeAdmitted: () => true, environmentRecorded: () => true, observations: prepare.observations,
    journal: () => "ok", readOnly: () => false, reconciled: () => true, pinExecutor, rights: snapshotRights,
  };
  const registry = createOperationRegistry({ actions: PERMISSION_ACTIONS });
  registerCatalogOperations(registry, createLaunchOperations({ authorize: authorizeWithGuard(guard), launch: (context, command) => launchAttempt(context, command, deps) }));
  registerCatalogOperations(registry, createTaskCampaignOperations({ authorize: authorizeWithGuard(guard), freeze: REAL_FREEZE, attempts: attemptProgress, executorPin: pinExecutor }));
  const application = k.application({ uow: k.uow, registry, guard, originNodeId: "n1", now: () => 10_000, newId, reportPersistFailure: () => undefined });
  prepare.transports({ bb: { sdk: {} as never }, application, storage: { uow: k.uow } });
  const command = (name: string, task: string, payload: object) => ({
    command_id: `01930000-0000-7000-810c-${String(++commands).padStart(12, "0")}`, name, scope: { task }, payload,
    expected_rev: one<{ rev: number }>(`SELECT rev FROM task WHERE id = '${task}'`).rev, issued_at: 1, correlation_id: `corr-${commands}`,
  });
  const dispatcher = createDispatcher({
    recoverStops: () => undefined, uow: k.uow, outbox: createOutboxRepository(k.uow), clock: fake.clock, threads,
    federation: { sendToNode: async () => ({ ok: true, value: { delivered: true } }) }, isReady: () => true, safeMode: () => null,
    held: () => false,
    onOutcome: createSpawnOutcomeHandler({ uow: k.uow, clock: fake.clock, nodeId: "n1", newId, createdBy: "orchestration" }),
  });
  dispatcher.start();
  running = dispatcher;
  return {
    /** Пуск с посторонним телом: значения клиента в ключ исполнителя не входят. */
    startWith: (payload: object, task = "t1") => prepare.execute(command("attempt.start", task, payload), OWNER as CommandActor as never),
    start: async (task = "t1") => {
      const result = await prepare.execute(command("attempt.start", task, {}), OWNER as CommandActor as never);
      await dispatcher.tick();
      return result;
    },
    /** Прежняя попытка завершена, задача на проверке — и владелец возвращает её на доработку. */
    rework: (task = "t1") => {
      sql("UPDATE execution_attempt SET execution_state = 'finished' WHERE task_id = ? AND execution_state <> 'queued'", [task]);
      sql("UPDATE task SET phase = 'review' WHERE id = ?", [task]);
      return application.execute(command("task.transition", task, { to: "work" }), OWNER as never);
    },
  };
}

/** Субъект инструмента из треда попытки — та же граница, что у транспорта. */
function subject(attemptNo = 1, provider = "claude-code") {
  const boundary = createSubjectBoundary({ nodeId: "n1", ownerId: "owner", actorIdOf: executorActorId, attestedProviders: () => ["claude-code"] });
  const thread = one<{ thread_id: string }>(`SELECT thread_id FROM execution_attempt WHERE task_id = 't1' AND attempt_no = ${attemptNo}`).thread_id;
  const issued = boundary.evidence("tool", { threadId: thread, provider });
  if (!issued.ok) throw new Error("свидетельство не выдано");
  const done = k.uow.run((tx) => boundary.establish(tx, issued.evidence));
  if (!done.ok || !done.value.ok) throw new Error("субъект не установлен");
  const actor = done.value.subject.actor;
  return { id: actor.id, permanent: actor.id_permanent === true, assurance: actor.assurance };
}

const attemptId = (no: number) => one<{ id: string }>(`SELECT id FROM execution_attempt WHERE task_id = 't1' AND attempt_no = ${no}`).id;
const registry = () => all("SELECT actor_id, subject_key FROM executor_identity ORDER BY rowid") as { actor_id: string; subject_key: string }[];
const links = () => (all("SELECT payload_json FROM event WHERE action = 'executor.assigned' ORDER BY seq") as { payload_json: string }[]).map((row) => JSON.parse(row.payload_json) as object);
const secondTask = (revision: string, model: string) => {
  if (!k.uow.run((tx) => {
    seedRevision(tx, { id: revision, set: { "model.model_id": model } });
    seedAssignedTask(tx, { task: "t2", assignment: "as2", revision });
  }).ok) throw new Error("seed");
};

describe("(1) сквозной литерал", () => {
  it("пуск → реестр, связь и колонки попытки; инструмент треда получает постоянный идентификатор", async () => {
    expect(links()).toEqual([]);
    const run = plugin();
    expect((await run.start()).status).toBe("ok");
    const [identity, ...more] = registry();
    expect(more).toEqual([]);
    expect(identity).toEqual({ actor_id: expect.stringMatching(/^exec:/), subject_key: `["n1","claude-code","${MODEL}"]` });
    expect(links()).toEqual([{ task_id: "t1", assignment_id: "as1", attempt_id: attemptId(1), actor_id: identity!.actor_id }]);
    expect(one("SELECT provider_id, model FROM execution_attempt")).toEqual({ provider_id: "claude-code", model: MODEL });
    expect(all("SELECT 1 FROM event WHERE action = 'dispatch.model_verified'")).toHaveLength(1);
    expect(subject()).toEqual({ id: identity!.actor_id, permanent: true, assurance: "A1attested" });
  });

  it("возврат на доработку и вторая задача с тем же провайдером и моделью — тот же исполнитель, с другой моделью — новый", async () => {
    const run = plugin();
    await run.start();
    const actor = registry()[0]!.actor_id;
    expect(run.rework()).toMatchObject({ status: "ok" });
    expect(links()[1]).toEqual({ task_id: "t1", assignment_id: "as1", attempt_id: attemptId(2), actor_id: actor });
    secondTask("pr2", MODEL);
    expect((await run.start("t2")).status).toBe("ok");
    expect(links()[2]).toMatchObject({ task_id: "t2", actor_id: actor });
    expect(registry()).toHaveLength(1);
  });

  it("другая модель второй задачи — вторая строка реестра", async () => {
    const run = plugin();
    await run.start();
    secondTask("pr2", "claude-opus-5-5");
    expect((await run.start("t2")).status).toBe("ok");
    expect(registry().map((row) => row.subject_key)).toEqual([`["n1","claude-code","${MODEL}"]`, '["n1","claude-code","claude-opus-5-5"]']);
  });
});

describe("(4) провайдер и модель из тела команды", () => {
  it("отклоняются invalid_payload, реестр пуст и попытки нет", async () => {
    expect(await plugin().startWith({ provider_id: "codex", model: "claude-opus-5-5" }))
      .toMatchObject({ status: "rejected", error: { code: "invalid_payload" } });
    expect([registry(), links(), all("SELECT 1 FROM execution_attempt")]).toEqual([[], [], []]);
  });
});

describe("(2) сбой записи события", () => {
  const breakEvent = () => sql("CREATE TRIGGER no_assignment BEFORE INSERT ON event WHEN NEW.action = 'executor.assigned' BEGIN SELECT RAISE(ABORT, 'boom'); END");

  it("при пуске — ни попытки, ни связи, ни строки реестра, ни записи запуска", async () => {
    breakEvent();
    expect((await plugin().start()).status).toBe("rejected");
    expect([all("SELECT 1 FROM execution_attempt"), registry(), links(), all("SELECT 1 FROM remote_dispatch")]).toEqual([[], [], [], []]);
    expect(one("SELECT phase, rev FROM task WHERE id = 't1'")).toEqual({ phase: "ready", rev: 6 });
  });

  it("при возврате на доработку — фаза прежняя, попытки нет", async () => {
    const run = plugin();
    await run.start();
    breakEvent();
    expect(run.rework()).toMatchObject({ status: "rejected" });
    expect(one("SELECT phase FROM task WHERE id = 't1'")).toEqual({ phase: "review" });
    expect(all("SELECT 1 FROM execution_attempt")).toHaveLength(1);
  });
});

describe("(11) идентификатор получает только наблюдённый", () => {
  const derived = () => ({ id: `attempt:${attemptId(1)}`, permanent: false, assurance: "A1attested" });

  it("хост модель не отдал — идентификатор производный; после подтверждения сверкой — постоянный", async () => {
    hostModel = null;
    const run = plugin();
    await run.start();
    expect(subject()).toEqual(derived());
    const dispatch = one<{ dispatch_id: string; thread_node_id: string; thread_id: string }>("SELECT dispatch_id, thread_node_id, thread_id FROM remote_dispatch");
    k.uow.run((tx) => checkObservedModel(tx, { uow: k.uow, clock: fake.clock, nodeId: "n1", newId, createdBy: "test" }, dispatch.dispatch_id, { nodeId: dispatch.thread_node_id, threadId: dispatch.thread_id }, MODEL));
    expect(subject()).toEqual({ id: registry()[0]!.actor_id, permanent: true, assurance: "A1attested" });
  });

  it("хост отдал другую модель — значения нет", async () => {
    hostModel = "claude-opus-5-5";
    const run = plugin();
    await run.start();
    expect(all("SELECT 1 FROM event WHERE action = 'dispatch.model_verified'")).toEqual([]);
    expect(k.uow.run((tx) => executorActorId(tx, attemptId(1), "claude-code"))).toMatchObject({ ok: true, value: undefined });
  });

  it("свидетельство канала с другим провайдером — идентификатор производный", async () => {
    const run = plugin();
    await run.start();
    expect(subject(1, "codex")).toEqual({ id: `attempt:${attemptId(1)}`, permanent: false, assurance: "A1claimed" });
  });
});

describe("D924: ревизия и возврат на доработку", () => {
  it("новая опубликованная ревизия посреди проверки не меняет исполнителя возвращённой попытки", async () => {
    const run = plugin();
    await run.start();
    k.uow.run((tx) => tx.run(
      "INSERT INTO agent_profile_revision (id, profile_id, rev_no, state, content_hash, body_json, created_at, updated_at, created_by) SELECT 'pr9', profile_id, 2, 'published', content_hash, json_set(body_json, '$.model.model_id', 'claude-opus-5-5'), 2, 2, 'seed' FROM agent_profile_revision WHERE id = 'pr1'",
    ));
    expect(run.rework()).toMatchObject({ status: "ok" });
    expect(one("SELECT provider_id, model FROM execution_attempt WHERE attempt_no = 2")).toEqual({ provider_id: "claude-code", model: MODEL });
    expect(registry()).toHaveLength(1);
  });

  it("ревизия в архиве — отказ с причиной, фаза и попытки прежние", async () => {
    const run = plugin();
    await run.start();
    sql("UPDATE agent_profile_revision SET state = 'archived', updated_at = 2 WHERE id = 'pr1'");
    expect(run.rework()).toMatchObject({ status: "rejected", error: { code: "executor_unresolved", params: { reason: "profile_archived" }, retryable: false } });
    expect(one("SELECT phase FROM task WHERE id = 't1'")).toEqual({ phase: "review" });
    expect(all("SELECT 1 FROM execution_attempt")).toHaveLength(1);
    expect(links()).toHaveLength(1);
  });
});
