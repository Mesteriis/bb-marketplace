// P3D-10: ручной пуск от команды владельца до треда — настоящие `execute`, оркестрация, диспетчер, разбор исхода и чтения
// настроек P3B-15; двойник — только хост BB. Ожидания — литералы карточки.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createThreadsAdapter } from "../../src/adapters/bb/threads.ts";
import { snapshotRights } from "../../src/composition/launch.ts";
import { createLaunchPrepare } from "../../src/adapters/bb/launch-prepare.ts";
import type { CommandActor } from "../../src/core/application/envelope.ts";
import { createPermissionGuard } from "../../src/core/application/permissions/guard.ts";
import { PERMISSION_ACTIONS } from "../../src/core/application/permissions/vocab.ts";
import { recordExecutor } from "../../src/core/application/ops/authors.ts";
import { executorPin } from "../../src/core/orchestration/assignment/executor-identity.ts";
import { authorizeWithGuard, createLaunchOperations, registerCatalogOperations } from "../../src/core/application/ops/register.ts";
import { createOperationRegistry } from "../../src/core/application/registry.ts";
import { executorLimit, launchAllowedProjects, launchAttestedProviders, launchPermissionMode, reviewerLimit } from "../../src/core/application/team/team-limits.ts";
import { createSanitizer } from "../../src/core/context/sanitizer.ts";
import { launchAttempt, type LaunchDeps } from "../../src/core/orchestration/dispatch/launch.ts";
import { spawnPayloadHash } from "../../src/core/orchestration/dispatch/payload-hash.ts";
import { reconcile } from "../../src/core/orchestration/dispatch/reconcile.ts";
import { createSpawnOutcomeHandler, recoverSpawningDispatches } from "../../src/core/orchestration/dispatch/spawn-flow.ts";
import { createDispatcher } from "../../src/core/orchestration/dispatcher/dispatcher.ts";
import { adapterError, type ThreadsPort } from "../../src/core/ports/index.ts";
import { createOutboxRepository } from "../../src/core/storage/outbox.ts";
import { createUnitOfWork, type UnitOfWork } from "../../src/core/storage/unit-of-work.ts";
import { createFakeBb, type FakeBb } from "../support/fake-bb.ts";
import { seedAssignedTask, seedLaunchWorld } from "../support/launch-world.ts";
import { createOpsKit, OPEN_LAYERS, OWNER, type Kit } from "../support/ops-kit.ts";

let k: Kit;
let fake: FakeBb;
let threads: ThreadsPort;
let refusal: boolean;
/** Ответ на следующий вызов создания теряется до треда. */
let lost: boolean;
/** Исход вызова не записан: процесс упал между ответом и записью. */
let deaf: boolean;
let ready: boolean;
let held: boolean;
let ids: number;
let commands: number;
let running: ReturnType<typeof createDispatcher> | undefined;

const meta = (key: string, value: string) => k.st.port.run(
  "INSERT INTO meta (key, value, created_at, updated_at, created_by) VALUES (?, ?, 1, 1, 'seed') ON CONFLICT(key) DO UPDATE SET value = excluded.value", [key, value]);

beforeEach(() => {
  k = createOpsKit();
  const seeded = k.uow.run(seedLaunchWorld);
  if (!seeded.ok) throw new Error(seeded.error.code);
  meta("launch.allowed_projects", JSON.stringify(["bbp1"]));
  meta("launch.attested_providers", JSON.stringify(["claude-code"]));
  fake = createFakeBb({ clockStart: 100_000 });
  const real = createThreadsAdapter({ threads: fake.sdk.threads, defaultTimeoutMs: 1000 });
  refusal = false;
  lost = false;
  deaf = false;
  ready = true;
  held = false;
  ids = 0;
  commands = 0;
  threads = {
    ...real,
    spawnThread: async (request, options) => (lost
      ? ((lost = false), { ok: false, error: adapterError("AdapterUnknownOutcome", "response lost") })
      : refusal
      ? { ok: false, error: adapterError("AdapterRejected", "invalid request", { reason: "invalid_request" }) }
      : real.spawnThread(request, options)),
  };
});
afterEach(() => {
  running?.stop();
  running = undefined;
  k.close();
});

const newId = () => `01930000-0000-7000-800d-${String(++ids).padStart(12, "0")}`;

function plugin(uow: UnitOfWork = k.uow) {
  const guard = createPermissionGuard({
    loadSnapshot: () => ({ layers: OPEN_LAYERS, invariantClass: "ordinary" }), ownerConfigured: () => true, ownerProofEnabled: true,
  }).forExecute;
  const prepare = createLaunchPrepare({ createPorts: () => ({ providers: fake.ports.providers, skills: fake.ports.skills }) });
  const deps: LaunchDeps = {
    settings: { concurrentAttempts: executorLimit, concurrentReviews: reviewerLimit, permissionMode: launchPermissionMode, allowedProjects: launchAllowedProjects, attestedProviders: launchAttestedProviders },
    nodeAdmitted: () => true, environmentRecorded: () => true, observations: prepare.observations,
    journal: () => "ok", readOnly: () => false, reconciled: () => true, pinExecutor: executorPin(recordExecutor), rights: snapshotRights,
  };
  const registry = createOperationRegistry({ actions: PERMISSION_ACTIONS });
  registerCatalogOperations(registry, createLaunchOperations({ authorize: authorizeWithGuard(guard), launch: (context, command) => launchAttempt(context, command, deps) }));
  const application = k.application({ uow, registry, guard, originNodeId: "n1", now: () => 10_000, newId, reportPersistFailure: () => undefined });
  prepare.transports({ bb: { sdk: {} as never }, application, storage: { uow } });
  const envelope = (task: string, rev: number, id?: string) => ({
    command_id: id ?? `01930000-0000-7000-800c-${String(++commands).padStart(12, "0")}`, name: "attempt.start", scope: { task }, payload: {},
    expected_rev: rev, issued_at: 1, correlation_id: "corr",
  });
  const actor = (who: CommandActor) => who as never;
  const dispatcher = createDispatcher({
    recoverStops: () => undefined, uow, outbox: createOutboxRepository(uow), clock: fake.clock, threads,
    federation: { sendToNode: async () => ({ ok: true, value: { delivered: true } }) }, isReady: () => ready, safeMode: () => null,
    held: () => held,
    onOutcome: (row, outcome) => (deaf ? Promise.resolve() : createSpawnOutcomeHandler({ uow, clock: fake.clock, nodeId: "n1", newId, createdBy: "orchestration" })(row, outcome)),
  });
  dispatcher.start();
  running = dispatcher;
  return {
    start: (task = "t1", rev = 6, id?: string) => prepare.execute(envelope(task, rev, id), actor(OWNER)),
    /** Команда мимо подготовки. */
    bare: (task = "t1", rev = 6) => application.execute(envelope(task, rev), actor(OWNER)),
    tick: () => dispatcher.tick(),
  };
}

const spawns = () => fake.calls.filter((call) => call.method === "threads.spawn").map((call) => call.args as Record<string, unknown>);
const one = <T = Record<string, unknown>>(sql: string) => k.st.port.get<T & object>(sql) as T;
const all = (sql: string) => k.st.port.all(sql);
const attempts = () => all("SELECT attempt_no, execution_state, fence_attempt FROM execution_attempt ORDER BY attempt_no");
const states = () => ({
  task: one("SELECT phase, rev FROM task WHERE id = 't1'"), assignment: one("SELECT state FROM assignment WHERE id = 'as1'"),
  dispatch: all("SELECT state FROM remote_dispatch ORDER BY rowid"),
});
const nothing = () => expect([attempts(), all("SELECT 1 FROM remote_dispatch"), all("SELECT 1 FROM outbox"), all("SELECT 1 FROM effective_agent_config")])
  .toEqual([[], [], [], []]);

describe("(1) сквозной литерал", () => {
  it("одна команда — один тред; повтор и новая команда второго не создают", async () => {
    const run = plugin();
    const first = await run.start("t1", 6, "01930000-0000-7000-800c-0000000000f1");
    expect(first).toMatchObject({ status: "ok", new_rev: 7 });
    expect(states()).toEqual({ task: { phase: "work", rev: 7 }, assignment: { state: "accepted" }, dispatch: [{ state: "spawning" }] });
    expect(attempts()).toEqual([{ attempt_no: 1, execution_state: "dispatching", fence_attempt: 1 }]);
    expect(all("SELECT state FROM outbox WHERE kind = 'thread.spawn'")).toEqual([{ state: "pending" }]);
    expect(all("SELECT 1 FROM effective_agent_config")).toHaveLength(1);
    await run.tick();
    expect(spawns()).toEqual([expect.objectContaining({
      projectId: "bbp1", permissionMode: "accept-edits",
      environment: { type: "host", hostId: "h1", workspace: { type: "managed-worktree", baseBranch: { kind: "default" } } },
    })]);
    expect(Object.keys(spawns()[0]!).filter((name) => /parentThread|lifecycleOwner/.test(name))).toEqual([]);
    expect(states()).toEqual({ task: { phase: "work", rev: 7 }, assignment: { state: "active" }, dispatch: [{ state: "bound" }] });
    expect(await run.start("t1", 6, "01930000-0000-7000-800c-0000000000f1")).toEqual(first);
    expect(await run.start("t1", 7)).toMatchObject({ status: "rejected", error: { code: "attempt_exists" } });
    await run.tick();
    expect(spawns()).toHaveLength(1);
  });
});

describe("(3) одна транзакция", () => {
  it("сбой записи намерения не оставляет ни попытки, ни записи запуска, ни снимка", async () => {
    k.st.port.run("CREATE TRIGGER fail_intent BEFORE INSERT ON outbox BEGIN SELECT RAISE(ABORT, 'нет'); END");
    expect((await plugin().start()).status).not.toBe("ok");
    nothing();
    expect(states()).toEqual({ task: { phase: "ready", rev: 6 }, assignment: { state: "offered" }, dispatch: [] });
  });
});

describe("(4) потерянный ответ и (5) отказ хоста", () => {
  it("потерянный ответ: запуск и попытка unknown, назначение accepted, второго треда нет", async () => {
    fake.faults.nextSpawn("lose-response");
    const run = plugin();
    await run.start();
    await run.tick();
    expect(states()).toMatchObject({ assignment: { state: "accepted" }, dispatch: [{ state: "unknown" }] });
    expect(attempts()).toMatchObject([{ execution_state: "unknown" }]);
    expect(await run.start("t1", 7)).toMatchObject({ error: { code: "attempt_exists" } });
    await run.tick();
    expect(spawns()).toHaveLength(1);
  });

  it("отказ хоста закрывает попытку, освобождает предел и пускается заново новой попыткой", async () => {
    const seeded = k.uow.run((tx) => seedAssignedTask(tx, { task: "t2", assignment: "as2" }));
    expect(seeded.ok).toBe(true);
    refusal = true;
    const run = plugin();
    await run.start();
    await run.tick();
    expect(states()).toEqual({ task: { phase: "work", rev: 7 }, assignment: { state: "accepted" }, dispatch: [{ state: "rejected" }] });
    expect(attempts()).toEqual([{ attempt_no: 1, execution_state: "failed_infra", fence_attempt: 1 }]);
    refusal = false;
    meta("team.max_executors", "1");
    // Предел 1: вторая задача пускается, пока первая закрыта.
    expect((await run.start("t2")).status).toBe("ok");
    expect(await run.start("t1", 7)).toMatchObject({ error: { code: "launch_limit_reached", params: { limit: 1, live: 1 } } });
    k.st.port.run("UPDATE meta SET value = '2' WHERE key = 'team.max_executors'");
    expect((await run.start("t1", 7)).status).toBe("ok");
    await run.tick();
    await run.tick();
    expect(k.st.port.all("SELECT attempt_no, execution_state, fence_attempt FROM execution_attempt WHERE task_id = 't1' ORDER BY attempt_no")).toEqual([
      { attempt_no: 1, execution_state: "failed_infra", fence_attempt: 1 }, { attempt_no: 2, execution_state: "dispatching", fence_attempt: 2 },
    ]);
    expect(spawns()).toHaveLength(2);
    expect(all("SELECT state FROM remote_dispatch WHERE attempt_id IN (SELECT id FROM execution_attempt WHERE task_id = 't1') ORDER BY rowid"))
      .toEqual([{ state: "rejected" }, { state: "bound" }]);
  });
});

describe("(4), (5) вместе: потерянный первый вызов и отказ повтора (T1476-rev п.1)", () => {
  const driver = () => ({ uow: k.uow, clock: fake.clock, nodeId: "n1", newId, createdBy: "orchestration", threads, pluginId: "imperium" });

  it.each<[string, boolean]>([["отказ разобрал тик", false], ["отказ разобрал старт", true]])(
    "%s: попытка unknown, новый пуск — attempt_exists, записей запуска одна", async (_name, atStart) => {
      k.st.port.run("UPDATE assignment SET retry_on_absence = 1");
      const run = plugin();
      lost = true;
      expect((await run.start()).status).toBe("ok");
      await run.tick();
      const { dispatch_id: id } = one<{ dispatch_id: string }>("SELECT dispatch_id FROM remote_dispatch");
      expect(await reconcile(driver(), id)).toMatchObject({ ok: true, value: { result: "waiting" } });
      fake.clock.advance(30_000);
      expect(await reconcile(driver(), id)).toMatchObject({ ok: true, value: { result: "retry_scheduled" } });
      refusal = true;
      deaf = atStart;
      await run.tick();
      if (atStart) expect(recoverSpawningDispatches(driver())).toMatchObject({ ok: true, value: { toUnknown: 1, toRejected: 0 } });
      expect(one("SELECT attempts FROM outbox WHERE kind = 'thread.spawn'")).toEqual({ attempts: 2 });
      expect(attempts()).toEqual([{ attempt_no: 1, execution_state: "unknown", fence_attempt: 1 }]);
      refusal = false;
      expect(await run.start("t1", one<{ rev: number }>("SELECT rev FROM task WHERE id = 't1'").rev))
        .toMatchObject({ status: "rejected", error: { code: "attempt_exists" } });
      expect(states().dispatch).toEqual([{ state: "unknown" }]);
    });
});

describe("(6) пуск после возврата на доработку", () => {
  it("пускается ожидающая попытка, новой строки нет, предел 1 её не считает", async () => {
    for (const [id, no, state] of [["at-1", 1, "finished"], ["at-2", 2, "queued"]] as const) {
      k.st.port.run(
        "INSERT INTO execution_attempt (id, task_id, assignment_id, attempt_no, node_id, host_id, fence_epoch, fence_attempt, execution_state, created_at, updated_at, created_by) VALUES (?, 't1', 'as1', ?, 'n1', 'h1', 3, ?, ?, 1, 1, 'seed')",
        [id, no, no, state],
      );
    }
    k.st.port.run("UPDATE task SET phase = 'work', current_attempt_id = 'at-2' WHERE id = 't1'");
    k.st.port.run("UPDATE assignment SET state = 'active'");
    const run = plugin();
    expect((await run.start()).status).toBe("ok");
    await run.tick();
    expect(attempts()).toEqual([
      { attempt_no: 1, execution_state: "finished", fence_attempt: 1 }, { attempt_no: 2, execution_state: "dispatching", fence_attempt: 2 },
    ]);
    expect(states().assignment).toEqual({ state: "active" });
    expect(spawns()).toHaveLength(1);
  });
});

describe("(7), (8) запрос строится в транзакции; ячейка наблюдений", () => {
  it("без ячейки — временный launch_not_prepared без строки команды; новая команда через подготовку проходит", async () => {
    const run = plugin();
    expect(run.bare()).toMatchObject({ status: "rejected", error: { code: "launch_not_prepared", retryable: true } });
    expect(all("SELECT 1 FROM command_log")).toEqual([]);
    nothing();
    expect((await run.start()).status).toBe("ok");
  });

  it("текст требования и проект привязки, изменённые после подготовки плагина, берутся на момент команды", async () => {
    const run = plugin();
    k.st.port.run("UPDATE requirement SET text = 'Новая редакция требования'");
    k.st.port.run("UPDATE project_binding SET bb_project_id = 'bbp9'");
    meta("launch.allowed_projects", JSON.stringify(["bbp9"]));
    expect((await run.start()).status).toBe("ok");
    await run.tick();
    expect(spawns()[0]).toMatchObject({ projectId: "bbp9" });
    expect(JSON.stringify(spawns()[0])).toContain("Новая редакция требования");
    const row = one<{ attempt_id: string; dispatch_id: string }>("SELECT attempt_id, dispatch_id FROM remote_dispatch");
    expect(JSON.stringify(spawns()[0])).toContain(row.attempt_id);
    expect(JSON.stringify(spawns()[0])).toContain(row.dispatch_id);
  });
});

describe("(13) выдача закрыта", () => {
  it.each<[string, () => void]>([["диспетчер не готов", () => (ready = false)], ["эффекты удержаны", () => (held = true)]])(
    "%s: намерение остаётся pending, вызовов хоста нет", async (_name, close) => {
      close();
      const run = plugin();
      expect((await run.start()).status).toBe("ok");
      await run.tick();
      expect(all("SELECT state FROM outbox WHERE kind = 'thread.spawn'")).toEqual([{ state: "pending" }]);
      expect(spawns()).toEqual([]);
    });
});

describe("(14) очистка поручения", () => {
  it("значение секрета из требования заменено ссылкой; хэш записи запуска — хэш очищенного запроса", async () => {
    const secret = "SECRET-CANARY-LAUNCH";
    k.st.port.run("UPDATE requirement SET text = ?", [`Не печатать ${secret}`]);
    k.st.port.run("UPDATE task SET title = ? WHERE id = 't1'", [`Задача ${secret}`]);
    const sanitized = createUnitOfWork(k.st.port, () => null, createSanitizer(() => [{ ref: "mcp_token", value: secret }]));
    const run = plugin(sanitized);
    expect((await run.start()).status).toBe("ok");
    const payload = one<{ payload_json: string }>("SELECT payload_json FROM outbox WHERE kind = 'thread.spawn'").payload_json;
    expect(payload).not.toContain(secret);
    expect(payload).toContain("Не печатать credential_ref:mcp_token");
    expect(one<{ payload_hash: string }>("SELECT payload_hash FROM remote_dispatch").payload_hash).toBe(spawnPayloadHash(JSON.parse(payload)));
  });
});
