import { afterEach, beforeEach, expect, it } from "vitest";
import { createTestStorage, type TestStorage } from "../../../tests/support/sqlite-port.ts";
import { sha256Hex } from "./hash-chain.ts";
import { runMigrations } from "./migrate.ts";
import { MIGRATION_DEFS } from "./migrations/index.ts";
import { requirementBasis } from "./pipeline-requirement-facts.ts";
import { savePlanWorkOrigin } from "./pipeline-requirement-snapshot.ts";
import { requirementProjection } from "./pipeline-requirement-view.ts";
import { markRequirementsRun, requirementVerdictKey } from "./pipeline-requirements.ts";
import { wholeCheckOf, wholeCheckKey } from "./pipeline-whole-check.ts";
import { createUnitOfWork } from "./unit-of-work.ts";

const RUN = "run";
const HEAD = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const NEXT = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
const revision = { taskId: "analyst", round: 1, head: "analysis", path: "docs/requirements.md", fileHash: "file" };
const origin = { planTaskId: "plan", planRound: 1, planHead: "plan-ref", fanoutKey: "work" };
const pass = { round: 1, outcome: "merged" };
const probes = [
  { command: "true", displayCommand: "true", sourceRefs: [{ taskId: "a", round: 1, commandNo: 1 }, { taskId: "b", round: 1, commandNo: 1 }] },
  { command: "git diff --check", displayCommand: "git diff --check", sourceRefs: [{ taskId: "b", round: 1, commandNo: 2 }] },
] as const;
let store: TestStorage;

beforeEach(() => {
  store = createTestStorage();
  expect(runMigrations({ holdBreaking: false, port: store.port, host: store.host, defs: MIGRATION_DEFS, now: () => 0 }).ok).toBe(true);
});
afterEach(() => store.close());

function meta(key: string, value: unknown): void {
  store.port.run(`INSERT INTO meta (key,value,created_at,updated_at,created_by) VALUES (?,?,1,1,'seed')
    ON CONFLICT(key) DO UPDATE SET value = excluded.value`, [key, JSON.stringify(value)]);
}

function addCard(id: string, stage: string, kind: string, options: {
  key?: string; subject?: string; head?: string; merged?: boolean; verdict?: string;
} = {}): void {
  const { key = null, subject = null, head = null, merged = false, verdict = null } = options;
  store.port.run(`INSERT INTO task (id,campaign_id,project_id,title,phase,availability,created_at,updated_at,created_by)
    VALUES (?,'run','project',?,'accepted','runnable',1,1,'seed')`, [id, id]);
  store.port.run(`INSERT INTO pipeline_card (task_id,campaign_id,stage_key,kind,plan_key,subject_task_id,head_commit,merge_json,verdict,step,round,created_at,updated_at,created_by)
    VALUES (?,'run',?,?,?,?,?,?,?,?,1,1,1,'seed')`,
  [id, stage, kind, key, subject, head, merged ? JSON.stringify(pass) : null, verdict, kind === "verify" ? 1 : null]);
}

function addLocalPass(id: string, head: string): void {
  store.port.run(`INSERT INTO pipeline_check (task_id,step,round,commit_sha,started_at,finished_at,outcome,created_at,updated_at,created_by)
    VALUES (?,0,1,?,1,1,'pass',1,1,'seed')`, [id, head]);
  addCard(`check-${id}`, "work", "verify", { subject: id, verdict: "pass" });
}

function seed(first: "commands" | "quality" = "commands"): void {
  const definition = { stages: [
    { key: "analysis", kind: "agent", produces: "docs/requirements.md", roles: [{ role: "imperium-analyst" }] },
    { key: "planning", kind: "plan" },
    { key: "work", kind: "fanout", verify: [{ kind: first }, { kind: "agent", role: "imperium-tester" }] },
  ] };
  store.port.run("INSERT INTO pipeline_version (pipeline_id,version,body_json,created_at,updated_at,created_by) VALUES ('pipeline',1,?,1,1,'seed')",
    [JSON.stringify(definition)]);
  store.port.run(`INSERT INTO pipeline_run (campaign_id,pipeline_id,version,branch,state,created_at,updated_at,created_by)
    VALUES ('run','pipeline',1,'run','running',1,1,'seed')`);
  addCard("analyst", "analysis", "work", { head: "analysis" });
  addCard("plan", "planning", "work", { head: "plan-ref" });
  const cards = [{ key: "a", covers: ["R1"] }, { key: "b", covers: ["R1", "R2"] }];
  store.port.run("UPDATE pipeline_card SET plan_round = 1,plan_json = ? WHERE task_id = 'plan'",
    [JSON.stringify({ ok: true, requirementsRevision: revision, cards })]);
  meta('pipeline:requirements:["run","analyst",1,"analysis"]', { revision, result: { ok: true,
    items: [{ id: "R1", title: "Поиск", check: "Найти запись", expected: "Одна запись", notes: [], missing: [] },
      { id: "R2", title: "Фильтр", check: "Перезапустить", expected: "Сохранён", notes: [], missing: [] }] } });
  for (const id of ["a", "b"]) {
    addCard(id, "work", "work", { key: id, head: id, merged: true });
    addLocalPass(id, id);
  }
  expect(createUnitOfWork(store.port, () => null).run((tx) => {
    markRequirementsRun(tx, RUN, { now: 1, actor: "seed" });
    savePlanWorkOrigin(tx, "a", { ...origin, planKey: "a" }, 1);
    savePlanWorkOrigin(tx, "b", { ...origin, planKey: "b" }, 1);
  }).ok).toBe(true);
  store.port.run(`INSERT INTO execution_attempt (id,task_id,assignment_id,attempt_no,node_id,thread_node_id,thread_id,fence_epoch,
    fence_attempt,execution_state,late,created_at,updated_at,created_by) VALUES ('attempt','check-b','assigned',1,'node','node','thread',1,1,'finished',0,1,1,'seed')`);
  store.port.run("UPDATE task SET current_attempt_id = 'attempt' WHERE id = 'check-b'");
  meta(requirementVerdictKey("check-b"), { verifyTaskId: "check-b", attemptId: "attempt", subjectTaskId: "b", runId: RUN, round: 1, head: "b",
    plan: { taskId: "plan", round: 1, head: "plan-ref" }, proofs: [
      { id: "R1", state: "prepared", command: 1, observed: "Найдена одна запись" },
      { id: "R2", state: "prepared", command: 2, observed: "Фильтр сохранён" },
    ], commands: probes.map(({ command }, index) => ({ number: index + 1, hash: sha256Hex(command) })) });
}

function record(head: string, exitCode: number | null, timedOut = false): void {
  meta(wholeCheckKey(RUN), { runId: RUN, candidateHead: head, basis: requirementBasis(store.port, RUN), outcome: exitCode === 0 ? "pass" : "fail",
    checks: [{ ...probes[0], exitCode: 0, timedOut: false }, { ...probes[1], exitCode, timedOut }] });
}

const projected = () => requirementProjection(store.port, RUN)?.view;

it("различает локальный проход, общий проход, явный дефект и таймаут на одной версии", () => {
  seed();
  expect(projected()?.counts).toEqual({ fulfilled: 0, unchecked: 2, failed: 0 });
  record(HEAD, 0);
  expect(projected()?.counts).toEqual({ fulfilled: 2, unchecked: 0, failed: 0 });
  record(HEAD, 2);
  expect(projected()?.counts).toEqual({ fulfilled: 1, unchecked: 0, failed: 1 });
  expect(projected()?.rows[1]).toMatchObject({ id: "R2", state: "failed", reason: "candidate_failed", evidence: [expect.objectContaining({
    kind: "whole_check", sha: HEAD, command: "git diff --check", exitCode: 2, timedOut: false,
  }), expect.objectContaining({ kind: "verdict" })] });
  record(HEAD, null, true);
  expect(projected()?.counts).toEqual({ fulfilled: 1, unchecked: 1, failed: 0 });
  expect(projected()?.rows[1]?.reason).toBe("host_unavailable");
});

it("решение конфликта входит в строку, дополнительная карточка требует сверить другой кандидат", () => {
  seed();
  store.port.run("UPDATE pipeline_card SET merge_json = ? WHERE task_id = 'b'", [JSON.stringify({ round: 1, outcome: "conflict" })]);
  addCard("fix", "work", "conflict", { subject: "b", head: "fix", merged: true });
  record(HEAD, 0);
  expect(projected()?.rows[0]).toMatchObject({ cardIds: ["a", "b", "fix"], state: "unchecked" });
  addLocalPass("fix", "fix");
  record(HEAD, 0);
  expect(projected()?.counts).toEqual({ fulfilled: 2, unchecked: 0, failed: 0 });
  addCard("note", "work", "work", { key: "note:1", head: "extra", merged: true });
  expect(projected()).toMatchObject({ checkedHead: null, counts: { fulfilled: 0, unchecked: 2, failed: 0 },
    rows: [{ id: "R1", cardIds: ["a", "b", "fix"] }, { id: "R2", cardIds: ["b", "fix"] }] });
  record(NEXT, 0);
  expect(projected()).toMatchObject({ checkedHead: NEXT, counts: { fulfilled: 2, unchecked: 0, failed: 0 } });
});

it("итог как есть отделяет отказ общей проверки от доказательств требований", () => {
  seed();
  record(HEAD, 7);
  const waived = requirementProjection(store.port, RUN, "as_is")?.view;
  expect(waived).toMatchObject({ checkedHead: null, counts: { fulfilled: 0, unchecked: 2, failed: 0 } });
  expect(waived?.rows.flatMap((row) => row.evidence.filter(({ kind }) => kind === "whole_check"))).toEqual([]);
  expect(wholeCheckOf(store.port, RUN)).toMatchObject({ outcome: "fail", checks: [{ exitCode: 0 }, { exitCode: 7 }] });
});

it("проверка качества с неизмеренной частью не держит требования, настоящий провал держит", () => {
  seed("quality");
  const report = { base: "base", head: "a", mode: "no-regression", policy: "pipeline", measured: [],
    unmeasured: [{ language: "go", metric: "govet", reason: "no_copy", files: 1 }], unmeasuredFiles: 1,
    findings: [], findingsTotal: 0, blocked: [], status: "unmeasured" };
  const basis = requirementBasis(store.port, RUN);
  store.port.run("UPDATE pipeline_check SET report_json = ?", [JSON.stringify(report)]);
  expect(requirementBasis(store.port, RUN)).toBe(basis);
  store.port.run("UPDATE pipeline_check SET outcome = 'fail'");
  record(HEAD, 0);
  expect(projected()?.counts).toEqual({ fulfilled: 2, unchecked: 0, failed: 0 });
  store.port.run("UPDATE pipeline_check SET report_json = NULL");
  record(HEAD, 0);
  expect(projected()?.rows.map(({ state, reason }) => [state, reason])).toEqual([["unchecked", "work_pending"], ["unchecked", "work_pending"]]);
});

function level(value: string) {
  store.port.run("UPDATE meta SET value=json_set(value, '$.result.items[0].level', ?) WHERE key LIKE 'pipeline:requirements:[%'", [value]);
}

it.each(["окно", "запуск"])("зелёная команда не подтверждает уровень %s без отчёта приёмщика", (required) => {
  seed();
  level(required);
  record(HEAD, 0);
  expect(projected()?.rows[0]).toMatchObject({ id: "R1", level: required, state: "unchecked", reason: "proof_missing",
    reasonText: "Нет отчёта живой приёмки на общей версии" });
  expect(projected()?.rows[1]).toMatchObject({ id: "R2", state: "fulfilled" });
});

it("принимает живой отчёт только по SHA и основанию, для окна нужен снимок", () => {
  seed();
  level("окно");
  record(HEAD, 0);
  const basis = requirementBasis(store.port, RUN)!;
  const rows = [{ id: "R1", state: "pass", did: "Нажал «Поиск»", saw: "Одна запись", shot: "shot-1" }] as const;
  const view = (head: string, fingerprint: string, supplied = rows, mode: "live" | "as_is" = "live") =>
    requirementProjection(store.port, RUN, mode, { head, basis: fingerprint, rows: supplied })?.view.rows[0];
  expect(view(NEXT, basis)?.state).toBe("unchecked");
  expect(view(HEAD, "old")?.state).toBe("unchecked");
  expect(view(HEAD, basis, rows, "as_is")?.state).toBe("unchecked");
  expect(view(HEAD, basis)).toMatchObject({ id: "R1", level: "окно", state: "fulfilled",
    observation: "Одна запись", live: { state: "pass", shot: "shot-1" } });
  expect(requirementProjection(store.port, RUN, "live", { head: HEAD, basis, rows: [{ id: "R1", state: "pass", did: "Открыл", saw: "Пусто" }] })
    ?.view.rows[0]).toMatchObject({ state: "unchecked", reasonText: "В отчёте приёмщика нет снимка окна" });
  expect(requirementProjection(store.port, RUN, "live", { head: HEAD, basis, rows: [{ id: "R1", state: "fail", did: "Нажал", saw: "Ошибка", shot: "shot-2" }] })
    ?.view.rows[0]).toMatchObject({ state: "failed", observation: "Ошибка" });
  expect(requirementProjection(store.port, RUN, "live", { head: HEAD, basis, rows: [{ id: "R1", state: "unchecked", reason: "Нет браузера" }] })
    ?.view.rows[0]).toMatchObject({ state: "unchecked", reasonText: "Нет браузера" });
});

it("связка требует наблюдения настоящего соседа и проверенной команды", () => {
  seed();
  level("связка");
  record(HEAD, 0);
  expect(projected()?.rows[0]).toMatchObject({ state: "unchecked", reasonText: "Нет проверки с настоящим соседом" });
  store.port.run("UPDATE meta SET value=json_set(value, '$.proofs[0].neighbor', 'db') WHERE key=?", [requirementVerdictKey("check-b")]);
  record(HEAD, 0);
  expect(projected()?.rows[0]).toMatchObject({ state: "fulfilled", level: "связка", observation: "Найдена одна запись" });
});

it("для теста связывает команду паспорта по карточке и номеру", () => {
  seed();
  level("тест");
  const candidate = { head: HEAD, exitCode: 0, summary: "Два теста прошли" };
  const shared = { command: "true", source: "Владелец", outcome: "pass", candidate };
  const basis = requirementBasis(store.port, RUN);
  meta(wholeCheckKey(RUN), { runId: RUN, candidateHead: HEAD, basis, outcome: "pass", checks: [], projectCheck: {
    ...shared, sourceRefs: [{ taskId: "foreign", round: 1, commandNo: 1 }],
  } });
  expect(projected()?.rows[0]?.state).toBe("unchecked");
  meta(wholeCheckKey(RUN), { runId: RUN, candidateHead: HEAD, basis, outcome: "pass", checks: [], projectCheck: {
    ...shared, sourceRefs: [{ taskId: "b", round: 1, commandNo: 1 }],
  } });
  expect(projected()?.rows[0]).toMatchObject({ state: "fulfilled", level: "тест", evidence: [
    expect.objectContaining({ kind: "whole_check", criterionId: "project", exitCode: 0 }),
    expect.objectContaining({ kind: "verdict" }),
  ] });
});

it("для уровня тест общего запуска покрывающей карточки достаточно без ручного наблюдения", () => {
  seed();
  level("тест");
  store.port.run("DELETE FROM meta WHERE key=?", [requirementVerdictKey("check-b")]);
  record(HEAD, 0);
  expect(projected()?.rows[0]).toMatchObject({ state: "fulfilled", level: "тест", reason: "command_passed" });
  expect(projected()?.rows[1]).toMatchObject({ state: "unchecked" });
});

it("карточка живой приёмки и её вердикт не меняют основание общей проверки", () => {
  seed();
  record(HEAD, 0);
  addCard("live-check", "final", "verify", { subject: "plan", verdict: "pass" });
  store.port.run("UPDATE pipeline_card SET step=-2 WHERE task_id='live-check'");
  expect(projected()).toMatchObject({ checkedHead: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", counts: { fulfilled: 2, unchecked: 0, failed: 0 } });
});
