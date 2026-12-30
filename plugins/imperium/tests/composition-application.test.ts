// P3B-02: композиция application — один реестр, словарь действий, закрытие регистрации после `ready`.
import { afterEach, describe, expect, it } from "vitest";
import { imperiumParts } from "../src/composition/root.ts";
import { composeApplication, composeCapabilities, composeSubjectBoundary, loadProfileSnapshot } from "../src/composition/application.ts";
import { runMigrations } from "../src/core/storage/migrate.ts";
import { MIGRATION_DEFS } from "../src/core/storage/migrations/index.ts";
import { storageFail } from "../src/core/storage/sql-port.ts";
import { createUnitOfWork, type UnitOfWork } from "../src/core/storage/unit-of-work.ts";
import { createTestStorage, type TestStorage } from "./support/sqlite-port.ts";
import { createTestEvidence, fakePeerCredentials, PINNED, REAL_FREEZE } from "./support/ops-kit.ts";
import { publishedRevision, seedProfile, seedRevision } from "./support/profile-kit.ts";
import { authorizeWithGuard, createTaskCampaignOperations, registerCatalogOperations } from "../src/core/application/ops/register.ts";
import { DEPARTMENT_TEMPLATES } from "../src/core/application/permissions/templates.ts";
import { evaluateLayers } from "../src/core/application/permissions/effective.ts";
import type { CommandActor } from "../src/core/application/envelope.ts";
import { attemptProgress } from "../src/core/orchestration/dispatch/attempt-progress.ts";

const open = { allow: "all" as const };
let st: TestStorage | undefined;
afterEach(() => st?.close());

const compose = (allowRole = true, wrap: (uow: UnitOfWork) => UnitOfWork = (u) => u, report: (f: { name: string; code: string }) => void = () => undefined) => {
  st = createTestStorage();
  expect(runMigrations({ holdBreaking: false, port: st.port, host: st.host, defs: MIGRATION_DEFS, now: () => 0 }).ok).toBe(true);
  let n = 1;
  const issuer = createTestEvidence(st);
  const composed = composeApplication({
    boundary: issuer.subjects.boundary, ownerProof: issuer.subjects.ownerProof,
    uow: wrap(createUnitOfWork(st.port, () => null)), originNodeId: "node-1", now: () => 1000,
    newId: () => `01930000-0000-7000-8000-${String(n++).padStart(12, "0")}`, reportPersistFailure: report,
    loadSnapshot: () => ({
      layers: { organization: open, project: open, task: open, platform: open, role: allowRole ? open : { allow: [] } },
      invariantClass: "ordinary",
    }),
  });
  /** Композиция, принимающая описание субъекта: в `execute` уходит свидетельство. */
  const application = { execute: (raw: unknown, actor: CommandActor) => composed.application.execute(raw, issuer.evidence(actor, raw as Parameters<typeof issuer.evidence>[1])) };
  return { ...composed, application };
};
const env = { command_id: "01930000-0000-7000-8000-0000000000aa", name: "task.view_it", scope: {}, payload: {}, issued_at: 1, correlation_id: "c" };
const OWNER = { kind: "user", id: "owner", via: "ui", assurance: "A2" } as const;

describe("composeApplication", () => {
  it("операция с действием из словаря исполняется через проверку права", () => {
    const c = compose();
    c.registerOperation("task.view_it", () => ({ entityRefs: [] }), "task.view");
    expect(c.application.execute(env, OWNER).status).toBe("ok");
  });
  it("слой роли не разрешает → rejected/permission_denied, обработчик не вызван", () => {
    const c = compose(false);
    let called = false;
    c.registerOperation("task.view_it", () => ((called = true), { entityRefs: [] }), "task.view");
    expect(c.application.execute(env, OWNER)).toMatchObject({ status: "rejected", error: { code: "permission_denied", params: { reason: "not_granted", layer: "role" } } });
    expect(called).toBe(false);
  });
  it("действие вне словаря при регистрации — отказ", () => {
    expect(() => compose().registerOperation("task.view_it", () => ({ entityRefs: [] }), "task.peek" as never)).toThrow(/словар/);
  });
  it("registerOperation после ready — отказ", () => {
    const c = compose();
    c.ready();
    expect(() => c.registerOperation("task.view_it", () => ({ entityRefs: [] }), "task.view")).toThrow(/закрыта/);
  });
  it("M68: сбой записи отказа доходит до переданного reportPersistFailure", () => {
    const reports: { name: string; code: string }[] = [];
    let runs = 0;
    const flaky = (u: UnitOfWork): UnitOfWork => ({
      run: (fn) => (++runs === 1 ? u.run(fn) : storageFail("migration_failed", "диск")),
      read: u.read.bind(u),
    });
    const c = compose(false, flaky, (f) => { reports.push({ ...f }); });
    c.registerOperation("task.view_it", () => ({ entityRefs: [] }), "task.view");
    expect(c.application.execute(env, OWNER).error?.code).toBe("permission_denied");
    expect(reports).toEqual([{ name: "task.view_it", code: "permission_denied" }]);
  });
  it("ownerProofVerified композиции доходит до guard: govern закрыт без зависимости", () => {
    const c = compose();
    c.registerOperation("grant.go", () => ({ entityRefs: [] }), "grant.expand");
    // Уровень A2 без проверенного доказательства транспорт не выдаёт: панель без подписи — пользователь A0.
    expect(c.application.execute({ ...env, name: "grant.go" }, { ...OWNER, assurance: "A0" })).toMatchObject({ status: "rejected", error: { params: { reason: "approval_required" } } });
  });
});

describe("выдача способностей поимённо (P3B-05c, выход (1))", () => {
  const boundaryOf = (credentials = fakePeerCredentials()) => ({
    credentials, boundary: composeSubjectBoundary({ nodeId: "node-1", ownerId: "owner", peerCredentials: credentials.port }),
  });

  it("регистрации транспортов — только внешняя функция; у каждой связанной функции своя политика", () => {
    const { boundary } = boundaryOf();
    const capabilities = composeCapabilities(boundary);
    expect(Object.keys(capabilities).sort()).toEqual(["commissar", "peer", "pipeline", "reconcile", "scheduler", "transports"]);
    expect(Object.isFrozen(capabilities)).toBe(true);
    expect(capabilities.transports).toBe(boundary.evidence);
    const issued = [capabilities.scheduler(), capabilities.commissar(), capabilities.reconcile(), capabilities.pipeline()];
    expect(issued.map((issue) => issue.ok && { ...issue.evidence })).toEqual([
      { channel: "automation", policy: "scheduler" }, { channel: "automation", policy: "commissar" }, { channel: "automation", policy: "reconcile" },
      { channel: "automation", policy: "pipeline" },
    ]);
  });

  it("объявить себя другой политикой связанной функции нечем", () => {
    const { boundary } = boundaryOf();
    const forged = composeCapabilities(boundary).commissar as (name: string) => ReturnType<typeof boundary.automation>;
    expect(forged("reconcile")).toMatchObject({ ok: true, evidence: { policy: "commissar" } });
  });

  it("способность «узел» — по удостоверению; без порта отказывает всем", () => {
    const { boundary, credentials } = boundaryOf();
    expect(composeCapabilities(boundary).peer(credentials.issue("n2"))).toMatchObject({ ok: true, evidence: { channel: "peer", nodeId: "n2" } });
    const working = composeCapabilities(composeSubjectBoundary({ nodeId: "node-1", ownerId: "owner" }));
    expect(working.peer(credentials.issue("n2"))).toMatchObject({ ok: false, error: { code: "invalid_envelope" } });
  });
});

describe("сквозной пример слоёв: настоящая композиция и публикация (P6A-12, проверка (16))", () => {
  const scope = { project: "p1", campaign: "c1" };
  const command = (id: string) => ({ command_id: `01930000-0000-7000-8000-0000000000${id}`, name: "view.filter", scope, payload: {}, issued_at: 1, correlation_id: "c" });

  function assembled() {
    st = createTestStorage();
    expect(runMigrations({ holdBreaking: false, port: st.port, host: st.host, defs: MIGRATION_DEFS, now: () => 0 }).ok).toBe(true);
    const port = st.port;
    let n = 1;
    const issuer = createTestEvidence(st);
    const composed = composeApplication({
      boundary: issuer.subjects.boundary, ownerProof: issuer.subjects.ownerProof, uow: createUnitOfWork(port, () => null), originNodeId: "node-1",
      now: () => 1000, newId: () => `01930000-0000-7000-9000-${String(n++).padStart(12, "0")}`, reportPersistFailure: () => undefined,
      loadSnapshot: loadProfileSnapshot,
    });
    registerCatalogOperations({ registerOperation: composed.registerOperation }, createTaskCampaignOperations({ authorize: authorizeWithGuard(composed.permissions.forExecute), freeze: REAL_FREEZE, attempts: attemptProgress, executorPin: PINNED }));
    composed.ready();
    seedProfile(port, "prof-m");
    seedRevision(port, publishedRevision("rev-m", "prof-m", DEPARTMENT_TEMPLATES.mechanicus.base));
    port.run("INSERT INTO campaign (id, project_id, title, state, created_at, updated_at, created_by) VALUES ('c1', 'p1', 'К', 'active', 1, 1, 'seed')");
    for (const id of ["t1", "t2", "t5"]) {
      port.run("INSERT INTO task (id, campaign_id, project_id, title, phase, availability, priority, created_at, updated_at, created_by) VALUES (?, 'c1', 'p1', ?, 'ready', 'runnable', 0, 1, 1, 'seed')", [id, id]);
    }
    const start = (attempt: string, task: string, thread: string, authority = "{}") => {
      port.run("INSERT INTO assignment (id, task_id, profile_revision_id, assignee_node_id, authority_json, state, created_at, updated_at, created_by) VALUES (?, ?, 'rev-m', 'node-1', ?, 'active', 1, 1, 'seed')", [`as-${attempt}`, task, authority]);
      port.run("INSERT INTO execution_attempt (id, task_id, assignment_id, attempt_no, node_id, thread_node_id, thread_id, fence_epoch, fence_attempt, execution_state, created_at, updated_at, created_by) VALUES (?, ?, ?, 1, 'node-1', 'node-1', ?, 1, 1, 'running', 1, 1, 'seed')", [attempt, task, `as-${attempt}`, thread]);
      port.run("UPDATE task SET current_attempt_id = ?, current_assignment_id = ? WHERE id = ?", [attempt, `as-${attempt}`, task]);
    };
    const run = (id: string, thread = "th-1") => composed.application.execute(command(id), issuer.subjects.tool(thread));
    const events = () => port.get<{ n: number }>("SELECT count(*) AS n FROM event")!.n;
    const execute = (raw: unknown, thread: string) => composed.application.execute(raw, issuer.subjects.tool(thread));
    return { port, start, run, execute, events, withdraw: (attempt: string) => port.run("UPDATE assignment SET state = 'withdrawn' WHERE id = ?", [`as-${attempt}`]) };
  }

  it("чтение по основанию, повтор, замена назначения, отзыв без замены", () => {
    const a = assembled();
    a.start("att-1", "t1", "th-1");
    const first = a.run("c1");
    expect(first.status).toBe("ok");
    const before = a.events();
    expect(a.run("c1")).toEqual(first);
    expect(a.events()).toBe(before);

    a.withdraw("att-1");
    a.start("att-2", "t5", "th-1");
    expect(a.run("c2").status).toBe("ok");
    const replaced = a.run("c1");
    expect(replaced).toMatchObject({ status: "rejected", error: { code: "command_id_reused" } });
    expect(replaced.entity_refs).toEqual([]);

    a.withdraw("att-2");
    const revoked = a.run("c3");
    expect(revoked).toMatchObject({ status: "rejected", error: { code: "permission_denied", params: { reason: "not_granted", layer: "role" } } });
    expect(revoked.entity_refs).toEqual([]);
    expect(a.run("c1")).toMatchObject({ status: "rejected", error: { code: "command_id_reused" } });
  });

  it("исполнитель из шаблона правит свою подзадачу; после отзыва — отказ, повтор прежней команды — command_id_reused (P3B-12, проверка (2))", () => {
    const a = assembled();
    a.port.run("INSERT INTO task (id, campaign_id, project_id, title, phase, availability, priority, created_at, updated_at, created_by) VALUES ('t0', 'c1', 'p1', 't0', 'ready', 'runnable', 0, 1, 1, 'seed')");
    a.port.run("UPDATE task SET parent_id = 't0' WHERE id = 't1'");
    a.start("att-1", "t1", "th-1");
    const edit = (id: string, title: string) => ({ ...command(id), name: "task.update", scope: { ...scope, task: "t1" }, payload: { title } });
    expect(a.execute(edit("c1", "Новый"), "th-1").status).toBe("ok");

    a.withdraw("att-1");
    expect(a.execute(edit("c2", "Ещё"), "th-1")).toMatchObject({ status: "rejected", error: { code: "permission_denied", params: { reason: "assurance_too_low" } } });
    expect(a.port.get("SELECT title FROM task WHERE id = 't1'")).toEqual({ title: "Новый" });
    expect(a.execute(edit("c1", "Новый"), "th-1")).toMatchObject({ status: "rejected", error: { code: "command_id_reused" } });
  });

  it("поручение, записанное строкой без команды выдачи, целей не даёт", () => {
    const a = assembled();
    seedProfile(a.port, "prof-i", "reviewer");
    seedRevision(a.port, publishedRevision("rev-i", "prof-i", ["review.verify"]));
    a.start("att-1", "t1", "th-1", JSON.stringify({ review_tasks: ["t2"] }));
    a.port.run("UPDATE assignment SET profile_revision_id = 'rev-i'");
    const snapshot = loadProfileSnapshot({
      action: "review.verify", name: "review.verify", actor: { kind: "agent", id: "inq", via: "tool", assurance: "A1attested" }, scope: {}, now: 1,
      reader: a.port, attemptId: "att-1",
      facts: { commandId: "c", requestHash: "h", assurance: "A1attested", ownerProof: undefined, basis: { type: "attempt", id: "att-1", taskId: "t1", profileRevisionId: "rev-i" } },
    })!;
    expect(evaluateLayers(snapshot.layers, "review.verify", { ...scope, task: "t2" }, 1)).toEqual({ allowed: false, code: "not_granted", layer: "task" });
  });
});

describe("корень подключает порт слоёв (P6A-12, D739)", () => {
  it("загрузчик корня — тот же, что проверен сквозным примером", () => {
    expect(imperiumParts.loadSnapshot).toBe(loadProfileSnapshot);
  });
});
