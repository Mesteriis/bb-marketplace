// P3B-07: task.estimate.set и task.estimate.get через execute на SQLite с миграциями. Ожидания — литералы из карточки
// (проверки 1–6 и D160), ADR-0015 §2.1 и §7. Порты доверенного контекста, меток и маршрута — подставные (вопросы В1–В6, T1215).
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { CommandActor } from "../envelope.ts";
import { createOpsKit, OPEN_LAYERS, OWNER, ANON, agent, type Kit } from "../../../../tests/support/ops-kit.ts";
import { runMigrations } from "../../storage/migrate.ts";
import { MIGRATION_DEFS } from "../../storage/migrations/index.ts";
import { readEstimates, selectRevisions } from "../../storage/task-estimates.ts";
import { createUnitOfWork } from "../../storage/unit-of-work.ts";
import { createApplication } from "../execute.ts";
import { createOperationRegistry } from "../registry.ts";
import { authorizeWithGuard, registerCatalogOperations } from "../ops/register.ts";
import { createSnapshotLoader } from "../ops/snapshot.ts";
import { createPermissionGuard } from "../permissions/guard.ts";
import type { PermissionLayers } from "../permissions/effective.ts";
import { PERMISSION_ACTIONS } from "../permissions/vocab.ts";
import { checkEstimate, createEstimateOperations, type EstimateDeps, type ExecutorBinding, type TaskLabels } from "./estimate-ops.ts";

let kit: Kit;
let now: number;
let ids: number;
let labels: TaskLabels;
let binding: ((actorId: string, taskId: string) => ExecutorBinding | undefined) | undefined;
let role: PermissionLayers["role"];
let proof: boolean;

const DEV = { ...agent("dev"), thread_ref: { nodeId: "node-1", localId: "th-dev" } };
/** Подпись не той команды: свидетельство панели с подменённой подписью. */
const forged = (envelope: Parameters<Kit["subjects"]["proof"]>[0]) => kit.subjects.rpc({ ...kit.subjects.proof(envelope), signature: "0".repeat(64) });

/** Строки попыток эти тесты строят сами, поэтому треды обвязка не переписывает: свидетельство называет только тред и провайдера. */
function evidenceOf(actor: CommandActor, envelope: Parameters<Kit["subjects"]["proof"]>[0]) {
  if (actor.kind !== "agent") return kit.evidence(actor, envelope);
  const attested = actor.assurance === "A1attested";
  if (attested && actor.attempt_id !== undefined) kit.subjects.permanent(actor.attempt_id, actor.id);
  return kit.subjects.tool(actor.thread_ref!.localId, attested ? "claude-code" : "codex");
}
const BODY = { plan_rev: 0, min_s: 60, likely_s: 120, max_s: 300, hard_bounds: false };

function application(over: Partial<Record<keyof EstimateDeps, unknown>> = {}) {
  const guard = createPermissionGuard({
    loadSnapshot: createSnapshotLoader({ profileLayers: () => ({ layers: { ...OPEN_LAYERS, role }, invariantClass: "ordinary" }) }),
    ownerConfigured: () => true, ownerProofEnabled: true,
  }).forExecute;
  const registry = createOperationRegistry({ actions: PERMISSION_ACTIONS });
  registerCatalogOperations(registry, createEstimateOperations({
    originNodeId: "node-1", authorize: authorizeWithGuard(guard),
    labels: () => labels,
    executorBinding: (_reader, actor, taskId) => binding?.(actor.id, taskId),
    ...over,
  } as EstimateDeps));
  const newId = () => "01930000-0000-7000-8003-" + String(++ids).padStart(12, "0");
  const app = createApplication({
    uow: createUnitOfWork(kit.st.port, () => null), registry, guard, originNodeId: "node-1", now: () => now, newId,
    reportPersistFailure: () => undefined, boundary: kit.subjects.boundary, ownerProof: kit.subjects.ownerProof,
  });
  const execute = (name: string, { actor = OWNER, evidence, ...input }: Record<string, any> = {}) => {
    const envelope = { command_id: newId(), name, scope: {}, payload: {}, issued_at: 1, correlation_id: "r", ...input };
    return app.execute(envelope, evidence?.(envelope) ?? evidenceOf(actor, envelope));
  };
  const set = (input: Record<string, any> = {}) => {
    const { body, rev = 0, task = "x", ...rest } = input;
    return execute("task.estimate.set", { scope: { task }, expected_rev: rev, payload: { ...BODY, ...body }, ...rest });
  };
  return { execute, set, registry };
}

const rows = () => readEstimates(kit.st.port, "x");
const estimated = () => kit.rows("SELECT payload_json, entity_refs_json FROM event WHERE action = 'task.estimated' ORDER BY seq");
const lastPayload = () => JSON.parse(estimated().at(-1)!.payload_json as string);
const written = () => ({ rows: kit.row("SELECT count(*) n FROM task_estimate")!.n, events: estimated().length });
const NOTHING = { rows: 0, events: 0 };

/** Назначение as-x задачи x: принято, rev 1, epoch 4. Задача rev 1, plan_rev 0. */
function assign(state = "active", task = "x") {
  kit.st.port.run(
    "INSERT INTO assignment (id, task_id, profile_revision_id, assignee_node_id, authority_json, state, epoch, created_at, updated_at, created_by) VALUES (?, ?, 'rev-1', 'node-2', '{}', ?, 4, 1, 1, 'seed')",
    [`as-${task}`, task, state],
  );
  kit.st.port.run("UPDATE task SET current_assignment_id = ? WHERE id = ?", [`as-${task}`, task]);
}

function addAttempt(id: string, state: string, thread: string | null, no = 1) {
  kit.st.port.run(
    "INSERT INTO execution_attempt (id, task_id, assignment_id, attempt_no, node_id, thread_node_id, thread_id, fence_epoch, fence_attempt, execution_state, created_at, updated_at, created_by) VALUES (?, 'x', 'as-x', ?, 'node-2', ?, ?, 4, ?, ?, 1, 1, 'seed')",
    [id, no, thread === null ? null : "node-1", thread, no, state],
  );
  kit.st.port.run("UPDATE task SET current_attempt_id = ? WHERE id = 'x'", [id]);
}

const TRUSTED: ExecutorBinding = { assignment_id: "as-x", assignment_rev: 1, epoch: 4, task_rev: 1, plan_rev: 0, fence: null };
const bind = (over: Partial<ExecutorBinding> = {}) => {
  binding = (actorId, taskId) => (actorId === "dev" && taskId === "x" ? { ...TRUSTED, ...over } : undefined);
};
const executor = (over: Record<string, unknown> = {}) => ({ actor: { ...DEV, attempt_id: "a", ...over } });

beforeEach(() => {
  kit = createOpsKit();
  const defs = MIGRATION_DEFS;
  expect(runMigrations({ holdBreaking: false, port: kit.st.port, host: kit.st.host, defs, now: () => 0 }).ok).toBe(true);
  kit.seedCampaign("c1");
  kit.seedTask("x");
  now = 10;
  ids = 0;
  labels = { dictionary: null, labels: [] };
  binding = undefined;
  role = OPEN_LAYERS.role;
  proof = true;
});
afterEach(() => kit.close());

describe("проверка 1 — версии", () => {
  it("первая rev=1, вторая rev=2, строка rev=1 не меняется, get без rev — вторая", () => {
    const app = application();
    expect(app.set()).toMatchObject({ status: "ok", new_rev: 1, entity_refs: [{ type: "task", id: "x", rev: 1 }, { type: "task_estimate", id: "x", rev: 1 }] });
    const first = kit.row("SELECT * FROM task_estimate WHERE rev = 1");
    expect(app.set({ rev: 1, body: { min_s: 70, likely_s: 130, max_s: 310 } })).toMatchObject({ status: "ok", new_rev: 2 });
    expect(kit.row("SELECT * FROM task_estimate WHERE rev = 1")).toEqual(first);
    expect(rows().map((r) => [r.rev, r.min_s, r.likely_s, r.max_s])).toEqual([[1, 60, 120, 300], [2, 70, 130, 310]]);
    expect(app.execute("task.estimate.get", { scope: { task: "x" } })).toMatchObject({ status: "ok", new_rev: 2, entity_refs: [{ type: "task_estimate", id: "x", rev: 2 }] });
    expect(app.execute("task.estimate.get", { scope: { task: "x" }, payload: { rev: 1 } })).toMatchObject({ status: "ok", new_rev: 1 });
    expect(app.execute("task.estimate.get", { scope: { task: "x" }, payload: { rev: 9 } })).toMatchObject({ status: "ok", entity_refs: [] });
  });

  it("строка несёт автора, время ядра и стадию по умолчанию", () => {
    now = 42;
    application().set({ body: { note: "первая прикидка", hard_bounds: true } });
    expect(rows()).toEqual([{
      task_id: "x", rev: 1, min_s: 60, likely_s: 120, max_s: 300, given_by_kind: "owner", given_by_actor: "owner", given_at: 42,
      received_at: 42, plan_rev: 0, attempt_id: null, work_type: null, stages: [["author", 1]], hard_bounds: true, note: "первая прикидка",
    }]);
  });

  it("get читает по праву просмотра и ничего не пишет в оценки", () => {
    const app = application();
    app.set();
    role = { allow: [{ action: "task.view" }] };
    expect(app.execute("task.estimate.get", { scope: { task: "x" }, actor: ANON })).toMatchObject({ status: "ok", new_rev: 1 });
    expect(written()).toEqual({ rows: 1, events: 1 });
    role = { allow: [] };
    expect(app.execute("task.estimate.get", { scope: { task: "x" }, actor: ANON }).error?.code).toBe("permission_denied");
  });
});

describe("проверка 2 — негодные значения", () => {
  it.each([
    ["min=0", { min_s: 0 }, "min_s"], ["min>likely", { min_s: 121 }, "likely_s"], ["likely>max", { likely_s: 301 }, "max_s"],
    ["max=31536001", { max_s: 31_536_001 }, "max_s"], ["дробь", { likely_s: 120.5 }, "likely_s"], ["строка", { min_s: "60" }, "min_s"],
    ["нет max", { max_s: undefined }, "max_s"], ["hard_bounds не boolean", { hard_bounds: 1 }, "hard_bounds"],
    ["чужая plan_rev", { plan_rev: 1 }, "plan_rev"],
  ])("%s → invalid_estimate", (_name, body, field) => {
    const payload = JSON.parse(JSON.stringify({ ...BODY, ...body }));
    const result = application().execute("task.estimate.set", { scope: { task: "x" }, expected_rev: 0, payload });
    expect(result).toMatchObject({ status: "rejected", error: { code: "invalid_estimate", params: { field } } });
    expect(written()).toEqual(NOTHING);
  });

  it("границы 1 и 31536000 приняты", () => {
    expect(application().set({ body: { min_s: 1, likely_s: 1, max_s: 31_536_000 } }).status).toBe("ok");
  });

  it("NaN: проверка значений отвечает invalid_estimate; через конверт команда не проходит и ничего не пишет", () => {
    expect(checkEstimate({ ...BODY, likely_s: Number.NaN }, 0)).toEqual({ ok: false, params: { field: "likely_s" } });
    // Неконечное число не подписывается: команда идёт от панели без подписи и отклоняется разбором конверта.
    expect(application().set({ body: { likely_s: Number.NaN }, evidence: () => kit.subjects.rpc() }).status).toBe("rejected");
    expect(written()).toEqual(NOTHING);
  });

  it.each([
    ["лишнее поле", { ...BODY, task_id: "x" }], ["note не строка", { ...BODY, note: 1 }],
  ])("форма тела: %s → invalid_payload", (_name, payload) => {
    expect(application().execute("task.estimate.set", { scope: { task: "x" }, expected_rev: 0, payload }).error?.code).toBe("invalid_payload");
    expect(written()).toEqual(NOTHING);
  });

  it("без expected_rev → invalid_payload", () => {
    expect(application().execute("task.estimate.set", { scope: { task: "x" }, payload: BODY }))
      .toMatchObject({ error: { code: "invalid_payload", params: { field: "expected_rev" } } });
    expect(written()).toEqual(NOTHING);
  });

  it.each([
    ["пустой список", []], ["неизвестная стадия", [["plan", 1]]], ["раунд 0", [["author", 0]]], ["дробный раунд", [["author", 1.5]]],
    ["не пара", [["author"]]], ["повтор", [["author", 1], ["author", 1]]], ["частичный цикл", [["author", 1], ["qa", 1]]],
  ])("стадии: %s → invalid_estimate", (_name, stages) => {
    const route = () => [["author", 1], ["review", 1]];
    expect(application({ route }).set({ body: { stages } }).error).toMatchObject({ code: "invalid_estimate" });
    expect(application({ route }).set({ body: { stages } }).error?.params).toEqual({ field: "stages" });
    expect(written()).toEqual(NOTHING);
  });

  it("повтор стадии отклонён, даже если его повторяет маршрут", () => {
    const stages = [["author", 1], ["author", 1]];
    expect(application({ route: () => stages }).set({ body: { stages } }).error?.params).toEqual({ field: "stages" });
    expect(written()).toEqual(NOTHING);
  });

  it("одна стадия и весь линейный цикл маршрута приняты, без порта маршрута цикл отклонён", () => {
    const cycle = [["author", 1], ["review", 1]];
    expect(application({ route: () => cycle }).set({ body: { stages: cycle } }).status).toBe("ok");
    expect(application().set({ rev: 1, body: { stages: [["rework", 2]] } }).status).toBe("ok");
    expect(application().set({ rev: 2, body: { stages: cycle } }).error).toMatchObject({ code: "invalid_estimate", params: { field: "stages", reason: "route_unavailable" } });
    expect(application({ route: () => undefined }).set({ rev: 2, body: { stages: cycle } }).error?.params).toEqual({ field: "stages", reason: "route_unavailable" });
    expect(rows().map((r) => r.stages)).toEqual([cycle, [["rework", 2]]]);
  });
});

// Таблица только пополняется, поэтому ввод ограничен до записи. Пределы 4096 знаков и раунд 100 ждут подтверждения (T1214-r1).
describe("пределы примечания и номера раунда", () => {
  const noEvents = () => expect([kit.row("SELECT count(*) n FROM task_estimate"), kit.rows("SELECT action FROM event")]).toEqual([{ n: 0 }, []]);

  it("ровно 4096 знаков и раунд 100 приняты", () => {
    expect(application().set({ body: { note: "я".repeat(4096), stages: [["rework", 100]] } }).status).toBe("ok");
    expect(rows().map((r) => [r.note!.length, r.stages])).toEqual([[4096, [["rework", 100]]]]);
  });

  it.each([
    ["примечание 4097 знаков", { note: "я".repeat(4097) }, "note"], ["примечание 2 000 000 знаков", { note: "a".repeat(2_000_000) }, "note"],
    ["раунд 101", { stages: [["rework", 101]] }, "stages"], ["раунд 1e21", { stages: [["rework", 1e21]] }, "stages"],
  ])("%s → invalid_estimate, ни записи, ни события", (_name, body, field) => {
    expect(application().set({ body }).error).toMatchObject({ code: "invalid_estimate", params: { field } });
    noEvents();
  });

  it("раунд 101 в цикле, совпадающем с маршрутом, тоже отклонён", () => {
    const stages = [["author", 1], ["rework", 101]];
    expect(application({ route: () => stages }).set({ body: { stages } }).error?.params).toEqual({ field: "stages" });
    noEvents();
  });
});

describe("T1221: права и порядок отказов", () => {
  // Право и область доказываются по всем измерениям цели, включая родителя (D148).
  it("запрет на родительскую задачу закрывает оценку и чтение подзадачи", () => {
    kit.seedTask("parent");
    kit.st.port.run("UPDATE task SET parent_id = 'parent' WHERE id = 'x'");
    role = { allow: "all", deny: [{ action: "task.estimate.set", scope: { task: "parent" } }, { action: "task.view", scope: { task: "parent" } }] };
    const app = application();
    expect(app.set().error).toMatchObject({ code: "scope_mismatch", params: {} });
    expect(app.execute("task.estimate.get", { scope: { task: "x" } }).error?.code).toBe("scope_mismatch");
    expect(written()).toEqual(NOTHING);
  });

  it("чужой исполнитель закрытой задачи узнаёт об отсутствии права, а не о закрытии", () => {
    assign();
    kit.st.port.run("UPDATE task SET phase = 'archived'");
    addAttempt("a", "running", "th-dev");
    expect(application().set(executor()).error).toMatchObject({ code: "permission_denied", params: { reason: "not_granted" } });
    expect(written()).toEqual(NOTHING);
  });

  it("попытка прежнего назначения не удостоверяет исполнителя нового", () => {
    assign();
    addAttempt("a", "running", "th-dev");
    kit.st.port.run("UPDATE assignment SET state = 'superseded' WHERE id = 'as-x'");
    kit.st.port.run("INSERT INTO assignment (id, task_id, profile_revision_id, assignee_node_id, authority_json, state, epoch, created_at, updated_at, created_by) VALUES ('as-new', 'x', 'rev-1', 'node-2', '{}', 'active', 4, 1, 1, 'seed')");
    kit.st.port.run("UPDATE task SET current_assignment_id = 'as-new' WHERE id = 'x'");
    bind({ assignment_id: "as-new", fence: { epoch: 4, attempt: 1 } });
    // Назначение попытки не действует — основания нет; защиту самого обработчика держит прямой вызов ниже.
    expect(application().set(executor()).error).toMatchObject({ code: "permission_denied", params: { reason: "assurance_too_low" } });
    expect(written()).toEqual(NOTHING);
  });

  it("те же стадии в другом порядке — не маршрут", () => {
    const route = () => [["author", 1], ["review", 1]];
    expect(application({ route }).set({ body: { stages: [["review", 1], ["author", 1]] } }).error?.params).toEqual({ field: "stages" });
    expect(written()).toEqual(NOTHING);
  });
});

describe("проверки 3 и 5 — ревизия, событие, повтор", () => {
  it("expected_rev=1 при фактической 2 → rev_conflict, записей не прибавляется", () => {
    const app = application();
    app.set();
    app.set({ rev: 1 });
    expect(app.set({ rev: 1 })).toMatchObject({ status: "conflict", error: { code: "rev_conflict" } });
    expect(app.set({ rev: 0 })).toMatchObject({ status: "conflict", error: { code: "rev_conflict" } });
    expect(written()).toEqual({ rows: 2, events: 2 });
  });

  it("на запись одно событие task.estimated с ключом стадий, словарём и меткой", () => {
    application().set();
    expect(estimated()).toHaveLength(1);
    expect(lastPayload()).toEqual({
      task_id: "x", rev: 1, plan_rev: 0, stages: [["author", 1]], min_s: 60, likely_s: 120, max_s: 300, hard_bounds: false,
      given_by_kind: "owner", attempt_id: null, assignment: null, dictionary: null, work_type: null,
    });
    expect(JSON.parse(estimated()[0]!.entity_refs_json as string)).toEqual([{ type: "task", id: "x", rev: 1 }, { type: "task_estimate", id: "x", rev: 1 }]);
  });

  it("доменное событие связано с командой только correlation_id; событие команды предметных данных не несёт", () => {
    application().set();
    expect(kit.rows("SELECT action, command_id IS NULL AS no_command, causation_id, correlation_id FROM event ORDER BY seq")).toEqual([
      { action: "task.estimated", no_command: 1, causation_id: null, correlation_id: "r" },
      { action: "task.estimate.set", no_command: 0, causation_id: null, correlation_id: "r" },
    ]);
    expect(kit.row("SELECT payload_json FROM event WHERE action = 'task.estimate.set'")!.payload_json).toBeNull();
  });

  // Проверка (5): при отказе новых событий нет — ни доменного, ни события команды.
  it.each([["значения", { body: { min_s: 0 } }], ["ревизия", { rev: 5 }], ["права", { actor: ANON }]])("отказ по причине «%s» не оставляет событий", (_name, input) => {
    expect(application().set(input).status).not.toBe("ok");
    expect(kit.rows("SELECT action FROM event")).toEqual([]);
  });

  it("повтор той же команды: прежняя rev и всего одно task.estimated", () => {
    const app = application();
    const command_id = "01930000-0000-7000-9000-000000000070";
    const first = app.set({ command_id });
    expect(app.set({ command_id })).toEqual(first);
    expect(first.new_rev).toBe(1);
    expect(written()).toEqual({ rows: 1, events: 1 });
  });
});

describe("проверки 4 и 6 — права", () => {
  beforeEach(() => {
    assign();
    addAttempt("a", "running", "th-dev");
    bind({ fence: { epoch: 4, attempt: 1 } });
  });

  it("владелец A2 с OwnerProof → owner; исполнитель своей задачи → executor", () => {
    const app = application();
    expect(app.set().status).toBe("ok");
    expect(app.set({ rev: 1, ...executor() }).status).toBe("ok");
    expect(rows().map((r) => [r.given_by_kind, r.given_by_actor, r.attempt_id])).toEqual([["owner", "owner", null], ["executor", "dev", "a"]]);
    expect(lastPayload().assignment).toEqual({ id: "as-x", rev: 1, epoch: 4 });
  });

  it("исполнитель чужой задачи → permission_denied", () => {
    kit.seedTask("y");
    assign("active", "y");
    expect(application().set({ task: "y", ...executor() }).error?.code).toBe("permission_denied");
    expect(written()).toEqual(NOTHING);
  });

  it.each(["completed", "offered", "withdrawn", "superseded"])("назначение %s → permission_denied", (state) => {
    kit.st.port.run("UPDATE assignment SET state = ?", [state]);
    expect(application().set(executor())).toMatchObject({ error: { code: "permission_denied", params: { reason: "assurance_too_low" } } });
    expect(written()).toEqual(NOTHING);
  });

  it("назначение accepted принимается наравне с active", () => {
    kit.st.port.run("UPDATE assignment SET state = 'accepted'");
    expect(application().set(executor()).status).toBe("ok");
  });

  it.each([
    ["CLI A0", { actor: ANON }], ["A1 claimed", executor({ assurance: "A1claimed" })],
    ["пользователь без A2", { actor: { kind: "user", id: "u", via: "ui", assurance: "A0" } }],
    ["автоматизация", { actor: { kind: "automation", id: "scheduler", via: "scheduler", assurance: "internal" } }],
  ])("%s → отказ и 0 оценок", (_name, input) => {
    expect(application().set(input).error?.code).toBe("permission_denied");
    expect(written()).toEqual(NOTHING);
  });

  it("подмена подписи UI → отказ", () => {
    expect(application().set({ evidence: forged }).error?.code).toBe("permission_denied");
    expect(written()).toEqual(NOTHING);
  });

  it("нет права профиля → отказ и владельцу, и исполнителю", () => {
    role = { allow: [{ action: "task.view" }] };
    const app = application();
    expect(app.set().error?.code).toBe("permission_denied");
    expect(app.set(executor()).error?.code).toBe("permission_denied");
    expect(written()).toEqual(NOTHING);
  });

  it.each([
    ["epoch назначения", { epoch: 3 }], ["rev назначения", { assignment_rev: 2 }], ["rev задачи", { task_rev: 2 }],
    ["plan_rev", { plan_rev: 1 }], ["fence epoch", { fence: { epoch: 3, attempt: 1 } }], ["fence attempt", { fence: { epoch: 4, attempt: 2 } }],
    ["попытки уже нет в контексте", { fence: null }],
  ])("изменилось между чтением и записью: %s → 0 оценок", (_name, over) => {
    bind({ fence: { epoch: 4, attempt: 1 }, ...over });
    expect(application().set(executor())).toMatchObject({ error: { code: "permission_denied", params: { reason: "snapshot_unavailable" }, retryable: true } });
    expect(written()).toEqual(NOTHING);
  });

  it("контекст называет другое назначение → отказ", () => {
    bind({ assignment_id: "as-old", fence: { epoch: 4, attempt: 1 } });
    expect(application().set(executor()).error?.code).toBe("permission_denied");
    expect(written()).toEqual(NOTHING);
  });

  it("старый fence назначения у самой попытки → отказ", () => {
    kit.st.port.run("UPDATE assignment SET epoch = 5");
    bind({ epoch: 5, fence: { epoch: 4, attempt: 1 } });
    expect(application().set(executor()).error?.code).toBe("permission_denied");
    expect(written()).toEqual(NOTHING);
  });

  it.each(["accepted", "cancelled", "archived"])("задача %s при действительных правах → task_closed", (phase) => {
    kit.st.port.run("UPDATE task SET phase = ?", [phase]);
    const app = application();
    for (const input of [{}, executor()]) expect(app.set(input)).toMatchObject({ error: { code: "task_closed", params: { phase } } });
    expect(written()).toEqual(NOTHING);
  });

  it("закрытая задача без прав → permission_denied, а не task_closed", () => {
    kit.st.port.run("UPDATE task SET phase = 'archived'");
    expect(application().set({ actor: ANON }).error?.code).toBe("permission_denied");
  });

  it("чужой проект и отсутствующая задача не раскрываются ограниченному субъекту", () => {
    role = { allow: [{ action: "task.estimate.set", scope: { project: "p1" } }, { action: "task.view", scope: { project: "p1" } }] };
    kit.seedCampaign("c2", { project_id: "p2" });
    kit.seedTask("z", { campaign_id: "c2", project_id: "p2" });
    const app = application();
    for (const task of ["z", "ghost"]) {
      expect(app.execute("task.estimate.set", { scope: { task, project: "p1" }, expected_rev: 0, payload: BODY }))
        .toMatchObject({ error: { code: "scope_mismatch", params: {} } });
      expect(app.execute("task.estimate.get", { scope: { task, project: "p1" } }).error?.code).toBe("scope_mismatch");
    }
    expect(written()).toEqual(NOTHING);
  });

  it("отсутствующая задача при открытой области → task_not_found", () => {
    expect(application().set({ task: "ghost" }).error?.code).toBe("task_not_found");
  });
});

describe("D160 — исполнитель до старта и при переоценке", () => {
  beforeEach(() => assign());

  function twice(input: Record<string, unknown>) {
    const app = application();
    expect(app.set(input)).toMatchObject({ status: "ok", new_rev: 1 });
    now = 30;
    expect(app.set({ rev: 1, ...input })).toMatchObject({ status: "ok", new_rev: 2 });
  }

  it.each(["queued", "dispatching", "running", "awaiting_input"])("текущая попытка %s: обе версии с её attempt_id", (state) => {
    // Основание даёт тред попытки: без привязанного треда исполнителя назвать нечем — и очередная попытка идёт с тредом.
    addAttempt("a", state, "th-dev");
    bind({ fence: { epoch: 4, attempt: 1 } });
    twice(executor());
    expect(rows().map((r) => r.attempt_id)).toEqual(["a", "a"]);
  });

  // В1 (T1215): вне попытки путь открывает P3B-07b исключением в guard. Здесь через execute — только отказ.
  it("без attempt_id отказ даёт сам guard; чужой или завершённый attempt_id попытку не удостоверяет", () => {
    bind();
    expect(application().set({ actor: { ...DEV, attempt_id: undefined } }))
      .toMatchObject({ error: { code: "permission_denied", params: { reason: "assurance_too_low" } } });
    expect(application().set(executor())).toMatchObject({ error: { code: "permission_denied", params: { reason: "assurance_too_low" } } });
    addAttempt("a", "finished", "th-old");
    expect(application().set(executor())).toMatchObject({ error: { code: "permission_denied", params: { reason: "assurance_too_low" } } });
    expect(written()).toEqual(NOTHING);
  });

  /** Тред попытки записан на чужом узле: свидетельством чужой узел не называется. */
  const elsewhere: () => void = () => {
    kit.st.port.run("UPDATE execution_attempt SET thread_node_id = 'n2' WHERE id = 'a'");
  };
  /** Основание треда — попытка на другой задаче; попытку задачи `x` ведёт другой тред. */
  const foreign: () => void = () => {
    kit.st.port.run("UPDATE execution_attempt SET thread_id = 'th-other' WHERE id = 'a'");
    kit.seedTask("y");
    kit.seedAttempt("y", "a-old", "running");
    kit.subjects.bindThread("a-old", "th-dev");
  };
  // Агента без треда свидетельство `tool` не называет: этот случай остался прямым вызовом обработчика ниже.
  it.each<[string, Record<string, unknown>, () => void]>([
    ["другой тред", { thread_ref: { nodeId: "node-1", localId: "th-other" } }, () => {}], ["тред другого узла", {}, elsewhere],
    ["чужая попытка", { attempt_id: "a-old" }, foreign],
  ])("при текущей попытке: %s → permission_denied", (_name, over, arrange) => {
    addAttempt("a", "running", "th-dev");
    arrange();
    bind({ fence: { epoch: 4, attempt: 1 } });
    expect(application().set(executor(over)).error?.code).toBe("permission_denied");
    expect(written()).toEqual(NOTHING);
  });

  it("тред прежней попытки не удостоверяет и очередную без своего треда", () => {
    addAttempt("a", "finished", "th-dev");
    addAttempt("b", "queued", null, 2);
    bind({ fence: { epoch: 4, attempt: 2 } });
    expect(application().set(executor({ attempt_id: "b" })).error?.code).toBe("permission_denied");
    expect(written()).toEqual(NOTHING);
  });

  it.each(["stop_requested", "lost", "unknown", "none"])("попытка в состоянии %s → permission_denied", (state) => {
    addAttempt("a", state, "th-dev");
    bind({ fence: { epoch: 4, attempt: 1 } });
    expect(application().set(executor()).error?.code).toBe("permission_denied");
    bind();
    expect(application().set(executor()).error?.code).toBe("permission_denied");
    expect(written()).toEqual(NOTHING);
  });

  it.each(["running", "unknown"])("конкурирующая попытка %s рядом с текущей → permission_denied", (state) => {
    addAttempt("other", state, "th-other");
    addAttempt("a", "running", "th-dev", 2);
    bind({ fence: { epoch: 4, attempt: 2 } });
    expect(application().set(executor()).error?.code).toBe("permission_denied");
    expect(written()).toEqual(NOTHING);
  });

  it("оборванная ссылка на текущую попытку → permission_denied", () => {
    kit.st.port.run("UPDATE task SET current_attempt_id = 'ghost'");
    bind();
    expect(application().set(executor()).error?.code).toBe("permission_denied");
    expect(written()).toEqual(NOTHING);
  });

  it("без порта доверенного контекста исполнитель получает отказ, владелец — нет", () => {
    addAttempt("a", "running", "th-dev");
    const app = application({ executorBinding: undefined });
    expect(app.set(executor())).toMatchObject({ error: { code: "permission_denied", params: { reason: "snapshot_unavailable" } } });
    expect(written()).toEqual(NOTHING);
    expect(app.set().status).toBe("ok");
  });
});

// Проверка ADR-0015 §7 В3 вне попытки на уровне обработчика. Через execute эти случаи откроет P3B-07b.
describe("обработчик вне попытки (ADR-0015 §7 В3)", () => {
  beforeEach(() => assign());

  function handle(expected_rev: number, actor: Record<string, unknown> = { ...DEV, attempt_id: undefined }, attemptId?: string) {
    const [set] = createEstimateOperations({
      originNodeId: "node-1", authorize: () => ({ allowed: true }),
      executorBinding: (_reader, actor, taskId) => binding?.(actor.id, taskId),
    });
    const run = createUnitOfWork(kit.st.port, () => null).run((tx) => {
      try {
        return set!.handler({
          tx, now, attemptId, newId: () => `h-${++ids}`, checkRev: () => undefined,
          actor: actor as never,
          envelope: {
            command_id: "c", name: "task.estimate.set", scope: { task: "x" }, actor: DEV, expected_rev, payload: BODY, issued_at: 1,
            correlation_id: "r",
          },
        }).newRev;
      } catch (error) {
        return (error as { body: { code: string; params: unknown } }).body;
      }
    });
    return run.ok ? run.value : run.error;
  }

  // Защита самого обработчика: через execute такой субъект понижается guard ещё раньше.
  it("владелец без подтверждённой подписи получает отказ и от обработчика", () => {
    expect(handle(0, OWNER as never)).toMatchObject({ code: "permission_denied", params: { reason: "assurance_too_low" } });
    expect(written()).toEqual(NOTHING);
  });

  // Попытки, которые через `execute` основания не дают: защиту обработчика держит прямой вызов.
  it.each([
    ["назначение completed", () => kit.st.port.run("UPDATE assignment SET state = 'completed'")],
    ["назначение offered", () => kit.st.port.run("UPDATE assignment SET state = 'offered'")],
    ["назначение withdrawn", () => kit.st.port.run("UPDATE assignment SET state = 'withdrawn'")],
    ["назначение superseded", () => kit.st.port.run("UPDATE assignment SET state = 'superseded'")],
    ["прежнее назначение", () => kit.st.port.run("UPDATE task SET current_assignment_id = 'as-new'")],
  ])("с attempt_id у субъекта: %s → отказ обработчика", (_name, arrange) => {
    addAttempt("a", "running", "th-dev");
    bind({ fence: { epoch: 4, attempt: 1 } });
    arrange();
    expect(handle(0, { ...DEV, attempt_id: "a" }, "a")).toMatchObject({ code: "permission_denied", params: { reason: "not_granted" } });
    expect(written()).toEqual(NOTHING);
  });

  it("несуществующая попытка и агент без треда → отказ обработчика", () => {
    bind();
    expect(handle(0, { ...DEV, attempt_id: "a" }, "a")).toMatchObject({ code: "permission_denied" });
    addAttempt("a", "running", "th-dev");
    bind({ fence: { epoch: 4, attempt: 1 } });
    expect(handle(0, { ...DEV, attempt_id: "a", thread_ref: undefined }, "a")).toMatchObject({ code: "permission_denied" });
    expect(written()).toEqual(NOTHING);
  });

  it("claimed не считается исполнителем и в самом обработчике", () => {
    bind();
    expect(handle(0, { ...DEV, assurance: "A1claimed", attempt_id: undefined }))
      .toMatchObject({ code: "permission_denied", params: { reason: "unknown_action_for_subject" } });
    expect(written()).toEqual(NOTHING);
  });

  it("отсутствие попытки: rev=1, при переоценке rev=2, attempt_id=null", () => {
    bind();
    expect(handle(0)).toBe(1);
    now = 30;
    expect(handle(1)).toBe(2);
    expect(rows().map((r) => [r.attempt_id, r.given_by_kind])).toEqual([[null, "executor"], [null, "executor"]]);
  });

  it.each(["finished", "stopped", "failed_agent", "failed_infra", "superseded"])("между попытками (%s): attempt_id=null, исходная 1", (state) => {
    addAttempt("a", state, "th-old");
    bind();
    expect(handle(0)).toBe(1);
    now = 30;
    expect(handle(1)).toBe(2);
    expect(rows().map((r) => r.attempt_id)).toEqual([null, null]);
    expect(selectRevisions(rows(), { plan_rev: 0, stages: [["author", 1]] }, 100, { source_ts: 20, received_ts: 20 }))
      .toEqual({ current_rev: 2, original_rev: 1 });
  });

  it.each(["stop_requested", "lost", "unknown", "none"])("попытка %s без attempt_id у субъекта → отказ", (state) => {
    addAttempt("a", state, "th-old");
    bind();
    expect(handle(0)).toEqual({ code: "permission_denied", i18n_key: "error.permission_denied", params: { reason: "not_granted" }, retryable: false });
    expect(written()).toEqual(NOTHING);
  });

  it("старый тред между попытками → отказ, 0 событий", () => {
    addAttempt("a", "finished", "th-dev");
    bind();
    expect(handle(0)).toMatchObject({ code: "permission_denied", params: { reason: "not_granted" } });
    expect(written()).toEqual(NOTHING);
  });

  it("контекст ещё называет fence закончившейся попытки → повторить с новым", () => {
    addAttempt("a", "finished", "th-old");
    bind({ fence: { epoch: 4, attempt: 1 } });
    expect(handle(0)).toMatchObject({ code: "permission_denied", params: { reason: "snapshot_unavailable" } });
    expect(written()).toEqual(NOTHING);
  });
});

describe("§7 — снимок метки", () => {
  const DICTIONARY = { version: 1, values: ["bug", "docs"] };
  it.each([
    ["bug и чужая", DICTIONARY, ["bug", "other"], 1, "bug"], ["только чужая", DICTIONARY, ["other"], 1, null],
    ["две словарные", DICTIONARY, ["bug", "docs"], 1, null], ["меток нет", DICTIONARY, [], 1, null],
    ["повтор одной метки", DICTIONARY, ["docs", "docs"], 1, "docs"], ["справочника нет", null, ["bug"], null, null],
  ])("%s", (_name, dictionary, names, version, workType) => {
    labels = { dictionary, labels: names };
    application().set();
    expect([lastPayload().dictionary, lastPayload().work_type, rows()[0]!.work_type]).toEqual([version, workType, workType]);
  });

  it("поздняя смена меток не меняет прежнюю версию", () => {
    const app = application();
    labels = { dictionary: DICTIONARY, labels: ["bug"] };
    app.set();
    labels = { dictionary: { version: 2, values: ["docs"] }, labels: ["docs"] };
    app.set({ rev: 1 });
    expect(rows().map((r) => r.work_type)).toEqual(["bug", "docs"]);
    expect(estimated().map((e) => JSON.parse(e.payload_json as string).dictionary)).toEqual([1, 2]);
  });

  it("без порта меток обе величины null", () => {
    labels = { dictionary: DICTIONARY, labels: ["bug"] };
    const app = application({ labels: undefined });
    expect(app.registry.names()).toEqual(["task.estimate.set", "task.estimate.get"]);
    expect(app.set().status).toBe("ok");
    expect([lastPayload().dictionary, lastPayload().work_type, rows()[0]!.work_type]).toEqual([null, null, null]);
  });
});

describe("каталог", () => {
  it("set требует task.estimate.set, get — task.view", () => {
    const { registry } = application();
    expect([registry.get("task.estimate.set")?.permissionAction, registry.get("task.estimate.get")?.permissionAction]).toEqual(["task.estimate.set", "task.view"]);
  });
});
