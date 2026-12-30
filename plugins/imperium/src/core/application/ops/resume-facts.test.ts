// P3B-04c: полнота и непротиворечивость снимка, свидетельство паузы и регистрация. Всё через execute на SQLite с миграциями.
// Ожидаемые значения — литералы из карточки (T963, T996), data-schema §0a.3/§2, ADR-0006 §4 и permissions.md §5б.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createUnitOfWork } from "../../storage/unit-of-work.ts";
import { agent, ANON, createOpsKit, OPEN_LAYERS, OWNER, type Kit, REAL_FREEZE, PINNED, REAL_ATTEMPTS } from "../../../../tests/support/ops-kit.ts";
import { createApplication } from "../execute.ts";
import { effectiveRight } from "../permissions/effective.ts";
import { checkSameThread } from "./pause.ts";
import { createOperationRegistry } from "../registry.ts";
import { createPermissionGuard } from "../permissions/guard.ts";
import { PERMISSION_ACTIONS } from "../permissions/vocab.ts";
import { createResumeFacts } from "./recompute.ts";
import { authorizeWithGuard, createTaskCampaignOperations, registerCatalogOperations } from "./register.ts";
import type { RawResume } from "./resume-source.ts";
import type { TaskRow } from "./shared.ts";
import { createSnapshotLoader } from "./snapshot.ts";

type Data = Record<string, any>;

/** Полный применимый набор без единой причины блокировки: каждый список непуст. */
function full(task: TaskRow, now: number): Data {
  const assigned = task.current_assignment_id !== null;
  return {
    complete: true, at: now, task: task.id, project: task.project_id, campaign: task.campaign_id, rev: task.rev,
    assignment: task.current_assignment_id, attempt: task.current_attempt_id,
    candidates: [{ id: "worker", assignment: task.current_assignment_id }],
    writes: ["src/lib"], occupied: [{ owner: "other", path: "docs" }],
    node: assigned ? { id: "node-2", lastSeen: 1, ttl: 5, min: 1, max: 4, drain: "none" } : null,
    controller: { id: "node-1", role: "controller", until: 2 },
    required: {
      revision: assigned ? "rev-1" : null, protocol: 2, models: ["m"], skills: ["s"], tools: ["t"], mechanisms: ["sandbox"],
      actions: ["write"], approvals: ["write"], config: ["strict"], auth: ["provider"], context: ["doc@1"],
    },
    available: { models: ["m"], skills: ["s"], tools: ["t"], mechanisms: ["sandbox"], config: ["strict"], context: ["doc@1"] },
    rules: [{ action: "write", effect: "allow" }],
    credentials: [{ id: "provider", until: 2 }],
    pools: [{ id: "main", limit: 10, spent: 7, reserved: 2, complete: true }],
    questions: [{ id: "q", blocks: [task.id], state: "answered" }],
    approvals: [{ task: task.id, action: "write", state: "approved" }],
    acceptance: [{ task: task.id, rev: task.rev, state: "accepted" }],
  };
}

let kit: Kit;
let alter: (data: Data, task: TaskRow) => Data;
let reads: string[];
let supervisionKinds: readonly string[];
let ids = 0;

const supplier = () => createResumeFacts((_reader, task, now) => {
  reads.push(task.id);
  return alter(full(task, now), task) as RawResume;
});

/** `null` — сборка без порта фактов. */
function application(source: ReturnType<typeof createResumeFacts> | null = supplier()) {
  const guard = createPermissionGuard({
    loadSnapshot: createSnapshotLoader({ profileLayers: ({ actor }) => ({
      layers: OPEN_LAYERS, invariantClass: supervisionKinds.includes(actor.kind) ? "supervision" : "ordinary",
    }) }),
    ownerConfigured: () => true, ownerProofEnabled: true,
  }).forExecute;
  const registry = createOperationRegistry({ actions: PERMISSION_ACTIONS });
  registerCatalogOperations(registry, createTaskCampaignOperations({ freeze: REAL_FREEZE, attempts: REAL_ATTEMPTS, executorPin: PINNED,
    authorize: authorizeWithGuard(guard), resumeFacts: source ?? undefined,
  }));
  const newId = () => "01930000-0000-7000-8002-" + String(++ids).padStart(12, "0");
  const app = createApplication({
    boundary: kit.subjects.boundary, ownerProof: kit.subjects.ownerProof,
    uow: createUnitOfWork(kit.st.port, () => null), registry, guard, originNodeId: "node-1", now: () => 1, newId,
    reportPersistFailure: () => undefined,
  });
  const run = (name: string, { actor = OWNER, ...input }: Record<string, any> = {}) => {
    const envelope = { command_id: newId(), name, scope: {}, payload: {}, issued_at: 1, correlation_id: "r", ...input };
    return app.execute(envelope, kit.evidence(actor, envelope));
  };
  return { run, registry };
}

const TYPES = ["task", "campaign"] as const;
type Type = (typeof TYPES)[number];
const target = (type: Type) => (type === "task" ? { task: "x" } : { campaign: "c1" });
const counts = () => kit.row("SELECT (SELECT count(*) FROM command_log) commands,(SELECT count(*) FROM event) events,(SELECT count(*) FROM outbox) intents");
const tasks = () => kit.rows("SELECT id, availability, block_reason, rev FROM task ORDER BY id");
const campaignRow = () => kit.row("SELECT state, rev FROM campaign WHERE id='c1'");

function node(id: string, role: string, admission = "admitted") {
  kit.st.port.run(
    "INSERT INTO cluster_node (node_id,cluster_id,role,key_fingerprint,admission,link_state,created_at,updated_at,created_by) VALUES (?,'c',?,?,?,'up',1,1,'seed')",
    [id, role, `k-${id}`, admission],
  );
}

function depend(on: string, kind = "blocks", task = "x") {
  kit.st.port.run("INSERT INTO task_dependency (task_id,depends_on_task_id,kind,created_at,updated_at,created_by) VALUES (?,?,?,1,1,'seed')", [task, on, kind]);
}

/** Пауза поставлена владельцем, затем снятие обязано отказать целиком: ни строк, ни ревизий, ни записей. */
function refused(type: Type, run: ReturnType<typeof application>["run"]) {
  expect(run(`${type}.pause`, { scope: target(type) }).status).toBe("ok");
  const before = { tasks: tasks(), campaign: campaignRow(), counts: counts() };
  expect(run(`${type}.resume`, { scope: target(type) })).toMatchObject({
    status: "rejected", event_id: null,
    error: { code: "permission_denied", params: { reason: "snapshot_unavailable" }, retryable: true },
  });
  expect({ tasks: tasks(), campaign: campaignRow(), counts: counts() }).toEqual(before);
}

/** Пауза и успешное снятие; возвращает пересчитанную задачу x. */
function resumed(type: Type, run: ReturnType<typeof application>["run"]) {
  expect(run(`${type}.pause`, { scope: target(type) }).status).toBe("ok");
  expect(run(`${type}.resume`, { scope: target(type) }).status).toBe("ok");
  return kit.row("SELECT availability, block_reason FROM task WHERE id='x'");
}

const FREE = { availability: "runnable", block_reason: null };

beforeEach(() => {
  kit = createOpsKit();
  // Свой узел: свидетельства журнала принимаются только от него (P3B-04f, D322 а).
  kit.st.port.run("INSERT INTO meta (key,value,created_at,updated_at,created_by) VALUES ('node_id','node-1',1,1,'seed')");
  // Controller доказан только названным в cluster (P3B-04f, T1281).
  kit.st.port.run("INSERT INTO cluster (cluster_id,controller_node_id,state,created_at,updated_at,created_by) VALUES ('c','node-1','active',1,1,'seed')");
  kit.seedCampaign("c1");
  kit.seedTask("x");
  kit.seedAttempt("x", "a", "running");
  node("node-1", "controller");
  node("node-2", "participant");
  alter = (data) => data;
  reads = [];
  supervisionKinds = [];
});
afterEach(() => kit.close());

const FIELDS = [
  "at", "complete", "task", "project", "campaign", "rev", "assignment", "attempt", "candidates", "writes", "occupied", "node", "controller",
  "required", "available", "rules", "credentials", "pools", "questions", "approvals", "acceptance",
  "node.id", "node.lastSeen", "node.ttl", "node.min", "node.max", "node.drain", "controller.id", "controller.role", "controller.until",
  "required.revision", "required.protocol", "required.actions", "required.approvals", "required.auth", "required.models", "required.skills",
  "required.tools", "required.mechanisms", "required.config", "required.context",
  "available.models", "available.skills", "available.tools", "available.mechanisms", "available.config", "available.context",
  "candidates.0.id", "candidates.0.assignment", "occupied.0.owner", "occupied.0.path", "rules.0.action", "rules.0.effect",
  "credentials.0.id", "credentials.0.until", "pools.0.id", "pools.0.limit", "pools.0.spent", "pools.0.reserved", "pools.0.complete",
  "questions.0.id", "questions.0.blocks", "questions.0.state", "approvals.0.task", "approvals.0.action", "approvals.0.state",
  "acceptance.0.task", "acceptance.0.rev", "acceptance.0.state",
];

function without(data: Data, path: string): Data {
  const keys = path.split(".");
  const last = keys.pop()!;
  const holder = keys.reduce((value, key) => value[key], data as Data);
  expect(Object.hasOwn(holder, last), path).toBe(true);
  delete holder[last];
  return data;
}

describe.each(TYPES)("T996, T1004-01, T1005-03 — %s: отсутствие обязательного факта", (type) => {
  it("полный применимый набор снимает паузу", () => {
    expect(resumed(type, application().run)).toEqual(FREE);
    expect(reads).toEqual(["x"]);
  });

  it.each(FIELDS)("без поля %s пауза остаётся", (path) => {
    alter = (data) => without(data, path);
    refused(type, application().run);
  });

  // Пустые required: сверка связей такой пропуск не поймает, отличить «нет выборки» от «пустой выборки» обязана форма.
  it.each([["auth", "credentials"], ["approvals", "approvals"]])("пустой required.%s: пустой список допустим, отсутствующий — нет", (need, list) => {
    const empty = (data: Data) => ({ ...data, required: { ...data.required, [need!]: [] }, [list!]: [] });
    alter = (data) => without(empty(data), list!);
    refused(type, application().run);
    alter = empty;
    expect(application().run(`${type}.resume`, { scope: target(type) }).status).toBe("ok");
  });
});

describe.each(TYPES)("T1004-02 — %s: чужая область снимка", (type) => {
  it.each([
    ["project", "p7"], ["campaign", "c7"], ["assignment", "as-other"], ["attempt", "att-other"], ["task", "y"], ["rev", 7], ["at", 0],
  ])("подменено поле %s", (field, value) => {
    alter = (data) => ({ ...data, [field]: value });
    refused(type, application().run);
  });
});

describe.each(TYPES)("T1005-01 — %s: неполная ссылка свидетельства паузы", (type) => {
  const id = type === "task" ? "x" : "c1";
  const forge = (rev: unknown) => kit.st.port.run(`INSERT INTO event (id, origin_node_id, origin_seq, source_ts, received_ts, confidence,
      actor_json, action, entity_refs_json, result, payload_json, created_at, updated_at, created_by)
    SELECT 'forged', origin_node_id, 100, source_ts, received_ts, confidence, actor_json, action, ?, result, payload_json, 1, 1, 'seed' FROM event`,
  [JSON.stringify([{ type, id, ...(rev === undefined ? {} : { rev }) }])]);

  it.each([undefined, null, "2", 0, -1, 1.5])("rev=%j не подтверждает паузу", (rev) => {
    const { run } = application();
    expect(run(`${type}.pause`, { scope: target(type) }).status).toBe("ok");
    forge(rev);
    const before = { tasks: tasks(), campaign: campaignRow(), counts: counts() };
    expect(run(`${type}.resume`, { scope: target(type) })).toMatchObject({
      status: "rejected", event_id: null, error: { code: "permission_denied", params: { reason: "snapshot_unavailable" }, retryable: true },
    });
    expect({ tasks: tasks(), campaign: campaignRow(), counts: counts() }).toEqual(before);
    expect(reads).toEqual([]);
  });

  it("целая ссылка с другой ревизией остаётся свидетельством", () => {
    const { run } = application();
    expect(run(`${type}.pause`, { scope: target(type) }).status).toBe("ok");
    forge(9);
    expect(run(`${type}.resume`, { scope: target(type) }).status).toBe("ok");
  });
});

describe.each(TYPES)("T1005-02 — %s: роль controller против cluster_node", (type) => {
  it("участник, названный поставщиком controller, — противоречие", () => {
    kit.st.port.run("UPDATE cluster SET controller_node_id='node-2'");
    alter = (data) => ({ ...data, controller: { id: "node-2", role: "controller", until: 2 } });
    refused(type, application().run);
  });

  it("controller, названный поставщиком участником, — противоречие, а не причина блокировки", () => {
    alter = (data) => ({ ...data, controller: { id: "node-1", role: "participant", until: 2 } });
    refused(type, application().run);
  });

  it("исполнение самим controller допустимо", () => {
    kit.st.port.run("UPDATE cluster_node SET role='controller' WHERE node_id='node-2'");
    kit.st.port.run("UPDATE cluster SET controller_node_id='node-2'");
    alter = (data) => ({ ...data, controller: { id: "node-2", role: "controller", until: 2 } });
    expect(resumed(type, application().run)).toEqual(FREE);
  });

  it("согласованная роль участника даёт controller_unavailable", () => {
    kit.st.port.run("UPDATE cluster SET controller_node_id='node-2'");
    alter = (data) => ({ ...data, controller: { id: "node-2", role: "participant", until: 2 } });
    expect(resumed(type, application().run)).toEqual({ availability: "blocked", block_reason: "controller_unavailable" });
  });

  it("узел, которого локально нет, не сверяется", () => {
    kit.st.port.run("UPDATE cluster SET controller_node_id='remote'");
    alter = (data) => ({ ...data, controller: { id: "remote", role: "controller", until: 2 } });
    expect(resumed(type, application().run)).toEqual(FREE);
  });
});

// permissions.md §5б, A19: агент не снимает паузу владельца. Колонка причины и свидетельство обязаны согласоваться.
it("позднее событие unverified не отдаёт агенту паузу владельца", () => {
  const { run } = application();
  expect(run("task.pause", { scope: { task: "x" } }).status).toBe("ok");
  const worker = agent("worker");
  kit.seat(worker);
  kit.st.port.run(`INSERT INTO event (id, origin_node_id, origin_seq, source_ts, received_ts, confidence,
      actor_json, action, entity_refs_json, result, payload_json, created_at, updated_at, created_by)
    SELECT 'later', origin_node_id, 100, source_ts, received_ts, confidence, ?, action, entity_refs_json, result, ?, 1, 1, 'seed' FROM event`,
  [JSON.stringify(worker), JSON.stringify({ pause_by: "unverified", claimed_thread: worker.thread_ref })]);
  const before = { tasks: tasks(), counts: counts() };
  expect(run("task.resume", { scope: { task: "x" }, actor: worker })).toMatchObject({
    status: "rejected", event_id: null,
    error: { code: "permission_denied", params: { reason: "snapshot_unavailable" }, retryable: true },
  });
  expect({ tasks: tasks(), counts: counts() }).toEqual(before);
  const seat = { id: "seat-att-worker", availability: "runnable", block_reason: null, rev: 1 };
  expect(before.tasks).toEqual([seat, { id: "x", availability: "paused", block_reason: "paused_by_owner", rev: 2 }]);
  expect(reads).toEqual([]);
});

it("T1005-02 — противоречие у второй задачи откатывает всю кампанию", () => {
  kit.seedTask("y");
  alter = (data, task) => (task.id === "y" ? { ...data, controller: { id: "node-2", role: "controller", until: 2 } } : data);
  refused("campaign", application().run);
  expect(reads).toEqual(["x", "y"]);
});

describe.each(TYPES)("локальные факты SQL — %s", (type) => {
  it("discovered_from не блокирует", () => {
    kit.seedTask("y", { phase: "work" });
    depend("y", "discovered_from");
    depend("ghost", "discovered_from");
    expect(resumed(type, application().run)).toEqual(FREE);
  });

  it("blocks на непринятую задачу блокирует", () => {
    kit.seedTask("y", { phase: "work" });
    depend("y");
    expect(resumed(type, application().run)).toEqual({ availability: "blocked", block_reason: "dependency_open" });
  });

  it("blocks на отсутствующую задачу — оборванная связь", () => {
    depend("ghost");
    refused(type, application().run);
  });

  it("admission draining из SQL не перекрывается портом", () => {
    kit.st.port.run("UPDATE cluster_node SET admission='draining' WHERE node_id='node-2'");
    expect(resumed(type, application().run)).toEqual({ availability: "blocked", block_reason: "node_draining" });
  });

  // T1176 В2: на недопущенном или отозванном узле исполнителя нет; пауза снимается, задача ждёт ручного назначения.
  it.each([
    ["revoked", { availability: "blocked", block_reason: "no_executor" }],
    ["pending", { availability: "blocked", block_reason: "no_executor" }],
    ["admitted", FREE],
  ])("admission %s — пауза снята", (admission, expected) => {
    kit.st.port.run("UPDATE cluster_node SET admission=? WHERE node_id='node-2'", [admission]);
    expect(resumed(type, application().run)).toEqual(expected);
    expect(campaignRow()?.state).toBe("active");
  });

  it("старшая причина на отозванном узле сохраняет порядок §0a.3", () => {
    kit.st.port.run("UPDATE cluster_node SET admission='revoked' WHERE node_id='node-2'");
    kit.seedTask("y", { phase: "work" });
    depend("y");
    expect(resumed(type, application().run)).toEqual({ availability: "blocked", block_reason: "dependency_open" });
  });

  it.each([
    ["назначение", "UPDATE task SET current_assignment_id='ghost' WHERE id='x'"],
    ["попытка", "UPDATE task SET current_attempt_id='ghost' WHERE id='x'"],
    ["назначение попытки другой задачи", "UPDATE assignment SET task_id='other' WHERE id='as-x'"],
  ])("оборванная связь: %s", (_name, sql) => {
    kit.st.port.run(sql);
    refused(type, application().run);
  });
});

// T1176 В1: задачи в accepted, archived и cancelled пересчёт пропускает; область доказывается по всем задачам кампании.
describe.each(["archived", "accepted"])("campaign.resume и закрытые задачи: %s и cancelled", (closed) => {
  const NO_FACTS = ["z-closed", "z-cancelled", "y"];
  const rows = () => kit.rows("SELECT id, availability, block_reason, rev FROM task WHERE id LIKE 'z-%' ORDER BY id");
  const UNTOUCHED = [
    { id: "z-cancelled", availability: "runnable", block_reason: null, rev: 1 },
    { id: "z-closed", availability: "runnable", block_reason: null, rev: 1 },
  ];
  beforeEach(() => {
    kit.st.port.run("UPDATE task SET phase='work' WHERE id='x'");
    kit.seedTask("z-closed", { phase: closed });
    kit.seedTask("z-cancelled", { phase: "cancelled" });
    alter = (data, task) => (NO_FACTS.includes(task.id)
      ? undefined as never
      : { ...data, questions: [{ id: "q", blocks: [task.id], state: "open" }] });
  });

  it("закрытые не читаются и не пишутся", () => {
    expect(resumed("campaign", application().run)).toEqual({ availability: "waiting_decision", block_reason: "decision_pending" });
    expect(reads).toEqual(["x"]);
    expect(rows()).toEqual(UNTOUCHED);
  });

  it("задача в ready без фактов отменяет всю кампанию", () => {
    kit.seedTask("y", { phase: "ready" });
    refused("campaign", application().run);
    expect(rows()).toEqual(UNTOUCHED);
  });

  it("чужой проект закрытой задачи по-прежнему закрывает область", () => {
    kit.st.port.run("UPDATE task SET project_id='p2' WHERE id='z-closed'");
    const { run } = application();
    expect(run("campaign.resume", { scope: target("campaign") }).error?.code).toBe("scope_mismatch");
    expect(reads).toEqual([]);
  });
});

describe("T963 — регистрация", () => {
  it.each([
    ["исправный поставщик", () => undefined as never],
    ["поставщик, который бросает", () => { throw new Error("offline"); }],
  ])("%s: обе команды по разу с действием task.resume", (_name, source) => {
    const { registry } = application(createResumeFacts(source));
    expect(registry.names().filter((name) => name.endsWith(".resume"))).toEqual(["task.resume", "campaign.resume"]);
    expect(registry.get("task.resume")?.permissionAction).toBe("task.resume");
    expect(registry.get("campaign.resume")?.permissionAction).toBe("task.resume");
  });

  it.each(TYPES)("без порта %s.resume — unknown_operation без записей", (type) => {
    const { run } = application(createResumeFacts(undefined as never) ?? null);
    expect(run(`${type}.pause`, { scope: target(type) }).status).toBe("ok");
    const before = counts();
    expect(run(`${type}.resume`, { scope: target(type) })).toMatchObject({
      status: "rejected", event_id: null, error: { code: "unknown_operation", retryable: true },
    });
    expect(counts()).toEqual(before);
  });

  it("порт фактов не включает приёмку: переходом в accepted не ходят (P7-06b)", () => {
    kit.seedTask("r", { phase: "review" });
    const { run } = application();
    expect(run("task.transition", { scope: { task: "r" }, actor: agent("qa"), payload: { to: "accepted" } }))
      .toMatchObject({ status: "rejected", error: { code: "transition_not_available", params: { from: "review", to: "accepted" }, retryable: false } });
  });
});

describe.each(TYPES)("снятие пауз — %s", (type) => {
  const resume = (run: ReturnType<typeof application>["run"], actor: unknown) => run(`${type}.resume`, { scope: target(type), actor });
  const pause = (run: ReturnType<typeof application>["run"], actor: unknown = OWNER) =>
    expect(run(`${type}.pause`, { scope: target(type), actor }).status).toBe("ok");

  it("владелец A2 снимает и неподписанную паузу CLI", () => {
    const { run } = application();
    pause(run, ANON);
    expect(resume(run, OWNER).status).toBe("ok");
  });

  it("совпадения id с владельцем не хватает, чтобы агент снял подписанную паузу", () => {
    const { run } = application();
    pause(run);
    expect(resume(run, agent("owner")).error).toMatchObject({ code: "permission_denied", params: { reason: "pause_owned_by_owner" }, retryable: false });
  });

  // T705-03 и T1181: separation_violation только у automation класса supervision; agent того же класса получает общий отказ.
  it.each([["automation", "separation_violation"], ["agent", "pause_owned_by_owner"]])("supervision (%s) паузу владельца не снимает", (kind, reason) => {
    supervisionKinds = [kind!];
    const { run } = application();
    pause(run);
    // Имя политики агенту не выдаётся (P3B-05c): класс supervision задаёт профиль, а не идентификатор.
    const actor = kind === "agent" ? agent("inspector") : { kind: "automation", id: "commissar", via: "scheduler", assurance: "internal" } as const;
    kit.seat(actor);
    const before = { tasks: tasks(), campaign: campaignRow() };
    expect(resume(run, actor).error).toMatchObject({ code: "permission_denied", params: { reason } });
    expect({ tasks: tasks(), campaign: campaignRow() }).toEqual(before);
    expect(reads).toEqual([]);
  });

  // permissions.md §5б: неподписанную паузу, кроме A2, снимает тот же субъект только при A1 attested.
  it("тот же id и тред без A1 attested паузу не снимают", () => {
    const { run } = application();
    const setter = agent("worker");
    pause(run, setter);
    const before = { tasks: tasks(), campaign: campaignRow() };
    // Автоматизация не носит ни чужой идентификатор, ни тред: для неё это чужая пауза.
    const actor = { kind: "automation", id: "scheduler", via: "scheduler", assurance: "internal" };
    expect(resume(run, actor)).toMatchObject({ status: "rejected", error: { code: "permission_denied", params: { reason: "pause_owned_by_owner" } } });
    // Тот же id и тред уровнем ниже — у субъекта, которого выдаёт инструмент: его останавливает уже проверка права.
    expect(resume(run, { ...agent("worker", "A1claimed"), id_permanent: true })).toMatchObject({ status: "rejected", error: { code: "permission_denied", params: { reason: "claimed_closed_set" } } });
    expect({ tasks: tasks(), campaign: campaignRow() }).toEqual(before);
    expect(reads).toEqual([]);
    expect(resume(run, setter).status).toBe("ok");
  });

  it("без паузы снимать нечего", () => {
    const { run } = application();
    expect(resume(run, OWNER).error?.code).toBe(type === "task" ? "task_not_paused" : "campaign_state_invalid");
    expect(reads).toEqual([]);
  });

  it("устаревшая expected_rev — конфликт без чтения фактов", () => {
    const { run } = application();
    pause(run);
    expect(run(`${type}.resume`, { scope: target(type), expected_rev: 1 })).toMatchObject({ status: "conflict", error: { code: "rev_conflict" } });
    expect(reads).toEqual([]);
  });
});

// Сверка треда в самой операции: проверка права не пускает такой субъект раньше, поэтому она вызвана напрямую.
it("тот же тред без A1 attested: прямой вызов сверки — pause_thread_mismatch", () => {
  const actor = agent("worker", "A1claimed");
  const ctx = { actor } as unknown as Parameters<typeof checkSameThread>[0];
  const origin = { payload: { claimed_thread: actor.thread_ref } } as unknown as Parameters<typeof checkSameThread>[1];
  expect(() => checkSameThread(ctx, origin)).toThrow(expect.objectContaining({ body: expect.objectContaining({ code: "pause_thread_mismatch" }) }));
});

// T1181: литерал для agent класса supervision против подписанной паузы.
it("effectiveRight: agent класса supervision против паузы владельца — pause_owned_by_owner", () => {
  const subject = { kind: "agent", id: "c", assurance: "A1attested", invariantClass: "supervision" } as const;
  expect(effectiveRight(subject, "task.resume", {}, 1, OPEN_LAYERS, { pause: { by: "owner_signed", setBy: { actor_id: "owner" } } }))
    .toEqual({ allowed: false, code: "pause_owned_by_owner" });
});
