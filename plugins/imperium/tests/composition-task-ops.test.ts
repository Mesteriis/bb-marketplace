// P3D-01f: участок операций задач вместе с корнем и настоящей базой; хост — двойник. Команды идут через `execute`.
// Границу субъекта, проверку подписи и признак ключа в приложение подаёт P3D-01e, порт слоёв — P6A-12: здесь их подставляет тест.
import { afterAll, afterEach, describe, expect, it } from "vitest";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { createFakeBb } from "./support/fake-bb.ts";
import { createStorageHost, disposeStorageHosts, retainForWorker, type StorageHost } from "./support/fake-storage-host.ts";
import { OPEN_LAYERS, ownerChannel, ownerEvidence } from "./support/ops-kit.ts";
import { KDF, ownerKey, type Env } from "./support/assurance-kit.ts";
import { createFakeCrypto } from "./support/fake-crypto.ts";
import { composeApplication } from "../src/composition/application.ts";
import { imperiumParts } from "../src/composition/root.ts";
import { startImperium, type ImperiumParts, type OperationsContext } from "../src/adapters/bb/imperium-start.ts";
import { createHostSql } from "../src/adapters/bb/storage.ts";
import { giveOwnerKey } from "./support/owner-key.ts";
import type { CommandActor } from "../src/core/application/envelope.ts";
import type { Application } from "../src/core/application/execute.ts";
import { recordExecutor, resultAuthors } from "../src/core/application/ops/authors.ts";
import { createSnapshotLoader } from "../src/core/application/ops/snapshot.ts";
import { createUnitOfWork } from "../src/core/storage/unit-of-work.ts";
import { transportSurfaces } from "./support/transport-surfaces.ts";

afterAll(() => disposeStorageHosts());

const OPERATIONS = [
  "task.create", "task.update", "task.transition", "task.assign", "task.cancel", "task.archive", "task.pause",
  "campaign.pause", "campaign.finish", "view.filter", "view.search", "view.history", "context.request", "result.report",
  "task.accept", "review.request", "review.verify", "review.reject", "task.dependency_add",
];
const ABSENT = ["task.resume", "campaign.resume", "task.dependency_replace"];

const OWNER: CommandActor = { kind: "user", id: "owner", via: "ui", assurance: "A2" };
const executor = (attempt: string, id = "exec-1"): CommandActor =>
  ({ kind: "agent", id, via: "tool", assurance: "A1attested", attempt_id: attempt, id_permanent: true, thread_ref: { nodeId: "node-1", localId: `th-${attempt}` } });

/** Порт слоёв P6A-12, поданный тестом; его `profileId` намеренно чужой — автору он попасть не должен. */
const opened = createSnapshotLoader({ profileLayers: () => ({ layers: OPEN_LAYERS, invariantClass: "ordinary", profileId: "p-layers" }) });

function createHost(storageHost: StorageHost = createStorageHost()) {
  const fake = createFakeBb({ clockStart: 100_000 });
  const disposers: (() => void | Promise<void>)[] = [];
  const bb = {
    storage: storageHost.storage,
    settings: { define: () => storageHost.settings },
    log: { error: () => undefined, warn: () => undefined, info: () => undefined, debug: () => undefined },
    sdk: { ...fake.sdk, system: { config: async () => ({ serverId: "s1" }) }, hosts: { list: async () => [] } },
    events: fake.bbEvents,
    onDispose: (hook: () => void | Promise<void>) => void disposers.push(hook), ...transportSurfaces(),
  } as unknown as BbPluginApi;
  retainForWorker([storageHost, bb]);
  return {
    bb, storageHost,
    sql: () => createHostSql(storageHost.storage).port,
    async unload() {
      for (const hook of [...disposers].reverse()) await hook();
      disposers.length = 0;
    },
  };
}
type Host = ReturnType<typeof createHost>;
const running: Host[] = [];
afterEach(async () => {
  for (const h of running.splice(0)) await h.unload();
});

const rootParts = (over: Partial<ImperiumParts>): ImperiumParts => ({
  ...imperiumParts, reconcile: { attempts: async () => undefined, artifacts: async () => undefined }, ...over,
});

/** Корень с настроенным ключом владельца и включёнными «Операциями владельца». */
async function started(over: Partial<ImperiumParts> = {}) {
  const first = createHost();
  let storage: OperationsContext["storage"] | undefined;
  await startImperium(first.bb, rootParts({ participants: [{ section: "seed", operations: (ctx) => void (storage = ctx.storage) }] }));
  let seq = 0;
  const env: Env = {
    st: { port: first.sql() } as Env["st"], uow: createUnitOfWork(first.sql(), () => null), crypto: createFakeCrypto(),
    clock: { now: Date.now() }, envMode: "P", seq: 0, newId: () => `own-${++seq}`, keys: new Map(),
  };
  const key = ownerKey(env);
  const owners = ownerChannel();
  giveOwnerKey(env.uow, key.public_key, KDF, env.clock.now);
  await first.unload();
  const h = createHost(first.storageHost);
  running.push(h);
  const issuer = ownerEvidence(env);
  let application: Application | undefined;
  const parts = rootParts({ loadSnapshot: opened, ...over });
  const imperium = await startImperium(h.bb, {
    ...parts,
    participants: [...parts.participants, { section: "probe", transports: (ctx) => void (application = ctx.application) }],
    compose: (deps) => composeApplication({ ...deps, boundary: issuer.subjects.boundary, ownerProof: issuer.subjects.ownerProof, ownerConfigured: () => true }),
  });
  let n = 0;
  const run = (name: string, actor: CommandActor, scope: Record<string, string> = {}, payload: unknown = {}) => {
    const envelope = { command_id: `01930000-0000-7000-8000-${String(++n).padStart(12, "0")}`, name, scope, payload, issued_at: env.clock.now, correlation_id: "c" };
    return application!.execute(envelope, issuer.evidence(actor, envelope));
  };
  const all = <T>(sql: string) => h.sql().all<T>(sql);
  return { h, env, issuer, imperium, run, all };
}

/** Задача `t1` в работе: назначение `as1` на ревизию `r1` профиля `p-exec`, попытка `at1`, связь исполнителя записана. */
async function scenario() {
  const root = await started();
  const { h, issuer } = root;
  const port = h.sql();
  issuer.seeded.seedCampaign("c1");
  issuer.seeded.seedTask("t1", { phase: "work" });
  issuer.seeded.seedAttempt("t1", "at1", "running", { assignment: "as1" });
  port.run(`INSERT INTO agent_profile_revision (id, profile_id, rev_no, state, content_hash, body_json, created_at, updated_at, created_by) VALUES ('r1', 'p-exec', 1, 'draft', '${"a".repeat(64)}', '{}', 1, 1, 'x')`);
  port.run("UPDATE assignment SET profile_revision_id = 'r1' WHERE id = 'as1'");
  const uow = createUnitOfWork(port, () => null);
  // Узел контроллера — сам экземпляр: по его цепочке читатель собирает историю.
  const nodeId = root.all<{ value: string }>("SELECT value FROM meta WHERE key = 'node_id'")[0]!.value;
  const bound = uow.run((tx) => recordExecutor(tx, {
    id: "01930000-0000-7000-9000-000000000001", originNodeId: nodeId, sourceTs: 1, receivedTs: 1, actor: { kind: "system", id: "orchestration" }, correlationId: "c",
  }, { task_id: "t1", attempt_id: "at1", assignment_id: "as1", actor_id: "exec-1" }));
  expect(bound.ok).toBe(true);
  const authorsOfEvents = (action: string) => root.all<{ payload: string }>(`SELECT payload_json AS payload FROM event WHERE action = '${action}' ORDER BY seq`)
    .map((row) => (JSON.parse(row.payload) as { author?: unknown }).author);
  return { ...root, port, authors: () => uow.read((rd) => resultAuthors(rd, "t1", nodeId)), authorsOfEvents };
}

const report = { result: "pass" };
const inT1 = { task: "t1", project: "p1", campaign: "c1" };

describe("(1) участок в корне", () => {
  it("регистрирует девятнадцать операций; три возобновления и замены зависимостей — unknown_operation", async () => {
    const root = await started();
    const without = await started({ participants: imperiumParts.participants.filter((p) => p.section !== "task-ops") });
    expect(root.imperium.status().operations - without.imperium.status().operations).toBe(19);
    for (const name of OPERATIONS) expect(root.run(name, OWNER).error?.code, name).not.toBe("unknown_operation");
    for (const name of ABSENT) expect(root.run(name, OWNER).error?.code, name).toBe("unknown_operation");
  });
});

describe("(2)–(4) профиль автора от основания попытки", () => {
  it("(2) отчёт и сдача исполнителя несут профиль; история авторства достоверна", async () => {
    const s = await scenario();
    expect(s.run("result.report", executor("at1"), inT1, report).status).toBe("ok");
    expect(s.run("task.transition", executor("at1"), inT1, { to: "review" }).status).toBe("ok");
    const author = { actor_id: "exec-1", attempt_id: "at1", profile_id: "p-exec" };
    expect([...s.authorsOfEvents("result.report"), ...s.authorsOfEvents("task.transition")]).toEqual([author, author]);
    // Сдача, отчёт, затем исполнители: связь «субъект — попытка» и профиль назначения попытки.
    expect(s.authors()).toEqual([author, author, { actor_id: "exec-1", attempt_id: "at1" }, { attempt_id: "at1", profile_id: "p-exec" }]);
  });

  it("(3) у назначения попытки ревизия не читается: отчёт ok без profile_id, история «недостоверно»", async () => {
    const s = await scenario();
    s.port.run("UPDATE assignment SET profile_revision_id = 'r-none' WHERE id = 'as1'");
    expect(s.run("result.report", executor("at1"), inT1, report).status).toBe("ok");
    expect(s.authorsOfEvents("result.report")).toEqual([{ actor_id: "exec-1", attempt_id: "at1" }]);
    expect(s.authors()).toBeUndefined();
  });

  it("(4) попытка другой задачи в команде к t1 — attempt_mismatch, событий отчёта 0", async () => {
    const s = await scenario();
    s.issuer.seeded.seedTask("t9", { phase: "work" });
    s.issuer.seeded.seedAttempt("t9", "at9", "running");
    expect(s.run("result.report", executor("at9", "exec-9"), inT1, report).error?.code).toBe("attempt_mismatch");
    expect(s.authorsOfEvents("result.report")).toEqual([]);
  });

  /** Сценарий и второй профиль `p-other`. */
  const reassigned = async () => {
    const s = await scenario();
    s.port.run(`INSERT INTO agent_profile_revision (id, profile_id, rev_no, state, content_hash, body_json, created_at, updated_at, created_by) VALUES ('r3', 'p-other', 1, 'draft', '${"a".repeat(64)}', '{}', 1, 1, 'x')`);
    return s;
  };

  it("(9) текущее назначение задачи уже другое: отчёт несёт профиль назначения своей попытки", async () => {
    const s = await reassigned();
    s.port.run("INSERT INTO assignment (id, task_id, profile_revision_id, assignee_node_id, authority_json, state, created_at, updated_at, created_by) VALUES ('as3', 't1', 'r3', 'node-2', '{}', 'withdrawn', 1, 1, 'x')");
    s.port.run("UPDATE task SET current_assignment_id = 'as3' WHERE id = 't1'");
    expect(s.run("result.report", executor("at1"), inT1, report).status).toBe("ok");
    expect(s.authorsOfEvents("result.report")).toEqual([{ actor_id: "exec-1", attempt_id: "at1", profile_id: "p-exec" }]);
  });

  // Граница даёт уровень attested только исполнителю текущей попытки (`subject.ts`): прежний отчитаться уже не может.
  it("после появления следующей попытки отчёт прежней — отказ права, событий 0", async () => {
    const s = await reassigned();
    s.port.run("UPDATE assignment SET state = 'superseded' WHERE id = 'as1'");
    s.issuer.seeded.seedAttempt("t1", "at3", "running", { assignment: "as3", no: 3 });
    expect(s.run("result.report", executor("at1"), inT1, report).error?.params).toMatchObject({ reason: "assurance_too_low" });
    expect(s.authorsOfEvents("result.report")).toEqual([]);
  });
});

describe("(5)–(7) владелец", () => {
  const create = async (over: Partial<ImperiumParts> = {}) => {
    const root = await started(over);
    root.issuer.seeded.seedCampaign("c1");
    const result = root.run("task.create", OWNER, { project: "p1", campaign: "c1" }, { title: "Задача" });
    return { ...root, result, tasks: () => root.all("SELECT id FROM task").length };
  };

  it("(5) с доказательством: task.create — ok, одна задача", async () => {
    const t = await create();
    expect([t.result.status, t.tasks()]).toEqual(["ok", 1]);
  });

  it("(6) при загрузчике без порта слоёв — permission_denied, задач 0", async () => {
    const t = await create({ loadSnapshot: createSnapshotLoader({}) });
    expect([t.result.error?.code, t.tasks()]).toEqual(["permission_denied", 0]);
  });

  it("(6а) загрузчик корня несёт порт слоёв (P6A-12): владелец с доказательством создаёт задачу", async () => {
    const t = await create({ loadSnapshot: imperiumParts.loadSnapshot });
    expect([t.result.status, t.tasks()]).toEqual(["ok", 1]);
  });

  it("(7) переход в accepted закрыт и в корне (P7-06b): записей приёмки 0, фаза прежняя", async () => {
    const s = await scenario();
    s.port.run("UPDATE task SET phase = 'review' WHERE id = 't1'");
    expect(s.run("task.transition", OWNER, inT1, { to: "accepted" }).error?.code).toBe("transition_not_available");
    expect([s.all("SELECT seq FROM event WHERE action = 'task.transition'").length, s.all<{ phase: string }>("SELECT phase FROM task WHERE id = 't1'")[0]!.phase]).toEqual([0, "review"]);
  });
});

// D823: у `task.update` в области команды одна задача. Проект и родителя цели проверяет только участок — тем же правом, что `execute`.
describe("D823: право на цель проверяет участок", () => {
  /** Владелец меняет заголовок задачи `target` и задачи `open` рядом: ответы и заголовки после команд. */
  const retitle = (s: Awaited<ReturnType<typeof started>>, target: string, open: string) => {
    const codes = [target, open].map((task) => s.run("task.update", OWNER, { task }, { title: "Новый" }).error?.code ?? "ok");
    return [codes, s.all<{ id: string; title: string }>("SELECT id, title FROM task ORDER BY id").map((row) => `${row.id}: ${row.title}`)];
  };

  it("права на проект p2 закрыты: задача этого проекта — scope_mismatch и не тронута", async () => {
    // Порт смотрит на область вопроса: у самой команды проекта в ней нет, его называет вложенная проверка участка.
    const s = await started({ loadSnapshot: (request) => (request.scope.project === "p2" ? { layers: { ...OPEN_LAYERS, project: { allow: [] } }, invariantClass: "ordinary" } : opened(request)) });
    s.issuer.seeded.seedCampaign("c1");
    s.issuer.seeded.seedCampaign("c2", { project_id: "p2" });
    s.issuer.seeded.seedTask("t1");
    s.issuer.seeded.seedTask("t2", { campaign_id: "c2", project_id: "p2" });
    expect(retitle(s, "t2", "t1")).toEqual([["scope_mismatch", "ok"], ["t1: Новый", "t2: Задача t2"]]);
  });

  // Тот же отказ на порту слоёв, как его собирает корень (`createSnapshotLoader`): запрет на родителя команда по дочерней не называет.
  it("запрещено изменение родительской задачи: дочерняя — scope_mismatch и не тронута", async () => {
    const layers = { ...OPEN_LAYERS, task: { allow: "all" as const, deny: [{ action: "task.update" as const, scope: { task: "tp" } }] } };
    const s = await started({ loadSnapshot: createSnapshotLoader({ profileLayers: () => ({ layers, invariantClass: "ordinary" }) }) });
    s.issuer.seeded.seedCampaign("c1");
    for (const id of ["tp", "t-child", "t-free"]) s.issuer.seeded.seedTask(id);
    s.h.sql().run("UPDATE task SET parent_id = 'tp' WHERE id = 't-child'");
    expect(retitle(s, "t-child", "t-free")).toEqual([["scope_mismatch", "ok"], ["t-child: Задача t-child", "t-free: Новый", "tp: Задача tp"]]);
  });

  // Узкое право: только `task.update` и только на названные задачи. Вложенный вопрос обязан нести то же действие и область цели.
  it("право на дочернюю задачу без права на родителя — scope_mismatch; вместе с родителем — ok", async () => {
    let granted = ["t-child"];
    const s = await started({ loadSnapshot: createSnapshotLoader({ profileLayers: () => ({ layers: { ...OPEN_LAYERS, role: { allow: granted.map((task) => ({ action: "task.update" as const, scope: { task } })) } }, invariantClass: "ordinary" }) }) });
    s.issuer.seeded.seedCampaign("c1");
    for (const id of ["tp", "t-child"]) s.issuer.seeded.seedTask(id);
    s.h.sql().run("UPDATE task SET parent_id = 'tp' WHERE id = 't-child'");
    const retitled = () => [s.run("task.update", OWNER, { task: "t-child" }, { title: "Новый" }).error?.code ?? "ok", s.all<{ title: string }>("SELECT title FROM task WHERE id = 't-child'")[0]!.title];
    expect(retitled()).toEqual(["scope_mismatch", "Задача t-child"]);
    granted = ["t-child", "tp"];
    expect(retitled()).toEqual(["ok", "Новый"]);
  });
});
