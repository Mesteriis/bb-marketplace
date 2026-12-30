// P4-13: подробности задачи. Сквозной литерал карточки, видимость и пустые разделы.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { agent, createOpsKit } from "../../../../tests/support/ops-kit.ts";
import { expectLinearGrowth, HANG_MS } from "../../../../tests/support/p7-growth.ts";
import { createTestStorage, type TestStorage } from "../../../../tests/support/sqlite-port.ts";
import { appendEvent } from "../../storage/journal.ts";
import { runMigrations } from "../../storage/migrate.ts";
import { MIGRATION_DEFS } from "../../storage/migrations/index.ts";
import type { SqlValue } from "../../storage/sql-port.ts";
import { createUnitOfWork } from "../../storage/unit-of-work.ts";
import { readRevision } from "./revision.ts";
import { readTaskDetails } from "./task-details-read.ts";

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
  const report = (evidenceId: string, payload: unknown, taskId = "t1") =>
    void uow.run((tx) => {
      seq += 1;
      appendEvent(tx, {
        id: `ev${seq}`, originNodeId: "n1", sourceTs: 7, receivedTs: 8, confidence: "reported", actor: { kind: "agent", id: "dev" },
        action: "result.report", correlationId: "cr", result: "ok", payload,
        entityRefs: [{ type: "evidence", id: evidenceId, rev: 1 }, { type: "task", id: taskId, rev: 1 }],
      });
    });
  const evidence = (id: string, level: string, at = 1, over: Row = {}) =>
    put("evidence", { id, task_id: "t1", level, applicability: "current", result: "pass", ...over }, at);
  const attempt = (id: string, no: number, over: Row = {}) =>
    put("execution_attempt", { id, task_id: "t1", assignment_id: "a1", attempt_no: no, node_id: "n1", fence_epoch: 1, fence_attempt: 1, execution_state: "finished", ...over });
  return { st, put, report, evidence, attempt };
}

/** База сквозного литерала карточки. */
function literal() {
  const k = open();
  k.put("project", { id: "p1", name: "Пульт" });
  k.put("campaign", { id: "c1", project_id: "p1", title: "Первый проход", state: "active" });
  k.put("task", { id: "t1", campaign_id: "c1", project_id: "p1", title: "Файл отчёта", phase: "review", availability: "runnable", current_assignment_id: "a1", current_attempt_id: "at1" });
  k.put("agent_profile", { id: "pf1", name: "Механикус", slug: "mech", department: "mechanicus", kind: "specialist" });
  k.put("agent_profile_revision", { id: "pr1", profile_id: "pf1", rev_no: 1, state: "published", content_hash: "a".repeat(64), body_json: "{}" });
  k.put("assignment", { id: "a1", task_id: "t1", profile_revision_id: "pr1", assignee_node_id: "n1", authority_json: "{}", state: "completed" });
  k.attempt("at1", 1, { thread_node_id: "n1", thread_id: "th1" });
  k.put("criterion", { id: "k1", task_id: "t1", text: "Файл создан" });
  k.evidence("e1", "claimed");
  k.report("e1", { attempt_id: "at1", summary: "Готово" });
  return k;
}

let k: ReturnType<typeof open>;
beforeEach(() => {
  k = literal();
});
afterEach(() => k.st.close());

const read = (taskId: unknown = "t1", allowed = ["p1"]) => readTaskDetails(k.st.port, new Set(allowed), { taskId });
const value = () => {
  const r = read();
  if (!r.ok) throw new Error(r.code);
  return r.value;
};

describe("(1) сквозной литерал", () => {
  it("задача, назначение, попытка с тредом, критерий, отчёт с summary, пустые проверки и приёмка", () => {
    const v = value();
    expect(v.task).toEqual({ id: "t1", title: "Файл отчёта", rev: 1, phase: "review", availability: "runnable", blockReason: null, projectId: "p1", campaignId: "c1", shownMark: expect.stringMatching(/^[0-9a-f]{64}$/) });
    expect(v.assignment).toEqual({ id: "a1", state: "completed", profileRevisionId: "pr1", profileId: "pf1", profileName: "Механикус", nodeId: "n1", hostId: null });
    expect(v.attempts).toEqual([{
      attemptId: "at1", attemptNo: 1, executionState: "finished", stopProven: false, nodeId: "n1", hostId: null, threadRef: { nodeId: "n1", threadId: "th1" },
      providerId: null, model: null, late: false, withdrawn: false, current: true,
    }]);
    expect(v.criteria).toEqual([{ id: "k1", text: "Файл создан", version: 1, mandatory: true, rev: 1 }]);
    expect(v.reports).toEqual([{ evidenceId: "e1", result: "pass", summary: "Готово", command: null, executor: null, threadRef: null, at: 1, corrupt: false }]);
    expect([v.requirements, v.checks, v.acceptance]).toEqual([[], [], []]);
    const all = { total: 1, truncated: false };
    expect(v.totals).toEqual({ attempts: all, criteria: { ...all, mandatory: 1 }, reports: all, checks: { total: 0, truncated: false } });
    expect([v.currentAttempt?.attemptId, v.currentCheck]).toEqual(["at1", null]);
    expect(v.events.rows.map((r) => [r.no, r.action])).toEqual([[1, "result.report"]]);
    expect(v.events.nextBefore).toBeNull();
  });

  it("тот же вызов с allowed = p2 → not_found", () => {
    expect(read("t1", ["p2"])).toEqual({ ok: false, code: "not_found" });
  });
});

describe("(2) видимость и вход", () => {
  it("задача чужого проекта и несуществующая — один ответ побайтно", () => {
    const hidden = JSON.stringify(read("t1", ["p2"]));
    expect(hidden).toBe('{"ok":false,"code":"not_found"}');
    expect(JSON.stringify(read("ghost"))).toBe(hidden);
    expect(JSON.stringify(read("t1", []))).toBe(hidden);
    expect(JSON.stringify(readTaskDetails(k.st.port, undefined as never, { taskId: "t1" }))).toBe(hidden);
  });

  it("у скрытой задачи читается только строка проверки проекта", () => {
    const calls: string[] = [];
    const spy = {
      get: <T>(sql: string, params: readonly SqlValue[] = []) => (calls.push(sql), k.st.port.get<T>(sql, params)),
      all: <T>(sql: string, params: readonly SqlValue[] = []) => (calls.push(sql), k.st.port.all<T>(sql, params)),
    };
    readTaskDetails(spy, new Set(["p2"]), { taskId: "t1" });
    expect(calls).toHaveLength(1);
    readTaskDetails(spy, new Set(["p2"]), { taskId: "ghost" });
    expect(calls).toHaveLength(2);
  });

  it.each(["", "  ", 1, undefined])("taskId %j → invalid_input", (taskId) => {
    expect(readTaskDetails(k.st.port, new Set(["p1"]), { taskId })).toEqual({ ok: false, code: "invalid_input" });
  });

  it("(5) посторонние поля тела события и авторитета назначения в ответ не входят", () => {
    k.evidence("e2", "claimed", 2);
    k.report("e2", { summary: "ok", secret: "SECRET-CANARY-1" });
    k.st.port.run("UPDATE assignment SET authority_json = '{\"token\":\"SECRET-CANARY-2\"}'");
    expect(JSON.stringify(read())).not.toContain("SECRET-CANARY");
  });

  it("(6) чтение ничего не пишет", () => {
    const state = () => [k.st.port.get("SELECT COUNT(*) AS n FROM event"), readRevision(k.st.port), k.st.port.get("SELECT total_changes() AS n")];
    const before = state();
    read();
    read("ghost");
    expect(state()).toEqual(before);
  });
});

describe("разделы", () => {
  it("(8) задача без назначения и попыток: assignment null, все списки пусты", () => {
    k.put("task", { id: "t9", campaign_id: "c1", project_id: "p1", title: "Пустая", phase: "inbox", availability: "blocked", block_reason: "no_executor" });
    const r = read("t9");
    expect(r).toEqual({
      ok: true,
      value: {
        task: { id: "t9", title: "Пустая", rev: 1, phase: "inbox", availability: "blocked", blockReason: "no_executor", projectId: "p1", campaignId: "c1", shownMark: expect.stringMatching(/^[0-9a-f]{64}$/) },
        assignment: null, attempts: [], criteria: [], requirements: [], reports: [], checks: [], acceptance: [], events: { rows: [], nextBefore: null, corruptRows: 0 },
        totals: {
          attempts: { total: 0, truncated: false }, criteria: { total: 0, truncated: false, mandatory: 0 },
          reports: { total: 0, truncated: false }, checks: { total: 0, truncated: false },
        },
        currentAttempt: null, currentCheck: null, criteriaState: null, checkRun: null, reviewComplete: null, stopRefused: null,
      },
    });
  });

  it("назначение чужой задачи по ссылке не показывается", () => {
    k.put("assignment", { id: "a9", task_id: "other", profile_revision_id: "pr1", assignee_node_id: "n1", authority_json: "{}", state: "completed" });
    k.st.port.run("UPDATE task SET current_assignment_id = 'a9'");
    expect(value().assignment).toBeNull();
  });

  it("попытки по attemptNo по убыванию; current и threadRef", () => {
    k.attempt("at2", 2, { thread_id: "" });
    k.attempt("at3", 3, { late: 1, provider_id: "anthropic", model: "m", host_id: "h1" });
    expect(value().attempts.map((a) => [a.attemptId, a.threadRef, a.late, a.current])).toEqual([
      ["at3", null, true, false], ["at2", null, false, false], ["at1", { nodeId: "n1", threadId: "th1" }, false, true],
    ]);
    expect(value().attempts[0]).toMatchObject({ providerId: "anthropic", model: "m", hostId: "h1" });
  });

  it("отчёты — уровень claimed, проверки — остальные; порядок created_at по убыванию, затем id", () => {
    k.evidence("z", "claimed", 5, { command: "npm test", executor: "dev", thread_node_id: "n2", thread_id: "th2" });
    k.evidence("m", "claimed", 5);
    k.evidence("v2", "verified_by_run", 3, { started_at: 2, finished_at: 3, command: "npm run check", executor: "qa" });
    k.evidence("v1", "unverified", 9);
    expect(value().reports.map((r) => [r.evidenceId, r.summary, r.at])).toEqual([["m", null, 5], ["z", null, 5], ["e1", "Готово", 1]]);
    expect(value().reports[1]).toMatchObject({ command: "npm test", executor: "dev", threadRef: { nodeId: "n2", threadId: "th2" } });
    expect(value().checks).toEqual([
      { evidenceId: "v1", level: "unverified", applicability: "current", result: "pass", command: null, executor: null, startedAt: null, finishedAt: null },
      { evidenceId: "v2", level: "verified_by_run", applicability: "current", result: "pass", command: "npm run check", executor: "qa", startedAt: 2, finishedAt: 3 },
    ]);
  });

  it("summary не строка либо тело без summary → null", () => {
    k.evidence("e3", "claimed", 3);
    k.evidence("e4", "claimed", 4);
    k.report("e3", { summary: 7 });
    k.report("e4", {});
    expect(value().reports.map((r) => r.summary)).toEqual([null, null, "Готово"]);
  });

  it("требования по связям задачи: code, затем id; повтор связи — одна строка; требование чужой кампании не выдаётся", () => {
    k.put("project", { id: "p2", name: "Чужой" });
    k.put("campaign", { id: "c2", project_id: "p2", title: "x", state: "active" });
    k.put("campaign", { id: "c3", project_id: "p1", title: "y", state: "active" });
    const requirement = (id: string, campaignId: string, code: string) => k.put("requirement", { id, campaign_id: campaignId, code, text: `текст ${id}`, status: "active" });
    const link = (id: string, requirementId: string) => k.put("requirement_link", { id, requirement_id: requirementId, task_id: "t1", kind: "covers" });
    requirement("r2", "c1", "R02");
    requirement("r1b", "c3", "R01");
    requirement("r1a", "c1", "R01");
    requirement("rx", "c2", "R00");
    for (const [i, id] of ["r2", "r1b", "r1a", "r1a", "rx"].entries()) link(`l${i}`, id);
    expect(value().requirements).toEqual([
      { id: "r1a", code: "R01", text: "текст r1a", status: "active" },
      { id: "r1b", code: "R01", text: "текст r1b", status: "active" },
      { id: "r2", code: "R02", text: "текст r2", status: "active" },
    ]);
  });

  it("приёмка: позже — раньше", () => {
    k.put("acceptance", { id: "ac1", task_id: "t1", by_identity: "qa", result: "rejected" }, 2);
    k.put("acceptance", { id: "ac2", task_id: "t1", by_identity: "owner", result: "accepted" }, 4);
    expect(value().acceptance).toEqual([{ id: "ac2", byIdentity: "owner", result: "accepted", at: 4, withoutCheck: false }, { id: "ac1", byIdentity: "qa", result: "rejected", at: 2, withoutCheck: false }]);
    // D1184: «без автоматической проверки» — принятая запись без запуска, на котором она стоит.
    k.put("acceptance", { id: "ac3", task_id: "t1", by_identity: "owner", result: "pass" }, 6);
    expect(value().acceptance[0]).toEqual({ id: "ac3", byIdentity: "owner", result: "pass", at: 6, withoutCheck: true });
  });

  it("events — первая страница журнала задачи: 50 строк и nextBefore", () => {
    for (let i = 0; i < 60; i += 1) k.report("e1", {});
    expect([value().events.rows.length, value().events.rows[0]?.no, value().events.nextBefore]).toEqual([50, 61, 12]);
  });
});

describe("отчёт: чьё summary и порча", () => {
  const event = (action: string, refs: [string, string][], payload: unknown, id: string) =>
    void createUnitOfWork(k.st.port, () => null).run((tx) => {
      appendEvent(tx, {
        id, originNodeId: "n2", sourceTs: 7, receivedTs: 8, confidence: "reported", actor: { kind: "agent", id: "dev" }, action, correlationId: "cr",
        result: "ok", payload, entityRefs: refs.map(([type, ref]) => ({ type, id: ref, rev: 1 })),
      });
    });
  const summaries = () => Object.fromEntries(value().reports.map((r) => [r.evidenceId, r.summary]));
  const foreign = () => {
    k.put("project", { id: "p2", name: "Чужой" });
    k.put("campaign", { id: "c2", project_id: "p2", title: "x", state: "active" });
    k.put("task", { id: "t2", campaign_id: "c2", project_id: "p2", title: "чужая", phase: "work", availability: "runnable" });
    k.put("evidence", { id: "e9", task_id: "t2", level: "claimed", applicability: "current", result: "pass" });
  };

  it("(12) summary события, общего с чужим проектом, не отдаётся", () => {
    foreign();
    k.evidence("e2", "claimed", 2);
    k.evidence("e3", "claimed", 3);
    event("result.report", [["evidence", "e9"], ["task", "t2"], ["task", "t1"]], { summary: "чужое" }, "f1");
    event("result.report", [["evidence", "e2"], ["task", "t2"]], { summary: "чужое" }, "f2");
    event("result.report", [["evidence", "e3"], ["task", "t2"], ["task", "t1"]], { summary: "чужое" }, "f3");
    expect(summaries()).toEqual({ e1: "Готово", e2: null, e3: null });
    expect(JSON.stringify(value())).not.toContain("чужое");
  });

  it("summary — из первого отчёта по доказательству и только из result.report", () => {
    k.evidence("e2", "claimed", 2);
    k.report("e1", { summary: "второе" });
    event("task.update", [["evidence", "e2"], ["task", "t1"]], { summary: "не отчёт" }, "u1");
    expect(summaries()).toEqual({ e1: "Готово", e2: null });
  });

  it("тело отчёта не разбирается → summary null и corrupt у отчёта, без падения", () => {
    k.st.port.run("DROP TRIGGER event_no_update");
    k.st.port.run("UPDATE event SET payload_json = '{'");
    expect(value().reports.map((r) => [r.evidenceId, r.summary, r.corrupt])).toEqual([["e1", null, true]]);
    expect(value().events.rows.map((r) => r.corrupt)).toEqual([true]);
  });

  it("требование общей кампании задачи видно", () => {
    k.put("campaign", { id: "g1", title: "Общая", state: "active" });
    k.st.port.run("UPDATE task SET campaign_id = 'g1' WHERE id = 't1'");
    k.put("requirement", { id: "r1", campaign_id: "g1", code: "R01", text: "x", status: "active" });
    k.put("requirement_link", { id: "l1", requirement_id: "r1", task_id: "t1", kind: "covers" });
    expect(value().requirements.map((r) => r.id)).toEqual(["r1"]);
  });
});

describe("пределы списков (D740)", () => {
  const id = (i: number) => String(i).padStart(3, "0");

  it("51 попытка, отчёт и проверка → по 50 последних, общее число и признак; 50 — показаны все", () => {
    for (let i = 2; i <= 50; i += 1) k.attempt(`at${i}`, i);
    for (let i = 2; i <= 50; i += 1) k.evidence(`r${id(i)}`, "claimed", i);
    for (let i = 1; i <= 50; i += 1) k.evidence(`c${id(i)}`, "verified_by_run", i, { applicability: "superseded" });
    const full = { total: 50, truncated: false };
    expect([value().totals.attempts, value().totals.reports, value().totals.checks]).toEqual([full, full, full]);
    k.attempt("at51", 51);
    k.evidence("r051", "claimed", 51);
    k.evidence("c051", "verified_by_run", 51, { applicability: "superseded" });
    const v = value();
    const cut = { total: 51, truncated: true };
    expect([v.totals.attempts, v.totals.reports, v.totals.checks]).toEqual([cut, cut, cut]);
    expect([v.attempts.length, v.reports.length, v.checks.length]).toEqual([50, 50, 50]);
    expect([v.attempts[0]?.attemptNo, v.attempts[49]?.attemptNo]).toEqual([51, 2]);
    expect([v.reports[0]?.evidenceId, v.checks[0]?.evidenceId, v.checks[49]?.evidenceId]).toEqual(["r051", "c051", "c002"]);
  });

  it("обрезка не меняет итоговых состояний: текущая попытка и действующая проверка берутся по всем строкам", () => {
    for (let i = 2; i <= 60; i += 1) k.attempt(`at${i}`, i);
    k.evidence("old", "verified_by_run", 1);
    k.evidence("older-reaffirmed", "verified_by_run", 0, { applicability: "reaffirmed" });
    for (let i = 2; i <= 60; i += 1) k.evidence(`c${id(i)}`, "verified_by_run", i, { applicability: i % 2 ? "superseded" : "needs_review" });
    const v = value();
    expect([v.currentAttempt?.attemptId, v.currentAttempt?.current, v.attempts.some((a) => a.current)]).toEqual(["at1", true, false]);
    expect([v.currentCheck?.evidenceId, v.checks.some((c) => c.evidenceId === "old")]).toEqual(["old", false]);
    k.st.port.run("UPDATE evidence SET applicability = 'superseded' WHERE id = 'old'");
    expect(value().currentCheck?.evidenceId).toBe("older-reaffirmed");
  });

  it("текущая попытка вне страницы сохраняет закреплённую версию роли и её рекомендации", () => {
    for (let i = 2; i <= 51; i += 1) k.attempt(`at${i}`, i);
    k.put("meta", { key: "role-head:r", value: "2" });
    k.put("meta", { key: "role-version:r:1", value: JSON.stringify({
      roleId: "r", version: 1, name: "Проверяющий", department: "mechanicus", hash: "old",
      permissions: [], duties: "", instructions: "", selected: { skills: ["lint"], servers: [] },
    }) });
    k.put("meta", { key: "attempt-role:at1", value: '{"roleId":"r","version":1,"roleHash":"old","briefHash":"brief","profileRevisionId":"pr1"}' });
    expect(value().attempts.map((row) => row.attemptId)).not.toContain("at1");
    expect(value().currentAttempt).toMatchObject({
      attemptId: "at1",
      roleVersion: { roleId: "r", version: 1, roleHash: "old" },
      roleObservation: {
        delivery: "prepared", recommendations: [{ index: 1, kind: "skill", name: "lint" }],
        requested: { providerId: null, model: null }, observed: null, catalog: null, reported: [], reportedAt: null,
      },
    });
    k.st.port.run("UPDATE meta SET value = replace(value, 'old', 'wrong') WHERE key = 'attempt-role:at1'");
    expect(value().currentAttempt?.roleObservation).toBeUndefined();
  });

  it("критерии: 200 по id из 201; обязательные считаются по всем", () => {
    k.st.port.run("DELETE FROM criterion");
    for (let i = 1; i <= 200; i += 1) k.put("criterion", { id: `k${id(i)}`, task_id: "t1", text: "x", mandatory: 0 });
    expect(value().totals.criteria).toEqual({ total: 200, truncated: false, mandatory: 0 });
    k.put("criterion", { id: "k201", task_id: "t1", text: "x", mandatory: 1 });
    const v = value();
    expect([v.criteria.length, v.criteria.at(-1)?.id]).toEqual([200, "k200"]);
    expect(v.totals.criteria).toEqual({ total: 201, truncated: true, mandatory: 1 });
  });
});

describe("состояние критериев — порт P7-14 (D741)", () => {
  const withPort = (port: (taskId: string) => unknown, taskId = "t1", allowed = ["p1"]) =>
    readTaskDetails(k.st.port, new Set(allowed), { taskId }, { criteriaState: port });

  it("порт не подан → null, а не «пройдено»", () => {
    expect(value().criteriaState).toBeNull();
  });

  it("значение порта — в ответе как есть, без пересчёта; порт получает задачу", () => {
    const asked: string[] = [];
    const state = { unpassed: ["k1"], что_угодно: 7 };
    const r = withPort((id) => (asked.push(id), state));
    expect(r.ok && r.value.criteriaState).toBe(state);
    expect(asked).toEqual(["t1"]);
  });

  it("для скрытой и несуществующей задачи порт не вызывается", () => {
    let calls = 0;
    withPort(() => (calls += 1), "t1", ["p2"]);
    withPort(() => (calls += 1), "ghost");
    expect(calls).toBe(0);
  });
});

describe("чужое и своё в признаках", () => {
  it("current_attempt_id с попыткой другой задачи → currentAttempt null", () => {
    k.put("task", { id: "t9", campaign_id: "c1", project_id: "p1", title: "x", phase: "work", availability: "runnable" });
    k.attempt("other", 1, { task_id: "t9" });
    k.st.port.run("UPDATE task SET current_attempt_id = 'other' WHERE id = 't1'");
    expect(value().currentAttempt).toBeNull();
  });

  it("порча тела отмечает только отчёт по своему доказательству", () => {
    k.evidence("e2", "claimed", 2);
    k.report("e2", { summary: "x" });
    k.st.port.run("DROP TRIGGER event_no_update");
    k.st.port.run("UPDATE event SET payload_json = '{' WHERE id = 'ev2'");
    expect(value().reports.map((r) => [r.evidenceId, r.corrupt])).toEqual([["e2", true], ["e1", false]]);
  });
});

describe("настоящий писатель result.report", () => {
  it("summary читается из события, записанного операцией", () => {
    const ops = createOpsKit();
    ops.seedCampaign("c1");
    ops.seedTask("t1", { phase: "work" });
    ops.seedAttempt("t1", "att-dev", "running");
    ops.st.port.run("INSERT INTO project (id, name, created_at, updated_at, created_by) VALUES ('p1', 'п', 1, 1, 'seed') ON CONFLICT(id) DO NOTHING");
    const r = ops.execute("result.report", { scope: { task: "t1" }, payload: { result: "pass", summary: "сделано", command: "make" }, actor: agent("dev", "A1claimed") });
    expect(r.status).toBe("ok");
    const read = readTaskDetails(ops.st.port, new Set(["p1"]), { taskId: "t1" });
    expect(read.ok && read.value.reports.map((x) => [x.summary, x.command, x.result])).toEqual([["сделано", "make", "pass"]]);
    ops.close();
  });
});

describe("рост по числу попыток, отчётов и событий", () => {
  it("линейный", () => {
    expectLinearGrowth((size) => {
      const big = literal();
      big.st.port.transaction(() => {
        for (let i = 0; i < size; i += 1) {
          big.attempt(`x${i}`, i + 2);
          big.evidence(`x${i}`, "claimed", i);
        }
      });
      for (let i = 0; i < size; i += 1) big.report(`x${i}`, { summary: "s" });
      return () => void readTaskDetails(big.st.port, new Set(["p1"]), { taskId: "t1" });
    }, { sizes: [1000, 2000, 4000, 8000] });
  }, HANG_MS);
});

describe("чей отчёт, когда его событие не называет попытку (T1565)", () => {
  it("отчёт из треда нынешней попытки — её, из другого треда — прежней", () => {
    // База литерала: нынешняя попытка `at1` из треда `th1`; событий у новых записей нет.
    k.evidence("e-old", "claimed", 2, { thread_node_id: "n1", thread_id: "th0" });
    k.evidence("e-new", "claimed", 3, { thread_node_id: "n1", thread_id: "th1" });
    const marks = value().reports.map((report) => [report.evidenceId, report.previousAttempt]);
    expect(marks).toEqual([["e-new", undefined], ["e-old", true], ["e1", undefined]]);
  });
});
