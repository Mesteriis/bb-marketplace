// Общая обвязка тестов сверки P3D-03: хранилище в памяти, двойник хоста fake-bb за настоящим адаптером потоков,
// настоящий диспетчер outbox. Только для тестов; в src/** не импортируется.
import { createThreadsAdapter } from "../../src/adapters/bb/threads.ts";
import type { SpawnThreadRequest, ThreadsPort } from "../../src/core/ports/index.ts";
import { runMigrations } from "../../src/core/storage/migrate.ts";
import { MIGRATION_DEFS } from "../../src/core/storage/migrations/index.ts";
import { createOutboxRepository } from "../../src/core/storage/outbox.ts";
import type { SqlParams } from "../../src/core/storage/sql-port.ts";
import { createUnitOfWork, type UnitOfWork } from "../../src/core/storage/unit-of-work.ts";
import { createDispatcher, type Dispatcher } from "../../src/core/orchestration/dispatcher/dispatcher.ts";
import { spawnPayloadHash } from "../../src/core/orchestration/dispatch/payload-hash.ts";
import { registerDispatch, type DispatchDeps } from "../../src/core/orchestration/dispatch/registry.ts";
import { createSpawnOutcomeHandler, runSpawn } from "../../src/core/orchestration/dispatch/spawn-flow.ts";
import { createFakeBb, type FakeBb } from "./fake-bb.ts";
import { createTestStorage, type TestStorage } from "./sqlite-port.ts";

export const REQUEST = { projectId: "p1", prompt: "сделай", providerId: "claude-code", model: "claude-sonnet-5-5", environment: { type: "project-default" as const }, title: "t" };
export const HASH = spawnPayloadHash(REQUEST);
export const META = { clusterId: "c1", dispatchId: "d1", assignmentId: "as1", attemptId: "at1", epoch: 3, fence: 1, payloadHash: HASH };
export const FULL: SpawnThreadRequest = { ...REQUEST, metadata: META };

export interface HarnessOptions {
  readonly sideEffecting?: boolean;
  readonly retryOnAbsence?: boolean;
  readonly hostId?: string | null;
}

export interface Harness {
  readonly fake: FakeBb;
  readonly st: TestStorage;
  readonly uow: UnitOfWork;
  readonly deps: DispatchDeps & { readonly threads: ThreadsPort; readonly pluginId: string };
  readonly threads: ThreadsPort;
  readonly dispatcher: Dispatcher;
  /** Запись `spawning` + намерение; ответ хоста теряется (тред создан). Возвращает идентификатор созданного треда. */
  loseResponse(): Promise<string>;
  /** Запись `spawning` + намерение; тред не создан, ответа нет. */
  hang(): Promise<void>;
  sql<T>(query: string, params?: SqlParams): T[];
  one<T>(query: string, params?: SqlParams): T | undefined;
  close(): void;
}

export function createHarness(options: HarnessOptions = {}): Harness {
  const fake = createFakeBb({ clockStart: 100_000 });
  const st = createTestStorage();
  if (!runMigrations({ holdBreaking: false, port: st.port, host: st.host, defs: MIGRATION_DEFS, now: () => fake.clock.now() }).ok) throw new Error("migrations failed");
  const uow = createUnitOfWork(st.port, () => null);
  const threads = createThreadsAdapter({ threads: fake.sdk.threads, defaultTimeoutMs: 1000 });
  let seq = 0;
  const deps = { uow, clock: fake.clock, nodeId: "n1", newId: () => `id-${++seq}`, createdBy: "orchestration", threads, pluginId: "imperium" };
  const hostId = options.hostId === undefined ? null : options.hostId;
  st.port.run("INSERT INTO task (id, campaign_id, project_id, title, phase, availability, current_assignment_id, current_attempt_id, created_at, updated_at, created_by) VALUES ('t1', 'cm1', 'p1', 'т', 'work', 'runnable', 'as1', 'at1', 1, 1, 'x')");
  st.port.run(
    "INSERT INTO assignment (id, task_id, profile_revision_id, assignee_node_id, authority_json, state, retry_on_absence, side_effecting, epoch, created_at, updated_at, created_by) VALUES ('as1', 't1', 'pr1', 'n1', '{}', 'active', ?, ?, 3, 1, 1, 'x')",
    [options.retryOnAbsence === false ? 0 : 1, options.sideEffecting === true ? 1 : 0],
  );
  st.port.run("INSERT INTO execution_attempt (id, task_id, assignment_id, attempt_no, node_id, host_id, fence_epoch, fence_attempt, execution_state, created_at, updated_at, created_by) VALUES ('at1', 't1', 'as1', 1, 'n1', ?, 3, 1, 'dispatching', 1, 1, 'x')", [hostId]);
  const reg = registerDispatch(deps, { dispatchId: "d1", clusterId: "c1", assignmentId: "as1", attemptId: "at1", epoch: 3, fenceEpoch: 3, fenceAttempt: 1, correlationId: "cr1", payloadHash: HASH, side: "executor" });
  if (!reg.ok) throw new Error("register failed");
  const dispatcher = createDispatcher({
    recoverStops: () => undefined, uow, outbox: createOutboxRepository(uow), clock: fake.clock, threads, federation: { sendToNode: async () => ({ ok: true, value: { delivered: true } }) },
    isReady: () => true, safeMode: () => null, onOutcome: createSpawnOutcomeHandler(deps),
  });
  dispatcher.start();
  const sql = <T>(query: string, params: SqlParams = []): T[] => st.port.all<T>(query, params);
  return {
    fake, st, uow, deps, threads, dispatcher,
    async loseResponse() {
      fake.faults.nextSpawn("lose-response");
      if (!runSpawn(deps, "d1", FULL).ok) throw new Error("runSpawn failed");
      await dispatcher.tick();
      const listed = await threads.listThreads({ originPluginId: "imperium", includeHidden: true });
      if (!listed.ok || listed.value.length === 0) throw new Error("thread not created");
      return listed.value[listed.value.length - 1]!.id;
    },
    async hang() {
      fake.faults.nextSpawn("hang");
      if (!runSpawn(deps, "d1", FULL).ok) throw new Error("runSpawn failed");
      await dispatcher.tick();
    },
    sql,
    one: <T>(query: string, params: SqlParams = []) => st.port.get<T>(query, params),
    close() {
      dispatcher.stop();
      st.close();
    },
  };
}
