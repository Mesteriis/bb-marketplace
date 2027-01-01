import { sealAppliedChange } from "../src/core/storage/applied-change-record.ts";
import { pipelineAllows } from "../src/core/application/pipeline-gate.ts";
import { expect, it } from "vitest";
import { changeReviewer } from "../src/adapters/bb/pipeline-change-analysis.ts";
import { createRustCore } from "../src/adapters/bb/rust-core.ts";
import { readPipelineForecastFacts } from "../src/core/application/forecast/pipeline-facts.ts";
import { readForecastRouting } from "../src/core/application/forecast/pipeline-route-read.ts";
import { readProfilePairs } from "../src/core/orchestration/pipeline/resume-roles.ts";
import { shortReason } from "../src/core/orchestration/pipeline/brief.ts";
import { advance } from "../src/core/orchestration/pipeline/advance.ts";
import { changeBasisOf } from "../src/core/orchestration/pipeline/change-analysis.ts";
import { readCardFacts } from "../src/core/orchestration/pipeline/facts.ts";
import { addCard, patchCard, readRun, readVersion, saveVersion } from "../src/core/orchestration/pipeline/store.ts";
import { appliedChanges, appliedPlan, changeLaunchHeld, damagedChange } from "../src/core/storage/applied-pipeline-change.ts";
import { coveredRequirementPlan } from "../src/core/storage/pipeline-requirement-plan.ts";
import { savePlanWorkOrigin } from "../src/core/storage/pipeline-requirement-snapshot.ts";
import { requirementProjection } from "../src/core/storage/pipeline-requirement-view.ts";
import { markRequirementsRun } from "../src/core/storage/pipeline-requirements.ts";
import { forecastWorld } from "./support/pipeline-forecast-world.ts";

const by = { actor: "seed", now: 10 };
const revision = { taskId: "analyst", round: 1, head: "analysis-head", path: "docs/requirements.md", fileHash: "file" };
const origin = { taskId: "plan-1", round: 1, head: "plan-head" };
const need = (id: string, title: string) => ({ id, title, check: "Открыть заказ", expected: "Заказ отображается", notes: [], missing: [] });
const work = (key: string, covers: string[]) => ({ key, title: key, what: "Проверить заказ", after: [], commands: ["npm test"], role: null, label: null, covers });
const oldOrder = need("R1", "Заказ");
const android = need("R2", "Заказ на Android");
const preview = { v: 1, kind: "plan", previewHash: "a".repeat(64), requirements: [oldOrder, android],
  changes: [{ before: null, after: android }] as Array<{ before: typeof android | null; after: typeof android | null }>, scenarios: ["Открыть заказ на Android"], interfaces: [],
  plan: [work("work-1", ["R1"]), work("android", ["R2"])], positions: [
    { key: "work-0", effect: "replace", reason: "Нужен Android", nextKey: "android",
      fact: { taskId: "work-0", conflicts: [], bundles: [], evidence: [], merged: "absent" } },
    { key: "work-1", effect: "keep", reason: "Независимая работа" },
  ] };

function androidWorld(androidRole: string | null = null) {
  const w = forecastWorld(10);
  w.plan(2);
  expect(w.uow.run(tx => {
    const first = readVersion(tx, "forecast", 1)!;
    const plan = first.stages[0]!;
    if (plan.kind !== "plan") throw new Error("Стадия плана");
    const analyst = { ...plan, key: "analysis", kind: "agent" as const, title: "Требования", produces: revision.path,
      roles: [{ ...plan.roles[0]!, role: "imperium-analyst" }] };
    expect(saveVersion(tx, { id: "forecast", name: "Конвейер", base_version: 1,
      definition: { stages: [analyst, ...first.stages], limits: first.limits } }, by).ok).toBe(true);
    tx.run("UPDATE pipeline_run SET version = 2 WHERE campaign_id = 'c1'");
    tx.run(`INSERT INTO task (id,campaign_id,project_id,title,phase,availability,created_at,updated_at,created_by)
      VALUES ('analyst','c1','p1','Аналитик','accepted','runnable',1,1,'seed')`);
    addCard(tx, { task_id: "analyst", campaign_id: "c1", stage_key: "analysis", kind: "work", round: 1, plan_key: null,
      role: "imperium-analyst", label: null, what: null, commands: null, step: null, subject_task_id: null }, by);
    patchCard(tx, "analyst", { head_commit: revision.head }, by);
    patchCard(tx, "plan-1", { head_commit: origin.head, plan: { ok: true, requirementsRevision: revision,
      cards: [work("work-0", ["R1"]), work("work-1", ["R1"])] } }, by);
    markRequirementsRun(tx, "c1", by);
    tx.run("INSERT INTO meta (key,value,created_at,updated_at,created_by) VALUES (?,?,1,1,'seed')",
      ['pipeline:requirements:["c1","analyst",1,"analysis-head"]', JSON.stringify({ revision, result: { ok: true, items: [oldOrder] } })]);
    savePlanWorkOrigin(tx, "work-1", { planTaskId: "plan-1", planRound: 1, planHead: origin.head, fanoutKey: "build", planKey: "work-1" }, by.now);
    tx.run("UPDATE task SET phase = 'cancelled' WHERE id = 'work-0'");
    const impact = { v: 1, text: "Добавь Android", source: { kind: "panel", actorId: "owner" }, sourceTs: 10,
      classification: "proposal", basis: { ...changeBasisOf(tx, "c1"), plan: origin },
      proposal: { ...preview, plan: [work("work-1", ["R1"]), { ...work("android", ["R2"]), role: androidRole }] } };
    tx.run(`INSERT INTO change_request (id,campaign_id,kind,state,impact_json,created_at,updated_at,created_by)
      VALUES ('android-change','c1','proposal','applied',?,10,15,'owner')`, [JSON.stringify(impact)]);
    tx.run(`INSERT INTO plan_revision (id,campaign_id,rev_no,change_request_id,created_at,updated_at,created_by)
      VALUES ('v2','c1',2,'android-change',10,10,'owner')`);
    expect(sealAppliedChange(tx, "c1", "android-change", by)).toBe(true);
  }).ok).toBe(true);
  return w;
}

it("после применения Android исполнение, приёмка по требованиям, И2 и F4 читают один план", async () => {
  const { st, uow } = androidWorld();
  const core = createRustCore();
  try {
    await core.start();
    const run = readRun(st.port, "c1")!;
    const version = readVersion(st.port, "forecast", 2)!;
    const plan = appliedPlan(st.port, "c1", origin)!;
    const covered = coveredRequirementPlan(st.port, "c1")!;
    const actions = advance({ run, version, cards: readCardFacts(st.port, "c1", new Set()),
      plans: { plan: { ok: true, cards: plan.plan } }, planOrigin: covered.origin, now: 20, caps: { authors: 1, reviewers: 1 } });
    expect(actions).toContainEqual(expect.objectContaining({ kind: "create", stage_key: "build", plan: expect.objectContaining({ key: "android" }) }));
    expect(requirementProjection(st.port, "c1")?.view.rows.map(row => [row.id, row.title, row.state]))
      .toEqual([["R1", "Заказ", "unchecked"], ["R2", "Заказ на Android", "unchecked"]]);

    const source = { v: 1, text: "Сверь совместимость", sourceTs: 20, source: { kind: "panel", actorId: "owner" },
      basis: changeBasisOf(st.port, "c1"), classification: "proposal" } as const;
    const ports = { uow, core, machine: async () => undefined, branch: { ahead: async () => ({ ok: true as const, value: false }) } };
    // Для совместимого изменения читаются снимок и граф, обращений к репозиторию здесь нет.
    const reviewer = changeReviewer(ports, () => undefined);
    const second = await reviewer(source, { requirements: [], positions: [], scenarios: [], interfaces: [] }, run, version, 20);
    expect.soft(second).toMatchObject({ ok: true, proposal: { plan: [{ key: "work-1" }, { key: "android" }] } });
    const forecasts = readPipelineForecastFacts(st.port, { runIds: ["c1"], asOfMs: 20, allowed: () => true });
    expect.soft(forecasts.runs[0]?.plans[0]?.cards.map(row => row.key)).toEqual(["work-1", "android"]);
    const before = readPipelineForecastFacts(st.port, { runIds: ["c1"], asOfMs: 12, allowed: () => true });
    expect(before.runs[0]?.plans[0]?.cards.map(row => row.key)).toEqual(["work-0", "work-1"]);
  } finally {
    core.dispose();
    st.close();
  }
});

it("пуск Android ждёт файл и подтверждённую остановку, соседняя работа свободна", () => {
  const { st, uow } = androidWorld();
  try {
    expect(changeLaunchHeld(st.port, "c1", "android", "build")).toBe(true);
    expect(changeLaunchHeld(st.port, "c1", "work-1", "build")).toBe(false);
    expect(uow.run(tx => {
      tx.run("INSERT INTO meta (key,value,created_at,updated_at,created_by) VALUES ('pipeline:change-file:android-change','{}',20,20,'seed')");
      tx.run(`INSERT INTO execution_attempt (id,task_id,assignment_id,attempt_no,node_id,fence_epoch,fence_attempt,execution_state,late,created_at,updated_at,created_by)
        VALUES ('old-attempt','work-0','old-assignment',1,'node',1,1,'unknown',0,1,1,'seed')`);
    }).ok).toBe(true);
    expect(changeLaunchHeld(st.port, "c1", "android", "build")).toBe(true);
    expect(changeLaunchHeld(st.port, "c1", "work-1", "build")).toBe(false);
    expect(uow.run(tx => void tx.run("UPDATE execution_attempt SET execution_state = 'stopped' WHERE id = 'old-attempt'")).ok).toBe(true);
    expect(changeLaunchHeld(st.port, "c1", "android", "build")).toBe(false);
  } finally {
    st.close();
  }
});

function applyFixture(w: ReturnType<typeof androidWorld>, id: string, rev: number, reviewed: typeof preview, text: string) {
  expect(w.uow.run(tx => {
    const impact = { v: 1, text, source: { kind: "panel", actorId: "owner" }, sourceTs: rev,
      classification: "proposal", basis: { ...changeBasisOf(tx, "c1"), plan: origin }, proposal: reviewed };
    tx.run(`INSERT INTO change_request (id,campaign_id,kind,state,impact_json,created_at,updated_at,created_by)
      VALUES (?,'c1','proposal','applied',?,20,20,'owner')`, [id, JSON.stringify(impact)]);
    tx.run(`INSERT INTO plan_revision (id,campaign_id,rev_no,change_request_id,created_at,updated_at,created_by)
      VALUES (?,'c1',?,?,20,20,'owner')`, ["v" + rev, rev, id]);
    expect(sealAppliedChange(tx, "c1", id, by)).toBe(true);
    tx.run("INSERT INTO meta (key,value,created_at,updated_at,created_by) VALUES (?,'{}',20,20,'seed')", ["pipeline:change-file:" + id]);
  }).ok).toBe(true);
}

it("служебный разбор второго круга оставляет принятый план и покрытие", () => {
  const { st, uow } = androidWorld();
  try {
    expect(uow.run(tx => {
      tx.run(`INSERT INTO task (id,campaign_id,project_id,title,phase,availability,created_at,updated_at,created_by)
        VALUES ('round-two','c1','p1','Повторный разбор','work','runnable',1,1,'seed')`);
      addCard(tx, { task_id: "round-two", campaign_id: "c1", stage_key: "plan", kind: "work", round: 2, plan_key: "change:z",
        role: null, label: null, what: null, commands: null, step: null, subject_task_id: null }, by);
    }).ok).toBe(true);
    expect(changeBasisOf(st.port, "c1").plan).toEqual({ taskId: "plan-1", round: 1, head: "plan-head" });
    expect(coveredRequirementPlan(st.port, "c1")?.positions.map(({ key, covers }) => [key, covers]))
      .toEqual([["work-1", ["R1"]], ["android", ["R2"]]]);
  } finally { st.close(); }
});

it.each([
  ["unknown", true], ["failed_infra", false],
] as const)("после независимой редакции замена учитывает прежнюю попытку %s", (status, held) => {
  const w = androidWorld();
  try {
    applyFixture(w, "independent", 3, { ...preview, positions: [{ key: "work-1", effect: "keep", reason: "Прежняя работа" }],
      plan: [...preview.plan, work("ios", ["R1"])] }, "Дополнительная работа");
    expect(w.uow.run(tx => {
      tx.run("INSERT INTO meta (key,value,created_at,updated_at,created_by) VALUES ('pipeline:change-file:android-change','{}',20,20,'seed')");
      tx.run(`INSERT INTO execution_attempt (id,task_id,assignment_id,attempt_no,node_id,fence_epoch,fence_attempt,execution_state,late,created_at,updated_at,created_by)
        VALUES ('old-attempt','work-0','old-assignment',1,'node',1,1,?,0,1,1,'seed')`, [status]);
    }).ok).toBe(true);
    expect(changeLaunchHeld(w.st.port, "c1", "android", "build")).toBe(held);
    expect(changeLaunchHeld(w.st.port, "c1", "work-1", "build")).toBe(false);
  } finally { w.st.close(); }
});

it("инфраструктурный отказ прежней попытки освобождает замену", () => {
  const w = androidWorld();
  try {
    expect(w.uow.run(tx => {
      tx.run("INSERT INTO meta (key,value,created_at,updated_at,created_by) VALUES ('pipeline:change-file:android-change','{}',20,20,'seed')");
      tx.run(`INSERT INTO execution_attempt (id,task_id,assignment_id,attempt_no,node_id,fence_epoch,fence_attempt,execution_state,late,created_at,updated_at,created_by)
        VALUES ('old-attempt','work-0','old-assignment',1,'node',1,1,'failed_infra',0,1,1,'seed')`);
    }).ok).toBe(true);
    expect(changeLaunchHeld(w.st.port, "c1", "android", "build")).toBe(false);
  } finally { w.st.close(); }
});

it("после снятия Android новый iOS получает R3", async () => {
  const w = androidWorld();
  const core = createRustCore();
  try {
    await core.start();
    applyFixture(w, "withdraw-android", 3, { ...preview, requirements: [oldOrder], plan: [work("work-1", ["R1"])],
      changes: [{ before: android, after: null }], positions: [{ key: "android", effect: "remove", reason: "Снято" }] }, "Убери Android");
    const context = { uow: w.uow, core, machine: async () => undefined, branch: { ahead: async () => ({ ok: true as const, value: false }) } };
    const reviewer = changeReviewer(context, () => undefined);
    const source = { v: 1, text: "Добавь iOS", sourceTs: 30, source: { kind: "panel", actorId: "owner" },
      basis: changeBasisOf(w.st.port, "c1"), classification: "proposal" } as const;
    const card = { key: "ios", title: "iOS", what: "Открыть заказ", after: [], commands: ["npm test"], covers: ["R3"] };
    const result = await reviewer(source, { requirements: [{ kind: "add", title: "iOS", check: "Открыть заказ", expected: "Открыт" }],
      positions: [{ kind: "add", card, reason: "Новая платформа" }], interfaces: [], scenarios: [] },
    readRun(w.st.port, "c1")!, readVersion(w.st.port, "forecast", 2)!, 30);
    expect(result).toMatchObject({ ok: true, proposal: { requirements: [{ id: "R1" }, { id: "R3" }] } });
  } finally { core.dispose(); w.st.close(); }
});

function distinctRoles() {
  const w = androidWorld("Mobile");
  const version = readVersion(w.st.port, "forecast", 2)!;
  const analyst = version.stages[0]!;
  if (analyst.kind === "owner") throw new Error("Стадия требований");
  const model = analyst.roles[0]!.model;
  const roles = [
    { role: "Backend", model: { ...model, model_id: "backend" } },
    { role: "Mobile", model: { ...model, model_id: "mobile" } },
  ];
  expect(w.uow.run(tx => {
    const stages = version.stages.map(stage => stage.kind === "fanout" ? { ...stage, roles } : stage);
    expect(saveVersion(tx, { id: "forecast", name: "Конвейер", base_version: 2, definition: { stages, limits: version.limits } }, by).ok).toBe(true);
    tx.run("UPDATE pipeline_run SET stage_key='build', version=3 WHERE campaign_id='c1'");
    patchCard(tx, "plan-1", { plan: { ok: true, requirementsRevision: revision,
      cards: [{ ...work("work-0", ["R1"]), role: "Backend" }, work("work-1", ["R1"])] } }, by);
  }).ok).toBe(true);
  return w;
}

it("возобновление сверяет модель Mobile из действующего плана", () => {
  const { st } = distinctRoles();
  try {
    expect(readProfilePairs(st.port, "c1", true).map(({ model }) => model.model_id)).toContain("mobile");
  } finally { st.close(); }
});

it("маршрут прогноза использует роль Android и сохраняет историческую роль", () => {
  const { st } = distinctRoles();
  try {
    const route = (asOfMs: number) => {
      const facts = readPipelineForecastFacts(st.port, { runIds: ["c1"], asOfMs, allowed: () => true });
      return [...readForecastRouting(st.port, facts.runs).get("c1")!.roles];
    };
    expect.soft(route(20)).toEqual([['["build","android"]', "Mobile"]]);
    expect(route(12)).toEqual([['["build","work-0"]', "Backend"]]);
  } finally { st.close(); }
});

it("ключ снятой позиции остаётся занятым, даже если карточка не создавалась", async () => {
  const w = androidWorld();
  const core = createRustCore();
  try {
    await core.start();
    applyFixture(w, "withdraw-android", 3, { ...preview, requirements: [oldOrder], plan: [work("work-1", ["R1"])],
      changes: [{ before: android, after: null }], positions: [{ key: "android", effect: "remove", reason: "Снято" }] }, "Убери Android");
    const reviewer = changeReviewer({ uow: w.uow, core, machine: async () => undefined,
      branch: { ahead: async () => ({ ok: true as const, value: false }) } }, () => undefined);
    const source = { v: 1, text: "Добавь iOS", sourceTs: 30, source: { kind: "panel", actorId: "owner" },
      basis: changeBasisOf(w.st.port, "c1"), classification: "proposal" } as const;
    const card = { key: "android", title: "iOS", what: "Открыть заказ", after: [], commands: ["npm test"], covers: ["R3"] };
    expect(await reviewer(source, { requirements: [{ kind: "add", title: "iOS", check: "Открыть заказ", expected: "Открыт" }],
      positions: [{ kind: "add", card, reason: "Новая платформа" }], interfaces: [], scenarios: [] },
    readRun(w.st.port, "c1")!, readVersion(w.st.port, "forecast", 2)!, 30)).toMatchObject({ ok: false, code: "invalid_proposal" });
  } finally { core.dispose(); w.st.close(); }
});

it("порча второй редакции не возвращает ни первую, ни исходный план", () => {
  const w = androidWorld();
  try {
    applyFixture(w, "independent", 3, { ...preview, plan: [...preview.plan, work("ios", ["R1"])] }, "Добавь iOS");
    expect(w.uow.run(tx => void tx.run("UPDATE change_request SET impact_json=json_remove(impact_json,'$.basis') WHERE id='independent'")).ok).toBe(true);
    expect(appliedPlan(w.st.port, "c1", origin)).toBeNull();
    expect(coveredRequirementPlan(w.st.port, "c1")).toBeUndefined();
    const forecast = readPipelineForecastFacts(w.st.port, { runIds: ["c1"], asOfMs: 30, allowed: () => true });
    expect(forecast.runs[0]?.plans).toEqual([]);
  } finally { w.st.close(); }
});

it("проверяет содержательность каждого варианта изменения, даже если рекомендованный вариант проходит", async () => {
  const w = androidWorld();
  const core = createRustCore();
  try {
    await core.start();
    const reviewer = changeReviewer({ uow: w.uow, core, machine: async () => undefined,
      branch: { ahead: async () => ({ ok: true as const, value: false }) } }, () => undefined);
    const source = { v: 1, text: "Уточни проверку Android", sourceTs: 30, source: { kind: "panel", actorId: "owner" },
      basis: changeBasisOf(w.st.port, "c1"), classification: "proposal" } as const;
    const variant = (title: string, command: string) => ({
      requirements: [{ kind: "edit", id: "R2", title, check: "Открыть заказ", expected: "Открыт", reason: "Уточнение" }],
      positions: [{ kind: "compatible", key: "android", checks: [command], reason: "Перепроверить Android" }], interfaces: [], scenarios: [],
    });
    const check = (command: string) => reviewer(source, {
      disposition: "choice", reasonKind: "scenario", affectedR: ["R2"], recommendation: "online", why: "Проверка обычного входа",
      alternatives: [
        { id: "online", label: "Обычный вход", consequence: "Проверяется вход", proposal: variant("Вход в заказ", "echo start && npm test") },
        { id: "offline", label: "Офлайн", consequence: "Проверяется заказ без сети", proposal: variant("Заказ без сети", command) },
      ],
    }, readRun(w.st.port, "c1")!, readVersion(w.st.port, "forecast", 2)!, 30);
    expect(await check("npm test | tee log")).toMatchObject({ ok: true, proposal: { kind: "alternatives",
      alternatives: [{ id: "online" }, { id: "offline" }] } });
    expect(await check("npm test || true")).toEqual({ ok: false, code: "meaningful_checks_required R2" });
  } finally { core.dispose(); w.st.close(); }
});

it("потеря факта затронутой работы не освобождает пуск замены при неизвестном исходе остановки", () => {
  const { st, uow } = androidWorld();
  try {
    expect(uow.run(tx => {
      tx.run("INSERT INTO meta (key,value,created_at,updated_at,created_by) VALUES ('pipeline:change-file:android-change','{}',20,20,'seed')");
      tx.run(`INSERT INTO execution_attempt (id,task_id,assignment_id,attempt_no,node_id,fence_epoch,fence_attempt,execution_state,late,created_at,updated_at,created_by)
        VALUES ('old-attempt','work-0','old-assignment',1,'node',1,1,'unknown',0,1,1,'seed')`);
      tx.run(`INSERT INTO task (id,campaign_id,project_id,title,phase,availability,created_at,updated_at,created_by)
        VALUES ('android-work','c1','p1','Android','ready','runnable',20,20,'seed')`);
      addCard(tx, { task_id: "android-work", campaign_id: "c1", stage_key: "build", kind: "work", round: 1, plan_key: "android",
        role: null, label: null, what: null, commands: null, step: null, subject_task_id: null }, by);
    }).ok).toBe(true);
    const launch = () => pipelineAllows(st.port, { campaign: "c1", task: "android-work" }, "attempt.start", "attempt.start");
    expect(launch()).toBe(false);
    expect(uow.run(tx => void tx.run(`UPDATE change_request SET impact_json=json_remove(impact_json,'$.proposal.positions[0].fact') WHERE id='android-change'`)).ok).toBe(true);
    expect.soft(launch()).toBe(false);
    expect(appliedPlan(st.port, "c1", origin)).toBeNull();
  } finally { st.close(); }
});

it("подмена вершины основания не смешивает исходные карточки с новыми требованиями", () => {
  const { st, uow } = androidWorld();
  try {
    expect(coveredRequirementPlan(st.port, "c1")?.positions.map(({ key }) => key)).toEqual(["work-1", "android"]);
    expect(uow.run(tx => void tx.run(`UPDATE change_request SET impact_json=json_set(impact_json,'$.basis.plan.head','another-head') WHERE id='android-change'`)).ok).toBe(true);
    expect.soft(appliedPlan(st.port, "c1", origin)).toBeNull();
    expect(coveredRequirementPlan(st.port, "c1")).toBeUndefined();
  } finally { st.close(); }
});

it.each([
  "DELETE FROM meta WHERE key='pipeline:change-digest:c1:android-change'",
  "UPDATE change_request SET state='rejected' WHERE id='android-change'",
  "UPDATE plan_revision SET diff_json='{}' WHERE id='v2'",
  "DELETE FROM plan_revision WHERE id='v2'",
])("повреждение записи %s удерживает заявку", (sql) => {
  const { st, uow } = androidWorld();
  try {
    expect(damagedChange(st.port, "c1")).toBeUndefined();
    expect(uow.run(tx => void tx.run(sql)).ok).toBe(true);
    expect(damagedChange(st.port, "c1")).toEqual({ id: "android-change", revNo: 2 });
  } finally { st.close(); }
});

it("каноническая запись допускает иной порядок полей и пробелы", () => {
  const { st, uow } = androidWorld();
  try {
    expect(uow.run(tx => {
      const row = tx.get<{ impact: string }>("SELECT impact_json AS impact FROM change_request WHERE id='android-change'")!;
      const impact = Object.fromEntries(Object.entries(JSON.parse(row.impact) as Record<string, unknown>).reverse());
      tx.run("UPDATE change_request SET impact_json=? WHERE id='android-change'", [JSON.stringify(impact, null, 2)]);
    }).ok).toBe(true);
    expect(damagedChange(st.port, "c1")).toBeUndefined();
    expect(coveredRequirementPlan(st.port, "c1")?.positions.map(({ key }) => key)).toEqual(["work-1", "android"]);
  } finally { st.close(); }
});

it("объединённая карточка ждёт остановки каждой прежней, а не только последней", () => {
  const w = androidWorld();
  const fact = (taskId: string) => ({ taskId, conflicts: [], bundles: [], evidence: [], merged: "absent" });
  try {
    applyFixture(w, "merge", 3, { ...preview, plan: [work("all", ["R1", "R2"])], positions: [
      { key: "work-1", effect: "replace", reason: "Одна работа", nextKey: "all", fact: fact("work-1") },
      { key: "android", effect: "remove", reason: "Вошла в all", nextKey: "all", fact: fact("work-0") },
    ] }, "Объединить");
    expect(w.uow.run(tx => {
      for (const id of ["android-change", "merge"]) tx.run("INSERT OR IGNORE INTO meta (key,value,created_at,updated_at,created_by) VALUES (?,'{}',20,20,'seed')", ["pipeline:change-file:" + id]);
      tx.run("UPDATE task SET phase = 'cancelled' WHERE id = 'work-1'");
      tx.run(`INSERT INTO execution_attempt (id,task_id,assignment_id,attempt_no,node_id,fence_epoch,fence_attempt,execution_state,late,created_at,updated_at,created_by)
        VALUES ('old-attempt','work-1','old-assignment',1,'node',1,1,'unknown',0,1,1,'seed')`);
    }).ok).toBe(true);
    expect(changeLaunchHeld(w.st.port, "c1", "all", "build")).toBe(true);
    expect(appliedChanges(w.st.port, "c1").introductions.get("all")?.map(row => row.fact?.taskId)).toEqual(["work-1", "work-0", "work-0"]);
    applyFixture(w, "again", 4, { ...preview, plan: [work("last", ["R1", "R2"])], positions: [
      { key: "all", effect: "replace", reason: "Ещё не начата", nextKey: "last", fact: fact("all") },
    ] }, "Заменить объединённую");
    expect(appliedChanges(w.st.port, "c1").introductions.get("last")?.flatMap(row => row.fact?.taskId ?? [])).toEqual(["work-1", "work-0", "work-0", "all"]);
    expect(w.uow.run(tx => void tx.run("UPDATE execution_attempt SET execution_state = 'stopped' WHERE id = 'old-attempt'")).ok).toBe(true);
    expect(changeLaunchHeld(w.st.port, "c1", "all", "build")).toBe(false);
  } finally { w.st.close(); }
});

it("обоснования восьми объединённых карточек вместе не длиннее 5000 знаков, одно короткое цело", () => {
  expect(shortReason("Одна работа", 8)).toBe("Одна работа");
  expect(shortReason("д".repeat(4_329), 1)).toHaveLength(4_329);
  expect(shortReason("д".repeat(4_329), 8)).toHaveLength(625);
});
