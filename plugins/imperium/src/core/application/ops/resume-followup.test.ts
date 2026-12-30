// P3B-04f: закрытие зависимости принятой и затем архивированной целью, переназначенная задача без новой попытки и долги
// приёмки P3B-04c (D322). Всё через execute на SQLite с миграциями; ожидаемые значения — литералы карточки и data-schema §0a.3.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createUnitOfWork } from "../../storage/unit-of-work.ts";
import { agent, ANON, createOpsKit, OPEN_LAYERS, OWNER, type Kit, REAL_FREEZE, PINNED, REAL_ATTEMPTS } from "../../../../tests/support/ops-kit.ts";
import { createApplication } from "../execute.ts";
import { createOperationRegistry } from "../registry.ts";
import { createPermissionGuard } from "../permissions/guard.ts";
import { PERMISSION_ACTIONS } from "../permissions/vocab.ts";
import { createResumeFacts } from "./recompute.ts";
import { authorizeWithGuard, createTaskCampaignOperations, registerCatalogOperations } from "./register.ts";
import type { RawResume } from "./resume-source.ts";
import type { TaskRow } from "./shared.ts";
import { createSnapshotLoader } from "./snapshot.ts";

let kit: Kit;
let reads: string[];
let alter: (data: RawResume, task: TaskRow) => RawResume;
let ids = 0;

/** Полный набор фактов без единой причины блокировки; узел и ревизия профиля — по текущему назначению. */
function full(task: TaskRow, now: number, assignee: string | undefined): RawResume {
  return {
    complete: true, at: now, task: task.id, project: task.project_id, campaign: task.campaign_id, rev: task.rev,
    assignment: task.current_assignment_id, attempt: task.current_attempt_id,
    candidates: [{ id: "worker", assignment: task.current_assignment_id }], writes: [], occupied: [],
    node: assignee === undefined ? null : { id: assignee, lastSeen: 1, ttl: 5, min: 1, max: 4, drain: "none" },
    controller: { id: "node-1", role: "controller", until: 2 },
    required: { revision: assignee === undefined ? null : "rev-1", protocol: 2, models: [], skills: [], tools: [], mechanisms: [], actions: [], approvals: [], config: [], auth: [], context: [] },
    available: { models: [], skills: [], tools: [], mechanisms: [], config: [], context: [] },
    rules: [], credentials: [], pools: [], questions: [], approvals: [], acceptance: [],
  };
}

function application() {
  const guard = createPermissionGuard({
    loadSnapshot: createSnapshotLoader({ profileLayers: () => ({ layers: OPEN_LAYERS, invariantClass: "ordinary" }) }),
    ownerConfigured: () => true, ownerProofEnabled: true,
  }).forExecute;
  const registry = createOperationRegistry({ actions: PERMISSION_ACTIONS });
  registerCatalogOperations(registry, createTaskCampaignOperations({ freeze: REAL_FREEZE, attempts: REAL_ATTEMPTS, executorPin: PINNED,
    authorize: authorizeWithGuard(guard),
    resumeFacts: createResumeFacts((reader, task, now) => {
      reads.push(task.id);
      const assigned = reader.get<{ node: string }>("SELECT assignee_node_id AS node FROM assignment WHERE id=?", [task.current_assignment_id]);
      return alter(full(task, now, assigned?.node), task);
    }),
  }));
  const newId = () => "01930000-0000-7000-8003-" + String(++ids).padStart(12, "0");
  const app = createApplication({ uow: createUnitOfWork(kit.st.port, () => null), registry, guard, originNodeId: "node-1", now: () => 1, newId, reportPersistFailure: () => undefined, boundary: kit.subjects.boundary, ownerProof: kit.subjects.ownerProof });
  return (name: string, { actor = OWNER, ...input }: Record<string, any> = {}) => {
    const envelope = { command_id: newId(), name, scope: {}, payload: {}, issued_at: 1, correlation_id: "r", ...input };
    return app.execute(envelope, kit.evidence(actor, envelope));
  };
}

const sql = (query: string, params: (string | number | null)[] = []) => void kit.st.port.run(query, params);
const AUDIT = "created_at,updated_at,created_by";

function node(id: string, role: string, admission = "admitted") {
  sql(`INSERT INTO cluster_node (node_id,cluster_id,role,key_fingerprint,admission,link_state,${AUDIT}) VALUES (?,'c',?,?,?,'up',1,1,'seed')`, [id, role, `k-${id}`, admission]);
}
const depend = (on: string, task = "x") => sql(`INSERT INTO task_dependency (task_id,depends_on_task_id,kind,${AUDIT}) VALUES (?,?,'blocks',1,1,'seed')`, [task, on]);

let forged = 0;
/** Событие в журнале мимо операций: чужой узел, повреждённая нагрузка. */
function forge(action: string, type: "task" | "campaign", id: string, payload: string | null, { origin = "node-1", actor = OWNER as unknown, result = "ok" } = {}) {
  forged += 1;
  sql(`INSERT INTO event (id,origin_node_id,origin_seq,source_ts,received_ts,confidence,actor_json,action,entity_refs_json,result,payload_json,${AUDIT})
    VALUES (?,?,?,1,1,'observed',?,?,?,?,?,1,1,'seed')`,
  [`forged-${forged}`, origin, 1000 + forged, JSON.stringify(actor), action, JSON.stringify([{ type, id, rev: 2 }]), result, payload]);
}

const counts = () => kit.row("SELECT (SELECT count(*) FROM command_log) commands,(SELECT count(*) FROM event) events,(SELECT count(*) FROM outbox) intents");
const tasks = () => kit.rows("SELECT id, phase, availability, block_reason, rev FROM task ORDER BY id");
const campaign = () => kit.row("SELECT state, rev FROM campaign WHERE id='c1'");
const state = () => ({ tasks: tasks(), campaign: campaign(), counts: counts() });
const task = (id = "x") => kit.row("SELECT availability, block_reason FROM task WHERE id=?", [id]);

const FREE = { availability: "runnable", block_reason: null };
const OPEN = { availability: "blocked", block_reason: "dependency_open" };
const UNAVAILABLE = { status: "rejected", event_id: null, error: { code: "permission_denied", params: { reason: "snapshot_unavailable" }, retryable: true } };
const taskScope = { task: "x" };
const campaignScope = { campaign: "c1" };

/** Пауза владельца и снятие: возвращает пересчитанную задачу x. */
function resumed(run: ReturnType<typeof application>, type: "task" | "campaign" = "task") {
  const scope = type === "task" ? taskScope : campaignScope;
  expect(run(`${type}.pause`, { scope }).status).toBe("ok");
  expect(run(`${type}.resume`, { scope }).status).toBe("ok");
  return task();
}

/** Пауза владельца, затем отказ целиком: ни строк, ни ревизий, ни записей и событий. */
function refused(run: ReturnType<typeof application>, type: "task" | "campaign" = "task") {
  const scope = type === "task" ? taskScope : campaignScope;
  expect(run(`${type}.pause`, { scope }).status).toBe("ok");
  const before = state();
  expect(run(`${type}.resume`, { scope })).toMatchObject(UNAVAILABLE);
  expect(state()).toEqual(before);
}

beforeEach(() => {
  kit = createOpsKit();
  sql(`INSERT INTO meta (key,value,${AUDIT}) VALUES ('node_id','node-1',1,1,'seed'), ('role','standalone',1,1,'seed')`);
  kit.seedCampaign("c1");
  kit.seedTask("x", { phase: "work" });
  node("node-1", "controller");
  node("node-2", "participant");
  alter = (data) => data;
  reads = [];
});
afterEach(() => kit.close());

describe("P3B-04f (1)–(5): закрытие зависимости", () => {
  const target = (phase: string) => {
    kit.seedTask("A", { phase });
    depend("A");
  };
  const archive = (run: ReturnType<typeof application>) => expect(run("task.archive", { scope: { task: "A" } }).status).toBe("ok");

  it("(1) принята и затем архивирована task.archive — зависимость закрыта", () => {
    target("accepted");
    const run = application();
    archive(run);
    expect(resumed(run)).toEqual(FREE);
  });

  it("в archived ведёт только task.archive: task.transition отказывает, и его событие приёмку не доказывает", () => {
    target("accepted");
    const run = application();
    expect(run("task.transition", { scope: { task: "A" }, payload: { to: "archived" } }).error?.code).toBe("transition_not_available");
    sql("UPDATE task SET phase='archived' WHERE id='A'");
    forge("task.transition", "task", "A", '{"from":"accepted","to":"archived"}');
    refused(run);
  });

  it.each(["ready", "inbox", "analysis"])("(2), (5) архивирована из %s — dependency_open", (phase) => {
    target(phase);
    const run = application();
    archive(run);
    expect(resumed(run)).toEqual(OPEN);
  });

  it.each(["cancelled", "inbox", "analysis", "ready", "work", "review"])("(3), (5) цель в %s — dependency_open", (phase) => {
    target(phase);
    expect(resumed(application())).toEqual(OPEN);
  });

  it("цель в accepted без архивации — закрыта", () => {
    target("accepted");
    expect(resumed(application())).toEqual(FREE);
  });

  it.each(["task", "campaign"] as const)("(4) archived без события перехода — %s.resume отказывает целиком", (type) => {
    target("archived");
    refused(application(), type);
  });

  it.each([
    ["нагрузка не JSON", "{не json"],
    ["нагрузки нет", null],
    ["нет from", '{"to":"archived"}'],
    ["from вне фаз", '{"from":"done","to":"archived"}'],
    ["from, из которого архивировать нельзя", '{"from":"work","to":"archived"}'],
    ["нагрузка — массив", '["accepted","archived"]'],
  ])("событие перехода повреждено: %s — snapshot_unavailable", (_name, payload) => {
    target("archived");
    forge("task.archive", "task", "A", payload);
    refused(application());
  });

  it.each([
    ["другой задачи", () => forge("task.archive", "task", "AA", '{"from":"accepted","to":"archived"}')],
    ["кампании с тем же ID", () => forge("task.archive", "campaign", "A", '{"from":"accepted","to":"archived"}')],
    ["другой операции", () => forge("task.update", "task", "A", '{"from":"accepted","to":"archived"}')],
    ["чужого узла", () => forge("task.archive", "task", "A", '{"from":"accepted","to":"archived"}', { origin: "node-9" })],
    ["с отказом", () => forge("task.archive", "task", "A", '{"from":"accepted","to":"archived"}', { result: "rejected" })],
  ])("событие %s приёмку не доказывает", (_name, plant) => {
    target("archived");
    plant();
    refused(application());
  });

  // Два узла записали одинаковый переход: считается только свой.
  it.each([
    ["свой из accepted, чужой из ready", "accepted", "ready", FREE],
    ["свой из ready, чужой из accepted", "ready", "accepted", OPEN],
    ["оба из accepted", "accepted", "accepted", FREE],
  ])("два узла с переходом одной задачи: %s", (_name, own, foreign, expected) => {
    target("archived");
    forge("task.archive", "task", "A", JSON.stringify({ from: own, to: "archived" }));
    forge("task.archive", "task", "A", JSON.stringify({ from: foreign, to: "archived" }), { origin: "node-9" });
    expect(resumed(application())).toEqual(expected);
  });

  it("строки meta.node_id нет — переход не доказывает приёмку, отказ целиком", () => {
    target("accepted");
    const run = application();
    archive(run);
    expect(run("task.pause", { scope: taskScope }).status).toBe("ok");
    sql("DELETE FROM meta WHERE key='node_id'");
    const before = state();
    expect(run("task.resume", { scope: taskScope })).toMatchObject(UNAVAILABLE);
    expect(state()).toEqual(before);
  });

  it("одна цель открыта, другая не доказана — отказ, а не dependency_open", () => {
    target("archived");
    kit.seedTask("B", { phase: "work" });
    depend("B");
    refused(application());
  });
});

describe("P3B-04f (6)–(8): переназначенная задача без новой попытки", () => {
  /** Попытка `a` прежнего назначения `as-x` (узел node-2), текущее назначение `as-new` на узле node-3. */
  function reassigned(attemptState: string, admission = "admitted") {
    kit.seedAttempt("x", "a", attemptState);
    node("node-3", "participant", admission);
    sql("UPDATE assignment SET state='superseded' WHERE id='as-x'");
    sql(`INSERT INTO assignment (id,task_id,profile_revision_id,assignee_node_id,authority_json,state,${AUDIT}) VALUES ('as-new','x','rev-1','node-3','{}','active',1,1,'seed')`);
    sql("UPDATE task SET current_assignment_id='as-new' WHERE id='x'");
  }

  it("(6) попытка stopped — task.resume: ok, причина по остальным фактам", () => {
    reassigned("stopped");
    expect(resumed(application())).toEqual(FREE);
    expect(reads).toEqual(["x"]);
  });

  it("(6) то же в кампании — campaign.resume: ok, остальные задачи пересчитаны", () => {
    reassigned("stopped");
    kit.seedTask("y", { phase: "work" });
    alter = (data, row) => (row.id === "y" ? { ...data, questions: [{ id: "q", blocks: ["y"], state: "open" }] } : data);
    expect(resumed(application(), "campaign")).toEqual(FREE);
    expect(task("y")).toEqual({ availability: "waiting_decision", block_reason: "decision_pending" });
  });

  it.each(["task", "campaign"] as const)("(7) попытка unknown — %s.resume: unknown/unknown_attempt_state", (type) => {
    reassigned("unknown");
    expect(resumed(application(), type)).toEqual({ availability: "unknown", block_reason: "unknown_attempt_state" });
  });

  it("узел — по текущему назначению: отозванный даёт no_executor", () => {
    reassigned("stopped", "revoked");
    expect(resumed(application())).toEqual({ availability: "blocked", block_reason: "no_executor" });
  });

  it.each([
    ["назначение попытки принадлежит другой задаче", "UPDATE assignment SET task_id='other' WHERE id='as-x'"],
    ["строки назначения попытки нет", "DELETE FROM assignment WHERE id='as-x'"],
    ["строки текущего назначения нет", "UPDATE task SET current_assignment_id='ghost' WHERE id='x'"],
    ["текущее назначение другой задачи", "UPDATE assignment SET task_id='other' WHERE id='as-new'"],
    ["строки попытки нет", "UPDATE task SET current_attempt_id='ghost' WHERE id='x'"],
    ["попытка другой задачи", "UPDATE execution_attempt SET task_id='other' WHERE id='a'"],
  ])("(8) %s — snapshot_unavailable", (_name, query) => {
    reassigned("stopped");
    sql(query);
    refused(application());
  });

  it("попытка текущего назначения на другом узле — по-прежнему противоречие", () => {
    kit.seedAttempt("x", "a", "stopped");
    sql("UPDATE execution_attempt SET node_id='node-1' WHERE id='a'");
    refused(application());
  });
});

describe("долг (а): свидетельство паузы — только своего узла", () => {
  const worker = agent("worker");
  const unverified = JSON.stringify({ pause_by: "unverified", claimed_thread: worker.thread_ref });

  it.each(["task", "campaign"] as const)("%s: чужая пауза unverified не снимает паузу владельца", (type) => {
    const run = application();
    const scope = type === "task" ? taskScope : campaignScope;
    expect(run(`${type}.pause`, { scope }).status).toBe("ok");
    forge(`${type}.pause`, type, type === "task" ? "x" : "c1", unverified, { origin: "node-9", actor: worker });
    kit.seat(worker);
    const before = state();
    expect(run(`${type}.resume`, { scope, actor: worker })).toMatchObject({ status: "rejected", error: { code: "permission_denied", params: { reason: "pause_owned_by_owner" } } });
    // Постоянный отказ по праву сохраняется за command_id (ADR-0006 §1): одна запись исхода, ни событий, ни изменений.
    expect(state()).toEqual({ ...before, counts: { ...before.counts, commands: (before.counts!.commands as number) + 1 } });
  });

  it.each(["task", "campaign"] as const)("%s: чужое событие resume не прячет свою паузу", (type) => {
    const run = application();
    const scope = type === "task" ? taskScope : campaignScope;
    expect(run(`${type}.pause`, { scope }).status).toBe("ok");
    forge(`${type}.resume`, type, type === "task" ? "x" : "c1", "{}", { origin: "node-9" });
    expect(run(`${type}.resume`, { scope }).status).toBe("ok");
  });

  it.each(["task", "campaign"] as const)("%s: свой узел неизвестен (нет meta.node_id) — snapshot_unavailable", (type) => {
    const run = application();
    const scope = type === "task" ? taskScope : campaignScope;
    expect(run(`${type}.pause`, { scope }).status).toBe("ok");
    sql("DELETE FROM meta WHERE key='node_id'");
    const before = state();
    expect(run(`${type}.resume`, { scope })).toMatchObject(UNAVAILABLE);
    expect(state()).toEqual(before);
  });

  it.each(["task", "campaign"] as const)("%s: две одинаковые постановки с двух узлов — действует своя", (type) => {
    const run = application();
    const scope = type === "task" ? taskScope : campaignScope;
    const id = type === "task" ? "x" : "c1";
    expect(run(`${type}.pause`, { scope }).status).toBe("ok");
    forge(`${type}.pause`, type, id, JSON.stringify({ pause_by: "owner_signed" }), { origin: "node-9", actor: { ...OWNER, id: "stranger" } });
    expect(run(`${type}.resume`, { scope }).status).toBe("ok");
  });

  it("постановка только на чужом узле — snapshot_unavailable", () => {
    sql("UPDATE campaign SET state='paused' WHERE id='c1'");
    forge("campaign.pause", "campaign", "c1", unverified, { origin: "node-9", actor: worker });
    const before = state();
    expect(application()("campaign.resume", { scope: campaignScope })).toMatchObject(UNAVAILABLE);
    expect(state()).toEqual(before);
  });
});

describe("долг (б): владелец подписывает стоящую непроверенную паузу кампании", () => {
  const worker = agent("worker");
  const pause = (run: ReturnType<typeof application>, actor: unknown = OWNER) => run("campaign.pause", { scope: campaignScope, actor });

  it("непроверенная пауза повышается до подписанной: rev +1, событие, агент больше не снимает", () => {
    const run = application();
    expect(pause(run, worker).status).toBe("ok");
    const events = counts()!.events as number;
    expect(pause(run)).toMatchObject({ status: "ok", new_rev: 3 });
    expect(campaign()).toEqual({ state: "paused", rev: 3 });
    expect(counts()!.events).toBe(events + 1);
    const last = kit.row<{ payload_json: string }>("SELECT payload_json FROM event ORDER BY seq DESC LIMIT 1")!;
    expect(JSON.parse(last.payload_json)).toMatchObject({ from: "paused", to: "paused", pause_by: "owner_signed" });
    expect(run("campaign.resume", { scope: campaignScope, actor: worker }).error)
      .toMatchObject({ code: "permission_denied", params: { reason: "pause_owned_by_owner" } });
    expect(run("campaign.resume", { scope: campaignScope }).status).toBe("ok");
  });

  it.each([
    ["владелец поверх подписанной", OWNER, OWNER],
    ["неподписанная поверх непроверенной", worker, ANON],
    ["неподписанная поверх подписанной", OWNER, worker],
    // Уровень агента у пользователя транспорт не выдаёт: панель без подписи — пользователь A0.
    ["заявленный владелец без подтверждения уровня", worker, { ...OWNER, assurance: "A0" }],
  ])("%s — прежний отказ, записей 0", (_name, first, second) => {
    const run = application();
    expect(pause(run, first).status).toBe("ok");
    const before = { campaign: campaign(), events: counts()!.events };
    expect(pause(run, second).status).toBe("rejected");
    expect({ campaign: campaign(), events: counts()!.events }).toEqual(before);
  });

  it("свидетельство паузы не доказано — повышения нет", () => {
    sql("UPDATE campaign SET state='paused' WHERE id='c1'");
    const before = { campaign: campaign(), events: counts()!.events };
    expect(pause(application()).error?.code).toBe("campaign_state_invalid");
    expect({ campaign: campaign(), events: counts()!.events }).toEqual(before);
  });
});

describe("долг (в): task.resume закрытой задачи только снимает паузу", () => {
  it.each([
    ["accepted", "accepted", undefined],
    ["archived", "accepted", "task.archive"],
    ["cancelled", "work", "task.cancel"],
  ])("%s: runnable, причина пуста, факты не читаются", (phase, pausedIn, close) => {
    sql("UPDATE task SET phase=? WHERE id='x'", [pausedIn]);
    kit.seedTask("A", { phase: "work" });
    depend("A");
    alter = () => undefined as never;
    const run = application();
    expect(run("task.pause", { scope: taskScope }).status).toBe("ok");
    if (close) expect(run(close, { scope: taskScope }).status).not.toBe("rejected");
    expect(kit.row("SELECT phase, availability FROM task WHERE id='x'")).toEqual({ phase, availability: "paused" });
    const events = counts()!.events as number;
    expect(run("task.resume", { scope: taskScope }).status).toBe("ok");
    expect(task()).toEqual(FREE);
    expect(counts()!.events).toBe(events + 1);
    expect(reads).toEqual([]);
  });
});

describe("долг (г): controller.id из снимка сверяется с cluster.controller_node_id", () => {
  const cluster = (controller: string | null) =>
    sql(`INSERT INTO cluster (cluster_id,controller_node_id,state,${AUDIT}) VALUES ('c',?,'active',1,1,'seed')`, [controller]);

  it.each(["task", "campaign"] as const)("%s: расхождение — snapshot_unavailable", (type) => {
    cluster("node-7");
    refused(application(), type);
  });

  it("контроллер в cluster не назван — не доказано", () => {
    cluster(null);
    refused(application());
  });

  it("две строки cluster, одна называет другого — не доказано", () => {
    cluster("node-1");
    sql(`INSERT INTO cluster (cluster_id,controller_node_id,state,${AUDIT}) VALUES ('c2','node-7','active',1,1,'seed')`);
    refused(application());
  });

  it("совпадение — пауза снята", () => {
    cluster("node-1");
    expect(resumed(application())).toEqual(FREE);
  });
});

// T1281: без строки cluster установка одноузловая (ADR-0001) — controller известен, это сам узел; иное его не доказывает.
describe.each(["task", "campaign"] as const)("долг (г), строки cluster нет — %s.resume", (type) => {
  const named = (id: string, role: "controller" | "participant" = "controller") => {
    alter = (data) => ({ ...data, controller: { id, role, until: 2 } });
  };
  const meta = (key: string, value: string) => sql(`INSERT OR REPLACE INTO meta (key,value,${AUDIT}) VALUES (?,?,1,1,'seed')`, [key, value]);

  it("standalone, чужой controller.id — отказ, пауза и rev прежние, событий 0", () => {
    named("node-666");
    refused(application(), type);
  });

  it("standalone, controller — сам узел: пауза снята", () => {
    named("node-1");
    expect(resumed(application(), type)).toEqual(FREE);
  });

  it("участник кластера без строки cluster — отказ даже на свой узел", () => {
    meta("role", "participant");
    meta("cluster_id", "c");
    named("node-1");
    refused(application(), type);
  });

  it.each([
    ["роль установки controller", () => meta("role", "controller")],
    ["standalone с cluster_id", () => meta("cluster_id", "c")],
    ["роли установки нет", () => sql("DELETE FROM meta WHERE key='role'")],
    ["снимок называет свой узел участником", () => named("node-1", "participant")],
  ])("%s — отказ", (_name, arrange) => {
    named("node-1");
    arrange();
    // Узел участником в cluster_node не назван, чтобы отказ давала только проверка одиночного узла.
    sql("DELETE FROM cluster_node WHERE node_id='node-1'");
    refused(application(), type);
  });
});
