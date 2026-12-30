// P4-04b: чтение доски. Сквозные литералы карточки, область по правилу `view.filter`, порча и пределы.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createTestStorage } from "../../../../tests/support/sqlite-port.ts";
import { appendEvent } from "../../storage/journal.ts";
import { runMigrations } from "../../storage/migrate.ts";
import { MIGRATION_DEFS } from "../../storage/migrations/index.ts";
import type { SqlValue } from "../../storage/sql-port.ts";
import { createUnitOfWork } from "../../storage/unit-of-work.ts";
import type { CommandScope } from "../envelope.ts";
import { BOARD_CODES_LIMIT, BOARD_TASK_LIMIT, readBoard, type BoardAccess, type BoardPorts } from "./board-read.ts";

type Row = Record<string, SqlValue>;

function open() {
  const st = createTestStorage();
  expect(runMigrations({ holdBreaking: false, port: st.port, host: st.host, defs: MIGRATION_DEFS, now: () => 0 }).ok).toBe(true);
  const uow = createUnitOfWork(st.port, () => null);
  const put = (table: string, row: Row, at = 1) => {
    const all = { created_at: at, updated_at: at, created_by: "seed", ...row };
    const columns = Object.keys(all);
    st.port.run(`INSERT INTO ${table} (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`, Object.values(all));
  };
  let seq = 0;
  const event = (action: string, taskId: string, sourceTs: number) =>
    void uow.run((tx) => {
      seq += 1;
      appendEvent(tx, {
        id: `ev${seq}`, originNodeId: "n1", sourceTs, receivedTs: sourceTs, confidence: "reported", actor: { kind: "agent", id: "dev" },
        action, correlationId: "cr", result: "ok", payload: {}, entityRefs: [{ type: "task", id: taskId, rev: 1 }],
      });
    });
  const task = (id: string, over: Row = {}) =>
    put("task", { id, campaign_id: "c1", project_id: "p1", title: `Задача ${id}`, phase: "work", availability: "runnable", ...over });
  return { st, put, event, task };
}

/** Сквозной литерал карточки: два проекта, задача t1 с попыткой на n2/h7, назначением, требованием и событиями. */
function literal() {
  const k = open();
  k.put("cluster_node", { node_id: "n1", cluster_id: "cl", role: "controller", key_fingerprint: "f1", admission: "admitted", link_state: "up", last_seen_ts: 100 });
  k.put("cluster_node", { node_id: "n2", cluster_id: "cl", role: "participant", key_fingerprint: "f2", admission: "draining", link_state: "down", last_seen_ts: null });
  k.put("cluster_node", { node_id: "n3", cluster_id: "cl", role: "participant", key_fingerprint: "f3", admission: "admitted", link_state: "up", last_seen_ts: 5 });
  k.put("project", { id: "p1", name: "web" });
  k.put("project", { id: "p2", name: "чужой" });
  k.put("campaign", { id: "c1", project_id: "p1", title: "Запуск", state: "active" });
  k.put("campaign", { id: "c2", project_id: "p2", title: "Секрет", state: "active" });
  k.put("agent_profile", { id: "a1", name: "Механикус", slug: "mech", department: "mechanicus", kind: "specialist" });
  k.put("agent_profile_revision", { id: "r1", profile_id: "a1", rev_no: 1, state: "published", content_hash: "a".repeat(64), body_json: "{}" });
  k.task("t1", { rev: 3, priority: 1, current_assignment_id: "as1", current_attempt_id: "at1", availability: "blocked", block_reason: "dependency_open" });
  k.put("assignment", { id: "as1", task_id: "t1", profile_revision_id: "r1", assignee_node_id: "n2", authority_json: "{}", state: "active" });
  k.put("execution_attempt", { id: "at1", task_id: "t1", assignment_id: "as1", attempt_no: 2, node_id: "n2", host_id: "h7", fence_epoch: 1, fence_attempt: 1, execution_state: "failed_infra" });
  k.put("requirement", { id: "rq1", campaign_id: "c1", code: "R04-05", text: "Доска", status: "active" });
  k.put("requirement_link", { id: "l1", requirement_id: "rq1", task_id: "t1", kind: "covers" });
  k.task("t9", { project_id: "p2", campaign_id: "c2", current_attempt_id: "at9" });
  k.put("execution_attempt", { id: "at9", task_id: "t9", assignment_id: "as9", attempt_no: 1, node_id: "n3", fence_epoch: 1, fence_attempt: 1, execution_state: "running" });
  k.event("task.create", "t1", 1000);
  k.event("task.assign", "t1", 2000);
  k.event("task.create", "t9", 3000);
  return k;
}

const allowing = (...projects: string[]): BoardAccess => ({ allowsTarget: (s: CommandScope) => s.project !== undefined && projects.includes(s.project) });
const PORTS: BoardPorts = { localNodeId: "n1", now: 0 };

const ALL: BoardAccess = allowing("p1", "p2");
let k: ReturnType<typeof open>;
beforeEach(() => {
  k = literal();
});
afterEach(() => k.st.close());

const board = (access: BoardAccess = allowing("p1"), ports: BoardPorts = PORTS) => {
  const r = readBoard(k.st.port, access, ports);
  if (!r.ok) throw new Error(r.code);
  return r.value;
};
const only = () => {
  const { tasks } = board();
  expect(tasks).toHaveLength(1);
  return tasks[0]!;
};

/** Событие карточки с порчеными ссылками: в обход журнала, как его оставила бы порча базы. */
let origin = 90;
const damaged = (id: string, refs: string, over: Row = {}) => k.put("event", {
  id, origin_node_id: "n1", origin_seq: (origin += 1), source_ts: 9, received_ts: 9, confidence: "reported", action: "task.update", result: "ok",
  entity_refs_json: refs, ...over,
});
const command = (id: string, taskId: string) => k.put("command_log", {
  command_id: id, name: "task.update", outcome_json: JSON.stringify({ request_hash: "h", result: { status: "ok", entity_refs: [{ type: "task", id: taskId, rev: 2 }] } }),
});

describe("(1)(2) сквозной литерал", () => {
  it("задача со всеми полями BoardTask; host и узел — из попытки", () => {
    expect(board().tasks).toEqual([{
      taskId: "t1", rev: 3, title: "Задача t1", priority: 1, project: { id: "p1", name: "web" }, campaign: { id: "c1", title: "Запуск" },
      phase: "work", stageName: null, availability: "blocked", blockReason: "dependency_open", assignee: { profileId: "a1", name: "Механикус" },
      attempt: { attemptNo: 2, executionState: "failed_infra", nodeId: "n2", hostId: "h7" }, reviewComplete: false, evidenceComplete: false,
      lastEvent: { action: "task.assign", at: 2000 }, requirementCodes: ["R04-05"],
    }]);
  });

  it("узлы — только узлы попыток ответа; локальный без имени, чужой назван идентификатором", () => {
    expect(board().nodes).toEqual([
      { nodeId: "n2", name: "n2", local: false, admission: "draining", linkState: "down", confirmedAt: null },
    ]);
    k.st.port.run("UPDATE execution_attempt SET node_id = 'n1' WHERE id = 'at1'");
    expect(board().nodes).toEqual([{ nodeId: "n1", name: null, local: true, admission: "admitted", linkState: "up", confirmedAt: 100 }]);
  });

  it("host_id NULL → hostId null; без назначения и попытки — null; без события — null", () => {
    k.st.port.run("UPDATE execution_attempt SET host_id = NULL WHERE id = 'at1'");
    expect(only().attempt).toEqual({ attemptNo: 2, executionState: "failed_infra", nodeId: "n2", hostId: null });
    k.task("t2", { priority: 0 });
    const t2 = board().tasks[1]!;
    expect([t2.taskId, t2.assignee, t2.attempt, t2.lastEvent, t2.requirementCodes]).toEqual(["t2", null, null, null, []]);
  });

  it("фазы archived и cancelled входят; порядок — приоритет, затем идентификатор, закрытые в конце", () => {
    k.task("t4", { phase: "archived", priority: 9 });
    k.task("t3", { phase: "cancelled", priority: 9 });
    k.task("t2", { priority: 1 });
    expect(board().tasks.map((t) => t.taskId)).toEqual(["t1", "t2", "t3", "t4"]);
  });

  it("lastEvent — последнее по порядку журнала из восьми действий; чужие действия не считаются", () => {
    k.event("result.report", "t1", 9000);
    k.event("task.pause", "t1", 500);
    k.event("view.filter", "t1", 9500);
    expect(only().lastEvent).toEqual({ action: "task.pause", at: 500 });
  });

  it("признаки проверки берутся из портов, без порта — false; каждый спрошен один раз: доказательства — на все задачи, проверка — на задачи в review", () => {
    k.task("t2", { priority: 0, phase: "review" });
    k.task("t3", { priority: 0, phase: "review" });
    const asked: (readonly string[])[] = [];
    const reviews: (readonly string[])[] = [];
    const ports: BoardPorts = {
      localNodeId: "n1", now: 0, reviewComplete: (ids) => (reviews.push(ids), new Set(["t2"])), evidenceComplete: (ids) => (asked.push(ids), new Set(["t2"])),
    };
    const tasks = board(allowing("p1"), ports).tasks;
    expect(tasks.map((t) => [t.taskId, t.reviewComplete, t.evidenceComplete])).toEqual([["t1", false, false], ["t2", true, true], ["t3", false, false]]);
    expect(asked).toEqual([["t1", "t2", "t3"]]);
    expect(reviews).toEqual([["t2", "t3"]]);
    expect(board().tasks.map((t) => t.reviewComplete)).toEqual([false, false, false]);
  });

  it("проверку прочитать не удалось — у задач в review неизвестно (null), у прочих false", () => {
    k.task("t2", { priority: 0, phase: "review" });
    const tasks = board(allowing("p1"), { localNodeId: "n1", now: 0, reviewComplete: () => null }).tasks;
    expect(tasks.map((t) => [t.taskId, t.reviewComplete])).toEqual([["t1", false], ["t2", null]]);
  });

  it("D1136: в пути — отправка без треда, очередь с уже созданной выдачей, запрошенная и неподтверждённая остановка", () => {
    let proven = false;
    const inFlight = (state: string, thread: string | null) => {
      k.st.port.run("UPDATE execution_attempt SET execution_state = ?, thread_id = ? WHERE id = 'at1'", [state, thread]);
      return board(allowing("p1"), { localNodeId: "n1", now: 0, stopProven: () => proven }).tasks[0]!.attempt!.inFlight === true;
    };
    const cases = [
      ["dispatching", null], ["dispatching", "th1"], ["queued", null], ["running", "th1"], ["awaiting_input", "th1"],
      ["stop_requested", "th1"], ["stopped", "th1"], ["failed_infra", null], ["lost", "th1"], ["unknown", null],
    ] as const;
    expect(cases.map(([state, thread]) => [state, thread, inFlight(state, thread)])).toEqual([
      ["dispatching", null, true], ["dispatching", "th1", true], ["queued", null, false], ["running", "th1", false], ["awaiting_input", "th1", false],
      ["stop_requested", "th1", true], ["stopped", "th1", true], ["failed_infra", null, false], ["lost", "th1", false], ["unknown", null, true],
    ]);
    proven = true;
    expect(inFlight("stopped", "th1")).toBe(false);
    // Ожидающая попытка, выдача которой уже создана, — пуск отправлен.
    k.put("remote_dispatch", { dispatch_id: "d1", cluster_id: "cl", assignment_id: "as1", attempt_id: "at1", epoch: 1, fence_epoch: 1, fence_attempt: 1, correlation_id: "c", payload_hash: "h", side: "executor", state: "intent" });
    expect(inFlight("queued", null)).toBe(true);
  });

  it("D1147: «тред создан» — только у отправки с тредом", () => {
    const awaiting = (state: string, thread: string | null) => {
      k.st.port.run("UPDATE execution_attempt SET execution_state = ?, thread_id = ? WHERE id = 'at1'", [state, thread]);
      return only().attempt!.awaitingAction === true;
    };
    expect([awaiting("dispatching", "th1"), awaiting("dispatching", null), awaiting("running", "th1"), awaiting("unknown", "th1")])
      .toEqual([true, false, false, false]);
  });

  it("D1147: давние остановку и unknown и любую задачу в архиве не дочитываем; повтор остановки снова свежий", () => {
    const MINUTE = 60_000;
    const set = (state: string, phase = "work") => {
      k.st.port.run("UPDATE execution_attempt SET execution_state = ?, thread_id = 'th1', updated_at = 1000 WHERE id = 'at1'", [state]);
      k.st.port.run("UPDATE task SET phase = ? WHERE id = 't1'", [phase]);
    };
    const inFlight = (now: number) =>
      board(allowing("p1"), { localNodeId: "n1", now, stopProven: () => false }).tasks[0]!.attempt!.inFlight === true;
    for (const state of ["stop_requested", "stopped", "unknown"]) {
      set(state);
      expect([state, inFlight(1000 + 10 * MINUTE), inFlight(1001 + 10 * MINUTE)]).toEqual([state, true, false]);
    }
    for (const state of ["stop_requested", "stopped", "unknown", "dispatching"]) {
      set(state, "archived");
      expect([state, inFlight(1000)]).toEqual([state, false]);
    }
    set("stop_requested");
    k.put("outbox", {
      id: "o1", kind: "thread.stop", effect_class: "idempotent", dedupe_key: "stop:again", state: "pending",
      payload_json: JSON.stringify({ threadId: "th1", ref: { attempt_id: "at1" } }),
    }, 20 * MINUTE);
    expect([inFlight(30 * MINUTE), inFlight(1 + 30 * MINUTE)]).toEqual([true, false]);
  });

  it("коды требований — без чужого проекта, без повторов, по порядку", () => {
    k.put("requirement", { id: "rq2", campaign_id: "c2", code: "R99-99", text: "чужое", status: "active" });
    k.put("requirement_link", { id: "l2", requirement_id: "rq2", task_id: "t1", kind: "covers" });
    k.put("requirement", { id: "rq3", campaign_id: "c1", code: "R04-01", text: "ещё", status: "active" });
    k.put("requirement_link", { id: "l3", requirement_id: "rq3", task_id: "t1", kind: "covers" });
    k.put("requirement_link", { id: "l4", requirement_id: "rq3", task_id: "t1", kind: "tests" });
    expect(only().requirementCodes).toEqual(["R04-01", "R04-05"]);
  });
});

describe("(2) область видимости", () => {
  it("чужой проект не виден: ни задач, ни узлов, ни счётчиков", () => {
    const v = board();
    expect(v.tasks.map((t) => t.taskId)).toEqual(["t1"]);
    expect(v.nodes.map((n) => n.nodeId)).toEqual(["n2"]);
    expect(v.projects).toEqual([{ projectId: "p1", inWork: 1, blocked: true }]);
    expect(v.totals).toEqual({ tasks: { total: 1, truncated: false } });
    expect(v.corrupt).toEqual({ tasks: 0, events: 0 });
    expect(JSON.stringify(v)).not.toContain("t9");
  });

  it("оба проекта разрешены — строки объединены", () => {
    expect(board(allowing("p1", "p2")).tasks.map((t) => t.taskId)).toEqual(["t1", "t9"]);
  });

  it("субъекту без проектов — пустой ответ, а не отказ", () => {
    expect(readBoard(k.st.port, allowing(), PORTS)).toEqual({
      ok: true,
      value: { nodes: [], tasks: [], projects: [], totals: { tasks: { total: 0, truncated: false } }, corrupt: { tasks: 0, events: 0 }, localNode: null },
    });
  });

  it("отказ по задаче скрывает задачу из строк, счётчиков и узлов, не скрывая проект", () => {
    const access: BoardAccess = { allowsTarget: (s) => s.project === "p1" && s.task !== "t1" };
    const v = board(access);
    expect([v.tasks, v.nodes, v.projects]).toEqual([[], [], [{ projectId: "p1", inWork: 0, blocked: false }]]);
  });

  it("проверке передана полная область строки; отказ по родителю прячет дочернюю задачу", () => {
    k.task("t2", { parent_id: "t1", priority: 0 });
    const asked: CommandScope[] = [];
    const access: BoardAccess = {
      allowsTarget: (s) => (asked.push(s), s.project === "p1"),
      allowsRelated: (s) => s.task !== "t1",
    };
    expect(board(access).tasks.map((t) => t.taskId)).toEqual(["t1"]);
    expect(asked).toContainEqual({ project: "p1" });
    expect(asked).toContainEqual({ task: "t2", project: "p1", campaign: "c1" });
  });
});

describe("свой узел — для первой привязки проекта", () => {
  const onNode: BoardAccess = { allowsTarget: (s) => s.node === "n1" };

  it("без единого проекта и задач отдаётся строка реестра своего узла", () => {
    expect(board(onNode).localNode).toEqual({ nodeId: "n1", admission: "admitted", linkState: "up", confirmedAt: 100 });
  });

  it("без права на узел, без строки реестра и без идентичности — null", () => {
    expect(board(allowing("p1")).localNode).toBeNull();
    expect(board(onNode, { localNodeId: "нет", now: 0 }).localNode).toBeNull();
    expect(board({ allowsTarget: () => true }, { localNodeId: null, now: 0 }).localNode).toBeNull();
  });
});

describe("(3) чтение не пишет", () => {
  it("число строк журнала и всех изменений не растёт", () => {
    const state = () => [k.st.port.get<{ n: number }>("SELECT count(*) AS n FROM event")!.n, k.st.port.get<{ n: number }>("SELECT total_changes() AS n")!.n];
    const before = state();
    board(allowing("p1", "p2"));
    expect(state()).toEqual(before);
  });
});

describe("(5) счётчики проектов", () => {
  it("три задачи в работе, одна заблокирована → 3 и значок; без задач в работе — 0 без значка", () => {
    k.task("t2");
    k.task("t3");
    k.task("t4", { phase: "review" });
    k.put("project", { id: "p3", name: "пустой" });
    expect(board(allowing("p1", "p3")).projects).toEqual([
      { projectId: "p1", inWork: 3, blocked: true },
      { projectId: "p3", inWork: 0, blocked: false },
    ]);
  });

  it.each([["waiting_decision"], ["needs_context"], ["paused"], ["unknown"]])("доступность %s без blocked значка не даёт", (availability) => {
    k.st.port.run("UPDATE task SET availability = ? WHERE id = 't1'", [availability]);
    expect(board().projects).toEqual([{ projectId: "p1", inWork: 1, blocked: false }]);
  });

  it("заблокированная задача в архиве или отменённая значка не даёт", () => {
    k.st.port.run("UPDATE task SET phase = 'archived' WHERE id = 't1'");
    expect(board().projects).toEqual([{ projectId: "p1", inWork: 0, blocked: false }]);
  });
});

describe("карточки заявок конвейера — не «отдельные задачи» (T1575)", () => {
  let no = 0;
  const card = (taskId: string) => k.put("pipeline_card", { task_id: taskId, campaign_id: "c1", stage_key: "build", kind: "work", plan_key: taskId, round: 1, no: (no += 1) });

  it("задачи карточки нет ни в строках, ни в счётчиках, ни среди порченых; обычная на месте", () => {
    k.task("card", { availability: "blocked", block_reason: "dependency_open" });
    k.task("broken", { current_attempt_id: "нет такой" });
    k.task("own");
    card("card");
    card("broken");
    const v = board();
    expect(v.tasks.map((t) => t.taskId)).toEqual(["t1", "own"]);
    expect(v.projects).toEqual([{ projectId: "p1", inWork: 2, blocked: true }]);
    expect([v.totals.tasks.total, v.corrupt.tasks]).toEqual([2, 0]);
  });

  it("одни карточки — доска проекта пуста", () => {
    k.st.port.run("DELETE FROM task WHERE id = 't1'");
    k.task("card", { availability: "blocked", block_reason: "dependency_open" });
    card("card");
    expect([board().tasks, board().projects]).toEqual([[], [{ projectId: "p1", inWork: 0, blocked: false }]]);
  });
});

describe("порченая строка не выдаётся за пустоту", () => {
  const corrupted = () => {
    const v = board();
    return [v.tasks.map((t) => t.taskId), v.corrupt];
  };

  it.each([
    ["попытка пропала", "UPDATE task SET current_attempt_id = 'нет' WHERE id = 't1'"],
    ["попытка другой задачи", "UPDATE execution_attempt SET task_id = 't9' WHERE id = 'at1'"],
    ["назначение пропало", "UPDATE task SET current_assignment_id = 'нет' WHERE id = 't1'"],
    ["назначение другой задачи", "UPDATE assignment SET task_id = 't9' WHERE id = 'as1'"],
    ["профиль назначения пропал", "DELETE FROM agent_profile WHERE id = 'a1'"],
    ["кампания пропала", "DELETE FROM campaign WHERE id = 'c1'"],
    ["родитель пропал", "UPDATE task SET parent_id = 'нет' WHERE id = 't1'"],
  ])("%s — задача не в строках, но посчитана", (_name, sql) => {
    k.st.port.run(sql);
    expect(corrupted()).toEqual([[], { tasks: 1, events: 0 }]);
  });

  it("счётчики проекта считают и строку с порванной связью", () => {
    k.st.port.run("UPDATE task SET current_attempt_id = 'нет' WHERE id = 't1'");
    expect(board().projects).toEqual([{ projectId: "p1", inWork: 1, blocked: true }]);
  });

  it("порча чужого проекта не считается", () => {
    k.st.port.run("UPDATE task SET current_attempt_id = 'нет' WHERE id = 't9'");
    expect(corrupted()).toEqual([["t1"], { tasks: 0, events: 0 }]);
  });

  it("ссылки события не разбираются — чтение не падает; посчитано событие, из которого не читается ни одна ссылка", () => {
    const refs = ["{не json", '["строка",{"type":"task","id":"t1"}]', '["строка"]', '{"type":"task","id":"t1"}', "[]"];
    refs.forEach((json, i) => damaged(`bad${i}`, json, { source_ts: 9 + i }));
    expect(board(ALL).corrupt).toEqual({ tasks: 0, events: 3 });
    expect(board(allowing()).corrupt).toEqual({ tasks: 0, events: 0 });
  });

  it.each([["[{}]"], ['[{"type":"task"}]'], ['[{"type":"task","id":5}]'], ['[{"id":"t1"}]'], ['[{"type":"","id":"t1"}]'], ['[{"type":"task","id":""}]']])(
    "ссылка %s — порча: посчитана, прежнее lastEvent за текущее не выдаётся", (json) => {
      damaged("bad", json);
      const v = board(ALL);
      expect([v.corrupt.events, v.tasks[0]!.lastEvent]).toEqual([1, null]);
    },
  );

  it("порченое событие старше последнего читаемого его не отменяет", () => {
    damaged("bad", "[{}]");
    k.event("task.pause", "t1", 4000);
    const v = board(ALL);
    expect([v.corrupt.events, v.tasks[0]!.lastEvent]).toEqual([1, { action: "task.pause", at: 4000 }]);
  });
});

describe("(D998) порча событий — только про свои проекты", () => {
  const OLD = { action: "task.assign", at: 2000 };

  it("принадлежность неизвестна: субъекту не всех проектов ни числа, ни следа", () => {
    const before = board();
    damaged("bad", "[{}]");
    expect(board()).toEqual(before);
    expect(board().corrupt).toEqual({ tasks: 0, events: 0 });
  });

  it("событие задачи чужого проекта (по записи команды) своему субъекту не сообщается и не гасит своё", () => {
    damaged("bad", "[{}]", { command_id: "cmd-9" });
    command("cmd-9", "t9");
    const v = board();
    expect([v.corrupt.events, v.tasks[0]!.lastEvent]).toEqual([0, OLD]);
  });

  it("событие своей задачи (по записи команды) посчитано и гасит прежнее lastEvent только у неё", () => {
    k.task("t2", { priority: 0 });
    k.event("task.create", "t2", 2500);
    damaged("bad", "[{}]", { command_id: "cmd-1" });
    command("cmd-1", "t1");
    const v = board();
    expect(v.corrupt).toEqual({ tasks: 0, events: 1 });
    expect(v.tasks.map((t) => t.lastEvent)).toEqual([null, { action: "task.create", at: 2500 }]);
  });

  it("видящему все проекты посчитаны и чужие, и неизвестные; известное чужой задаче своё не гасит", () => {
    damaged("bad", "[{}]", { command_id: "cmd-9" });
    command("cmd-9", "t9");
    const v = board(ALL);
    expect([v.corrupt.events, v.tasks.find((t) => t.taskId === "t1")!.lastEvent]).toEqual([1, OLD]);
  });

  it("D1007: доступ ко всем проектам не раскрывает порчу запрещённой задачи", () => {
    damaged("bad", "[{}]", { command_id: "cmd-9" });
    command("cmd-9", "t9");
    const v = board({ allowsTarget: (scope) => scope.task !== "t9" });
    expect(v.tasks.map((t) => t.taskId)).toEqual(["t1"]);
    expect([v.corrupt.events, v.tasks[0]!.lastEvent]).toEqual([0, OLD]);
  });

  it("неразборчивая запись команды принадлежности не устанавливает", () => {
    damaged("bad", "[{}]", { command_id: "cmd-x" });
    k.put("command_log", { command_id: "cmd-x", name: "task.update", outcome_json: "{не json" });
    expect([board().corrupt.events, board(ALL).corrupt.events]).toEqual([0, 1]);
  });
});

describe("(D998) пустая организация", () => {
  it("субъект без проектов и в пустой организации не видит ни порчи событий, ни задач без проекта", () => {
    k.st.port.run("DELETE FROM project");
    damaged("bad", "[{}]");
    expect(board(allowing()).corrupt).toEqual({ tasks: 0, events: 0 });
  });
});

describe("низкие находки ревью", () => {
  it("код требования соседней кампании того же проекта не выдаётся никому (D999)", () => {
    k.put("campaign", { id: "c5", project_id: "p1", title: "Соседняя", state: "active" });
    k.put("requirement", { id: "rq5", campaign_id: "c5", code: "SECRET-1", text: "т", status: "active" });
    k.put("requirement_link", { id: "l5", requirement_id: "rq5", task_id: "t1", kind: "covers" });
    expect(only().requirementCodes).toEqual(["R04-05"]);
    expect(board(ALL).tasks[0]!.requirementCodes).toEqual(["R04-05"]);
  });

  it("задача пропавшего проекта видящему все проекты посчитана порченой, остальным — нет", () => {
    k.task("t7", { project_id: "нет" });
    expect([board(ALL).corrupt.tasks, board().corrupt.tasks]).toEqual([1, 0]);
  });
});

describe("(4) размеры", () => {
  it("задач больше предела — отдаётся предел, названо всего; счётчики — по всем", () => {
    expect(BOARD_TASK_LIMIT).toBe(5000);
    k.st.port.run(
      `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 5000)
       INSERT INTO task (id, campaign_id, project_id, title, phase, availability, created_at, updated_at, created_by)
       SELECT printf('x%05d', i), 'c1', 'p1', 'т', 'work', 'runnable', 1, 1, 'seed' FROM n`,
    );
    const v = board();
    expect([v.tasks.length, v.totals.tasks, v.projects[0]!.inWork]).toEqual([5000, { total: 5001, truncated: true }, 5001]);
    expect(v.tasks[0]!.taskId).toBe("t1");
    expect(v.tasks.at(-1)!.taskId).toBe("x04999");
  });

  const work = (count: number) => k.st.port.run(
    `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ${count})
     INSERT INTO task (id, campaign_id, project_id, title, phase, availability, created_at, updated_at, created_by)
     SELECT printf('x%05d', i), 'c1', 'p1', 'т', 'work', 'runnable', 1, 1, 'seed' FROM n`,
  );

  it("ровно предел задач — не обрезано", () => {
    work(4999);
    const v = board();
    expect([v.tasks.length, v.totals.tasks]).toEqual([5000, { total: 5000, truncated: false }]);
  });

  it.each([[199, 200], [200, 200], [201, 200]])("кодов %i — отдаётся %i и не больше", (count, shown) => {
    k.st.port.run("DELETE FROM requirement_link");
    for (let i = 0; i < count; i += 1) {
      k.put("requirement", { id: `b${i}`, campaign_id: "c1", code: `B${1000 + i}`, text: "т", status: "active" });
      k.put("requirement_link", { id: `bl${i}`, requirement_id: `b${i}`, task_id: "t1", kind: "covers" });
    }
    expect(only().requirementCodes.length).toBe(Math.min(count, shown));
  });

  it("кодов требований не больше предела на задачу", () => {
    expect(BOARD_CODES_LIMIT).toBe(200);
    for (let i = 100; i < 400; i += 1) {
      k.put("requirement", { id: `q${i}`, campaign_id: "c1", code: `K${i}`, text: "т", status: "active" });
      k.put("requirement_link", { id: `ql${i}`, requirement_id: `q${i}`, task_id: "t1", kind: "covers" });
    }
    const codes = only().requirementCodes;
    expect([codes.length, codes[0], codes.at(-1)]).toEqual([200, "K100", "K299"]);
  });
});
