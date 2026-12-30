// P6A-12, проверка (16) «снимок несёт права»: настоящие пуск, проверенное чтение ревизии, слои и проверка права —
// двойник только хоста BB. Снимок показывает то же, что разрешает проверка, и сам прав не даёт.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createLaunchPrepare } from "../../src/adapters/bb/launch-prepare.ts";
import { createThreadsAdapter } from "../../src/adapters/bb/threads.ts";
import { loadProfileSnapshot } from "../../src/composition/application.ts";
import { pinExecutor, snapshotRights } from "../../src/composition/launch.ts";
import type { CommandActor } from "../../src/core/application/envelope.ts";
import { authorizeWithGuard, createLaunchOperations, registerCatalogOperations } from "../../src/core/application/ops/register.ts";
import { createPermissionGuard } from "../../src/core/application/permissions/guard.ts";
import { PERMISSION_ACTIONS } from "../../src/core/application/permissions/vocab.ts";
import { createOperationRegistry } from "../../src/core/application/registry.ts";
import { createSubjectBoundary } from "../../src/core/application/transports/actor-resolution.ts";
import { executorActorId } from "../../src/core/orchestration/assignment/executor-identity.ts";
import { launchAttempt, type LaunchDeps } from "../../src/core/orchestration/dispatch/launch.ts";
import { createSpawnOutcomeHandler } from "../../src/core/orchestration/dispatch/spawn-flow.ts";
import { createDispatcher } from "../../src/core/orchestration/dispatcher/dispatcher.ts";
import { AGENT_PROFILE_REVISION_TRIGGERS } from "../../src/core/storage/migrations/0301-agent-profile-revision.ts";
import { createOutboxRepository } from "../../src/core/storage/outbox.ts";
import { createFakeBb, type FakeBb } from "../support/fake-bb.ts";
import { seedLaunchWorld, seedRevision } from "../support/launch-world.ts";
import { createOpsKit, OWNER, type Kit } from "../support/ops-kit.ts";

let k: Kit;
let fake: FakeBb;
let ids: number;
let commands: number;
let running: ReturnType<typeof createDispatcher> | undefined;

const newId = () => `01930000-0000-7000-820d-${String(++ids).padStart(12, "0")}`;
const sql = (statement: string, params: readonly (string | number)[] = []) => k.st.port.run(statement, params);
const one = <T = Record<string, unknown>>(statement: string) => k.st.port.get<T & object>(statement) as T;
const guard = createPermissionGuard({ loadSnapshot: loadProfileSnapshot, ownerConfigured: () => true, ownerProofEnabled: true }).forExecute;

beforeEach(() => {
  k = createOpsKit();
  if (!k.uow.run(seedLaunchWorld).ok) throw new Error("seed");
  sql("INSERT INTO meta (key, value, created_at, updated_at, created_by) VALUES ('launch.attested_providers', '[\"claude-code\"]', 1, 1, 'seed')");
  fake = createFakeBb({ clockStart: 100_000 });
  ids = 0;
  commands = 0;
});
afterEach(() => {
  running?.stop();
  running = undefined;
  k.close();
});

/** Назначение получает другую опубликованную ревизию с названными действиями. */
function useActions(actions: readonly string[]): void {
  if (!k.uow.run((tx) => seedRevision(tx, { id: "pr2", set: { "authority.permissions": actions.map((action) => ({ action })) } })).ok) throw new Error("seed");
  sql("UPDATE assignment SET profile_revision_id = 'pr2' WHERE id = 'as1'");
}

async function launch() {
  const prepare = createLaunchPrepare({ createPorts: () => ({ providers: fake.ports.providers, skills: fake.ports.skills }) });
  const deps: LaunchDeps = {
    settings: { concurrentAttempts: () => 1, concurrentReviews: () => 1, permissionMode: () => "accept-edits", allowedProjects: () => ["bbp1"], attestedProviders: () => ["claude-code"] },
    nodeAdmitted: () => true, environmentRecorded: () => true, observations: prepare.observations,
    journal: () => "ok", readOnly: () => false, reconciled: () => true, pinExecutor, rights: snapshotRights,
  };
  const registry = createOperationRegistry({ actions: PERMISSION_ACTIONS });
  registerCatalogOperations(registry, createLaunchOperations({ authorize: authorizeWithGuard(guard), launch: (context, command) => launchAttempt(context, command, deps) }));
  const application = k.application({ uow: k.uow, registry, guard, originNodeId: "n1", now: () => 10_000, newId, reportPersistFailure: () => undefined });
  prepare.transports({ bb: { sdk: {} as never }, application, storage: { uow: k.uow } });
  const dispatcher = createDispatcher({
    recoverStops: () => undefined, uow: k.uow, outbox: createOutboxRepository(k.uow), clock: fake.clock,
    threads: createThreadsAdapter({ threads: fake.sdk.threads, defaultTimeoutMs: 1000 }),
    federation: { sendToNode: async () => ({ ok: true, value: { delivered: true } }) }, isReady: () => true, safeMode: () => null,
    held: () => false,
    onOutcome: createSpawnOutcomeHandler({ uow: k.uow, clock: fake.clock, nodeId: "n1", newId, createdBy: "orchestration" }),
  });
  dispatcher.start();
  running = dispatcher;
  const command = { command_id: `01930000-0000-7000-820c-${String(++commands).padStart(12, "0")}`, name: "attempt.start", scope: { task: "t1" }, payload: {}, expected_rev: 6, issued_at: 1, correlation_id: "corr" };
  const result = await prepare.execute(command, OWNER as CommandActor as never);
  await dispatcher.tick();
  return result;
}

/** Разрешает ли настоящая проверка действие инструменту из треда попытки над своей задачей. */
function allowedNow(action: string): boolean {
  const boundary = createSubjectBoundary({ nodeId: "n1", ownerId: "owner", actorIdOf: executorActorId, attestedProviders: () => ["claude-code"] });
  const thread = one<{ thread_id: string }>("SELECT thread_id FROM execution_attempt WHERE task_id = 't1'").thread_id;
  const issued = boundary.evidence("tool", { threadId: thread, provider: "claude-code" });
  if (!issued.ok) throw new Error("свидетельство не выдано");
  const done = k.uow.run((tx) => {
    const established = boundary.establish(tx, issued.evidence);
    if (!established.ok) throw new Error("субъект не установлен");
    const { actor, basis } = established.subject;
    return guard({
      action, name: action, actor, scope: { task: "t1", project: "p1", campaign: "c1" }, attemptId: actor.attempt_id, now: 10_000, reader: tx,
      facts: { basis } as never,
    }).allowed;
  });
  if (!done.ok) throw new Error(done.error.code);
  return done.value;
}

const shown = () => (JSON.parse(one<{ requested_json: string }>("SELECT requested_json FROM effective_agent_config").requested_json) as { permissions: string[] }).permissions;
const prompt = () => (fake.calls.find((call) => call.method === "threads.spawn")!.args as { prompt: string }).prompt;

describe("P6A-12: снимок пуска несёт права", () => {
  it("по всему словарю: в снимке ровно то, что настоящая проверка разрешает исполнителю над его задачей", async () => {
    useActions(PERMISSION_ACTIONS);
    expect((await launch()).status).toBe("ok");
    const real = PERMISSION_ACTIONS.filter(allowedNow);
    expect([...shown()].sort()).toEqual([...real].sort());
    expect(real).toEqual(expect.arrayContaining(["result.report", "task.update", "comment.add"]));
    for (const closed of ["task.cancel", "task.archive", "review.verify", "acceptance.record", "attempt.start", "mcp.bind"]) {
      expect(real, closed).not.toContain(closed);
    }
  });

  it("лишнее действие, дописанное в снимок, прав не добавляет", async () => {
    expect((await launch()).status).toBe("ok");
    expect(shown()).toEqual(["result.report", "task.update"]);
    sql("UPDATE effective_agent_config SET requested_json = json_set(requested_json, '$.permissions', json('[\"result.report\",\"task.update\",\"task.cancel\",\"review.verify\"]'))");
    expect([allowedNow("result.report"), allowedNow("task.cancel"), allowedNow("review.verify")]).toEqual([true, false, false]);
  });

  it("у ревизии только отчёт — поручение передачи задачи не обещает", async () => {
    useActions(["result.report"]);
    expect((await launch()).status).toBe("ok");
    expect(shown()).toEqual(["result.report"]);
    expect([prompt().includes("imperium_result_report"), prompt().includes("imperium_task_transition")]).toEqual([true, false]);
  });

  it("тело ревизии не сходится с хэшем — отказ пуска, попытки и треда нет", async () => {
    for (const trigger of AGENT_PROFILE_REVISION_TRIGGERS) sql(`DROP TRIGGER ${trigger}`);
    sql("UPDATE agent_profile_revision SET body_json = replace(body_json, 'task.update', 'task.cancel')");
    expect(await launch()).toMatchObject({ status: "rejected", error: { code: "preflight_unverified" } });
    expect(k.st.port.all("SELECT 1 FROM execution_attempt")).toEqual([]);
    expect(fake.calls.filter((call) => call.method === "threads.spawn")).toEqual([]);
  });
});
