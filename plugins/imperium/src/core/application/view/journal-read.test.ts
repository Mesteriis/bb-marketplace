// P4-13 (3)–(5): журнал проекта и задачи. Номер — внутри выборки; глобальный seq и тело события наружу не выходят.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { expectLinearGrowth, HANG_MS } from "../../../../tests/support/p7-growth.ts";
import { createTestStorage, type TestStorage } from "../../../../tests/support/sqlite-port.ts";
import { appendEvent, type EventInput } from "../../storage/journal.ts";
import { runMigrations } from "../../storage/migrate.ts";
import { MIGRATION_DEFS } from "../../storage/migrations/index.ts";
import type { SqlValue } from "../../storage/sql-port.ts";
import { createUnitOfWork } from "../../storage/unit-of-work.ts";
import { readJournal } from "./journal-read.ts";
import { readRevision } from "./revision.ts";
import { readTaskDetails } from "./task-details-read.ts";

type Ref = [type: string, id: string];

function open() {
  const st = createTestStorage();
  expect(runMigrations({ holdBreaking: false, port: st.port, host: st.host, defs: MIGRATION_DEFS, now: () => 0 }).ok).toBe(true);
  const uow = createUnitOfWork(st.port, () => null);
  const put = (table: string, row: Record<string, SqlValue>) => {
    const all = { created_at: 1, updated_at: 1, created_by: "seed", ...row };
    const columns = Object.keys(all);
    st.port.run(`INSERT INTO ${table} (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`, Object.values(all));
  };
  for (const [p, c, t] of [["p1", "c1", "t1"], ["p2", "c2", "t2"]] as const) {
    put("project", { id: p, name: p });
    put("campaign", { id: c, project_id: p, title: c, state: "active" });
    put("task", { id: t, campaign_id: c, project_id: p, title: t, phase: "work", availability: "runnable" });
  }
  let seq = 0;
  const events = (count: number, refs: Ref[], over: Partial<EventInput> = {}) =>
    void uow.run((tx) => {
      for (let i = 0; i < count; i += 1) {
        seq += 1;
        appendEvent(tx, {
          id: `e${seq}`, originNodeId: "n1", sourceTs: 7, receivedTs: 8, confidence: "observed", actor: { kind: "identity", id: "owner" },
          action: "task.update", correlationId: "cr", entityRefs: refs.map(([type, id]) => ({ type, id, rev: 0 })), result: "ok", ...over,
        });
      }
    });
  return { st, events, put };
}

let k: ReturnType<typeof open>;
beforeEach(() => {
  k = open();
});
afterEach(() => k.st.close());

const read = (input: Record<string, unknown> = {}, allowed = ["p1"]) => readJournal(k.st.port, new Set(allowed), { projectId: "p1", ...input });
const page = (input: Record<string, unknown> = {}) => {
  const r = read(input);
  if (!r.ok) throw new Error(r.code);
  return r.value;
};
const T1: Ref[] = [["task", "t1"]];
const T2: Ref[] = [["task", "t2"]];

describe("(3) номера внутри выборки", () => {
  beforeEach(() => {
    k.events(100, T2);
    k.events(3, T1);
    k.events(2, T2);
  });

  it("три события задачи и чужие: no 3, 2, 1", () => {
    expect(page().rows.map((r) => r.no)).toEqual([3, 2, 1]);
    expect(page().nextBefore).toBeNull();
    expect(page({ taskId: "t1" }).rows.map((r) => r.no)).toEqual([3, 2, 1]);
  });

  it("limit 2 → две строки и nextBefore 2; before 2 → одна строка и nextBefore null", () => {
    expect([page({ limit: 2 }).rows.map((r) => r.no), page({ limit: 2 }).nextBefore]).toEqual([[3, 2], 2]);
    expect([page({ limit: 2, before: 2 }).rows.map((r) => r.no), page({ limit: 2, before: 2 }).nextBefore]).toEqual([[1], null]);
    expect(page({ before: 1 }).rows).toEqual([]);
  });

  it("страница до заданного номера не разрешает отсутствующие виды ссылок", () => {
    const asked: string[] = [];
    const result = readJournal({
      get: (sql, params) => k.st.port.get(sql, params),
      all: (sql, params) => (asked.push(sql), k.st.port.all(sql, params)),
    }, new Set(["p1"]), { projectId: "p1", before: 3, limit: 1 });
    expect(result).toMatchObject({
      ok: true, value: { rows: [{ id: "e102", no: 2, taskIds: ["t1"], attemptId: null }], nextBefore: 2, corruptRows: 0 },
    });
    expect(asked.filter((sql) => /FROM (execution_attempt|remote_dispatch|assignment|criterion|evidence)\b/.test(sql))).toEqual([]);
  });

  it("строка — ровно названные поля; значения seq базы в ответе нет", () => {
    const [last] = page({ limit: 1 }).rows;
    expect(last).toEqual({
      no: 3, id: "e103", action: "task.update", result: "ok", reason: null, actor: { kind: "identity", id: "owner" }, commandId: null,
      originNodeId: "n1", sourceTs: 7, receivedTs: 8, confidence: "observed", taskIds: ["t1"], attemptId: null, corrupt: false,
    });
    const seqs = k.st.port.all<{ seq: number }>("SELECT seq FROM event").map((e) => e.seq);
    const numbers = JSON.stringify(page(), (key, v) => (key === "id" ? "" : v)).match(/\d+/g)!.map(Number);
    expect(seqs.filter((s) => s > 100 && numbers.includes(s))).toEqual([]);
  });
});

describe("выборка проекта", () => {
  it("ссылка на задачу, кампанию или сам проект; чужие не попадают", () => {
    k.events(1, [["task", "t1"]], { action: "a.task" });
    k.events(1, [["campaign", "c1"]], { action: "a.campaign" });
    k.events(1, [["project", "p1"]], { action: "a.project" });
    k.events(1, [["campaign", "c2"]], { action: "b.campaign" });
    k.events(1, [["project", "p2"]], { action: "b.project" });
    k.events(1, [["question", "q1"]], { action: "none" });
    k.events(1, [], { action: "empty" });
    expect(page().rows.map((r) => r.action)).toEqual(["a.project", "a.campaign", "a.task"]);
    expect(page({ taskId: "t1" }).rows.map((r) => r.action)).toEqual(["a.task"]);
  });

  it("(4) отказ команды виден полями result и reason; автор без kind и id → null", () => {
    k.events(1, T1, { result: "rejected", reason: "grant_expand_required", commandId: "cmd-1" });
    expect(page().rows[0]).toMatchObject({ result: "rejected", reason: "grant_expand_required", commandId: "cmd-1" });
    k.st.port.run("DROP TRIGGER event_no_update");
    k.st.port.run("UPDATE event SET actor_json = '{\"kind\":\"agent\"}'");
    expect(page().rows[0]).toMatchObject({ actor: null, corrupt: true });
    k.st.port.run("UPDATE event SET actor_json = 'не json'");
    expect(page().rows[0]).toMatchObject({ actor: null, corrupt: true });
    k.st.port.run("UPDATE event SET actor_json = NULL");
    expect(page().rows[0]).toMatchObject({ actor: null, corrupt: false });
  });

  it("(5) посторонние поля тела и автора в ответ не входят", () => {
    k.events(1, T1, { payload: { secret: "SECRET-CANARY-1", summary: "x" }, actor: { kind: "identity", id: "owner", secret: "SECRET-CANARY-2" } });
    expect(JSON.stringify(read())).not.toContain("SECRET-CANARY");
  });
});

/** Попытки `at1` (p1, задача t1) и `at2` (p2, t2) с тредами и записями диспетчера. */
function work() {
  for (const n of ["1", "2"]) {
    k.put("assignment", { id: `a${n}`, task_id: `t${n}`, profile_revision_id: "pr1", assignee_node_id: "n1", authority_json: "{}", state: "active", epoch: 1 });
    attempt(`at${n}`, `t${n}`, 1, `th${n}`);
    dispatch(`d${n}`, `at${n}`);
    k.st.port.run("UPDATE task SET current_assignment_id = ?, current_attempt_id = ? WHERE id = ?", [`a${n}`, `at${n}`, `t${n}`]);
  }
}
const attempt = (id: string, taskId: string, no: number, thread: string | null) =>
  k.put("execution_attempt", {
    id, task_id: taskId, assignment_id: `a${taskId.slice(1)}`, attempt_no: no, node_id: "n1", thread_node_id: thread === null ? null : "n1", thread_id: thread,
    fence_epoch: 1, fence_attempt: 1, execution_state: "running",
  });
const dispatch = (id: string, attemptId: string) =>
  k.put("remote_dispatch", {
    dispatch_id: id, cluster_id: "cl", assignment_id: "a1", attempt_id: attemptId, epoch: 1, fence_epoch: 1, fence_attempt: 1,
    correlation_id: id, payload_hash: "h", side: "controller", state: "bound",
  });
const four = (n: string) => {
  k.events(1, [["execution_attempt", `at${n}`]], { action: "thread_status" });
  k.events(1, [["execution_attempt", `at${n}`]], { action: "fencing.result_accepted" });
  k.events(1, [["remote_dispatch", `d${n}`], ["thread", `n1:th${n}`]], { action: "dispatch.bound" });
  k.events(1, [["outbox", `o${n}`], ["thread", `n1:th${n}`]], { action: "send.reconciliation_required" });
};
const brief = (rows: readonly { action: string; taskIds: readonly string[]; attemptId: string | null }[]) => rows.map((r) => [r.action, r.taskIds, r.attemptId]);
const FOUR = [
  ["send.reconciliation_required", ["t1"], "at1"], ["dispatch.bound", ["t1"], "at1"], ["fencing.result_accepted", ["t1"], "at1"], ["thread_status", ["t1"], "at1"],
];

describe("(10) события попытки и диспетчера", () => {
  beforeEach(() => {
    work();
    four("1");
    four("2");
  });

  it("журнал проекта, журнал задачи и раздел events подробностей несут все четыре; чужих нет", () => {
    expect(brief(page().rows)).toEqual(FOUR);
    expect(brief(page({ taskId: "t1" }).rows)).toEqual(FOUR);
    const details = readTaskDetails(k.st.port, new Set(["p1"]), { taskId: "t1" });
    expect(details.ok && brief(details.value.events.rows)).toEqual(FOUR);
  });

  it("задача чужого проекта без права на него → not_found", () => {
    expect(readTaskDetails(k.st.port, new Set(["p1"]), { taskId: "t2" })).toEqual({ ok: false, code: "not_found" });
  });
});

describe("таблица ссылок", () => {
  it("(11) ссылки в никуда события не вносят и чтение не роняют", () => {
    work();
    k.events(1, [["execution_attempt", "ghost"]]);
    k.events(1, [["thread", "n1:ghost"]]);
    k.events(1, [["thread", "th1"]]);
    k.events(1, [["outbox", "o1"]]);
    k.events(1, [["attempt", "at1"]]);
    expect(page()).toEqual({ rows: [], nextBefore: null, corruptRows: 0 });
  });

  it("assignment, criterion, evidence ведут к задаче строки", () => {
    work();
    k.put("criterion", { id: "k1", task_id: "t1", text: "x" });
    k.put("evidence", { id: "e1x", task_id: "t1", level: "claimed", applicability: "current", result: "pass" });
    k.events(1, [["assignment", "a1"]], { action: "by.assignment" });
    k.events(1, [["criterion", "k1"]], { action: "by.criterion" });
    k.events(1, [["evidence", "e1x"]], { action: "by.evidence" });
    k.events(1, [["assignment", "a2"]], { action: "foreign" });
    expect(brief(page().rows)).toEqual([["by.evidence", ["t1"], null], ["by.criterion", ["t1"], null], ["by.assignment", ["t1"], null]]);
  });

  it("attemptId: ссылка на попытку, иначе диспетчер, иначе тред с одной попыткой", () => {
    work();
    attempt("at1b", "t1", 2, "th1b");
    attempt("at1c", "t1", 3, "th1c");
    dispatch("d1b", "at1b");
    k.events(1, [["thread", "n1:th1"], ["remote_dispatch", "d1b"], ["execution_attempt", "at1c"]], { action: "a" });
    k.events(1, [["thread", "n1:th1"], ["remote_dispatch", "d1b"]], { action: "b" });
    k.events(1, [["thread", "n1:th1"]], { action: "c" });
    expect(brief(page().rows)).toEqual([["c", ["t1"], "at1"], ["b", ["t1"], "at1b"], ["a", ["t1"], "at1c"]]);
  });

  it("тред с двумя попытками → attemptId null; узел треда — до первого двоеточия", () => {
    work();
    attempt("at1b", "t1", 2, "th1");
    attempt("at1c", "t1", 3, "x:y");
    k.events(1, [["thread", "n1:th1"]], { action: "two" });
    k.events(1, [["thread", "n1:x:y"]], { action: "colon" });
    expect(brief(page().rows)).toEqual([["colon", ["t1"], "at1c"], ["two", ["t1"], null]]);
  });

  it("узел с двоеточием не совпадает: `a:b:c` — это узел `a` и тред `b:c`", () => {
    work();
    attempt("at1b", "t1", 2, "c");
    k.st.port.run("UPDATE execution_attempt SET thread_node_id = 'a:b' WHERE id = 'at1b'");
    k.events(1, [["thread", "a:b:c"]]);
    expect(page().rows).toEqual([]);
  });

  it("taskIds без повторов и по возрастанию", () => {
    k.put("task", { id: "t0", campaign_id: "c1", project_id: "p1", title: "t0", phase: "work", availability: "runnable" });
    k.events(1, [["task", "t1"], ["task", "t0"], ["task", "t1"]]);
    expect(page().rows[0]?.taskIds).toEqual(["t0", "t1"]);
  });
});

describe("(12) общее событие двух проектов", () => {
  it("строка несёт только своё: ни чужой задачи, ни чужой попытки, в любом порядке ссылок", () => {
    work();
    k.events(1, [["task", "t2"], ["execution_attempt", "at2"], ["remote_dispatch", "d2"], ["thread", "n1:th2"], ["task", "t1"]]);
    k.events(1, [["execution_attempt", "at2"], ["execution_attempt", "at1"]]);
    const seen = page().rows;
    expect(seen.map((r) => [r.taskIds, r.attemptId])).toEqual([[["t1"], "at1"], [["t1"], null]]);
    expect(JSON.stringify(seen)).not.toMatch(/t2|at2|d2|th2/);
    const other = read({ projectId: "p2" }, ["p2"]);
    expect(other.ok && other.value.rows.map((r) => [r.taskIds, r.attemptId])).toEqual([[["t2"], "at2"], [["t2"], "at2"]]);
  });
});

describe("(13) порченые строки", () => {
  const spoil = (set: string, id: string) => {
    k.st.port.run("DROP TRIGGER IF EXISTS event_no_update");
    k.st.port.run(`UPDATE event SET ${set} WHERE id = ?`, [id]);
  };

  it("ссылки не разбираются → не в выборке, corruptRows; тело не разбирается → строка с corrupt", () => {
    k.events(3, T1);
    spoil("entity_refs_json = '{'", "e1");
    spoil("payload_json = '{'", "e2");
    const seen = page();
    expect(seen.rows.map((r) => [r.id, r.no, r.corrupt])).toEqual([["e3", 2, false], ["e2", 1, true]]);
    expect(seen.corruptRows).toBe(1);
    expect(JSON.stringify(seen)).not.toContain('"{');
    expect(page({ taskId: "t1" }).corruptRows).toBe(1);
  });

  it.each(["{}", "7", "[1]", "[{\"type\":\"task\"}]", ""])("ссылки %j — порча; чужой проект видит то же число", (refs) => {
    k.events(1, T1);
    spoil(`entity_refs_json = '${refs}'`, "e1");
    expect(page()).toEqual({ rows: [], nextBefore: null, corruptRows: 1 });
    const other = read({ projectId: "p2" }, ["p2"]);
    expect(other.ok && other.value.corruptRows).toBe(1);
  });

  it("один плохой элемент рядом с хорошим: строка показана с corrupt и в число пропущенных не входит", () => {
    k.events(1, T1);
    spoil("entity_refs_json = '[7,{\"type\":\"task\",\"id\":\"t1\"}]'", "e1");
    expect([page().rows.map((r) => [r.taskIds, r.corrupt]), page().corruptRows]).toEqual([[[["t1"], true]], 0]);
  });

  it("пустое поле (NULL) порчей не является", () => {
    k.events(2, T1);
    spoil("entity_refs_json = NULL", "e1");
    spoil("payload_json = NULL, actor_json = NULL", "e2");
    expect([page().rows.map((r) => [r.id, r.corrupt]), page().corruptRows]).toEqual([[["e2", false]], 0]);
  });
});

describe("таблица исходов", () => {
  const refused = (code: string) => ({ ok: false, code });

  it.each([
    { projectId: "" }, { taskId: "" }, { limit: 0 }, { limit: 201 }, { limit: 1.5 }, { limit: "2" }, { before: 0 }, { before: -1 }, { extra: 1 },
  ])("строка 1: %j → invalid_input", (over) => {
    expect(read(over)).toEqual(refused("invalid_input"));
  });

  it("строка 1 раньше строки 2", () => {
    expect(read({ projectId: "ghost", limit: 0 })).toEqual(refused("invalid_input"));
  });

  it("строки 2–4: чужой проект, нет проекта, чужая и несуществующая задача — один ответ", () => {
    const hidden = JSON.stringify(read({}, ["p2"]));
    expect(hidden).toBe(JSON.stringify(refused("not_found")));
    for (const [input, allowed] of [
      [{ projectId: "ghost" }, ["p1"]], [{ projectId: "ghost" }, ["ghost"]], [{ taskId: "ghost" }, ["p1"]],
      [{ taskId: "t2" }, ["p1"]], [{ taskId: "t2" }, ["p1", "p2"]], [{ projectId: "p2", taskId: "t1" }, ["p1", "p2"]],
    ] as [Record<string, unknown>, string[]][]) {
      expect([input, JSON.stringify(read(input, allowed))]).toEqual([input, hidden]);
    }
  });

  it("limit по умолчанию 50, наибольший 200", () => {
    k.events(201, T1);
    expect([page().rows.length, page().nextBefore]).toEqual([50, 152]);
    expect(page({ limit: 200 }).rows).toHaveLength(200);
  });

  it("(6) чтение ничего не пишет", () => {
    k.events(2, T1);
    const state = () => [k.st.port.get("SELECT COUNT(*) AS n FROM event"), readRevision(k.st.port), k.st.port.get("SELECT total_changes() AS n")];
    const before = state();
    read();
    read({ taskId: "t1" });
    read({}, []);
    expect(state()).toEqual(before);
  });
});

describe("рост по числу ссылок в одном событии (D355)", () => {
  it("линейный", () => {
    expectLinearGrowth((size) => {
      const big = open();
      big.st.port.transaction(() => {
        for (let i = 0; i < size; i += 1) big.put("task", { id: `x${i}`, campaign_id: "c1", project_id: "p1", title: "x", phase: "work", availability: "runnable" });
      });
      big.events(1, Array.from({ length: size }, (_, i): Ref => ["task", `x${i}`]));
      return () => void readJournal(big.st.port, new Set(["p1"]), { projectId: "p1" });
    }, { sizes: [2000, 4000, 8000, 16000] });
  }, HANG_MS);
});

describe("рост по числу событий", () => {
  /** `size` событий, у каждого своя попытка, названная попеременно ссылкой на попытку, тредом и диспетчером. */
  const grown = (size: number, withRoles = false) => {
    const big = open();
    big.st.port.transaction(() => {
      for (let i = 0; i < size; i += 1) {
        big.put("execution_attempt", {
          id: `x${i}`, task_id: "t1", assignment_id: "a1", attempt_no: i + 1, node_id: "n1", thread_node_id: "n1", thread_id: `h${i}`,
          fence_epoch: 1, fence_attempt: 1, execution_state: "finished",
        });
        if (withRoles) big.put("meta", {
          key: `attempt-role:x${i}`, value: '{"roleId":"r","version":1,"roleHash":"hash","briefHash":"brief","profileRevisionId":"pr1","selected":{"skills":["lint"],"servers":[]}}',
        });
        big.put("remote_dispatch", {
          dispatch_id: `d${i}`, cluster_id: "cl", assignment_id: "a1", attempt_id: `x${i}`, epoch: 1, fence_epoch: 1, fence_attempt: 1,
          correlation_id: `d${i}`, payload_hash: "h", side: "controller", state: "bound",
        });
      }
    });
    const refs: Ref[] = [["execution_attempt", "x"], ["thread", "n1:h"], ["remote_dispatch", "d"]];
    for (let i = 0; i < size; i += 1) big.events(1, [[refs[i % 3]![0], `${refs[i % 3]![1]}${i}`]]);
    return big;
  };

  it.each([false, true])("число запросов не зависит от числа событий (снимки ролей: %s)", (withRoles) => {
    const calls = (size: number) => {
      const big = grown(size, withRoles);
      let count = 0;
      const spy = {
        get: <T>(sql: string, params: readonly SqlValue[] = []) => ((count += 1), big.st.port.get<T>(sql, params)),
        all: <T>(sql: string, params: readonly SqlValue[] = []) => ((count += 1), big.st.port.all<T>(sql, params)),
      };
      readJournal(spy, new Set(["p1"]), { projectId: "p1" });
      const journal = count;
      const details = readTaskDetails(spy, new Set(["p1"]), { taskId: "t1" });
      if (withRoles) {
        expect(details).toMatchObject({ ok: true, value: { attempts: expect.arrayContaining([expect.objectContaining({
          roleVersion: expect.objectContaining({ roleId: "r", version: 1 }),
          roleObservation: { delivery: "prepared", recommendations: [{ index: 1, kind: "skill", name: "lint" }],
            requested: { providerId: null, model: null }, observed: null, catalog: null, reported: [], reportedAt: null },
        })]) } });
      }
      big.st.close();
      return [journal, count - journal];
    };
    expect(calls(6)).toEqual([7, 28]);
    expect(calls(600)).toEqual([7, 28]);
  });

  it("линейный", () => {
    expectLinearGrowth((size) => {
      const big = grown(size);
      return () => void readJournal(big.st.port, new Set(["p1"]), { projectId: "p1" });
    }, { sizes: [2000, 4000, 8000, 16000] });
  }, HANG_MS);
});

it("действия заявки видны в её проекте, а события карточек входят и в журнал задачи", () => {
  k.put("pipeline_run", { campaign_id: "c1", pipeline_id: "development", branch: "imperium/c1", state: "backlog", seq: 1 });
  k.put("pipeline_run", { campaign_id: "c2", pipeline_id: "development", branch: "imperium/c2", state: "backlog", seq: 2 });
  k.events(1, [["campaign", "c1"]], { action: "pipeline.run.create" });
  k.events(1, [["pipeline_run", "c1"]], { action: "pipeline.run.start" });
  k.events(1, T1, { action: "review.reject" });
  k.events(1, [["pipeline_run", "c1"]], { action: "pipeline.run.return" });
  k.events(1, T1, { action: "task.accept" });
  k.events(1, [["pipeline_run", "c1"]], { action: "pipeline.run.accept" });
  k.events(1, [["pipeline_run", "c2"]], { action: "pipeline.run.accept" });
  expect(page().rows.map(({ action, taskIds }) => [action, taskIds])).toEqual([
    ["pipeline.run.accept", []], ["task.accept", ["t1"]], ["pipeline.run.return", []],
    ["review.reject", ["t1"]], ["pipeline.run.start", []], ["pipeline.run.create", []],
  ]);
  expect(page({ taskId: "t1" }).rows.map(({ action }) => action)).toEqual(["task.accept", "review.reject"]);
});
