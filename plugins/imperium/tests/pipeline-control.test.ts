// К11 (T1575, contract.md «Команды»): `pipeline.run.return` и `pipeline.run.repeat` на настоящем ядре во временной базе —
// приложение, проверяющий права и операции задач; конвейер «Разработка». После команды тот же шаг конвейера читает
// записанное и говорит, что делать дальше.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { composeApplication } from "../src/composition/application.ts";
import { composePipelineRuns } from "../src/composition/pipeline-run.ts";
import { taskOpsSection } from "../src/composition/task-ops.ts";
import type { CommandActor } from "../src/core/application/envelope.ts";
import { createSnapshotLoader } from "../src/core/application/ops/snapshot.ts";
import { readRunView } from "../src/core/application/view/pipeline-read.ts";
import { advance, type StepAction } from "../src/core/orchestration/pipeline/advance.ts";
import { developmentPipeline } from "../src/core/orchestration/pipeline/builtin-development.ts";
import { newProjectPipeline } from "../src/core/orchestration/pipeline/builtin-new-project.ts";
import { readStageBrief } from "../src/core/orchestration/pipeline/brief.ts";
import { readCardFacts } from "../src/core/orchestration/pipeline/facts.ts";
import type { PlanCard } from "../src/core/orchestration/pipeline/plan-file.ts";
import {
  addCard, patchCard, patchRun, readCards, readRun, readVersion, saveVersion, setRunState, startCheck, type NewCard,
} from "../src/core/orchestration/pipeline/store.ts";
import { recoverStops } from "../src/core/orchestration/stop/cancel.ts";
import { runMigrations } from "../src/core/storage/migrate.ts";
import { saveQualityResult } from "../src/core/storage/pipeline-quality.ts";
import { requirementBasis } from "../src/core/storage/pipeline-requirement-facts.ts";
import { markRequirementsRun, saveRequirementsEdition } from "../src/core/storage/pipeline-requirements.ts";
import { wholeCheckKey } from "../src/core/storage/pipeline-whole-check.ts";
import { MIGRATION_DEFS } from "../src/core/storage/migrations/index.ts";
import { createUnitOfWork, type Tx } from "../src/core/storage/unit-of-work.ts";
import { createTestEvidence, OPEN_LAYERS } from "./support/ops-kit.ts";
import { seedMeta } from "./support/launch-world.ts";
import { publishedRevision, seedProfile, seedRevision } from "./support/profile-kit.ts";
import { createTestStorage, type TestStorage } from "./support/sqlite-port.ts";

const OWNER: CommandActor = { kind: "user", id: "owner", via: "ui", assurance: "A2" };
const ANON: CommandActor = { kind: "user", id: "cli-user", via: "cli", assurance: "A0" };
const by = { actor: "pipeline", now: 10_000 };
const [REQ, ARCH, PLAN, BUILD, END] = ["dev-requirements", "dev-architecture", "dev-plan", "dev-build", "dev-acceptance"] as const;

const planCard = (key: string, after: string[] = []): PlanCard =>
  ({ key, title: key, what: "Сделать", role: null, label: null, after, commands: ["go test ./..."] });
const TODO = [planCard("model"), planCard("ui"), planCard("api", ["model"])];

let st: TestStorage;
beforeEach(() => {
  st = createTestStorage();
});
afterEach(() => st.close());

function world(discussion = false) {
  if (!runMigrations({ holdBreaking: false, port: st.port, host: st.host, defs: MIGRATION_DEFS, now: () => 0 }).ok) throw new Error("migrations");
  st.port.run("INSERT INTO project (id, name, created_at, updated_at, created_by) VALUES ('p1', 'p1', 1, 1, 'seed')");
  st.port.run("INSERT INTO project_binding (id, project_id, node_id, bb_project_id, state, created_at, updated_at, created_by) VALUES ('b1', 'p1', 'n1', 'bb1', 'active', 1, 1, 'seed')");
  // Идентичность узла и ревизия назначения: по ним закрепляется исполнитель новой попытки.
  seedProfile(st.port, "prof1");
  seedRevision(st.port, publishedRevision("pr1", "prof1", [], { "model.provider_id": "claude-code" }));
  const uow = createUnitOfWork(st.port, () => null);
  uow.run(seedMeta);
  const write = <T>(work: (tx: Tx) => T): T => {
    const done = uow.run(work);
    if (!done.ok) throw new Error(`${done.error.code}/${done.error.reason}`);
    return done.value;
  };
  write((tx) => {
    const build = discussion ? newProjectPipeline : developmentPipeline;
    const { name, definition } = build((family) => ({ provider_id: "claude-code", model_id: `claude-${family}-5-5` }));
    if (!saveVersion(tx, { id: "development", name, definition, base_version: 0 }, { actor: "seed", now: 1 }).ok) throw new Error("pipeline");
  });
  const clock = { now: 10_000 };
  const issuer = createTestEvidence(st, {}, clock);
  let ids = 0;
  const newId = () => `01930000-0000-7000-8000-${String(++ids).padStart(12, "0")}`;
  const composed = composeApplication({
    uow, originNodeId: "n1", now: () => clock.now, newId, reportPersistFailure: () => undefined,
    loadSnapshot: createSnapshotLoader({ profileLayers: () => ({ layers: OPEN_LAYERS, invariantClass: "ordinary", profileId: "p-layers" }) }),
    ownerConfigured: () => true, ownerProofEnabled: true, boundary: issuer.subjects.boundary, ownerProof: issuer.subjects.ownerProof,
  });
  const context = { registerOperation: composed.registerOperation, permissions: composed.permissions, stops: { nodeId: "n1", clock: { now: () => clock.now }, newId } };
  if (discussion) {
    st.port.run("INSERT INTO meta (key, value, created_at, updated_at, created_by) VALUES ('ideas-project:n1:bb-ideas', '/tmp/ideas', 1, 1, 'seed')");
  }
  const base = "1111111111111111111111111111111111111111";
  composePipelineRuns({
    ...context, profiles: () => null, author: () => ({ value: null }),
    ideasFacts: () => ({ nodeId: "n1", bbProjectId: "bb-ideas", sourceRef: null, objectFormat: "sha1", headCommit: base, roots: [base], incomplete: false }),
  });
  // Задачи карточек заводят настоящие операции задач.
  taskOpsSection.operations(context as Parameters<typeof taskOpsSection.operations>[0]);

  let n = 0;
  const envelope = (name: string, scope: Record<string, string>, payload: unknown, expected_rev: number | undefined) => ({
    command_id: `01930000-0000-7000-9000-${String(++n).padStart(12, "0")}`, name, scope, payload, issued_at: 1, correlation_id: "corr",
    ...(expected_rev === undefined ? {} : { expected_rev }),
  });
  const send = (body: ReturnType<typeof envelope>, actor = OWNER) => composed.application.execute(body, issuer.evidence(actor, body));
  const scope: Record<string, string> = discussion ? {} : { project: "p1" };
  const made = send(envelope("pipeline.run.create", scope, { pipeline_id: "development", title: "Todo", text: "Список дел", start: true }, undefined));
  expect(made, JSON.stringify(made)).toMatchObject({ status: "ok" });
  const run = made.entity_refs[0]!.id;

  const all = <T = Record<string, unknown>>(sql: string, params: readonly string[] = []) => st.port.all<T & object>(sql, params).map((row) => ({ ...row }) as T);
  const task = (id: string) => all<{ phase: string; title: string; rev: number }>("SELECT phase, title, rev FROM task WHERE id = ?", [id])[0]!;
  const runRev = () => readRun(st.port, run)!.rev;

  /** Карточка заявки: задачу заводит настоящая операция, состояние выставляет тест. */
  function card(
    stage: string, over: Partial<NewCard> & { phase?: "ready" | "review" | "accepted"; attempt?: boolean; title?: string } = {},
  ): string {
    const { phase = "accepted", attempt = phase !== "ready", title = over.plan_key ?? stage, ...fields } = over;
    const made = send(envelope("task.create", { campaign: run }, { title }, undefined));
    const id = made.entity_refs.find((ref) => ref.type === "task")!.id;
    write((tx) => {
      addCard(tx, {
        task_id: id, campaign_id: run, stage_key: stage, kind: "work", plan_key: null, role: null, label: null, what: null, commands: null,
        subject_task_id: null, step: null, round: 1, ...fields,
      }, by);
      if (attempt) {
        tx.run("INSERT INTO assignment (id, task_id, profile_revision_id, assignee_node_id, assignee_host_id, authority_json, state, epoch, created_at, updated_at, created_by) VALUES (?, ?, 'pr1', 'n1', 'h1', '{}', 'active', 0, 1, 1, 'seed')", [`as-${id}`, id]);
        tx.run("INSERT INTO execution_attempt (id, task_id, assignment_id, attempt_no, node_id, host_id, fence_epoch, fence_attempt, execution_state, thread_id, thread_node_id, created_at, updated_at, created_by) VALUES (?, ?, ?, 1, 'n1', 'h1', 0, 1, ?, ?, 'n1', 1, 1, 'seed')",
          [`at-${id}`, id, `as-${id}`, phase === "accepted" ? "finished" : "running", `thr-${id}`]);
        tx.run("UPDATE task SET current_assignment_id = ?, current_attempt_id = ? WHERE id = ?", [`as-${id}`, `at-${id}`, id]);
      }
      tx.run("UPDATE task SET phase = ? WHERE id = ?", [phase, id]);
    });
    return id;
  }
  const early = () => [card(REQ), card(ARCH), card(PLAN)];
  const planned = (key: string, over: Parameters<typeof card>[1] = {}) => card(BUILD, { plan_key: key, what: "Сделать", commands: ["go test ./..."], ...over });
  const stageOf = (stage: string) => write((tx) => void patchRun(tx, run, { stage_key: stage }, by));

  const control = (name: "return" | "repeat", payload: unknown, expected_rev = runRev(), actor?: CommandActor) =>
    send(envelope(`pipeline.run.${name}`, { campaign: run }, payload, expected_rev), actor);
  const cards = () => readCards(st.port, run).map((one) => ({
    stage: one.stage_key, key: one.plan_key, round: one.round, phase: task(one.task_id).phase, what: one.what, id: one.task_id,
  }));
  /** Что сделает шаг конвейера по тому, что записано. */
  const step = (): readonly StepAction[] => {
    const now = readRun(st.port, run)!;
    return advance({
      run: now, version: readVersion(st.port, now.pipeline_id, now.version!)!, cards: readCardFacts(st.port, run, new Set()),
      plans: { [PLAN]: { ok: true, cards: TODO } }, caps: { authors: 5, reviewers: 5 }, now: 10_000,
    });
  };
  const accept = (id: string) => write((tx) => void tx.run("UPDATE task SET phase = 'accepted', rev = rev + 1 WHERE id = ?", [id]));
  /** Такт остановок ядра: разворачивает намерения отмены. */
  const sweep = () => write((tx) => recoverStops(tx, { nodeId: "n1", clock: { now: () => clock.now }, newId }));
  return { run, write, envelope, send, control, card, early, planned, stageOf, cards, step, task, runRev, accept, all, sweep };
}

type World = ReturnType<typeof world>;
const cardRev = (w: World, id: string) => w.all<{ rev: number }>("SELECT rev FROM pipeline_card WHERE task_id = ?", [id])[0]!.rev;
const code = (result: { error?: { code: string; params: Record<string, unknown> } | undefined }) => result.error?.code;
const about = (actions: readonly StepAction[]) => actions.filter((action) => action.kind !== "link")
  .map((action) => ("task_id" in action ? `${action.kind} ${action.task_id}` : action.kind));

const cardActions = (w: World, id: string) => w.step().filter(action => "task_id" in action && action.task_id === id);

/** Как при настоящем замере, вершина закреплена до записи результата качества. */
function checksAfterAnswer(w: World, id: string, round: number) {
  expect(w.task(id).phase).toBe("review");
  expect(cardActions(w, id)).toEqual([{ kind: "run_quality", task_id: id, step: 1, round }]);
  const check = { task_id: id, step: 1, round };
  const head = w.write(tx => {
    const card = readCards(tx, w.run).find(row => row.task_id === id)!;
    const head = card.head_commit ?? "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
    if (card.head_commit === null) patchCard(tx, id, { head_commit: head }, by);
    expect(startCheck(tx, { ...check, commit_sha: head, run_id: null }, by)).toBe(true);
    return head;
  });
  expect(cardActions(w, id)).toEqual([]);
  w.write(tx => expect(saveQualityResult(tx, check, by.now, {
    outcome: "pass", blocked: [], report: {
      base: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", head, mode: "no-regression", policy: "pipeline",
      findings: [], measured: [{ language: "go", metric: "file_lines", tool: "git", files: 1 }], unmeasured: [],
    },
  }, by.now + 1)).toBe(true));
  expect(cardActions(w, id)).toEqual([{ kind: "run_commands", task_id: id, step: 0, round }]);
  expect(w.cards().find(card => card.id === id)).toMatchObject({ round, phase: "review" });
}

it("повторяет живую приёмку по сохранённому отчёту через команду владельца без примечания", () => {
  const w = world();
  const analyst = w.card(REQ, { phase: "review" });
  const plan = w.card(PLAN);
  const acceptor = w.card(END, { kind: "verify", step: -2 });
  const head = "5813a3b9ffd3e46a8ac26d1f6b77c1d478bc848e";
  const revision = { taskId: analyst, round: 1, head, path: "requirements.md", fileHash: "fixture" };
  w.write(tx => {
    markRequirementsRun(tx, w.run, by);
    patchCard(tx, analyst, { head_commit: head }, by);
    saveRequirementsEdition(tx, w.run, revision, { ok: true, items: [{ id: "R1", title: "Окно", check: "Нажать", expected: "Открыто",
      level: "окно", missing: [], notes: [] }] }, by);
    tx.run("UPDATE task SET phase='accepted' WHERE id=?", [analyst]);
    patchCard(tx, plan, { head_commit: head, plan_round: 1, plan: { ok: true, requirementsRevision: revision,
      cards: [{ key: "ui", title: "Окно", covers: ["R1"], after: [], commands: ["npm test"] }] } }, by);
    const basis = requirementBasis(tx, w.run);
    if (!basis) throw new Error("Не закреплены требования");
    tx.run("INSERT INTO meta(key,value,created_at,updated_at,created_by) VALUES (?,?,1,1,'seed')",
      [wholeCheckKey(w.run), JSON.stringify({ outcome: "pass", candidateHead: head, basis, runId: w.run, checks: [] })]);
    tx.run("INSERT INTO live_run(attempt_id,campaign_id,head,basis,round,requirements_json,report_json) VALUES (?,?,?,?,1,?,?)",
      [`at-${acceptor}`, w.run, head, basis, '[{"id":"R1","level":"окно"}]', '[{"id":"R1","state":"fail","did":"Открыл","saw":"Пусто"}]']);
    patchRun(tx, w.run, { stage_key: END, wait_reason: "returns_exceeded", wait_params: { cause: "live" }, wait_since: 10_000 }, by);
    setRunState(tx, w.run, "waiting_owner", by);
  });
  expect(readRunView(st.port, w.run, () => true, 10_000)?.run.waiting).toMatchObject({ actions: ["repeat", "stop"], params: { retryStage: "dev-build" } });
  expect(w.control("repeat", { stage_key: "dev-build" })).toMatchObject({ status: "ok", new_rev: expect.any(Number) });
  expect(w.cards().filter(card => card.stage === "dev-build")).toMatchObject([{ phase: "inbox", what: "R1: Открыл\nНаблюдение: Пусто" }]);
  expect(readRun(st.port, w.run)).toMatchObject({ state: "running", stage_key: "dev-build", wait_reason: null });
  w.write(tx => {
    patchRun(tx, w.run, { wait_reason: "returns_exceeded", wait_params: { cause: "live", retryStage: "dev-build" }, wait_since: 10_000 }, by);
    setRunState(tx, w.run, "waiting_owner", by);
  });
  expect(readRunView(st.port, w.run, () => true, 10_000)?.run.waiting).toMatchObject({ actions: ["stop"], params: { cause: "live" } });
  expect(code(w.control("repeat", { stage_key: "dev-build" }))).toBe("run_state_conflict");
  expect(w.cards().filter(card => card.stage === "dev-build")).toHaveLength(1);
});

describe("ручной возврат к оппоненту", () => {
  const stage = () => readVersion(st.port, "development", 1)!.stages[6]!.key;
  const report = (w: World, round: number, summary: string) => {
    const task = w.card(stage(), { round });
    const payload = JSON.stringify({ task_id: task, attempt_id: `at-${task}`, result: "pass", summary });
    w.write((tx) => tx.run(
      "INSERT INTO event (id, origin_node_id, origin_seq, source_ts, received_ts, confidence, action, entity_refs_json, result, payload_json, created_at, updated_at, created_by) VALUES (?, 'n1', ?, 1, 1, 'observed', 'result.report', '[]', 'ok', ?, 1, 1, 'seed')",
      [`opinion-${round}`, 911_000 + round, payload],
    ));
  };
  it("второму кругу передаются прежние номера и замечание владельца", () => {
    const w = world(true);
    report(w, 1, "1. Риск миграции\n3. Цена поддержки\n4. Лишнее возражение");
    w.stageOf(stage());
    expect(w.control("return", { stage_key: stage(), note: "Уточнить стоимость" }).status).toBe("ok");
    const renewed = w.cards().at(-1)!;
    expect(renewed.round).toBe(2);
    const brief = readStageBrief(st.port, renewed.id)!;
    expect(brief.instructions).toContain("Замечание владельца: Уточнить стоимость");
    expect(brief.instructions).toContain("1. Риск миграции\n3. Цена поддержки");
    expect(brief.instructions).not.toContain("Лишнее возражение");
  });
  it.each(["return", "repeat"] as const)("третьего раунда нет через %s", (operation) => {
    const w = world(true);
    report(w, 2, "1. Риск миграции");
    report(w, 4, "1. Уточнённый риск миграции");
    w.stageOf(stage());
    const before = w.cards();
    expect(code(w.control(operation, { stage_key: stage(), note: "Ещё раз" }))).toBe("run_state_conflict");
    expect(w.cards()).toEqual(before);
  });
});

/** Идёт исполнение: `model` принята, `ui` на проверке с живой попыткой, `api` ещё не пускалась. */
function building(w: World) {
  const early = w.early();
  const model = w.planned("model");
  const ui = w.planned("ui", { phase: "review" });
  const api = w.planned("api", { phase: "ready" });
  // Связь плана уже записана: без неё шаг сначала связывает, а пускает следующим проходом.
  w.write((tx) => void tx.run("INSERT INTO task_dependency (task_id, depends_on_task_id, kind, created_at, updated_at, created_by) VALUES (?, ?, 'blocks', 1, 1, 'seed')", [api, model]));
  w.stageOf(BUILD);
  return { early, model, ui, api };
}

describe("вернуть на стадию", () => {
  it("с исполнения на архитектуру: непринятые отменены, живая попытка остановлена, принятые целы, у архитектора круг 2", () => {
    const w = world();
    const { early, model, ui, api } = building(w);
    expect(w.control("return", { stage_key: ARCH, note: "Нужна очередь" })).toMatchObject({ status: "accepted_pending" });
    expect([w.task(ui).phase, w.task(api).phase]).toEqual(["cancelled", "cancelled"]);
    expect([...early, model].map((id) => w.task(id).phase)).toEqual(["accepted", "accepted", "accepted", "accepted"]);
    w.sweep();
    expect(w.all("SELECT execution_state FROM execution_attempt WHERE id = ?", [`at-${ui}`])).toEqual([{ execution_state: "stop_requested" }]);
    const fresh = w.cards().filter((one) => one.stage === ARCH && one.round === 2);
    expect(fresh).toMatchObject([{ phase: "inbox", what: "Замечание владельца: Нужна очередь" }]);
    expect(w.task(fresh[0]!.id).title).toBe(ARCH);
    expect(readRun(st.port, w.run)).toMatchObject({ state: "running", stage_key: ARCH });
    expect(about(w.step())).toEqual([`assign ${fresh[0]!.id}`, `launch ${fresh[0]!.id}`]);
  });

  it("повтор той же команды отвечает прежним итогом: карточек и отмен не прибавляется", () => {
    const w = world();
    building(w);
    const body = w.envelope("pipeline.run.return", { campaign: w.run }, { stage_key: ARCH, note: "Раз" }, w.runRev());
    const first = w.send(body);
    const after = w.cards();
    expect(w.send(body)).toEqual(first);
    expect(w.cards()).toEqual(after);
  });

  it("на стадии, где всё принято: одна «Доработка по замечанию» поверх влитого; три замечания подряд", () => {
    const w = world();
    w.early();
    TODO.forEach(({ key }) => w.planned(key, key === "ui" ? { commands: ["npm test"] } : {}));
    const summary = w.card(END, { kind: "summary", phase: "ready" });
    w.stageOf(END);
    w.write((tx) => {
      patchRun(tx, w.run, { wait_reason: "result_ready", wait_params: {}, wait_since: 1, confirmed_stage_key: BUILD }, by);
      setRunState(tx, w.run, "waiting_owner", by);
    });
    const extras = () => w.cards().filter((one) => one.key?.startsWith("note:")).map(({ key, round, phase, what }) => ({ key, round, phase, what }));
    const [one, two, three] = ["раз", "два", "три"].map((note) => `Замечание владельца: ${note}`);

    expect(w.control("return", { stage_key: BUILD, note: "раз" })).toMatchObject({ status: "accepted_pending" });
    expect(w.task(summary).phase).toBe("cancelled");
    expect(readRun(st.port, w.run)).toMatchObject({ state: "running", stage_key: BUILD, wait_reason: null, confirmed_stage_key: PLAN });
    expect(extras()).toEqual([{ key: "note:1", round: 1, phase: "inbox", what: one }]);
    const [first] = w.cards().filter((card) => card.key === "note:1");
    expect(w.task(first!.id).title).toBe("Доработка по замечанию");
    expect(readCards(st.port, w.run).find((card) => card.task_id === first!.id)!.commands).toEqual(["go test ./...", "npm test"]);
    expect(about(w.step())).toEqual([`assign ${first!.id}`, `launch ${first!.id}`]);

    // Пока первая не принята, новое замечание дописывается к ней: ни разу не пущенная остаётся той же карточкой.
    expect(w.control("return", { stage_key: BUILD, note: "два" })).toMatchObject({ status: "ok" });
    expect(extras()).toEqual([{ key: "note:1", round: 1, phase: "inbox", what: `${one}\n\n${two}` }]);

    w.accept(first!.id);
    expect(about(w.step()).map((line) => line.split(" ")[0])).toEqual(["create"]);
    expect(w.control("return", { stage_key: BUILD, note: "три" })).toMatchObject({ status: "ok" });
    expect(extras()).toEqual([
      { key: "note:1", round: 1, phase: "accepted", what: `${one}\n\n${two}` }, { key: "note:2", round: 1, phase: "inbox", what: three },
    ]);
  });

  it("доработка, которую уже пускали, получает новый круг с обоими замечаниями", () => {
    const w = world();
    w.early();
    TODO.forEach(({ key }) => w.planned(key));
    const fix = w.planned("note:1", { phase: "review", what: "Замечание владельца: раз", title: "Доработка по замечанию" });
    w.stageOf(BUILD);
    expect(w.control("return", { stage_key: BUILD, note: "два" })).toMatchObject({ status: "accepted_pending" });
    expect(w.task(fix).phase).toBe("cancelled");
    expect(w.cards().filter((one) => one.key === "note:1" && one.round === 2)).toMatchObject([
      { phase: "inbox", what: "Замечание владельца: раз\n\nЗамечание владельца: два" },
    ]);
  });
});

describe("повторить стадию", () => {
  it("заново идут только непринятые; ни разу не пущенная остаётся той же", () => {
    const w = world();
    const { model, ui, api } = building(w);
    expect(w.control("repeat", { stage_key: BUILD })).toMatchObject({ status: "accepted_pending" });
    expect([w.task(model).phase, w.task(ui).phase, w.task(api).phase]).toEqual(["accepted", "cancelled", "ready"]);
    const again = w.cards().filter((one) => one.key === "ui" && one.round === 2);
    expect(again).toMatchObject([{ phase: "inbox", what: "Сделать" }]);
    // `api` держится за `model`, она принята: пускаются обе непринятые.
    expect(about(w.step()).sort()).toEqual([`assign ${api}`, `assign ${again[0]!.id}`, `launch ${api}`, `launch ${again[0]!.id}`].sort());
  });

  it("всё принято и замечания нет — run_state_conflict, ничего не тронуто", () => {
    const w = world();
    w.early();
    w.stageOf(PLAN);
    const before = w.cards();
    expect(code(w.control("repeat", { stage_key: PLAN }))).toBe("run_state_conflict");
    expect(w.cards()).toEqual(before);
  });
});

describe("ответ по карточке: repeat с card_id", () => {
  /** Карточка `ui` спрошена: проверка команд не прошла, возвраты кончились. Сорвавшийся автор свою работу не сдал. */
  function asked(w: World, reason: "returns_exceeded" | "merge_filter" | "thread_failed" | "silent") {
    const ids = building(w);
    w.write((tx) => {
      if (reason === "thread_failed" || reason === "silent") tx.run("UPDATE task SET phase = 'work' WHERE id = ?", [ids.ui]);
      else tx.run("INSERT INTO pipeline_check (task_id, step, round, commit_sha, started_at, finished_at, outcome, created_at, updated_at, created_by) VALUES (?, 0, 1, 'abc', 1, 2, 'fail', 1, 1, 'seed')", [ids.ui]);
      patchCard(tx, ids.ui, { returns: 3, asked_round: 1, wait_reason: reason, wait_params: {}, wait_since: 1, reminded_round: 1, relaunched_round: 1 }, by);
    });
    return ids;
  }
  const answer = (w: World, id: string, payload: object = {}) => w.control("repeat", { card_id: id, ...payload }, cardRev(w, id));
  const marks = (w: World, id: string) => {
    const card = readCards(st.port, w.run).find((one) => one.task_id === id)!;
    return { asked: card.asked_round, reason: card.wait_reason, returns: card.returns, round: card.round, what: card.what };
  };
  const attempts = (w: World, id: string) => w.all("SELECT execution_state AS state, thread_id AS thread FROM execution_attempt WHERE task_id = ? ORDER BY attempt_no", [id]);
  const sent = (w: World) => w.all<{ payload: string }>("SELECT payload_json AS payload FROM outbox WHERE kind = 'thread.send'").map((row) => JSON.parse(row.payload) as unknown);

  it("с замечанием: пометка снята, счётчик обнулён, шаг возвращает автору без новых проверок; замечание — в задании", () => {
    const w = world();
    const { ui } = asked(w, "returns_exceeded");
    expect(answer(w, ui, { note: "Проверь пустой список" })).toMatchObject({ status: "ok" });
    expect(marks(w, ui)).toEqual({ asked: null, reason: null, returns: 0, round: 1, what: "Сделать\n\nЗамечание владельца: Проверь пустой список" });
    expect(cardActions(w, ui)).toEqual([{ kind: "return", task_id: ui, reason: "owner" }]);
  });

  it.each(["returns_exceeded", "merge_filter"] as const)("без замечания (%s): новый круг проверки без автора, счётчик цел", (reason) => {
    const w = world();
    const { ui } = asked(w, reason);
    expect(answer(w, ui)).toMatchObject({ status: "ok" });
    expect(marks(w, ui)).toMatchObject({ asked: null, returns: 3, round: 2, what: "Сделать" });
    checksAfterAnswer(w, ui, 2);
  });

  it.each(["allow", "return"] as const)("владелец отвечает на защищённые пути: %s", (choice) => {
    const w = world();
    const { ui } = asked(w, "returns_exceeded");
    w.write((tx) => patchCard(tx, ui, {
      head_commit: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb", wait_reason: "protected_paths",
      wait_params: { files: '"private/one.txt"', protectedPaths: '["private/one.txt"]',
        protectedHead: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb" },
    }, by));

    expect(code(answer(w, ui))).toBe("card_not_waiting");
    const payload = { card_id: ui, protected_action: choice };
    expect(w.control("repeat", payload, cardRev(w, ui), ANON)).toMatchObject({ status: "rejected" });
    expect(code(w.control("repeat", payload, cardRev(w, ui) + 1))).toBe("rev_conflict");
    const result = answer(w, ui, { protected_action: choice });
    expect(result).toMatchObject({ status: "ok" });
    expect(marks(w, ui)).toMatchObject({ asked: null, reason: null, round: 1 });
    const row = w.all<{ action: string; payload_json: string }>("SELECT action,payload_json FROM event WHERE id = ?", [result.event_id!])[0]!;
    expect(row.action).toBe("pipeline.run.repeat");
    if (choice === "allow") {
      expect(marks(w, ui).returns).toBe(3);
      expect(JSON.parse(row.payload_json)).toMatchObject({ protected_action: "allow", allowed_paths: ["private/one.txt"] });
      expect(w.all("SELECT value FROM meta WHERE key = ?", [`pipeline:scope-grants:${w.run}`]))
        .toEqual([{ value: '["private/one.txt"]' }]);
    } else {
      expect(cardActions(w, ui)).toEqual([{ kind: "return", task_id: ui, reason: "owner" }]);
      expect(w.all("SELECT value FROM meta WHERE key = ?", [`pipeline:scope-grants:${w.run}`])).toEqual([]);
    }
  });

  it.each([
    ['["private/one.txt"]', '"private/one.txt"', null],
    ['["private/one.txt","private/two.txt"]', '"private/one.txt", "private/two.txt"', {
      files: '"private/two.txt"', protectedPaths: '["private/two.txt"]', protectedHead: "cccccccccccccccccccccccccccccccccccccccc",
    }],
  ] as const)("согласие по одной карточке обновляет вопрос другой: %s", (paths, files, remaining) => {
    const w = world();
    const { ui, api } = building(w);
    const first = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
    const second = "cccccccccccccccccccccccccccccccccccccccc";
    w.write((tx) => {
      for (const id of [ui, api]) tx.run("UPDATE task SET phase = 'review' WHERE id = ?", [id]);
      patchCard(tx, ui, { returns: 3, head_commit: first, asked_round: 1, wait_reason: "protected_paths", wait_since: 1,
        wait_params: { files: '"private/one.txt"', protectedPaths: '["private/one.txt"]', protectedHead: first } }, by);
      patchCard(tx, api, { returns: 2, head_commit: second, asked_round: 1, wait_reason: "protected_paths", wait_since: 1,
        wait_params: { files, protectedPaths: paths, protectedHead: second } }, by);
      patchRun(tx, w.run, { wait_reason: "cards_waiting", wait_params: {}, wait_since: 1 }, by);
      setRunState(tx, w.run, "waiting_owner", by);
    });
    const previousRev = cardRev(w, api);

    expect(answer(w, ui, { protected_action: "allow" })).toMatchObject({ status: "ok" });
    expect(marks(w, ui)).toMatchObject({ asked: null, reason: null, round: 1, returns: 3 });
    expect(readCards(st.port, w.run).find((card) => card.task_id === api)).toMatchObject(
      remaining === null
        ? { asked_round: null, wait_reason: null, wait_params: null, wait_since: null, round: 1, returns: 2, head_commit: "cccccccccccccccccccccccccccccccccccccccc" }
        : { asked_round: 1, wait_reason: "protected_paths", wait_params: remaining, wait_since: 1, round: 1, returns: 2, head_commit: "cccccccccccccccccccccccccccccccccccccccc" },
    );
    expect(code(w.control("repeat", { card_id: api, protected_action: "allow" }, previousRev))).toBe("rev_conflict");
    w.accept(ui);
    if (remaining === null) checksAfterAnswer(w, api, 1);
    else expect(cardActions(w, api)).toEqual([]);
  });

  it("сбой треда: прежняя попытка закрыта, новая ждёт пуска, и шаг её пускает; прочие карточки не трогаются", () => {
    const w = world();
    const { ui, api } = asked(w, "thread_failed");
    expect(answer(w, ui)).toMatchObject({ status: "ok" });
    expect(marks(w, ui)).toMatchObject({ asked: null, reason: null, returns: 3, round: 1 });
    expect(attempts(w, ui)).toMatchObject([{ state: "failed_infra" }, { state: "queued", thread: null }]);
    expect(readCards(st.port, w.run).find((one) => one.task_id === ui)).toMatchObject({ relaunched_round: null, reminded_round: null });
    expect(cardActions(w, ui)).toEqual([{ kind: "launch", task_id: ui }]);
    expect(w.task(api).phase).toBe("ready");
  });

  it("молчащий тред: попытка жива, отсчёт с начала; с замечанием оно уходит в тред", () => {
    const w = world();
    const { ui } = asked(w, "silent");
    expect(answer(w, ui, { note: "Покажи, что сделано" })).toMatchObject({ status: "ok" });
    expect(attempts(w, ui)).toMatchObject([{ state: "running", thread: `thr-${ui}` }]);
    expect(readCards(st.port, w.run).find((one) => one.task_id === ui)).toMatchObject({ reminded_round: 1, asked_round: null });
    expect(sent(w)).toEqual([{ threadId: `thr-${ui}`, text: "Замечание владельца: Покажи, что сделано" }]);
  });

  it("заявка, ждавшая только карточек, идёт дальше; ждущая своего — остаётся ждать", () => {
    for (const [reason, state] of [["cards_waiting", "running"], ["stage_ready", "waiting_owner"]] as const) {
      st.close();
      st = createTestStorage();
      const w = world();
      const { ui } = asked(w, "thread_failed");
      w.write((tx) => {
        tx.run("UPDATE pipeline_run SET state = 'waiting_owner', wait_reason = ?, wait_params_json = '{}', wait_since = 1 WHERE campaign_id = ?", [reason, w.run]);
      });
      expect(answer(w, ui)).toMatchObject({ status: "ok" });
      expect(readRun(st.port, w.run)!.state).toBe(state);
    }
  });

  it("ревизия — карточки, а не заявки; не спрошенная и чужая карточка — свои отказы", () => {
    const w = world();
    const { ui, api } = asked(w, "thread_failed");
    expect(code(w.control("repeat", { card_id: ui }, cardRev(w, ui) + 7))).toBe("rev_conflict");
    expect(code(answer(w, api))).toBe("card_not_waiting");
    expect(code(w.control("repeat", { card_id: "nope" }, 1))).toBe("card_not_found");
    expect(code(w.control("repeat", { card_id: ui, stage_key: BUILD }))).toBe("invalid_payload");
    expect(code(w.control("repeat", {}))).toBe("invalid_payload");
  });
});

describe("отказы", () => {
  it.each([
    ["стадия впереди идущей", { stage_key: END, note: "x" }, "stage_ahead"],
    ["нет такой стадии", { stage_key: "deploy", note: "x" }, "stage_not_found"],
    ["без замечания", { stage_key: ARCH }, "invalid_payload"],
    ["замечание длиннее 4000 знаков", { stage_key: ARCH, note: "я".repeat(4001) }, "invalid_payload"],
  ])("возврат: %s", (_name, payload, expected) => {
    const w = world();
    building(w);
    const before = w.cards();
    expect(code(w.control("return", payload))).toBe(expected);
    expect(w.cards()).toEqual(before);
  });

  it.each(["stopped", "done"] as const)("заявка %s назад не идёт", (state) => {
    const w = world();
    building(w);
    w.write((tx) => void setRunState(tx, w.run, state, by));
    const result = w.control("return", { stage_key: ARCH, note: "x" });
    expect([code(result), result.error?.params.state]).toEqual(["run_state_conflict", state]);
  });

  it("без доказательства владельца недоступна", () => {
    const w = world();
    building(w);
    const before = w.cards();
    expect(w.control("return", { stage_key: ARCH, note: "x" }, w.runRev(), ANON).status).toBe("rejected");
    expect(w.cards()).toEqual(before);
  });
});

// ── Ревью К11: после всякого ответа следующий такт знает, что делать ──────────────────────────────

const reply = (w: World, id: string, note?: string) => w.control("repeat", { card_id: id, ...(note === undefined ? {} : { note }) }, cardRev(w, id));
const failedRun = (tx: Tx, task: string) => tx.run("INSERT INTO pipeline_check (task_id, step, round, commit_sha, started_at, finished_at, outcome, created_at, updated_at, created_by) VALUES (?, 0, 1, 'abc', 1, 2, 'fail', 1, 1, 'seed')", [task]);
const ask = (w: World, id: string, reason: string, params: Record<string, string> = {}) =>
  w.write((tx) => void patchCard(tx, id, { asked_round: 1, wait_reason: reason as "silent", wait_params: params, wait_since: 1, returns: 3, reminded_round: 1 }, by));

/** Карточка, стоящая на этом вопросе так, как её оставляют исполнитель и надзор. */
function stuckOn(w: World, reason: string): string {
  const { ui, api } = building(w);
  const set = (id: string, sql: string) => w.write((tx) => void tx.run(sql, [id]));
  if (reason === "thread_failed" || reason === "silent" || reason === "permission_pending") set(ui, "UPDATE task SET phase = 'work' WHERE id = ?");
  if (reason === "returns_exceeded") w.write((tx) => void failedRun(tx, ui));
  if (reason === "conflict_unresolved") {
    w.write((tx) => void patchCard(tx, ui, { merge: { round: 1, outcome: "conflict", files: ["a.ts"] } }, by));
    const fix = w.card(BUILD, { kind: "conflict", phase: "review", subject_task_id: ui, title: "fix", what: "влей", commands: ["go test ./..."] });
    w.write((tx) => void failedRun(tx, fix));
    ask(w, fix, reason);
    return fix;
  }
  const id = reason === "step_refused" ? api : ui;
  ask(w, id, reason, reason === "step_refused" ? { code: "host_unreachable" } : {});
  return id;
}

describe("каждый вопрос карточки × каждый ответ: следующий такт идёт дальше", () => {
  it.each([
    ["returns_exceeded", ["run_quality"], ["return"], 2, 1],
    ["conflict_unresolved", ["run_quality"], ["return"], 2, 1],
    ["merge_filter", ["run_quality"], ["return"], 2, 1],
    ["check_cancelled", ["run_quality"], ["return"], 2, 1],
    ["command_unavailable", ["run_quality"], ["return"], 2, 1],
    // Неснимаемая приёмка и конфликт без места в пределе на карточке: без замечания — тот же шаг тем же кругом.
    ["reconcile_question", ["run_quality"], ["return"], 1, 1],
    ["limit_cards", ["run_quality"], ["return"], 1, 1],
    ["thread_failed", ["launch"], ["launch"], 1, 2],
    ["step_refused", ["assign", "launch"], ["assign", "launch"], 1, 1],
    // Тред жив: нового действия нет, карточка идёт своим ходом.
    ["silent", [], [], 1, 1],
    ["permission_pending", [], [], 1, 1],
  ] as const)("%s", (reason, without, withNote, withoutRound, withRound) => {
    for (const [note, expected, round] of [[undefined, without, withoutRound], ["Поправь", withNote, withRound]] as const) {
      st.close();
      st = createTestStorage();
      const w = world();
      const id = stuckOn(w, reason);
      expect([reason, note, reply(w, id, note).status]).toEqual([reason, note, expect.stringMatching(/^(ok|accepted_pending)$/)]);
      const actions = w.step();
      expect([reason, note, actions.filter((action) => "task_id" in action && action.task_id === id).map((action) => action.kind)])
        .toEqual([reason, note, [...expected]]);
      expect(actions.filter((action) => action.kind === "ask_owner")).toEqual([]);
      expect(readCards(st.port, w.run).find((one) => one.task_id === id)).toMatchObject({ wait_reason: null, round });
      if (expected[0] === "run_quality") checksAfterAnswer(w, id, round);
    }
  });

  it("вопрос о плане и о сверке отвечается повтором стадии: карточка возвращается автору и с замечанием, и без", () => {
    for (const note of [undefined, "Поправь"]) {
      st.close();
      st = createTestStorage();
      const w = world();
      w.card(REQ);
      w.card(ARCH);
      const plan = w.card(PLAN, { phase: "review" });
      w.stageOf(PLAN);
      w.write((tx) => {
        patchCard(tx, plan, { asked_round: 1 }, by);
        patchRun(tx, w.run, { wait_reason: "plan_rejected", wait_params: {}, wait_since: 1 }, by);
        setRunState(tx, w.run, "waiting_owner", by);
      });
      expect(code(w.control("repeat", { card_id: plan }, cardRev(w, plan)))).toBe("card_not_waiting");
      expect(w.control("repeat", { stage_key: PLAN, ...(note === undefined ? {} : { note }) })).toMatchObject({ status: "ok" });
      expect(readRun(st.port, w.run)!.state).toBe("running");
      expect(w.step().filter((action) => action.kind === "return")).toEqual([{ kind: "return", task_id: plan, reason: "owner" }]);
    }
  });

  it("ждали только карточек, «Пауза», ответ, «Продолжить» — заявка идёт, вопроса заявки не остаётся", () => {
    const w = world();
    const id = stuckOn(w, "returns_exceeded");
    w.write((tx) => {
      patchRun(tx, w.run, { wait_reason: "cards_waiting", wait_params: { cards: 1 }, wait_since: 1 }, by);
      setRunState(tx, w.run, "waiting_owner", by);
    });
    expect(w.send(w.envelope("pipeline.run.pause", { campaign: w.run }, {}, w.runRev())).status).toBe("ok");
    expect(reply(w, id).status).toBe("ok");
    expect(readRun(st.port, w.run)).toMatchObject({ state: "paused", wait_reason: null });
    expect(w.send(w.envelope("pipeline.run.resume", { campaign: w.run }, {}, w.runRev())).status).toBe("ok");
    expect(readRun(st.port, w.run)!.state).toBe("running");
    checksAfterAnswer(w, id, 2);
  });

  it("ответ на прежний вопрос после нового — rev_conflict: ревизия карточки растёт с вопросом", () => {
    const w = world();
    const id = stuckOn(w, "silent");
    const seen = cardRev(w, id);
    ask(w, id, "thread_failed");
    expect(code(w.control("repeat", { card_id: id }, seen))).toBe("rev_conflict");
  });

  it("итог не отвечается по карточке", () => {
    const w = world();
    building(w);
    const sum = w.card(END, { kind: "summary", phase: "ready" });
    w.write((tx) => void patchCard(tx, sum, { asked_round: 1 }, by));
    expect(code(reply(w, sum, "x"))).toBe("card_not_waiting");
  });

  it("замечание молчащему автору обнуляет счётчик возвратов и начинает отсчёт молчания заново", () => {
    const w = world();
    const id = stuckOn(w, "silent");
    w.write((tx) => void tx.run("INSERT INTO meta (key, value, created_at, updated_at, created_by) VALUES (?, '5', 1, 1, 'pipeline')", [`watch:idle:at-${id}`]));
    expect(reply(w, id, "Покажи").status).toBe("ok");
    expect(readCards(st.port, w.run).find((one) => one.task_id === id)).toMatchObject({ returns: 0, reminded_round: 1 });
    expect(w.all("SELECT value FROM meta WHERE key LIKE 'watch:idle:%'")).toEqual([{ value: "10000" }]);
  });

  it("новый пуск невозможен (ревизия профиля в архиве) — вопрос снимается новой карточкой с тем же заданием", () => {
    const w = world();
    const id = stuckOn(w, "thread_failed");
    w.write((tx) => void tx.run("UPDATE agent_profile_revision SET state = 'archived' WHERE id = 'pr1'"));
    expect(reply(w, id).status).toBe("accepted_pending");
    expect(w.task(id).phase).toBe("cancelled");
    expect(w.cards().filter((one) => one.key === "ui" && one.round === 2)).toMatchObject([{ phase: "inbox", what: "Сделать" }]);
  });

  it("повтор стадии при ждущем конфликте трогает только его: идущие карточки не отменяются", () => {
    const w = world();
    const fix = stuckOn(w, "conflict_unresolved");
    const before = w.cards().map((one) => [one.id, one.phase]);
    expect(w.control("repeat", { stage_key: BUILD })).toMatchObject({ status: "ok" });
    expect(w.cards().map((one) => [one.id, one.phase])).toEqual(before);
    expect(readCards(st.port, w.run).find((one) => one.task_id === fix)).toMatchObject({ round: 2, wait_reason: null });
  });
});

describe("карточки нового круга", () => {
  const criteria = (w: World, id: string) => w.all<{ command: string }>(
    "SELECT m.command AS command FROM criterion c JOIN criterion_command m ON m.criterion_id = c.id WHERE c.task_id = ? AND c.mandatory = 1 ORDER BY c.rowid", [id])
    .map((row) => row.command);
  const fresh = (w: World, key: string, round: number) => w.cards().find((one) => one.key === key && one.round === round)!.id;

  it("получают команды обязательными критериями и продолжают от прежней ветки", () => {
    const w = world();
    const { ui } = building(w);
    w.write((tx) => void patchCard(tx, ui, { head_branch: "bb/ui-1" }, by));
    expect(w.control("return", { stage_key: BUILD, note: "Поправь" })).toMatchObject({ status: "accepted_pending" });
    const again = fresh(w, "ui", 2);
    expect(criteria(w, again)).toEqual(["go test ./..."]);
    expect(readCards(st.port, w.run).find((one) => one.task_id === again)).toMatchObject({ head_branch: "bb/ui-1" });
  });

  it("«Доработка» — объединение команд карточек плана; что не помещается в поручение, названо в задании", () => {
    const w = world();
    w.early();
    const long = (name: string) => `${name} ${"x".repeat(900)}`;
    w.planned("model", { commands: [long("a"), long("b")] });
    w.planned("ui", { commands: [long("b"), long("c")] });
    w.stageOf(BUILD);
    expect(w.control("return", { stage_key: BUILD, note: "Поправь" })).toMatchObject({ status: "ok" });
    const extra = w.cards().find((one) => one.key === "note:1")!;
    expect(criteria(w, extra.id)).toEqual([long("a"), long("b")]);
    expect(extra.what).toBe("Замечание владельца: Поправь\n\nКоманды карточек плана не поместились в поручение целиком: прогони все проверки проекта.");
  });
});

describe("повторное ревью К11: стадия владельца, отказ без карточки, срок", () => {
  /** Заявка дошла до итога: всё принято, «Итог» ждёт владельца. */
  function ready(w: World) {
    building(w);
    w.write((tx) => void tx.run("UPDATE task SET phase = 'accepted' WHERE campaign_id = ?", [w.run]));
    const sum = w.card(END, { kind: "summary", phase: "ready" });
    w.stageOf(END);
    return sum;
  }
  const asking = (w: World, reason: "step_refused" | "limit_time", params: Record<string, string> = {}) => w.write((tx) => {
    patchRun(tx, w.run, { wait_reason: reason, wait_params: params, wait_since: 1 }, by);
    setRunState(tx, w.run, "waiting_owner", by);
  });
  const resume = (w: World) => w.send(w.envelope("pipeline.run.resume", { campaign: w.run }, {}, w.runRev()));

  it.each([["return", { note: "Поправь" }], ["repeat", { note: "Поправь" }], ["repeat", {}]] as const)(
    "%s на стадию владельца — stage_not_found: замечание там некому исполнить", (name, body) => {
      const w = world();
      const sum = ready(w);
      const before = w.cards();
      expect(code(w.control(name, { stage_key: END, ...body }))).toBe("stage_not_found");
      expect(w.cards()).toEqual(before);
      expect(w.task(sum).phase).toBe("ready");
    });

  it("замечание по карточке «Итог» тоже не принимается; без замечания её шаг повторяется", () => {
    const w = world();
    const sum = ready(w);
    ask(w, sum, "step_refused", { code: "git_busy" });
    expect(code(reply(w, sum, "Поправь"))).toBe("stage_not_found");
    expect(reply(w, sum).status).toBe("ok");
  });

  it.each(["repeat", "resume"] as const)("заявка ждёт со step_refused без карточки — %s снимает вопрос и ничего не переделывает", (way) => {
    const w = world();
    w.card(REQ);
    w.card(ARCH);
    asking(w, "step_refused", { code: "git_busy" });
    const before = w.cards();
    const result = way === "resume" ? resume(w) : w.control("repeat", { stage_key: REQ });
    expect(result).toMatchObject({ status: "ok" });
    expect(readRun(st.port, w.run)).toMatchObject({ state: "running", wait_reason: null, stage_key: REQ, confirmed_stage_key: null });
    expect(w.cards()).toEqual(before);
    expect(w.step().map((action) => action.kind)).toContain("create");
  });

  it.each([["deploy", "stage_not_found"], [END, "stage_ahead"], [BUILD, "stage_ahead"]] as const)(
    "повтор отказавшего шага называет стадию так же строго: %s — %s, вопрос остаётся", (stage, expected) => {
      const w = world();
      w.card(REQ);
      w.card(ARCH);
      asking(w, "step_refused", { code: "git_busy" });
      expect(code(w.control("repeat", { stage_key: stage }))).toBe(expected);
      expect(readRun(st.port, w.run)).toMatchObject({ state: "waiting_owner", wait_reason: "step_refused" });
    });

  it("повтор отказавшего шага стадией владельца — stage_not_found", () => {
    const w = world();
    ready(w);
    asking(w, "step_refused", { code: "git_busy" });
    expect(code(w.control("repeat", { stage_key: END }))).toBe("stage_not_found");
  });

  it.each(["return", "repeat"] as const)("%s стадии при limit_time поднимает срок на часы версии, как «Продолжить»", (name) => {
    const w = world();
    building(w);
    w.write((tx) => void patchRun(tx, w.run, { deadline_at: 5_000 }, by));
    asking(w, "limit_time");
    expect(w.control(name, { stage_key: BUILD, note: "Поправь" })).toMatchObject({ status: expect.stringMatching(/^(ok|accepted_pending)$/) });
    expect(readRun(st.port, w.run)).toMatchObject({ state: "running", deadline_at: 10_000 + 12 * 3_600_000 });
    expect(w.step().filter((action) => action.kind === "ask_owner")).toEqual([]);
  });
});


// Ревью hot3, находка 1.
describe("замечание на вопрос о неостановленной снятой проверке", () => {
  it("снятую работу повторно не отменяют, замечание уходит автору новым кругом", () => {
    const w = world();
    const { ui } = building(w);
    const review = w.card(BUILD, { kind: "verify", subject_task_id: ui, step: 0, title: "check" });
    w.write((tx) => {
      tx.run("UPDATE task SET phase = 'cancelled' WHERE id = ?", [review]);
      patchCard(tx, ui, { asked_round: 1, wait_reason: "step_refused", wait_params: { code: "thread_stop_failed", task: review }, wait_since: 1 }, by);
    });
    expect(w.control("repeat", { card_id: ui, note: "Сделай иначе" }, cardRev(w, ui))).toMatchObject({ status: "ok" });
    expect(readCards(st.port, w.run).find((one) => one.task_id === ui)).toMatchObject({ asked_round: null, wait_reason: null, what: "Сделать\n\nЗамечание владельца: Сделай иначе" });
    expect(w.task(review).phase).toBe("cancelled");
    expect(w.step().filter((action) => "task_id" in action && action.task_id === ui)).toEqual([{ kind: "return", task_id: ui, reason: "owner" }]);
  });
});
