import { schemeInspection } from "../src/composition/pipeline-introduction.ts";
import { recordComposedScheme } from "../src/core/orchestration/pipeline/scheme-compose.ts";
import { beginGraphJob, finishGraphJob, nextGraphJob, queueGraph, saveGraph } from "../src/core/storage/code-graph.ts";
import { saveProjectMap } from "../src/core/storage/project-map.ts";
import { supervise } from "../src/core/orchestration/pipeline/watch.ts";
import { reviewMergeDocuments } from "../src/core/orchestration/pipeline/introduction-materials.ts";
import { maskIntroductionReport, parseIntroductionReport, reviewLocations } from "../src/core/orchestration/pipeline/introduction-reports.ts";

import { deleteRequest } from "../src/core/storage/delete-request.ts";
import { contractTransitions } from "../src/composition/planning.ts";
import { runSources } from "../src/core/application/view/pipeline-source.ts";
import { findingPrint, recordReview } from "../src/core/application/review-ideas.ts";
import { knownReviewPrint, dismissReviewIdea } from "../src/core/storage/review-ideas.ts";
import { finding } from "./support/introduction-review-fixture.ts";
import { readIntroductionReports, saveIntroductionReport } from "../src/core/storage/introduction-reports.ts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEPARTMENT_TEMPLATES } from "../src/core/application/permissions/templates.ts";
import { actionSubjects, isPermissionAction } from "../src/core/application/permissions/vocab.ts";
import { readStageBrief } from "../src/core/orchestration/pipeline/brief.ts";
import { drive, type DriverPorts } from "../src/core/orchestration/pipeline/driver.ts";
import { seedBuiltin } from "../src/core/orchestration/pipeline/seed.ts";
import { addCard, readRun } from "../src/core/orchestration/pipeline/store.ts";
import { runMigrations } from "../src/core/storage/migrate.ts";
import { MIGRATION_DEFS } from "../src/core/storage/migrations/index.ts";
import { createUnitOfWork, type Tx } from "../src/core/storage/unit-of-work.ts";
import { seedLaunchWorld } from "./support/launch-world.ts";
import { createTestStorage, type TestStorage } from "./support/sqlite-port.ts";
import { startIntroduction } from "../src/core/orchestration/pipeline/introduction.ts";
import { finishIntroduction, pipelineRunsPort } from "../src/core/orchestration/pipeline/run-port.ts";

const commit = "1234567890123456789012345678901234567890";
const by = { actor: "owner", now: 1_000 };
const inventory = { commit, dirty: true, files: [{ path: "README.md", kind: "text" as const, lines: 50, bytes: 190 }] };
let db: TestStorage;
let uow: ReturnType<typeof createUnitOfWork>;
let ids: number;

function write<T>(act: (tx: Tx) => T): T {
  const result = uow.run(act);
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

beforeEach(() => {
  db = createTestStorage();
  ids = 0;
  expect(runMigrations({ holdBreaking: false, port: db.port, host: db.host, defs: MIGRATION_DEFS, now: () => 0 }).ok).toBe(true);
  uow = createUnitOfWork(db.port, () => null);
  write(tx => {
    tx.run("INSERT INTO project (id, name, created_at, updated_at, created_by) VALUES ('p1', 'Стенд', 1, 1, 'seed')");
    seedLaunchWorld(tx);
    expect(seedBuiltin(tx, {
      catalog: { models: [], unreadable: [] }, templates: DEPARTMENT_TEMPLATES, now: 1, newId: () => `seed-${++ids}`,
      originNodeId: "n1", grantable: action => isPermissionAction(action) && actionSubjects(action).includes("agent"),
    }, "existing-project")).toEqual({ ok: true, outcome: "installed" });
  });
});
afterEach(() => db.close());

function accepted(runId: string, stage: string, key: string | null, plan?: unknown): void {
  write(tx => {
    tx.run(`INSERT INTO task (id, campaign_id, project_id, title, phase, availability, rev, created_at, updated_at, created_by)
      VALUES (?, ?, 'p1', ?, 'accepted', 'runnable', 1, 1, 1, 'pipeline')`, [stage, runId, stage]);
    addCard(tx, { task_id: stage, campaign_id: runId, stage_key: stage, kind: "work", plan_key: key, role: null, label: null,
      what: null, commands: null, subject_task_id: null, step: null, round: 1 }, by);
    if (plan !== undefined) tx.run("UPDATE pipeline_card SET plan_json = ?, plan_round = 1 WHERE task_id = ?", [JSON.stringify(plan), stage]);
  });
}

function ports(record: NonNullable<DriverPorts["introductionRecord"]>): DriverPorts {
  const unused = () => { throw new Error("неожиданный вызов"); };
  return {
    uow, nodeId: "n1", now: () => 2_000, newId: unused, command: unused, machine: async () => undefined, profile: unused,
    caps: () => ({ authors: 4, reviewers: 4 }), turnStates: async () => new Map(),
    branch: { open: unused, workspaceOf: unused, commit: unused, merge: unused, put: unused, changes: unused,
      cardScope: unused, branchOf: unused, ahead: unused, head: unused },
    stopped: () => false, report: error => { throw error; }, refusals: new Map(), running: new Set(), detach: unused,
    core: { call: unused }, readFile: unused, introductionRecord: record,
  };
}

it("перепроверка получает только находки своей части из принятого отчёта, без рассуждений автора", () => {
  const id = write(tx => startIntroduction(tx, { projectId: "p1", options: { commit, map: false, review: true, inventory }, now: 1_000, by: "owner" }, () => undefined));
  accepted(id, "ex-split", null, { ok: true, cards: [{ key: "docs", title: "Документы", what: "", role: null, label: null, after: [], commands: [], paths: ["README.md"] }] });
  accepted(id, "ex-review", "docs");
  accepted(id, "ex-recheck", "docs");
  accepted(id, "review-whole", "whole");
  accepted(id, "recheck-whole", "whole");
  write(tx => {
    tx.run("UPDATE pipeline_card SET stage_key = 'ex-review' WHERE task_id = 'review-whole'");
    tx.run("UPDATE pipeline_card SET stage_key = 'ex-recheck' WHERE task_id = 'recheck-whole'");
    saveIntroductionReport(tx, { taskId: "ex-review", cardRound: 1, planRound: 1,
      report: { findings: [{ ...finding("one"), title: "Нарушение" }], invalidLocations: 0 }, masked: 0 });
    saveIntroductionReport(tx, { taskId: "review-whole", cardRound: 1, planRound: 1,
      report: { findings: [{ ...finding("all"), title: "Связь частей" }], invalidLocations: 0 }, masked: 0 });
  });
  const brief = readStageBrief(db.port, "ex-recheck");
  expect(brief?.reviewFindings).toBe('[{"id":"one","title":"Нарушение","path":"README.md","line":2}]');
  expect(JSON.stringify(brief)).not.toContain("Рассуждение автора");
  expect(JSON.stringify(brief)).not.toContain("ex-review-docs.json");
  expect(readStageBrief(db.port, "recheck-whole")?.reviewFindings).toBe('[{"id":"all","title":"Связь частей","path":"README.md","line":2}]');
});

it("создаёт идеи один раз при повторе закрытия, помнит убранное и допускает новый якорь", () => {
  const { setup, ...options } = reviewWorld();
  const first = setup("blob-one", 1000);
  expect(write(tx => recordReview(tx, { runId: first, projectId: "p1", planRound: 1, now: 1001, by: "owner",
    options: { commit, map: true, review: false }, backlog: options }))).toEqual({ created: 0, repeated: 0 });
  const close = (id: string, fail: boolean) => uow.run(tx => {
    finishIntroduction(tx, { runId: id, projectId: "p1", expectedRev: readRun(tx, id)!.rev, by }, (inside, input) => {
      recordReview(inside, { ...input, backlog: options });
      if (fail) throw new Error("Сбой перед закрытием");
    });
  });
  expect(() => close(first, true)).toThrow("Сбой перед закрытием");
  expect(readRun(db.port, first)?.state).toBe("running");
  expect(db.port.all("SELECT 1 FROM pipeline_run WHERE state = 'backlog'")).toEqual([]);
  expect(close(first, false).ok).toBe(true);
  expect(readRun(db.port, first)?.state).toBe("done");
  const idea = db.port.get<{ id: string }>("SELECT campaign_id AS id FROM pipeline_run WHERE state = 'backlog'")!.id;
  expect(runSources(db.port, [idea])(idea)).toMatchObject({ source: "review", review: { runId: first, cardId: "review-docs-1000" } });
  const retained = db.port.get<{ goal: string }>("SELECT goal FROM campaign WHERE id = ?", [idea])!.goal;
  expect(retained).toContain("Заголовок one");
  expect(retained).toContain("Также об этом месте");
  expect(retained).toContain("Иная формулировка");
  expect(retained).toContain("Гипотеза целого проекта");
  expect(retained).not.toContain("Исправить");
  expect(runSources(db.port, [idea])(idea)).toMatchObject({ reference: expect.stringContaining("Исправить") });
  expect(close(first, false).ok).toBe(true);
  write(tx => dismissReviewIdea(tx, idea, 2000, "owner"));
  expect(write(tx => deleteRequest(tx, first, { now: 2100, actor: "owner" }))).toEqual({ ok: true });
  expect(readIntroductionReports(db.port, first, "ex-review", 1)).toEqual([]);
  expect(runSources(db.port, [idea])(idea)).toMatchObject({ source: "review", review: null });
  const next = setup("blob-one", 3000);
  expect(close(next, false).ok).toBe(true);
  expect(db.port.all("SELECT title FROM campaign ORDER BY id").filter(row => row.title === "Заголовок one")).toHaveLength(1);
  const changed = setup("blob-two", 4000);
  expect(close(changed, false).ok).toBe(true);
  expect(db.port.all("SELECT title FROM campaign WHERE title = 'Заголовок one'")).toEqual([{ title: "Заголовок one" }, { title: "Заголовок one" }]);
});

function reviewWorld() {
  const newId = () => `01930000-0000-7000-8000-${String(++ids).padStart(12, "0")}`;
  write(tx => {
    expect(seedBuiltin(tx, {
      catalog: { models: [], unreadable: [] }, templates: DEPARTMENT_TEMPLATES, now: 1, newId,
      originNodeId: "n1", grantable: action => isPermissionAction(action) && actionSubjects(action).includes("agent"),
    }, "development")).toMatchObject({ ok: true });
  });
  const setup = (blob: string, now: number, inputs?: Record<"docs" | "whole", ReturnType<typeof finding>[]>): string => write(tx => {
    const id = startIntroduction(tx, { projectId: "p1", options: { commit, map: false, review: true, inventory }, now, by: "owner" }, () => undefined);
    const card = (stage: string, key: string | null, task: string) => {
      tx.run("INSERT INTO task (id, campaign_id, project_id, title, phase, availability, rev, created_at, updated_at, created_by) VALUES (?, ?, 'p1', ?, 'accepted', 'runnable', 1, 1, 1, 'pipeline')", [task, id, task]);
      addCard(tx, { task_id: task, campaign_id: id, stage_key: stage, kind: "work", plan_key: key, role: null, label: null,
        what: null, commands: null, subject_task_id: null, step: null, round: 1 }, by);
    };
    card("ex-split", null, "split-" + now);
    tx.run("UPDATE pipeline_card SET plan_json = ?, plan_round = 1 WHERE task_id = ?", [
      JSON.stringify({ ok: true, cards: [{ key: "docs", title: "Документы", what: "", role: null, label: null, after: [], commands: [], paths: ["README.md"] }] }), "split-" + now,
    ]);
    for (const part of ["docs", "whole"] as const) {
      const review = "review-" + part + "-" + now;
      const recheck = "recheck-" + part + "-" + now;
      card("ex-review", part, review);
      card("ex-recheck", part, recheck);
      const findings = inputs?.[part] ?? [part === "docs" ? finding("one") : { ...finding("one"), title: "Иная формулировка", problem: "Гипотеза целого проекта" }];
      const anchors = Object.fromEntries(findings.map(({ id, line }) => [id, { anchor: blob + ":" + line, pathHash: "readme-path" }]));
      saveIntroductionReport(tx, { taskId: review, cardRound: 1, planRound: 1,
        report: { findings, invalidLocations: 0 }, anchors, masked: 0 });
      saveIntroductionReport(tx, { taskId: recheck, cardRound: 1, planRound: 1,
        report: { verdicts: findings.map(({ id }) => ({ id, result: "confirmed", reason: "Код подтверждает" })) }, masked: 0 });
    }
    return id;
  });
  return { setup, nodeId: "n1", runs: pipelineRunsPort, contract: contractTransitions, newId };
}

it("пишет одну идею на причину с местами, описаниями и отпечатками всех участников", () => {
  const { setup, ...backlog } = reviewWorld();
  const doc = { ...finding("doc"), title: "Повтор из документа", line: 2, kind: "data" as const, problem: "Описание документа", blocksWish: 1 };
  const code = { ...finding("code"), title: "Повтор из кода", path: "src/pay.ts", line: 3, problem: "Описание кода", blocksWish: 3 };
  const test = { ...finding("test"), title: "Нет регрессии", path: "tests/pay.test.ts", line: 4, severity: "low" as const, problem: "Описание теста" };
  const other = { ...finding("other"), title: "Другая ошибка", path: "src/pay.ts", line: 5 };
  const runId = setup("body", 1000, { docs: [doc, code], whole: [test, other] });
  accepted(runId, "ex-merge", null);
  const close = (id: string) => write(tx => recordReview(tx, { runId: id, projectId: "p1", planRound: 1, now: 2000, by: "owner",
    options: { commit, map: false, review: true }, backlog }));
  write(tx => saveIntroductionReport(tx, { taskId: "ex-merge", cardRound: 1, planRound: 1, masked: 0,
    report: { groups: [["n1", "n2", "n3"]] } }));
  expect(close(runId)).toEqual({ created: 2, repeated: 2 });
  const ideas = db.port.all<{ id: string; title: string; goal: string }>(
    "SELECT c.id, c.title, c.goal FROM campaign c JOIN pipeline_run r ON r.campaign_id = c.id WHERE r.state = 'backlog' ORDER BY c.title");
  expect(ideas.map(({ title }) => title).sort()).toEqual(["Другая ошибка", "Повтор из кода"]);
  const merged = ideas.find(({ title }) => title === "Повтор из кода")!;
  expect(merged.goal.split("\n").slice(0, 3)).toEqual(["Повтор из кода",
    'Место: "src/pay.ts":3 · 1234567890123456789012345678901234567890', "Важность: средняя · Вид: ошибка · Мешает пожеланию №1"]);
  for (const fragment of ["Также об этой проблеме", '"README.md":2', "Описание документа", '"tests/pay.test.ts":4', "Описание теста"]) {
    expect(merged.goal).toContain(fragment);
  }
  write(tx => dismissReviewIdea(tx, merged.id, 3000, "owner"));
  const duplicate = setup("body", 4000, { docs: [doc, code], whole: [test] });
  expect(close(duplicate)).toEqual({ created: 0, repeated: 3 });
  expect(knownReviewPrint(db.port, "p1", findingPrint("p1", test, { anchor: "body:4", pathHash: "readme-path" }))).toBe(true);
});

it("считает предел по группам и сохраняет длинные описания целиком в справке", () => {
  const { setup, ...backlog } = reviewWorld();
  const members = Array.from({ length: 5 }, (_, i) => ({
    ...finding("alias-" + i), line: i + 1, title: "Место " + i,
    problem: ("Причина " + i + " ").repeat(120), effect: ("Последствие " + i + " ").repeat(60),
    evidence: ("Подтверждение " + i + " ").repeat(80), fix: ("Исправление " + i + " ").repeat(80),
  }));
  const others = Array.from({ length: 39 }, (_, i) => ({ ...finding("other-" + i), line: i + 10 }));
  const id = setup("body", 1000, { docs: [...members, ...others], whole: [] });
  accepted(id, "ex-merge", null);
  write(tx => saveIntroductionReport(tx, { taskId: "ex-merge", cardRound: 1, planRound: 1, masked: 0,
    report: { groups: [["n1", "n2", "n3", "n4", "n5"]] } }));
  expect(write(tx => recordReview(tx, { runId: id, projectId: "p1", planRound: 1, now: 2000, by: "owner",
    options: { commit, map: false, review: true }, backlog }))).toEqual({ created: 40, repeated: 4 });
  expect(db.port.all("SELECT title FROM campaign WHERE title LIKE 'Ещё из ревью%' OR title IN ('Место 1','Место 2','Место 3','Место 4')"))
    .toEqual([]);
  const idea = db.port.get<{ id: string; goal: string }>("SELECT id, goal FROM campaign WHERE title = 'Место 0'")!;
  expect(idea.goal).toContain(members[0]!.problem);
  const source = runSources(db.port, [idea.id])(idea.id);
  const reference = source?.source === "review" ? source.reference : undefined;
  expect(reference).toContain("Также об этой проблеме");
  for (const member of members.slice(1)) {
    expect(reference).toContain(member.problem);
    expect(reference).toContain(member.effect);
    expect(reference).toContain(member.evidence);
    expect(reference).toContain(member.fix);
  }
});

it("одна подтверждённая находка проходит до бэклога без карточки сведения", async () => {
  const { setup, ...backlog } = reviewWorld();
  const id = setup("body", 1000, { docs: [finding("one")], whole: [] });
  await drive(ports((tx, input) => recordReview(tx, { ...input, backlog })), id);
  expect(readRun(db.port, id)).toMatchObject({ state: "done", wait_reason: null });
  expect(db.port.all("SELECT task_id FROM pipeline_card WHERE stage_key = 'ex-merge'")).toEqual([]);
  expect(db.port.all("SELECT c.title FROM campaign c JOIN pipeline_run r ON r.campaign_id = c.id WHERE r.state = 'backlog'"))
    .toEqual([{ title: "Заголовок one" }]);
});

it("при отказе создать карточку сведения сразу пишет подтверждённые находки", async () => {
  const { setup, ...backlog } = reviewWorld();
  const id = setup("body", 1000, { docs: [finding("one"), { ...finding("two"), line: 3 }], whole: [] });
  const command = vi.fn<DriverPorts["command"]>().mockResolvedValue({ ok: false, code: "task_create_refused" });
  await drive({ ...ports((tx, input) => recordReview(tx, { ...input, backlog })), command }, id);
  expect(command.mock.calls.map(([call]) => [call.name, call.payload])).toEqual([["task.create", { title: "Сведение повторов" }]]);
  expect(readRun(db.port, id)).toMatchObject({ state: "done", wait_reason: null });
  expect(db.port.all("SELECT c.title FROM campaign c JOIN pipeline_run r ON r.campaign_id = c.id WHERE r.state = 'backlog' ORDER BY title"))
    .toEqual([{ title: "Заголовок one" }, { title: "Заголовок two" }]);
});

it.each([false, true])("при конкурирующей записи (убрана: %s) сохраняет новую критичную находку", (dismissed) => {
  const { setup, ...backlog } = reviewWorld();
  const old = { ...finding("old"), severity: "low" as const, blocksWish: 1 };
  const fresh = { ...finding("fresh"), title: "Новая критичная", path: "src/pay.ts", line: 3, severity: "critical" as const,
    problem: "Критичное описание", effect: "Критичное последствие", fix: "Отдельный совет" };
  const first = setup("body", 1000, { docs: [old], whole: [] });
  const second = setup("body", 2000, { docs: [old, fresh], whole: [] });
  accepted(second, "ex-merge", null);
  write(tx => saveIntroductionReport(tx, { taskId: "ex-merge", cardRound: 1, planRound: 1, masked: 0, report: { groups: [["n1", "n2"]] } }));
  const close = (runId: string) => write(tx => recordReview(tx, { runId, projectId: "p1", planRound: 1, now: 3000, by: "owner",
    options: { commit, map: false, review: true }, backlog }));
  expect(close(first)).toEqual({ created: 1, repeated: 0 });
  const previous = db.port.get<{ id: string }>("SELECT id FROM campaign WHERE title = 'Мелочи из ревью · Документы'")!.id;
  write(tx => {
    tx.run("UPDATE campaign SET title = 'Заголовок владельца', goal = 'Текст владельца' WHERE id = ?", [previous]);
    if (dismissed) {
      dismissReviewIdea(tx, previous, 3050, "owner");
      tx.run("UPDATE campaign SET state = 'cancelled' WHERE id = ?", [previous]);
      tx.run("UPDATE pipeline_run SET state = 'stopped' WHERE campaign_id = ?", [previous]);
    }
  });
  const snapshot = () => ({
    old: db.port.get("SELECT title, goal, state FROM campaign WHERE id = ?", [previous]),
    meta: db.port.get("SELECT value FROM meta WHERE key = ?", ["review-idea:" + previous]),
  });
  const before = snapshot();
  expect(close(second)).toEqual({ created: 1, repeated: 1 });
  expect(snapshot()).toEqual(before);
  const added = db.port.get<{ id: string; goal: string }>("SELECT id, goal FROM campaign WHERE title = 'Новая критичная'")!;
  expect(added.goal).toBe([
    "Новая критичная", 'Место: "src/pay.ts":3 · 1234567890123456789012345678901234567890',
    "Важность: критичная · Вид: ошибка", "Проблема: Критичное описание", "Последствие: Критичное последствие",
    "Доказательство: Рассуждение автора", "Связано с: Заголовок владельца",
  ].join("\n"));
  expect(runSources(db.port, [added.id])(added.id)).toMatchObject({
    reference: 'Совет к находке «Новая критичная» ("src/pay.ts":3)\nОтдельный совет',
  });
  const third = setup("body", 4000, { docs: [old, fresh], whole: [] });
  expect(close(third)).toEqual({ created: 0, repeated: 2 });
});

it("при полном удалении записи освобождает все её отпечатки, сохраняя остальные отпечатки проекта", () => {
  const { setup, ...backlog } = reviewWorld();
  const first = { ...finding("one"), title: "Первая причина", line: 2 };
  const duplicate = { ...finding("two"), title: "То же место из теста", line: 3 };
  const unrelated = { ...finding("three"), title: "Другая причина", line: 4 };
  const id = setup("body", 1000, { docs: [first, duplicate, unrelated], whole: [] });
  accepted(id, "ex-merge", null);
  write(tx => saveIntroductionReport(tx, { taskId: "ex-merge", cardRound: 1, planRound: 1, masked: 0, report: { groups: [["n1", "n2"]] } }));
  const close = (runId: string) => write(tx => finishIntroduction(tx, { runId, projectId: "p1", expectedRev: readRun(tx, runId)!.rev, by },
    (inside, input) => recordReview(inside, { ...input, backlog })));
  const ideaOf = (title: string) => db.port.get<{ id: string }>("SELECT id FROM campaign WHERE title = ?", [title])!.id;
  const known = (item: ReturnType<typeof finding>) =>
    knownReviewPrint(db.port, "p1", findingPrint("p1", item, { anchor: "body:" + item.line, pathHash: "readme-path" }));
  close(id);
  expect([known(first), known(duplicate), known(unrelated)]).toEqual([true, true, true]);
  expect(write(tx => deleteRequest(tx, id, { now: 2100, actor: "owner" }))).toEqual({ ok: true });
  expect([known(first), known(duplicate), known(unrelated)]).toEqual([true, true, true]);
  const idea = ideaOf("Первая причина");
  write(tx => {
    dismissReviewIdea(tx, idea, 2200, "owner");
    pipelineRunsPort.stop(tx, idea, { now: 2200, actor: "owner" });
  });
  expect(write(tx => deleteRequest(tx, idea, { now: 2300, actor: "owner" }))).toEqual({ ok: true });
  expect(db.port.get("SELECT key FROM meta WHERE key = ?", ["review-idea:" + idea])).toBeUndefined();
  expect([known(first), known(duplicate), known(unrelated)]).toEqual([false, false, true]);
  const next = setup("body", 3000, { docs: [first, duplicate, unrelated], whole: [] });
  close(next);
  expect(db.port.all("SELECT c.title FROM campaign c JOIN pipeline_run r ON r.campaign_id = c.id WHERE r.state = 'backlog' ORDER BY title"))
    .toEqual([{ title: "Другая причина" }, { title: "Первая причина" }, { title: "То же место из теста" }]);
});

it("пишет отдельную связанную запись, если после исключения повтора осталась мелочь", () => {
  const { setup, ...backlog } = reviewWorld();
  const old = finding("old");
  const fresh = { ...finding("fresh"), title: "Новая мелочь", line: 3, severity: "low" as const };
  const unrelated = { ...fresh, id: "unrelated", title: "Другая мелочь", line: 4 };
  const first = setup("body", 1000, { docs: [old], whole: [] });
  const second = setup("body", 2000, { docs: [old, fresh, unrelated], whole: [] });
  accepted(second, "ex-merge", null);
  write(tx => saveIntroductionReport(tx, { taskId: "ex-merge", cardRound: 1, planRound: 1, masked: 0, report: { groups: [["n1", "n2"]] } }));
  const close = (runId: string) => write(tx => recordReview(tx, { runId, projectId: "p1", planRound: 1, now: 3000, by: "owner",
    options: { commit, map: false, review: true }, backlog }));
  expect(close(first)).toEqual({ created: 1, repeated: 0 });
  expect(close(second)).toEqual({ created: 2, repeated: 1 });
  expect(db.port.all("SELECT c.title FROM campaign c JOIN pipeline_run r ON r.campaign_id = c.id WHERE r.state = 'backlog' ORDER BY title"))
    .toEqual([{ title: "Заголовок old" }, { title: "Мелочи из ревью · Документы" }, { title: "Новая мелочь" }]);
  expect(db.port.get<{ goal: string }>("SELECT goal FROM campaign WHERE title = 'Новая мелочь'")?.goal).toContain("Связано с: Заголовок old");
});

it("сведение отбрасывает чужие id и оставляет повтор в первой группе", () => {
  expect(parseIntroductionReport("ex-merge", { kind: "text", text: '{"groups":[["n1","unknown","n1","n2"],["n2","n3"],["n4","n5"]]}' },
    { parts: [], partKey: null, excluded: [], prior: ["n1","n2","n3","n4"], wishCount: 0 }))
    .toEqual({ ok: true, report: { groups: [["n1", "n2"]] } });
});

describe("приём сданного отчёта знакомства", () => {
  const submitted = "aaaaabbbbbcccccdddddeeeeefffff0000011111";
  const machine = { hostId: "h1", head: "bbbbbaaaaa0000011111fffffeeeeedddddccccc", repository: "/проект" };

  function submissionPorts(): DriverPorts {
    const base = ports(vi.fn());
    return { ...base, newId: () => `01930000-0000-7000-8000-${String(++ids).padStart(12, "0")}`,
      branch: { ...base.branch, cardScope: async () => ({ ok: true, value: [] }), head: async () => ({ ok: true, value: submitted }) } };
  }

  function work(stage: string, key: string | null, returns = 0, path = "README.md"): string {
    const id = write(tx => startIntroduction(tx, { projectId: "p1",
      options: { commit, map: stage === "ex-map" || stage === "ex-read", review: true, inventory: { ...inventory, files: [{ ...inventory.files[0]!, path }] } }, now: 1_000, by: "owner" }, () => undefined));
    accepted(id, "ex-split", null, { ok: true, cards: [{ key: "docs", title: "Документы", what: "", role: null, label: null, after: [], commands: [], paths: [path] }] });
    if (stage === "ex-map") accepted(id, "ex-read", "docs");
    if (stage === "ex-recheck") {
      accepted(id, "ex-review", "docs");
      accepted(id, "review-whole", "whole");
      write(tx => {
        tx.run("UPDATE pipeline_card SET stage_key = 'ex-review' WHERE task_id = 'review-whole'");
        saveIntroductionReport(tx, { taskId: "ex-review", cardRound: 1, planRound: 1, masked: 0,
          report: { findings: [finding("one"), finding("two")] } });
      });
    }
    accepted(id, stage, key);
    if (stage === "ex-review" || stage === "ex-recheck") {
      accepted(id, "whole-other", "whole");
      write(tx => tx.run("UPDATE pipeline_card SET stage_key = ? WHERE task_id = 'whole-other'", [stage]));
    }
    write(tx => {
      tx.run("UPDATE pipeline_run SET stage_key = ? WHERE campaign_id = ?", [stage, id]);
      tx.run("UPDATE task SET phase = 'review' WHERE id = ?", [stage]);
      tx.run("UPDATE pipeline_card SET head_commit = ?, returns = ? WHERE task_id = ?", [submitted, returns, stage]);
    });
    return id;
  }

  it.each([["ex-read", "docs"], ["ex-map", null], ["ex-review", "docs"], ["ex-recheck", "docs"]] as const)(
    "%s возвращает карточку с именем поля и не сливает негодный отчёт",
    async (stage, part) => {
      const id = work(stage, part);
      const base = submissionPorts();
      const merge = vi.fn();
      const command = vi.fn<DriverPorts["command"]>().mockResolvedValue({ ok: true, refs: [] });
      const readBlob = vi.fn<NonNullable<DriverPorts["readBlob"]>>().mockResolvedValue({ kind: "text", text: "[]" });
      await drive({ ...base, command, machine: async () => machine, readBlob, branch: { ...base.branch, merge } }, id);
      const file = part === null ? "map.json" : stage + "-docs.json";
      expect(readBlob).toHaveBeenCalledWith(machine, "aaaaabbbbbcccccdddddeeeeefffff0000011111", "docs/imperium/" + id + "/" + file);
      expect(command.mock.calls.map(([call]) => [call.name, call.payload])).toEqual([["review.reject", {
        comment: stage === "ex-read" || stage === "ex-map" ? "Исправь поле отчёта: $ — нужен один JSON-объект"
          : "Исправь поле отчёта: $ — поле пропущено или другого типа, нужен object", pipeline_return: { round: 1, cause: { reason: "introduction_report", kind: "field" } },
      }]]);
      expect(merge).toHaveBeenCalledTimes(0);
    },
  );

  it("передаёт в ветку только подтверждённые свежие поля и принимает группы по номерам файла", async () => {
    const { setup, ...backlog } = reviewWorld();
    const old = finding("old");
    const kept = { ...finding("doc"), problem: "В отчёте уже скрыто [redacted]", line: 3, kind: "data" as const };
    const source = { ...finding("code"), path: "src/pay.ts", line: 4, title: "Списание", problem: "Одна причина" };
    const refuted = { ...finding("wrong"), line: 5 };
    const first = setup("body", 1000, { docs: [old], whole: [] });
    write(tx => recordReview(tx, { runId: first, projectId: "p1", planRound: 1, now: 1001, by: "owner",
      options: { commit, map: false, review: true }, backlog }));
    const id = setup("body", 2000, { docs: [old, kept, refuted], whole: [source] });
    accepted(id, "ex-merge", null);
    write(tx => {
      saveIntroductionReport(tx, { taskId: "recheck-docs-2000", cardRound: 1, planRound: 1, masked: 0, report: {
        verdicts: [
          { id: "old", result: "confirmed" }, { id: "doc", result: "confirmed" }, { id: "wrong", result: "refuted" },
        ],
      } });
      tx.run("INSERT INTO assignment (id, task_id, profile_revision_id, assignee_node_id, assignee_host_id, authority_json, state, created_at, updated_at, created_by) VALUES ('as-merge', 'ex-merge', 'pr1', 'n1', 'h1', '{}', 'offered', 1, 1, 'seed')");
      tx.run("UPDATE task SET phase = 'ready', current_assignment_id = 'as-merge' WHERE id = 'ex-merge'");
    });
    const base = submissionPorts();
    const put = vi.fn<DriverPorts["branch"]["put"]>().mockResolvedValue({ ok: true, value: { head: submitted } });
    const open = vi.fn<DriverPorts["branch"]["open"]>().mockResolvedValue({ ok: true, value: { head: commit, branch: "imperium/run", created: false } });
    const readBlob = vi.fn<NonNullable<DriverPorts["readBlob"]>>().mockResolvedValue({ kind: "text", text: '{"groups":[["n1","n4","n2"]]}' });
    const command = vi.fn<DriverPorts["command"]>().mockImplementation(async ({ name }) => {
      if (name === "task.accept") write(tx => tx.run("UPDATE task SET phase = 'accepted' WHERE id = 'ex-merge'"));
      return { ok: true, refs: [] };
    });
    const driver: DriverPorts = { ...base, command, machine: async () => machine, readBlob, branch: { ...base.branch, open, put,
      merge: async () => ({ ok: true, value: { outcome: "merged", head: submitted } }) }, introductionRecord: (tx, input) => recordReview(tx, { ...input, backlog }) };
    await drive(driver, id);
    const brief = readStageBrief(db.port, "ex-merge");
    expect(brief).toMatchObject({ heading: "Сведение повторов", materials: [`docs/imperium/${id}/merge-input-1.json`],
      output: `docs/imperium/${id}/merge.json`, quotedPaths: true });
    expect(brief?.duties).toContain("Недостающий тест на конкретную ошибку включи в группу ошибки. Общий пробел в тестах оставь отдельно.");
    expect(put.mock.calls.map(([, path, text]) => [path, JSON.parse(text)])).toEqual([[`docs/imperium/${id}/merge-input-1.json`, [
      { id: "n1", part: "docs", path: "README.md", line: 3, severity: "medium", kind: "data", title: "Заголовок doc", problem: "В отчёте уже скрыто [redacted]" },
      { id: "n2", part: "whole", path: "src/pay.ts", line: 4, severity: "medium", kind: "bug", title: "Списание", problem: "Одна причина" },
    ]]]);
    write(tx => {
      tx.run("UPDATE task SET phase = 'review' WHERE id = 'ex-merge'");
      tx.run("UPDATE pipeline_card SET head_commit = ? WHERE task_id = 'ex-merge'", [submitted]);
    });
    await drive(driver, id);
    await drive(driver, id);
    await drive(driver, id);
    expect(readBlob).toHaveBeenCalledWith(machine, "aaaaabbbbbcccccdddddeeeeefffff0000011111", `docs/imperium/${id}/merge.json`);
    expect(readIntroductionReports(db.port, id, "ex-merge", 1)).toEqual([{ partKey: null, report: { groups: [["n2", "n3"]] } }]);
    expect(readRun(db.port, id)?.state).toBe("done");
    expect(db.port.all("SELECT title FROM campaign c JOIN pipeline_run r ON r.campaign_id = c.id WHERE r.state = 'backlog' ORDER BY title"))
      .toEqual([{ title: "Заголовок old" }, { title: "Списание" }]);
  });

  it("скрывает значения всех полей файла сведения, сохраняя номера для отчёта", async () => {
    const fake = "ghp_" + "Z".repeat(36);
    const { setup, ...backlog } = reviewWorld();
    const id = setup("body", 2000, { docs: [
      { ...finding("doc"), path: "private/" + fake + "/file.ts", title: "Заголовок " + fake, problem: "Данные " + fake },
      { ...finding("two"), line: 3, path: "src/pay.ts", title: "Второй заголовок", problem: "Второе описание" },
    ], whole: [] });
    accepted(id, "ex-merge", null);
    write(tx => {
      tx.run("UPDATE pipeline_card SET plan_key = ? WHERE task_id IN ('review-docs-2000','recheck-docs-2000')", [fake]);
      tx.run("INSERT INTO assignment (id, task_id, profile_revision_id, assignee_node_id, assignee_host_id, authority_json, state, created_at, updated_at, created_by) VALUES ('as-merge', 'ex-merge', 'pr1', 'n1', 'h1', '{}', 'offered', 1, 1, 'seed')");
      tx.run("UPDATE task SET phase = 'ready', current_assignment_id = 'as-merge' WHERE id = 'ex-merge'");
    });
    const base = submissionPorts();
    const put = vi.fn<DriverPorts["branch"]["put"]>().mockResolvedValue({ ok: true, value: { head: submitted } });
    const open = vi.fn<DriverPorts["branch"]["open"]>().mockResolvedValue({ ok: true, value: { head: commit, branch: "imperium/run", created: false } });
    const driver: DriverPorts = {
      ...base, machine: async () => machine,
      command: async ({ name }) => {
        if (name === "task.accept") write(tx => tx.run("UPDATE task SET phase = 'accepted' WHERE id = 'ex-merge'"));
        return { ok: true, refs: [] };
      },
      readBlob: async () => ({ kind: "text", text: '{"groups":[["n1","n2"]]}' }),
      branch: { ...base.branch, open, put, merge: async () => ({ ok: true, value: { outcome: "merged", head: submitted } }) },
      introductionRecord: (tx, input) => recordReview(tx, { ...input, backlog }),
    };
    // После перепроверки сохранены строки из прежнего снимка, включая ключ части.
    const material = reviewMergeDocuments(db.port, id, 1, { task_id: "ex-merge", round: 1 });
    expect(material?.map(({ path, text }) => [path, JSON.parse(text)])).toEqual([["docs/imperium/{run}/merge-input-1.json", [
      { id: "n1", part: "[redacted]", path: "private", line: 2, severity: "medium", kind: "bug", title: "Заголовок [redacted]", problem: "Данные [redacted]" },
      { id: "n2", part: "[redacted]", path: "src/pay.ts", line: 3, severity: "medium", kind: "bug", title: "Второй заголовок", problem: "Второе описание" },
    ]]]);
    write(tx => {
      // Драйвер проходит все части действующей разметки.
      const card = tx.get<{ plan_json: string }>("SELECT plan_json FROM pipeline_card WHERE task_id = 'split-2000'")!;
      const plan = JSON.parse(card.plan_json);
      plan.cards[0].key = fake;
      tx.run("UPDATE pipeline_card SET plan_json = ? WHERE task_id = 'split-2000'", [JSON.stringify(plan)]);
    });
    await drive(driver, id);
    expect(put).toHaveBeenCalledTimes(1);
    expect(put.mock.calls[0]?.[2]).not.toContain(fake);
    write(tx => {
      tx.run("UPDATE task SET phase = 'review' WHERE id = 'ex-merge'");
      tx.run("UPDATE pipeline_card SET head_commit = ? WHERE task_id = 'ex-merge'", [submitted]);
    });
    await drive(driver, id);
    await drive(driver, id);
    expect(readIntroductionReports(db.port, id, "ex-merge", 1)).toEqual([{ partKey: null, report: { groups: [["n1","n2"]] } }]);
  });

  it.each(["protected_paths", "scope_protected", "asked_round", "file_unavailable", "deadline"] as const)(
    "после %s сведение отменяется без вопроса, находки доходят до бэклога", async (reason) => {
      const { setup, ...backlog } = reviewWorld();
      const id = setup("body", 1000, { docs: [finding("one"), { ...finding("two"), line: 3 }], whole: [] });
      accepted(id, "ex-merge", null);
      write(tx => {
        tx.run("UPDATE pipeline_run SET stage_key = 'ex-merge' WHERE campaign_id = ?", [id]);
        tx.run("UPDATE task SET phase = 'review' WHERE id = 'ex-merge'");
        tx.run("UPDATE pipeline_card SET head_commit = ? WHERE task_id = 'ex-merge'", [submitted]);
        if (reason === "asked_round") tx.run("UPDATE pipeline_card SET asked_round = 1, wait_reason = 'protected_paths', wait_params_json = '{}', wait_since = 1900 WHERE task_id = 'ex-merge'");
        if (reason === "deadline") tx.run("UPDATE pipeline_run SET deadline_at = 1999 WHERE campaign_id = ?", [id]);
      });
      const base = submissionPorts();
      const merge = vi.fn<DriverPorts["branch"]["merge"]>().mockResolvedValue({
        ok: true, value: { outcome: "protected_paths", files: [`docs/imperium/${id}/plan.json`], head: commit },
      });
      const command = vi.fn<DriverPorts["command"]>().mockResolvedValue({ ok: true, refs: [] });
      const driver: DriverPorts = { ...base, machine: async () => machine, command,
        readBlob: async () => reason === "file_unavailable" ? undefined : { kind: "text", text: '{"groups":[]}' },
        branch: { ...base.branch, merge, cardScope: reason === "scope_protected"
          ? async () => ({ ok: true, value: [{ path: ".bb/imperium-quality.json", previous: null, lines: 1, kind: "source" }] })
          : base.branch.cardScope }, introductionRecord: (tx, input) => recordReview(tx, { ...input, backlog }) };
      await drive(driver, id);
      expect(readRun(db.port, id)).toMatchObject({ state: "running", wait_reason: null });
      expect(db.port.get("SELECT wait_reason FROM pipeline_card WHERE task_id = 'ex-merge'")).toEqual({ wait_reason: null });
      expect(db.port.get("SELECT phase FROM task WHERE id = 'ex-merge'")).toEqual({ phase: "cancelled" });
      await drive(driver, id);
      expect(readRun(db.port, id)).toMatchObject({ state: "done", wait_reason: null });
      expect(readIntroductionReports(db.port, id, "ex-merge", 1)).toEqual([]);
      expect(command).toHaveBeenCalledTimes(0);
      if (reason === "protected_paths") expect(merge).toHaveBeenCalledWith(
        { hostId: "h1", repository: "/проект", request: id }, "aaaaabbbbbcccccdddddeeeeefffff0000011111", {
          discussion: { requiredFile: `docs/imperium/${id}/merge.json` },
          protection: { protectedPaths: [`docs/imperium/${id}`], allowedPaths: [`docs/imperium/${id}/merge.json`] },
        });
      else expect(merge).toHaveBeenCalledTimes(0);
      expect(db.port.all("SELECT title FROM campaign c JOIN pipeline_run r ON r.campaign_id = c.id WHERE r.state = 'backlog' ORDER BY title"))
        .toEqual([{ title: "Заголовок one" }, { title: "Заголовок two" }]);
    });

  it.each(["thread_gone", "budget-exceeded"] as const)("надзор снимает сведение при %s без вопроса и перепуска", async failure => {
    const { setup, ...backlog } = reviewWorld();
    const id = setup("body", 1000, { docs: [finding("one"), { ...finding("two"), line: 3 }], whole: [] });
    accepted(id, "ex-merge", null);
    write(tx => {
      tx.run("UPDATE pipeline_run SET stage_key = 'ex-merge' WHERE campaign_id = ?", [id]);
      tx.run("INSERT INTO assignment (id, task_id, profile_revision_id, assignee_node_id, assignee_host_id, authority_json, state, epoch, created_at, updated_at, created_by) VALUES ('as-merge', 'ex-merge', 'pr1', 'n1', 'h1', '{}', 'active', 1, 1, 1, 'seed')");
      tx.run("INSERT INTO execution_attempt (id, task_id, assignment_id, attempt_no, node_id, host_id, fence_epoch, fence_attempt, execution_state, thread_id, provider_id, created_at, updated_at, created_by) VALUES ('at-merge', 'ex-merge', 'as-merge', 1, 'n1', 'h1', 1, 1, 'running', 'th-merge', 'claude-code', 1, 1, 'seed')");
      tx.run("UPDATE task SET phase = 'work', current_assignment_id = 'as-merge', current_attempt_id = 'at-merge' WHERE id = 'ex-merge'");
    });
    const base = submissionPorts();
    await supervise({ ...base, pin: () => undefined, lastText: async () => undefined, thread: async () =>
      failure === "thread_gone" ? { status: "gone", asking: false } : { status: "failed", asking: false, failure } }, id);
    expect(db.port.get("SELECT phase FROM task WHERE id = 'ex-merge'")).toEqual({ phase: "cancelled" });
    expect(db.port.get("SELECT wait_reason FROM pipeline_card WHERE task_id = 'ex-merge'")).toEqual({ wait_reason: null });
    await drive({ ...base, introductionRecord: (tx, input) => recordReview(tx, { ...input, backlog }) }, id);
    expect(readRun(db.port, id)).toMatchObject({ state: "done", wait_reason: null });
  });

  it("после исчерпания возвратов сведения закрывает заявку без вопроса и с записями", async () => {
    const { setup, ...backlog } = reviewWorld();
    const id = setup("body", 1000, { docs: [finding("one"), { ...finding("two"), line: 3 }], whole: [] });
    accepted(id, "ex-merge", null);
    write(tx => {
      tx.run("UPDATE pipeline_run SET stage_key = 'ex-merge' WHERE campaign_id = ?", [id]);
      tx.run("UPDATE task SET phase = 'review' WHERE id = 'ex-merge'");
      tx.run("UPDATE pipeline_card SET head_commit = ?, returns = 2 WHERE task_id = 'ex-merge'", [submitted]);
    });
    const base = submissionPorts();
    const merge = vi.fn();
    const driver: DriverPorts = { ...base, machine: async () => machine,
      readBlob: async () => ({ kind: "text", text: "[]" }), branch: { ...base.branch, merge },
      introductionRecord: (tx, input) => recordReview(tx, { ...input, backlog }) };
    await drive(driver, id);
    expect(db.port.get("SELECT phase FROM task WHERE id = 'ex-merge'")).toEqual({ phase: "cancelled" });
    await drive(driver, id);
    expect(readRun(db.port, id)).toMatchObject({ state: "done", wait_reason: null });
    expect(db.port.all("SELECT title FROM campaign c JOIN pipeline_run r ON r.campaign_id = c.id WHERE r.state = 'backlog' ORDER BY title"))
      .toEqual([{ title: "Заголовок one" }, { title: "Заголовок two" }]);
    expect(merge).toHaveBeenCalledTimes(0);
  });

  it("на пределе возвратов запоминает имя поля в вопросе владельцу", async () => {
    const id = work("ex-review", "docs", 2);
    const base = submissionPorts();
    const report = { findings: [{ ...finding("one"), part: undefined, severity: "unknown" }] };
    await drive({ ...base, machine: async () => machine, readBlob: async () => ({ kind: "text", text: JSON.stringify(report) }) }, id);
    expect(db.port.get("SELECT wait_reason,wait_params_json FROM pipeline_card WHERE task_id='ex-review'")).toMatchObject({
      wait_reason: "returns_exceeded", wait_params_json: expect.stringContaining("Исправь поле отчёта: findings.0.severity"),
    });
  });

  it("сверяет строки с закреплённым коммитом, маскирует отчёт и хранит счётчик неверных мест", async () => {
    const id = work("ex-review", "docs");
    const actual = { ...finding("ok"), part: undefined, evidence: "Найден " + "ghp_" + "Z".repeat(36) };
    const report = { findings: [actual, { ...actual, id: "absent", path: "other.ts" }, { ...actual, id: "off", line: 3 }] };
    const base = submissionPorts();
    const readBlob = vi.fn<NonNullable<DriverPorts["readBlob"]>>().mockImplementation(async (_where, sha) =>
      ({ kind: "text", text: sha === commit ? "Одна\nДве\n" : JSON.stringify(report) }));
    const command: DriverPorts["command"] = async request => {
      expect(request.name).toBe("task.accept");
      write(tx => tx.run("UPDATE task SET phase = 'accepted' WHERE id = 'ex-review'"));
      return { ok: true, refs: [] };
    };
    const driver: DriverPorts = {
      ...base, command, machine: async () => machine, readBlob,
      branch: { ...base.branch, merge: async () => ({ ok: true, value: { outcome: "merged", head: submitted } }) },
    };
    await drive(driver, id);
    expect(readIntroductionReports(db.port, id, "ex-review", 1)).toEqual([]);
    await drive(driver, id);
    expect(readBlob.mock.calls.map(([, sha, path]) => [sha, path])).toEqual([
      ["aaaaabbbbbcccccdddddeeeeefffff0000011111", "docs/imperium/" + id + "/ex-review-docs.json"],
      ["1234567890123456789012345678901234567890", "README.md"],
    ]);
    expect(readIntroductionReports(db.port, id, "ex-review", 1)).toEqual([{ partKey: "docs", report: {
      findings: [{ id: "ok", title: "Заголовок ok", problem: "Гипотеза автора", effect: "Эффект", path: "README.md", line: 2,
        severity: "medium", kind: "bug", evidence: "Найден [redacted]", fix: "Исправить", blocksWish: null }], invalidLocations: 2,
    } }]);
    expect(readIntroductionReports(db.port, id, "ex-review", 2)).toEqual([]);
    // Считается всё скрытое в сданном отчёте, вместе с двумя отброшенными находками.
    expect(db.port.get<{ n: number }>("SELECT json_extract(plan_json,'$.masked') AS n FROM pipeline_card WHERE task_id='ex-review'")).toEqual({ n: 3 });
  });

  it("оставляет находку в отчёте и поручении, скрыв имя файла с секретом", async () => {
    const fake = "ghp_" + "Z".repeat(36);
    const path = "src/доки/" + fake + ".ts";
    const id = work("ex-review", "docs", 0, path);
    const base = submissionPorts();
    const report = { findings: [{ ...finding("f"), part: undefined, path, title: "Найдено " + fake }] };
    const driver: DriverPorts = {
      ...base, machine: async () => machine,
      readBlob: async (_where, sha) => ({ kind: "text", text: sha === commit ? "start()\nreturn nil\nend()" : JSON.stringify(report) }),
      branch: { ...base.branch, merge: async () => ({ ok: true, value: { outcome: "merged", head: submitted } }) },
      command: async request => {
        expect(request.name).toBe("task.accept");
        write(tx => tx.run("UPDATE task SET phase = 'accepted' WHERE id = 'ex-review'"));
        return { ok: true, refs: [] };
      },
    };
    await drive(driver, id);
    await drive(driver, id);
    accepted(id, "ex-recheck", "docs");
    expect(readIntroductionReports(db.port, id, "ex-review", 1)).toMatchObject([{ partKey: "docs", report: {
      findings: [{ id: "f", path: "src/доки", line: 2, title: "Найдено [redacted]" }], invalidLocations: 0,
    } }]);
    const brief = readStageBrief(db.port, "ex-recheck");
    expect(brief?.reviewFindings).toBe('[{"id":"f","title":"Найдено [redacted]","path":"src/доки","line":2}]');
    expect(JSON.stringify(brief)).not.toContain(fake);
  });

  it("помечает пропуск как unknown и принимает опровергнутую находку", async () => {
    const id = work("ex-recheck", "docs");
    const base = submissionPorts();
    const readBlob: NonNullable<DriverPorts["readBlob"]> = async () => ({
      kind: "text", text: '{"verdicts":[{"id":"one","result":"refuted","reason":"Гипотеза опровергнута"}]}',
    });
    const driver: DriverPorts = {
      ...base, machine: async () => machine, readBlob,
      branch: { ...base.branch, merge: async () => ({ ok: true, value: { outcome: "already", head: submitted } }) },
      command: async request => {
        expect(request.name).toBe("task.accept");
        write(tx => tx.run("UPDATE task SET phase = 'accepted' WHERE id = 'ex-recheck'"));
        return { ok: true, refs: [] };
      },
    };
    await drive(driver, id);
    await drive(driver, id);
    expect(readIntroductionReports(db.port, id, "ex-recheck", 1)).toEqual([{ partKey: "docs", report: { verdicts: [
      { id: "one", result: "refuted", reason: "Гипотеза опровергнута" },
      { id: "two", result: "unknown", reason: "Ответ отсутствует." },
    ] } }]);
  });
});

it("различает одинаковые строки по ближайшим непустым соседям и игнорирует правку в другой части файла", async () => {
  const findings = [finding("first"), { ...finding("second"), line: 6 }];
  const place = async (tail: string, middle = "one()") => reviewLocations({ findings }, {
    parts: [{ key: "docs", title: "Документы", paths: ["README.md"], what: "", role: null, label: null, after: [], commands: [] }],
    partKey: "docs", excluded: [], wishCount: 0, prior: undefined,
  }, inventory, async () => ({ kind: "text", text: "  " + middle + "\nreturn nil\n\nnext()\nother()\nreturn nil\n\nend()\n" + tail }));
  const original = (await place("tail1()"))!.anchors;
  expect(Object.keys(original)).toEqual(["first", "second"]);
  expect(new Set(Object.values(original).map(place => place.anchor)).size).toBe(2);
  expect((await place("tail2()"))!.anchors).toEqual(original);
  const revised = (await place("tail2()", "changed()"))!.anchors;
  expect(revised.first).not.toEqual(original.first);
  expect(revised.second).toEqual(original.second);
});

it("оставляет две записи с одинаковым замаскированным заголовком для разных мест", () => {
  const { setup, ...backlog } = reviewWorld();
  const masked = maskIntroductionReport({ findings: [
    { ...finding("f1"), title: "Утечка ghp_" + "Z".repeat(36), line: 2, problem: "Сбой первого обработчика" },
    { ...finding("f2"), title: "Утечка ghp_" + "Y".repeat(36), line: 7, problem: "Сбой второго обработчика" },
  ] });
  expect(masked.masked).toBe(2);
  const { findings } = masked.report as { findings: ReturnType<typeof finding>[] };
  const id = setup("layout", 1000, { docs: findings, whole: [] });
  expect(write(tx => recordReview(tx, { runId: id, projectId: "p1", planRound: 1, now: 1000, by: "owner",
    options: { commit, map: false, review: true }, backlog }))).toEqual({ created: 2, repeated: 0 });
  expect(db.port.all<{ goal: string }>("SELECT goal FROM campaign WHERE title = 'Утечка [redacted]'").map(row => row.goal)).toEqual([
    expect.stringContaining("Сбой первого обработчика"), expect.stringContaining("Сбой второго обработчика"),
  ]);
});

it("делит переполнение и мелочи на нумерованные записи без потери текста и отпечатков", () => {
  const { setup, ...backlog } = reviewWorld();
  const findings = Array.from({ length: 120 }, (_, index) => {
    const n = index + 1;
    return { ...finding("f" + n), line: n, severity: n > 80 ? "low" as const : "medium" as const,
      title: (n > 80 ? "Мелочь " : "Ошибка ") + n, problem: "Подробность ".repeat(42), evidence: `Проверка номер ${n}.` };
  });
  const id = setup("layout", 1000, { docs: findings, whole: [] });
  write(tx => recordReview(tx, { runId: id, projectId: "p1", planRound: 1, now: 1000, by: "owner",
    options: { commit, map: false, review: true }, backlog }));
  const rows = db.port.all<{ title: string; goal: string; value: string }>(`
    SELECT c.title, c.goal, m.value FROM campaign c JOIN meta m ON m.key = 'review-idea:' || c.id ORDER BY c.rowid`);
  expect(rows.filter(row => row.title.startsWith("Ещё из ревью")).map(row => row.title))
    .toEqual(["Ещё из ревью (1 из 2)", "Ещё из ревью (2 из 2)"]);
  expect(rows.filter(row => row.title.startsWith("Мелочи")).map(row => row.title))
    .toEqual(["Мелочи из ревью · Документы (1 из 2)", "Мелочи из ревью · Документы (2 из 2)"]);
  for (const { goal, value } of rows) {
    expect([...goal].length).toBeLessThanOrEqual(16_000);
    expect([...goal.matchAll(/Проверка номер \d+\./g)]).toHaveLength(JSON.parse(value).prints.length);
  }
  expect(rows.map(row => row.goal).join("\n")).toContain("Проверка номер 120.");
  expect(db.port.get("SELECT count(*) AS n FROM meta WHERE key GLOB 'review-print:*'")).toEqual({ n: 120 });
});

it("отчёт чтения со значением секрета принимается, а сохраняется уже без него", () => {
  const context = { parts: [{ key: "docs", title: "Документы", paths: ["README.md"], what: "", role: null, label: null, after: [], commands: [] }],
    partKey: "docs", excluded: [], wishCount: 0, prior: undefined };
  const report = { purpose: "Ключ " + "ghp_" + "Z".repeat(36), mainFiles: ["README.md"], dependsOn: [], tests: [] };
  const parsed = parseIntroductionReport("ex-read", { kind: "text", text: JSON.stringify(report) }, context);
  expect(parsed).toMatchObject({ ok: true });
  expect(maskIntroductionReport(parsed.ok && parsed.report).report).toEqual({ ...report, purpose: "Ключ [redacted]" });
});

it("чужой ответ перепроверки и номер несуществующего пожелания не губят отчёт", () => {
  const context = { parts: [], partKey: "docs", excluded: [], wishCount: 1, prior: { findings: [finding("one")] } };
  const send = (stage: string, value: unknown) => parseIntroductionReport(stage, { kind: "text", text: JSON.stringify(value) }, context);
  expect(send("ex-recheck", { verdicts: [{ id: "one", result: "confirmed", reason: "Да" }, { id: "other", result: "refuted", reason: "Нет" }] }))
    .toEqual({ ok: true, report: { verdicts: [{ id: "one", result: "confirmed", reason: "Да" }] } });
  const { part: _part, ...sent } = finding("one");
  expect(send("ex-review", { findings: [{ ...sent, id: "находка" }] })).toEqual({ ok: false, field: "findings.0.id",
    hint: "латинские буквы, цифры, точка, дефис и подчёркивание, до 64 знаков" });
  for (const [given, kept] of [[1, 1], [2, null], [0, null], [null, null]]) {
    expect(send("ex-review", { findings: [{ ...sent, blocksWish: given }] })).toMatchObject({ ok: true, report: { findings: [{ blocksWish: kept }] } });
  }
});

it("секрет на границе укорачивания скрывается целиком, текст агента не попадает в имя поля", () => {
  const token = "ghp_" + "Z".repeat(36);
  const context = { parts: [{ key: "docs", title: "Документы", paths: ["README.md"], what: "", role: null, label: null, after: [], commands: [] }],
    partKey: "docs", excluded: [], wishCount: 0, prior: undefined };
  const send = (stage: string, value: unknown) => parseIntroductionReport(stage, { kind: "text", text: JSON.stringify(value) }, context);
  const { part: _part, ...sent } = finding("one");
  for (let cut = 1; cut < token.length; cut += 1) {
    const at = (limit: number) => "я ".repeat(limit).slice(0, limit - cut - 1) + " " + token + " хвост";
    const map = { overview: at(6000), parts: { docs: { purpose: at(1500), mainFiles: [], dependsOn: [], tests: [] } },
      howTo: { build: at(2000), run: null, check: null, install: null }, external: [at(300)] };
    const saved = JSON.stringify([send("ex-map", map), send("ex-read", { purpose: at(1500) }),
      send("ex-review", { findings: [{ ...sent, title: at(200), problem: at(1500), effect: at(1000), evidence: at(1500), fix: at(1500) }] })]);
    expect(saved.match(/"ok":true/g)).toHaveLength(3);
    expect(saved).not.toContain("ghp_");
    expect(saved).not.toContain("ZZZ");
  }
  expect(send("ex-map", { overview: "О", howTo: {}, parts: { "Текст автора": { purpose: null } } })).toMatchObject({ ok: false, field: "parts.?.purpose" });
});

it("инспектор объясняет отсутствие графа и при повторе не дублирует находки по тем же блокам", () => {
  const backlog = { nodeId: "n1", newId: () => `inspect-${++ids}`, runs: pipelineRunsPort, contract: contractTransitions };
  const id = write(tx => startIntroduction(tx, { projectId: "p1", options: { commit, map: true, review: false, scheme: true, inventory }, now: 1_000, by: "owner" }, () => undefined));
  const scheme = {
    blocks: [{ key: "a", title: "Приём", purpose: "Принимает", parts: ["source"] }, { key: "b", title: "Хранилище", purpose: "Хранит", parts: ["store"] }],
    rules: [{ from: "a", to: "b", state: "forbidden" as const, why: "Граница хранения" }],
  };
  const sourceKey = "a".repeat(64);
  accepted(id, "ex-scheme", null);
  const input = { projectId: "p1", runId: id, stage: "ex-scheme", planRound: 1, now: 2_000, actor: "pipeline" };
  const inspect = schemeInspection(backlog.nodeId, backlog.newId);
  write(tx => {
    seedBuiltin(tx, {
      catalog: { models: [], unreadable: [] }, templates: DEPARTMENT_TEMPLATES, now: 1, newId: backlog.newId,
      originNodeId: "n1", grantable: action => isPermissionAction(action) && actionSubjects(action).includes("agent"),
    }, "development");
    saveProjectMap(tx, { projectId: "p1", runId: id, bindingId: "b1", sourceKey, commit, now: 1,
      map: { overview: "Карта", howTo: { build: null, run: null, install: null, check: null }, external: [], unread: [],
        parts: [
          { key: "source", title: "Приём", purpose: "Принимает", paths: ["receive.ts"], mainFiles: [], dependsOn: [], tests: [] },
          { key: "store", title: "Хранилище", purpose: "Хранит", paths: ["save.ts"], mainFiles: [], dependsOn: [], tests: [] },
        ],
      },
    });
    saveIntroductionReport(tx, { taskId: "ex-scheme", cardRound: 1, planRound: 1, report: scheme, masked: 0 });
    recordComposedScheme(tx, input, inspect);
  });
  const result = () => db.port.get("SELECT what FROM pipeline_card WHERE task_id='ex-scheme'");
  expect(result()).toEqual({ what: "Схема сохранена. Граф кода недоступен, связи не проверены." });
  expect(db.port.all("SELECT key FROM meta WHERE key LIKE 'review-idea:%'")).toEqual([]);
  write(tx => {
    queueGraph(tx, "p1", commit, 3);
    const lease = beginGraphJob(tx, nextGraphJob(tx)!, { token: "lease", bindingId: "b1", sourceKey, commit })!;
    saveGraph(tx, "p1", "ast-bro", { ok: true, commit, files: [{ from: "receive.ts", to: "save.ts", line: 12 }],
      counts: { files: 2, symbols: 0, edges: 1 }, bytes: 42, ms: 1 }, 4);
    finishGraphJob(tx, lease);
    recordComposedScheme(tx, input, inspect);
  });
  expect(result()).toEqual({ what: "Схема сохранена. Находок инспектора: 2, новых записей в бэклоге: 2." });
  const ideas = () => db.port.all<{ title: string; goal: string }>(`SELECT c.title,c.goal FROM campaign c JOIN meta m ON m.key='review-idea:'||c.id ORDER BY c.title`);
  expect(ideas()).toEqual([
    { title: "Блок с большинством зависимых блоков: Хранилище", goal: 'Блок с большинством зависимых блоков: Хранилище\n"receive.ts":12 → "save.ts"' },
    { title: "Запрещённая связь: Приём → Хранилище", goal: 'Запрещённая связь: Приём → Хранилище\n"receive.ts":12 → "save.ts"' },
  ]);
  write(tx => recordComposedScheme(tx, input, inspect));
  expect(result()).toEqual({ what: "Схема сохранена. Находок инспектора: 2, новых записей в бэклоге: 0." });
  expect(ideas().map(row => row.title)).toEqual(["Блок с большинством зависимых блоков: Хранилище", "Запрещённая связь: Приём → Хранилище"]);
});
