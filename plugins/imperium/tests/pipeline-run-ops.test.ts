import { readRunView } from "../src/core/application/view/pipeline-read.ts";

import { linkReviewIdea } from "../src/core/storage/review-ideas.ts";

import { existingProjectPipeline } from "../src/core/orchestration/pipeline/builtin-existing-project.ts";
// К8 (T1575, contract.md «Команды»): заявка — создать, отдать в работу, пауза, продолжить, остановить. Настоящие база,
// приложение и проверяющий; конвейер «Разработка» записан хранилищем К1.
import { afterEach, describe, expect, it } from "vitest";
import { composeApplication } from "../src/composition/application.ts";
import { composePipelineRuns } from "../src/composition/pipeline-run.ts";
import { addChatIdea, writeBacklog } from "../src/core/application/chat-idea.ts";
import { contractTransitions } from "../src/composition/planning.ts";
import { pipelineRunsPort } from "../src/core/orchestration/pipeline/run-port.ts";
import { createPipelineAccept } from "../src/adapters/bb/pipeline-accept.ts";
import type { OpenResultRepo } from "../src/adapters/bb/pipeline-result-repo.ts";
import type { CommandActor } from "../src/core/application/envelope.ts";
import type { RepoRefusal } from "../src/core/ports/repo-refusal.ts";
import { createTestEvidence, OPEN_LAYERS } from "./support/ops-kit.ts";
import { createSnapshotLoader } from "../src/core/application/ops/snapshot.ts";
import { readCardsView } from "../src/core/application/view/pipeline-board.ts";
import { readRunsView } from "../src/core/application/view/pipeline-read.ts";
import { developmentPipeline } from "../src/core/orchestration/pipeline/builtin-development.ts";
import { advance } from "../src/core/orchestration/pipeline/advance.ts";
import { readCardFacts } from "../src/core/orchestration/pipeline/facts.ts";
import { addCard, patchCard, patchRun, readRun, readVersion, saveVersion, setRunState } from "../src/core/orchestration/pipeline/store.ts";
import { runMigrations } from "../src/core/storage/migrate.ts";
import { MIGRATION_DEFS } from "../src/core/storage/migrations/index.ts";
import { createUnitOfWork } from "../src/core/storage/unit-of-work.ts";
import { createTestStorage } from "./support/sqlite-port.ts";

const OWNER: CommandActor = { kind: "user", id: "owner", via: "ui", assurance: "A2" };
const ANON: CommandActor = { kind: "user", id: "cli-user", via: "cli", assurance: "A0" };
const HOUR = 3_600_000;
const AUTHOR = { name: "Владелец Репозитория", email: "owner@example.test" };

const open: ReturnType<typeof createTestStorage>[] = [];
afterEach(() => { for (const st of open.splice(0)) st.close(); });

interface Options {
  readonly archived?: boolean;
  readonly bound?: boolean;
  /** Пара, для которой профиль сделать нельзя; по умолчанию все профили есть. */
  readonly missing?: { readonly role: string; readonly model: { readonly provider_id: string; readonly model_id: string } };
  /** Автор, прочитанный до команды; `"unread"` — хост не ответил. */
  readonly author?: typeof AUTHOR | RepoRefusal | null | "unread";
  /** Стадии конвейера, где после карточек ждут владельца. */
  readonly waitOwner?: boolean;
  readonly choice?: boolean;
}

/** База с проектом и конвейером «Разработка» по настройкам набора. */
function seeded({ archived, bound = true, waitOwner, choice }: Options) {
  const st = createTestStorage();
  open.push(st);
  if (!runMigrations({ holdBreaking: false, port: st.port, host: st.host, defs: MIGRATION_DEFS, now: () => 0 }).ok) throw new Error("migrations");
  st.port.run("INSERT INTO project (id, name, created_at, updated_at, created_by) VALUES ('p1', 'p1', 1, 1, 'seed')");
  if (bound) {
    st.port.run("INSERT INTO project_binding (id, project_id, node_id, bb_project_id, state, created_at, updated_at, created_by) VALUES ('b1', 'p1', 'n1', 'bb1', 'active', 1, 1, 'seed')");
  }
  const uow = createUnitOfWork(st.port, () => null);
  const write = (work: Parameters<typeof uow.run>[0]) => {
    const done = uow.run(work);
    if (!done.ok) throw new Error(done.error.code);
  };
  write((tx) => {
    const { id, name, definition } = developmentPipeline((family) => ({ provider_id: "claude-code", model_id: `claude-${family}-5-5` }));
    const stages = definition.stages.map((stage, at) => {
      if (stage.kind === "owner" && choice) return { ...stage, decision: "new-project" as const };
      return at === 0 && waitOwner && stage.kind !== "owner" ? { ...stage, waitOwner: true } : stage;
    });
    if (!saveVersion(tx, { id, name, definition: { ...definition, stages }, base_version: 0 }, { actor: "seed", now: 1 }).ok) throw new Error("pipeline");
  });
  if (archived) st.port.run("UPDATE pipeline SET state = 'archived'");
  return { st, uow, write };
}

function world(options: Options = {}) {
  const { st, uow, write } = seeded(options);
  const clock = { now: 10_000 };
  const issuer = createTestEvidence(st, {}, clock);
  let ids = 0;
  const newId = () => `01930000-0000-7000-8000-${String(++ids).padStart(12, "0")}`;
  const composed = composeApplication({
    uow, originNodeId: "n1", now: () => clock.now, newId, reportPersistFailure: () => undefined,
    loadSnapshot: createSnapshotLoader({ profileLayers: () => ({ layers: OPEN_LAYERS, invariantClass: "ordinary", profileId: "p-layers" }) }),
    ownerConfigured: () => true, ownerProofEnabled: true, boundary: issuer.subjects.boundary, ownerProof: issuer.subjects.ownerProof,
  });
  // Репозиторий итога каждый тест подставляет свой: транспорт и операция делят один экземпляр приёмки.
  let repo: OpenResultRepo = async () => undefined;
  const pipeline = createPipelineAccept((context, campaign) => repo(context, campaign));
  composePipelineRuns({
    observed: pipeline.observed,
    registerOperation: composed.registerOperation, permissions: composed.permissions, stops: { nodeId: "n1", clock: { now: () => clock.now }, newId },
    profiles: () => options.missing ?? null,
    author: () => {
      const { author } = options;
      if (author === "unread") return undefined;
      if (author && "refused" in author) return author;
      return { value: author === undefined ? AUTHOR : author };
    },
  });
  let n = 0;
  type Over = { scope?: Record<string, string>; payload?: unknown; expected_rev?: number; actor?: CommandActor };
  /** Команда и свидетельство субъекта о ней. */
  const signed = (name: string, over: Over = {}) => {
    const envelope = {
      command_id: `01930000-0000-7000-9000-${String(++n).padStart(12, "0")}`, name, scope: over.scope ?? { project: "p1" },
      payload: over.payload ?? {}, issued_at: 1, correlation_id: "corr", ...(over.expected_rev === undefined ? {} : { expected_rev: over.expected_rev }),
    };
    return [envelope, issuer.evidence(over.actor ?? OWNER, envelope)] as const;
  };
  const run = (name: string, over: Over = {}) => composed.application.execute(...signed(name, over));
  const all = <T = Record<string, unknown>>(sql: string) => st.port.all<T & object>(sql).map((row) => ({ ...row }));
  const create = (payload: Partial<{ pipeline_id: string; title: string; text: string; start: boolean }> = {}) =>
    run("pipeline.run.create", { payload: { pipeline_id: "development", title: "Todo", text: "Сделать список дел", start: false, ...payload } });
  /** Команда по заявке с её текущей ревизией. */
  const on = (name: string, runId: string, actor?: CommandActor) => {
    const [row] = all<{ rev: number }>(`SELECT rev FROM pipeline_run WHERE campaign_id = '${runId}'`);
    return run(name, { scope: { campaign: runId }, expected_rev: row!.rev, ...(actor ? { actor } : {}) });
  };
  const made = (start: boolean) => create({ start }).entity_refs[0]!.id;
  const state = (runId: string) => readRun(st.port, runId)!.state;
  /** Кнопка принятия из панели: команда и, если просили, слияние. */
  const accept = (open: OpenResultRepo) => {
    repo = open;
    const prepared = pipeline.prepare({
      application: composed.application, storage: { uow }, clock: { now: () => clock.now },
      boundary: issuer.subjects.boundary, ownerProof: issuer.subjects.ownerProof, permissions: composed.permissions,
    } as never);
    return (command: ReturnType<typeof signed>) => prepared(command[0], command[1], () => false);
  };
  return { st, write, clock, run, signed, accept, on, create, made, state, all, newId };
}

const code = (result: { error?: { code: string; params: Record<string, unknown> } | undefined }) => [result.error?.code, result.error?.params.state];
const counts = (all: ReturnType<typeof world>["all"]) =>
  all<{ n: number }>("SELECT (SELECT COUNT(*) FROM campaign) + (SELECT COUNT(*) FROM pipeline_run) AS n")[0]!.n;

it("показывать итог как есть можно только владельцу и только из вопроса общей проверки", () => {
  const w = world();
  const id = w.made(true);
  const by = { actor: "pipeline", now: 1 };
  w.write((tx) => {
    tx.run("INSERT INTO task (id, campaign_id, project_id, title, phase, availability, rev, created_at, updated_at, created_by) VALUES ('summary', ?, 'p1', 'Итог', 'inbox', 'runnable', 1, 1, 1, 'pipeline')", [id]);
    addCard(tx, { task_id: "summary", campaign_id: id, stage_key: "dev-acceptance", kind: "summary", plan_key: null, role: null, label: null, what: null, commands: null, subject_task_id: null, step: null, round: 1 }, by);
    patchCard(tx, "summary", { asked_round: 1, wait_reason: "step_refused", wait_since: 1, wait_params: { code: "git_failed" } }, by);
  });
  const show = (actor: CommandActor) => w.run("pipeline.run.repeat", { actor, scope: { campaign: id },
    payload: { card_id: "summary", show_as_is: true }, expected_rev: w.st.port.get<{ rev: number }>("SELECT rev FROM pipeline_card WHERE task_id = 'summary'")!.rev });
  expect(show(OWNER)).toMatchObject({ status: "rejected", error: { code: "card_not_waiting" } });
  w.write((tx) => patchCard(tx, "summary", { wait_params: {
    wholeCheckHead: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", wholeCheckWarning: "Общая проверка не выполнена: команда не запустилась",
  } }, by));
  const agent: CommandActor = { kind: "agent", id: "agent", via: "tool", assurance: "A1attested", attempt_id: "agent-attempt" };
  expect(show(agent)).toMatchObject({ status: "rejected" });
  expect(show(ANON)).toMatchObject({ status: "rejected" });
  expect(w.st.port.get("SELECT asked_round, wait_reason FROM pipeline_card WHERE task_id = 'summary'")).toEqual({ asked_round: 1, wait_reason: "step_refused" });
});

describe("pipeline.run.create", () => {
  it("кладёт заявку в бэклог: кампания с принятым контрактом, версии у заявки нет", () => {
    const w = world();
    const result = w.create();
    expect(result.status).toBe("ok");
    const id = result.entity_refs[0]!.id;
    expect(result.entity_refs[0]!.type).toBe("campaign");
    expect(readRun(w.st.port, id)).toMatchObject({
      campaign_id: id, pipeline_id: "development", version: null, branch: `imperium/${id}`, state: "backlog", stage_key: null, limits: null, started_at: null,
    });
    const [campaign] = w.all("SELECT project_id, title, goal, state, contract_rev_id IS NOT NULL AS contract FROM campaign");
    expect(campaign).toEqual({ project_id: "p1", title: "Todo", goal: "Сделать список дел", state: "active", contract: 1 });
    expect(w.all("SELECT text FROM requirement")).toEqual([{ text: "Сделать список дел" }]);
  });

  it("со start: true сразу идёт на последней версии", () => {
    const w = world();
    const id = w.made(true);
    expect(readRun(w.st.port, id)).toMatchObject({ state: "running", version: 1, stage_key: "dev-requirements", limits: { cards: 40, runHours: 12 }, started_at: 10_000, deadline_at: 10_000 + 12 * HOUR });
  });

  it.each([
    ["конвейера нет", {}, { pipeline_id: "nope" }, "pipeline_not_found"],
    ["конвейер в архиве", { archived: true }, {}, "pipeline_archived"],
    ["текст длиннее 16000 знаков", {}, { text: "я".repeat(16_001) }, "text_too_large"],
    ["проект не привязан", { bound: false }, {}, "project_not_bound"],
  ])("отклоняет и ничего не пишет: %s", (_name, options, payload, expected) => {
    const w = world(options);
    expect(w.create(payload).error?.code).toBe(expected);
    expect(counts(w.all)).toBe(0);
  });

  it("без доказательства владельца недоступна", () => {
    const w = world();
    const result = w.run("pipeline.run.create", { actor: ANON, payload: { pipeline_id: "development", title: "Todo", text: "x", start: true } });
    expect(result.status).toBe("rejected");
    expect(counts(w.all)).toBe(0);
  });
});

describe("pipeline.run: управление", () => {
  it("отдаёт из бэклога в работу один раз", () => {
    const w = world();
    const id = w.made(false);
    expect(w.on("pipeline.run.start", id).status).toBe("ok");
    expect(readRun(w.st.port, id)).toMatchObject({ state: "running", version: 1 });
    expect(code(w.on("pipeline.run.start", id))).toEqual(["run_state_conflict", "running"]);
  });

  it("пауза и продолжение меняют только состояние заявки", () => {
    const w = world();
    const id = w.made(true);
    expect(w.on("pipeline.run.pause", id).status).toBe("ok");
    expect(w.state(id)).toBe("paused");
    expect(code(w.on("pipeline.run.pause", id))).toEqual(["run_state_conflict", "paused"]);
    expect(w.on("pipeline.run.resume", id).status).toBe("ok");
    expect(w.state(id)).toBe("running");
    expect(w.all("SELECT state FROM campaign")).toEqual([{ state: "active" }]);
  });

  it.each([
    ["pipeline.run.resume", {}, "running"],
    ["pipeline.run.pause", {}, "paused"],
    ["pipeline.run.stop", {}, "stopped"],
    ["pipeline.run.return", { stage_key: "dev-requirements", note: "Уточнить сценарии просмотра истории счёта" }, "running"],
  ] as const)("команда %s выключает доделывание", (name, payload, state) => {
    const w = world();
    const id = w.made(true);
    const scope = { campaign: id };
    const mode = () => readRun(w.st.port, id)!.finish_started;
    expect(w.run("pipeline.run.pause", { scope, payload: { finish_started: true }, actor: ANON }).status).toBe("ok");
    expect(mode()).toBe(1);
    const agent: CommandActor = { kind: "agent", id: "agent", via: "tool", assurance: "A1attested", attempt_id: "agent-attempt" };
    expect(w.on("pipeline.run.resume", id, agent).status).toBe("rejected");
    expect(mode()).toBe(1);
    const expected_rev = readRun(w.st.port, id)!.rev;
    expect(w.run(name, { scope, payload, expected_rev }).status).toBe("ok");
    expect(readRun(w.st.port, id)).toMatchObject({ state, finish_started: 0 });
  });

  it("выключает доделывание только после отправки изменения из ожидания ответа", () => {
    const w = world();
    const id = w.made(true);
    const scope = { campaign: id };
    expect(w.run("pipeline.run.pause", { scope, payload: { finish_started: true } }).status).toBe("ok");
    expect(w.run("change.create", { scope, payload: { text: " " } }).error?.code).toBe("invalid_payload");
    expect(readRun(w.st.port, id)?.finish_started).toBe(1);
    w.st.port.run("UPDATE pipeline_run SET state='waiting_owner',wait_reason='cards_waiting',wait_params_json='{}',wait_since=1 WHERE campaign_id=?", [id]);
    const edit = w.run("change.create", { scope, payload: { text: "Показывать операторам только подтверждённые версии счетов" } });
    expect(edit.status).toBe("ok");
    expect(readRun(w.st.port, id)).toMatchObject({ state: "running", finish_started: 0, wait_reason: null });
    expect(w.all("SELECT COUNT(*) AS n FROM change_request")).toEqual([{ n: 1 }]);
  });

  it.each(["pipeline.run.pause", "pipeline.run.resume"])("из бэклога %s нельзя", (name) => {
    const w = world();
    const id = w.made(false);
    expect(code(w.on(name, id))).toEqual(["run_state_conflict", "backlog"]);
  });

  const waiting = (w: ReturnType<typeof world>, reason: string, params: object) =>
    w.st.port.run("UPDATE pipeline_run SET state = 'waiting_owner', deadline_at = 5000, wait_reason = ?, wait_params_json = ?, wait_since = 1", [reason, JSON.stringify(params)]);

  it.each([
    ["истёкшего срока даёт часы версии от сейчас", "limit_time", {}, { deadline_at: 20_000 + 12 * HOUR, limits: { cards: 40, runHours: 12 }, confirmed_stage_key: null }],
    ["предела карточек добавляет предел версии", "limit_cards", {}, { deadline_at: 5000, limits: { cards: 80, runHours: 12 }, confirmed_stage_key: null }],
    ["ожидания после стадии подтверждает её", "stage_ready", { stageKey: "dev-plan" }, { deadline_at: 5000, limits: { cards: 40, runHours: 12 }, confirmed_stage_key: "dev-plan" }],
  ])("продолжение после %s", (_name, reason, params, expected) => {
    const w = world();
    const id = w.made(true);
    waiting(w, reason, params);
    w.clock.now = 20_000;
    expect(w.on("pipeline.run.resume", id).error).toBeUndefined();
    expect(readRun(w.st.port, id)).toMatchObject({ state: "running", wait_reason: null, wait_params: null, wait_since: null, ...expected });
  });

  it("устаревшая ревизия отклоняется", () => {
    const w = world();
    const id = w.made(true);
    const result = w.run("pipeline.run.pause", { scope: { campaign: id }, expected_rev: 999 });
    expect(result.status).toBe("conflict");
    expect(w.state(id)).toBe("running");
  });

  it("остановка просит остановить живые попытки карточек и только их", () => {
    const w = world();
    const id = w.made(true);
    const card = (task: string, attemptState: string) => {
      w.st.port.run("INSERT INTO task (id, campaign_id, project_id, title, phase, availability, created_at, updated_at, created_by) VALUES (?, ?, 'p1', ?, 'work', 'runnable', 1, 1, 'seed')", [task, id, task]);
      w.st.port.run("INSERT INTO assignment (id, task_id, profile_revision_id, assignee_node_id, authority_json, state, created_at, updated_at, created_by) VALUES (?, ?, 'rev-1', 'n1', '{}', 'active', 1, 1, 'seed')", [`as-${task}`, task]);
      w.st.port.run("INSERT INTO execution_attempt (id, task_id, assignment_id, attempt_no, node_id, fence_epoch, fence_attempt, execution_state, created_at, updated_at, created_by) VALUES (?, ?, ?, 1, 'n1', 0, 1, ?, 1, 1, 'seed')", [`att-${task}`, task, `as-${task}`, attemptState]);
      w.st.port.run("UPDATE task SET current_attempt_id = ?, current_assignment_id = ? WHERE id = ?", [`att-${task}`, `as-${task}`, task]);
      w.write((tx) => void addCard(tx, {
        task_id: task, campaign_id: id, stage_key: "dev-build", kind: "work", plan_key: task, role: null, label: null, what: null, commands: null,
        subject_task_id: null, step: null, round: 1,
      }, { actor: "seed", now: 1 }));
    };
    card("live", "running");
    card("done", "finished");
    expect(w.on("pipeline.run.stop", id).error).toBeUndefined();
    expect(w.state(id)).toBe("stopped");
    expect(w.all("SELECT id, execution_state FROM execution_attempt ORDER BY id")).toEqual([
      { id: "att-done", execution_state: "finished" }, { id: "att-live", execution_state: "stop_requested" },
    ]);
    expect(code(w.on("pipeline.run.stop", id))).toEqual(["run_state_conflict", "stopped"]);
  });

  it("из бэклога заявку можно остановить", () => {
    const w = world();
    const id = w.made(false);
    expect(w.on("pipeline.run.stop", id).status).toBe("ok");
    expect(w.state(id)).toBe("stopped");
  });

  it("кампания без записи заявки — campaign_not_found", () => {
    const w = world();
    w.st.port.run("INSERT INTO campaign (id, project_id, title, state, created_at, updated_at, created_by) VALUES ('c1', 'p1', 'c1', 'active', 1, 1, 'seed')");
    expect(w.run("pipeline.run.start", { scope: { campaign: "c1" }, expected_rev: 1 }).error?.code).toBe("campaign_not_found");
  });
});

describe("pipeline.run: правила «Продолжить» (ревью К8)", () => {
  const asked = (w: ReturnType<typeof world>, reason: string, params: object = {}) =>
    w.write((tx) => {
      patchRun(tx, id(w), { wait_reason: reason as never, wait_params: params as never, wait_since: 1 }, { actor: "k6", now: w.clock.now });
      setRunState(tx, id(w), "waiting_owner", { actor: "k6", now: w.clock.now });
    });
  const id = (w: ReturnType<typeof world>) => w.all<{ campaign_id: string }>("SELECT campaign_id FROM pipeline_run")[0]!.campaign_id;

  it.each(["result_ready", "returns_exceeded", "conflict_unresolved", "merge_filter", "plan_rejected", "thread_failed", "reconcile_question", "cards_waiting"])(
    "вопрос %s «Продолжить» не снимает", (reason) => {
      const w = world();
      const run = w.made(true);
      asked(w, reason);
      expect(code(w.on("pipeline.run.resume", run))).toEqual(["run_state_conflict", "waiting_owner"]);
      expect(readRun(w.st.port, run)).toMatchObject({ state: "waiting_owner", wait_reason: reason });
    });

  it.each(["result_ready", "limit_time"])("«Пауза» и «Продолжить» возвращают прежний вопрос %s", (reason) => {
    const w = world();
    const run = w.made(true);
    asked(w, reason);
    w.on("pipeline.run.pause", run);
    expect(w.on("pipeline.run.resume", run).error).toBeUndefined();
    expect(readRun(w.st.port, run)).toMatchObject({ state: "waiting_owner", wait_reason: reason });
  });

  it("после паузы срок от «Продолжить» — часы версии без простоя", () => {
    const w = world();
    const run = w.made(true);
    asked(w, "limit_time");
    w.clock.now += 5 * HOUR;
    w.on("pipeline.run.resume", run);
    expect(readRun(w.st.port, run)!.deadline_at).toBe(w.clock.now + 12 * HOUR);
  });

  it("stage_ready без названной стадии не подтверждает ничего", () => {
    const w = world();
    const run = w.made(true);
    asked(w, "stage_ready");
    expect(code(w.on("pipeline.run.resume", run))).toEqual(["run_state_conflict", "waiting_owner"]);
    expect(readRun(w.st.port, run)!.confirmed_stage_key).toBeNull();
  });

  it("замечание не заменяет штатное подтверждение обычной стадии", () => {
    const w = world({ waitOwner: true });
    const run = w.made(true);
    asked(w, "stage_ready", { stageKey: "dev-requirements" });
    const expected_rev = readRun(w.st.port, run)!.rev;
    expect(w.run("pipeline.run.resume", { scope: { campaign: run }, expected_rev, payload: { note: "Только офлайн" } }).error?.code).toBe("invalid_payload");
  });

  it.each(["limit_time", "profile_missing"])("замечание не подтверждает вопрос %s", (reason) => {
    const w = world();
    const run = w.made(true);
    asked(w, reason);
    const expected_rev = readRun(w.st.port, run)!.rev;
    expect(w.run("pipeline.run.resume", { scope: { campaign: run }, expected_rev, payload: { note: "Только офлайн" } }).error?.code)
      .toBe("invalid_payload");
    expect(readRun(w.st.port, run)).toMatchObject({ state: "waiting_owner", rev: expected_rev });
  });

  /** Карточка первой стадии с задачей; `over` — то, что о ней записали ядро и исполнитель. */
  const card = (w: ReturnType<typeof world>, run: string, over: { phase?: string; attempt?: string } = {}) => {
    w.st.port.run("INSERT INTO task (id, campaign_id, project_id, title, phase, availability, created_at, updated_at, created_by) VALUES ('t1', ?, 'p1', 'Т', ?, 'runnable', 1, 1, 'seed')", [run, over.phase ?? "ready"]);
    if (over.attempt !== undefined) {
      w.st.port.run("INSERT INTO assignment (id, task_id, profile_revision_id, assignee_node_id, authority_json, state, created_at, updated_at, created_by) VALUES ('as1', 't1', 'r', 'n1', '{}', 'active', 1, 1, 'seed')");
      w.st.port.run("INSERT INTO execution_attempt (id, task_id, assignment_id, attempt_no, node_id, fence_epoch, fence_attempt, execution_state, created_at, updated_at, created_by) VALUES ('a1', 't1', 'as1', 1, 'n1', 0, 1, ?, 1, 1, 'seed')", [over.attempt]);
      w.st.port.run("UPDATE task SET current_attempt_id = 'a1', current_assignment_id = 'as1' WHERE id = 't1'");
    }
    w.write((tx) => void addCard(tx, {
      task_id: "t1", campaign_id: run, stage_key: "dev-requirements", kind: "work", plan_key: null, role: null, label: null, what: null, commands: null,
      subject_task_id: null, step: null, round: 1,
    }, { actor: "seed", now: 1 }));
  };
  const nextStep = (w: ReturnType<typeof world>, run: string) => {
    const record = readRun(w.st.port, run)!;
    return advance({
      run: record, version: readVersion(w.st.port, record.pipeline_id, record.version!)!, cards: readCardFacts(w.st.port, run, new Set()), plans: {},
      caps: { authors: 5, reviewers: 5 }, now: w.clock.now,
    }).map((action) => action.kind);
  };
  const resumed = (w: ReturnType<typeof world>, run: string) => {
    expect(w.on("pipeline.run.resume", run).error).toBeUndefined();
    return nextStep(w, run);
  };

  it("после «Продолжить» по истёкшему сроку шаг пускает карточку", () => {
    const w = world();
    const run = w.made(true);
    card(w, run);
    asked(w, "limit_time");
    w.clock.now += 13 * HOUR;
    expect(resumed(w, run)).toEqual(["assign", "launch"]);
  });

  it("после «Продолжить» без профиля шаг назначает заново", () => {
    const w = world();
    const run = w.made(true);
    card(w, run);
    asked(w, "profile_missing");
    expect(resumed(w, run)).toEqual(["assign", "launch"]);
  });

  it("после «Продолжить» за стадией открывается следующая", () => {
    const w = world({ waitOwner: true });
    const run = w.made(true);
    card(w, run, { phase: "accepted" });
    asked(w, "stage_ready", { stageKey: "dev-requirements" });
    expect(resumed(w, run)).toEqual(["create"]);
  });

  it("после «Продолжить» по пределу карточек шаг заводит карточку конфликта", () => {
    const w = world();
    const run = w.made(true);
    card(w, run, { phase: "review", attempt: "running" });
    w.write((tx) => {
      patchCard(tx, "t1", { merge: { round: 1, outcome: "conflict", files: ["a"] }, asked_round: 1, wait_reason: "limit_cards", wait_params: {}, wait_since: 1 }, { actor: "k6", now: 1 });
      patchRun(tx, run, { limits: { cards: 1, runHours: 12 } }, { actor: "k6", now: 1 });
    });
    asked(w, "limit_cards");
    expect(nextStep(w, run)).toEqual([]);
    expect(resumed(w, run)).toEqual(["create"]);
  });
});

describe("pipeline.run: отдача в работу (ревью К8)", () => {
  const missing = { role: "imperium-analyst", model: { provider_id: "claude-code", model_id: "claude-sonnet-5-5" } };

  it("без профиля — profile_unavailable с ролью и моделью, заявка остаётся в бэклоге", () => {
    const w = world({ missing });
    const run = w.made(false);
    const result = w.on("pipeline.run.start", run);
    expect([result.error?.code, result.error?.params]).toEqual(["profile_unavailable", { role: "imperium-analyst", model: "claude-sonnet-5-5" }]);
    expect(w.state(run)).toBe("backlog");
    expect(w.create({ start: true }).error?.code).toBe("profile_unavailable");
    expect(counts(w.all)).toBe(2);
  });

  it("продолжение без профиля заявку не трогает", () => {
    const w = world({ missing });
    const run = w.made(false);
    w.st.port.run("UPDATE pipeline_run SET state = 'paused', version = 1, limits_json = '{\"cards\":40,\"runHours\":12}' WHERE campaign_id = ?", [run]);
    expect(w.on("pipeline.run.resume", run).error?.code).toBe("profile_unavailable");
    expect(w.state(run)).toBe("paused");
  });

  it("отвязанный проект — отказ", () => {
    const w = world();
    const run = w.made(false);
    w.st.port.run("UPDATE project_binding SET state = 'detached'");
    expect(w.on("pipeline.run.start", run).error?.code).toBe("project_not_bound");
    expect(w.state(run)).toBe("backlog");
  });

  it("завершённую кампанию в работу не отдаёт", () => {
    const w = world();
    const run = w.made(false);
    w.st.port.run("UPDATE campaign SET state = 'completed'");
    expect(w.on("pipeline.run.start", run).error?.code).toBe("campaign_completed");
  });

  it("пишет автора из репозитория; не задан — null", () => {
    const w = world();
    expect(readRun(w.st.port, w.made(true))!.author).toEqual(AUTHOR);
    const bare = world({ author: null });
    expect(readRun(bare.st.port, bare.made(true))!.author).toBeNull();
  });

  it("автора не прочитали — временный отказ: заявка не отдана", () => {
    const w = world({ author: "unread" });
    const run = w.made(false);
    const result = w.on("pipeline.run.start", run);
    expect([result.error?.code, result.error?.retryable]).toEqual(["repo_facts_unavailable", true]);
    expect(w.state(run)).toBe("backlog");
  });

  it("при отправке заявки в работу ошибка настроек называет ключ и файл", () => {
    const w = world({ author: { refused: "repo_config_not_allowed", setting: "include.path", configFile: ".git/config" } });
    const id = w.made(false);
    expect(w.on("pipeline.run.start", id).error).toMatchObject({
      code: "repo_facts_unavailable", retryable: true,
      params: { reason: "repo_config_not_allowed", setting: "include.path", configFile: ".git/config" },
    });
    expect(w.state(id)).toBe("backlog");
  });

  it("create со start отдаёт ревизию заявки", () => {
    const w = world();
    const result = w.create({ start: true });
    expect(result.new_rev).toBe(readRun(w.st.port, result.entity_refs[0]!.id)!.rev);
  });

  it("остановка не трогает задачу кампании, у которой нет карточки", () => {
    const w = world();
    const run = w.made(true);
    w.st.port.run("INSERT INTO task (id, campaign_id, project_id, title, phase, availability, created_at, updated_at, created_by) VALUES ('other', ?, 'p1', 'О', 'work', 'runnable', 1, 1, 'seed')", [run]);
    w.st.port.run("INSERT INTO assignment (id, task_id, profile_revision_id, assignee_node_id, authority_json, state, created_at, updated_at, created_by) VALUES ('as-o', 'other', 'rev-1', 'n1', '{}', 'active', 1, 1, 'seed')");
    w.st.port.run("INSERT INTO execution_attempt (id, task_id, assignment_id, attempt_no, node_id, fence_epoch, fence_attempt, execution_state, created_at, updated_at, created_by) VALUES ('att-o', 'other', 'as-o', 1, 'n1', 0, 1, 'running', 1, 1, 'seed')");
    w.st.port.run("UPDATE task SET current_attempt_id = 'att-o', current_assignment_id = 'as-o' WHERE id = 'other'");
    expect(w.on("pipeline.run.stop", run).status).toBe("ok");
    expect(w.all("SELECT execution_state FROM execution_attempt")).toEqual([{ execution_state: "running" }]);
  });
});

describe("pipeline.run.accept", () => {
  const SHOWN = "a".repeat(40);
  /** Старая заявка, дошедшая до итога до включения разбора требований. */
  const ready = (w: ReturnType<typeof world>) => {
    const id = w.made(true);
    w.write((tx) => {
      tx.run("DELETE FROM meta WHERE key = ?", [`pipeline:requirements-version:${id}`]);
      patchRun(tx, id, { wait_reason: "result_ready", wait_params: {}, wait_since: 1, result_head: SHOWN }, { actor: "k6", now: 1 });
      setRunState(tx, id, "waiting_owner", { actor: "k6", now: 1 });
    });
    return id;
  };
  const command = (w: ReturnType<typeof world>, id: string, merge: boolean, actor?: CommandActor) =>
    w.signed("pipeline.run.accept", { scope: { campaign: id }, payload: merge ? { merge, shown_head: SHOWN } : { merge }, expected_rev: readRun(w.st.port, id)!.rev, ...(actor ? { actor } : {}) });
  const merged = { ok: true as const, value: { outcome: "merged" as const, head: "a".repeat(40), author: "Владелец", hooksSkipped: true } };
  /** Репозиторий, где слияние отвечает так. */
  const repoOf = (merge: (campaign: string) => unknown): OpenResultRepo => async (_context, campaign) => ({
    head: async () => ({ ok: true, value: SHOWN }), merged: async () => ({ ok: true, value: { merged: false, author: "", hooksSkipped: false } }),
    reserve: async () => ({ ok: true, value: { ticket: "01930000-0000-7000-8000-000000000001" } }),
    merge: async () => merge(campaign) as never,
  });
  const never = repoOf(() => { throw new Error("слияние не просили"); });

  it.each([true, false])("обсуждение нельзя принять обычной командой (merge=%s)", async (merge) => {
    const w = world({ choice: true });
    const id = "study";
    w.write((tx) => {
      const by = { actor: "seed", now: 1 };
      tx.run("INSERT INTO campaign (id, project_id, title, state, created_at, updated_at, created_by) VALUES ('study', 'p1', 'Обсуждение', 'active', 1, 1, 'seed')");
      pipelineRunsPort.create(tx, { campaign_id: id, pipeline_id: "development", branch: "imperium/study" }, by);
      pipelineRunsPort.start(tx, id, by, null);
      patchRun(tx, id, { wait_reason: "result_ready", wait_params: {}, wait_since: 1, result_head: SHOWN }, by);
      setRunState(tx, id, "waiting_owner", by);
    });
    const opened: string[] = [];
    const before = readRun(w.st.port, id);
    const press = w.accept(async (...args) => {
      opened.push(args[1]);
      return repoOf(() => merged)(...args);
    });
    expect(await press(command(w, id, merge))).toMatchObject({ status: "rejected", error: { code: "choice_required" } });
    expect(readRun(w.st.port, id)).toEqual(before);
    expect(opened).toEqual([]);
  });
  it("«ветку оставить»: заявка закрыта без слияния", async () => {
    const w = world();
    const id = ready(w);
    expect(await w.accept(never)(command(w, id, false))).toMatchObject({ status: "ok", result: { result: "branch_kept", hooks_skipped: false, author: "" } });
    expect(readRun(w.st.port, id)).toMatchObject({ state: "done", result: "branch_kept", wait_reason: null, ended_at: w.clock.now });
  });

  it("«принять и влить»: после слияния заявка закрыта и называет автора и пропущенные хуки", async () => {
    const w = world();
    const id = ready(w);
    const asked: string[] = [];
    const answer = await w.accept(repoOf((campaign) => (asked.push(campaign), merged)))(command(w, id, true));
    expect(answer).toMatchObject({ status: "ok", result: { result: "merged", hooks_skipped: true, author: "Владелец" } });
    expect(asked).toEqual([id]);
    expect(readRun(w.st.port, id)).toMatchObject({ state: "done", result: "merged" });
  });

  it.each([
    ["dirty", { files: ["a.go", "b.go"] }, "merge_dirty", { files: ["a.go", "b.go"] }],
    ["busy", {}, "merge_busy", {}],
    ["conflict", { files: ["main.go"] }, "merge_conflict", { files: ["main.go"] }],
    ["merge_filter_required", { files: ["a.bin"] }, "merge_filter_required", { files: ["a.bin"] }],
    ["incomplete", { files: ["x"] }, "merge_incomplete", { files: ["x"] }],
  ])("отказ слияния %s оставляет заявку на приёмке", async (outcome, extra, code, params) => {
    const w = world();
    const id = ready(w);
    const answer = await w.accept(repoOf(() => ({ ok: true, value: { outcome, head: SHOWN, ...extra } })))(command(w, id, true));
    expect([answer.status, answer.error?.code, answer.error?.params]).toEqual(["rejected", code, params]);
    expect(readRun(w.st.port, id)).toMatchObject({ state: "waiting_owner", wait_reason: "result_ready", result: null });
  });

  it("хост не ответил — временный отказ, заявка на приёмке", async () => {
    const w = world();
    const id = ready(w);
    const answer = await w.accept(async () => undefined)(command(w, id, true));
    expect([answer.error?.code, answer.error?.retryable]).toEqual(["host_unavailable", true]);
    expect(w.state(id)).toBe("waiting_owner");
  });

  it("отказ настроек при приёмке объяснён, отметка слияния не записана", async () => {
    const w = world();
    const id = ready(w);
    const answer = await w.accept(async () => ({
      refused: "repo_config_not_allowed", setting: "include.path", configFile: ".git/config",
    }))(command(w, id, true));
    expect(answer.error).toMatchObject({
      code: "repo_facts_unavailable", retryable: true,
      params: { reason: "repo_config_not_allowed", setting: "include.path", configFile: ".git/config" },
    });
    expect(readRun(w.st.port, id)).toMatchObject({ state: "waiting_owner", merging_head: null });
  });

  it("повтор той же команды после слияния отвечает тем же", async () => {
    const w = world();
    const id = ready(w);
    const press = w.accept(repoOf(() => merged));
    const same = command(w, id, true);
    await press(same);
    expect(await press(same)).toMatchObject({ status: "ok", result: { result: "merged" } });
    expect(w.state(id)).toBe("done");
  });

  it("пока итога нет — run_not_ready и слияния не бывает", async () => {
    const w = world();
    const id = w.made(true);
    const answer = await w.accept(never)(command(w, id, true));
    expect([answer.status, answer.error?.code]).toEqual(["rejected", "run_not_ready"]);
  });

  it("без доказательства владельца слияния не бывает", async () => {
    const w = world();
    const id = ready(w);
    const answer = await w.accept(never)(command(w, id, true, ANON));
    expect(answer.status).toBe("rejected");
    expect(w.state(id)).toBe("waiting_owner");
  });
});

describe("идея в бэклоге: правка и удаление (T1575)", () => {
  const change = (w: ReturnType<typeof world>, id: string, name: "update" | "delete", payload: unknown = {}, rev?: number) =>
    w.run(`pipeline.run.${name}`, { scope: { campaign: id }, payload, expected_rev: rev ?? readRun(w.st.port, id)!.rev });
  const written = (w: ReturnType<typeof world>) => w.all(
    "SELECT c.title, c.goal, r.text AS requirement, p.purpose, p.scope_json AS scope FROM campaign c JOIN requirement r ON r.campaign_id = c.id AND r.contract_rev_id = c.contract_rev_id AND r.status = 'active' JOIN product_contract_revision p ON p.id = c.contract_rev_id")[0] as
    { title: string; goal: string; requirement: string; purpose: string; scope: string };

  it("правка названия, текста и конвейера: всё, что читает заявку, видит новое; ревизия растёт", () => {
    const w = world();
    w.write((tx) => {
      const { definition } = developmentPipeline((family) => ({ provider_id: "claude-code", model_id: `claude-${family}-5-5` }));
      if (!saveVersion(tx, { id: "other", name: "Другой", definition, base_version: 0 }, { actor: "seed", now: 1 }).ok) throw new Error("pipeline");
    });
    const id = w.made(false);
    const before = readRun(w.st.port, id)!.rev;
    const result = change(w, id, "update", { title: "Тёмная тема", text: "Сделать тёмную тему", pipeline_id: "other" });
    expect(result).toMatchObject({ status: "ok" });
    expect(result.new_rev).toBeGreaterThan(before);
    expect(readRun(w.st.port, id)).toMatchObject({ state: "backlog", pipeline_id: "other", rev: result.new_rev });
    const after = written(w);
    expect([after.title, after.goal, after.requirement, after.purpose]).toEqual(["Тёмная тема", "Сделать тёмную тему", "Сделать тёмную тему", "Сделать тёмную тему"]);
    expect(JSON.parse(after.scope)).toMatchObject({ scenarios: ["Тёмная тема"], requirements: [{ text: "Сделать тёмную тему" }] });
  });

  it("меняется только названное", () => {
    const w = world();
    const id = w.made(false);
    expect(change(w, id, "update", { title: "Новое" })).toMatchObject({ status: "ok" });
    expect([written(w).title, written(w).goal, readRun(w.st.port, id)!.pipeline_id]).toEqual(["Новое", "Сделать список дел", "development"]);
  });

  it.each([
    ["пустое тело", {}, "invalid_payload"],
    ["название из пробелов", { title: "  " }, "invalid_payload"],
    ["текст длиннее 16000 знаков", { text: "я".repeat(16_001) }, "text_too_large"],
    ["конвейера нет", { pipeline_id: "nope" }, "pipeline_not_found"],
  ])("правка отклоняется и ничего не пишет: %s", (_name, payload, expected) => {
    const w = world();
    const id = w.made(false);
    const before = [written(w), readRun(w.st.port, id)];
    expect(change(w, id, "update", payload).error?.code).toBe(expected);
    expect([written(w), readRun(w.st.port, id)]).toEqual(before);
  });

  it("архивный конвейер — pipeline_archived; чужая ревизия — rev_conflict; кампании без заявки — campaign_not_found", () => {
    const w = world();
    const id = w.made(false);
    w.st.port.run("UPDATE pipeline SET state = 'archived'");
    expect(change(w, id, "update", { pipeline_id: "development" }).error?.code).toBe("pipeline_archived");
    expect(change(w, id, "update", { title: "x" }, 99).error?.code).toBe("rev_conflict");
    w.st.port.run("INSERT INTO campaign (id, project_id, title, state, created_at, updated_at, created_by) VALUES ('plain', 'p1', 'П', 'active', 1, 1, 'seed')");
    expect(w.run("pipeline.run.delete", { scope: { campaign: "plain" }, expected_rev: 1 }).error?.code).toBe("campaign_not_found");
  });

  it.each(["update", "delete"] as const)("%s только в бэклоге: пущенная заявка — run_state_conflict", (name) => {
    const w = world();
    const id = w.made(true);
    expect(code(change(w, id, name, name === "update" ? { title: "x" } : {}))).toEqual(["run_state_conflict", "running"]);
    expect([readRun(w.st.port, id)!.state, written(w).title]).toEqual(["running", "Todo"]);
  });

  it("удалённая идея: заявка остановлена, кампания отменена, пустить и править нельзя, в списках её нет", () => {
    const w = world();
    const id = w.made(false);
    expect(change(w, id, "delete")).toMatchObject({ status: "ok" });
    expect(readRun(w.st.port, id)!.state).toBe("stopped");
    expect(w.all("SELECT state FROM campaign")).toEqual([{ state: "cancelled" }]);
    expect(code(w.on("pipeline.run.start", id))).toEqual(["run_state_conflict", "stopped"]);
    expect(code(change(w, id, "update", { title: "x" }))).toEqual(["run_state_conflict", "stopped"]);
    const listed = w.st.port;
    expect(readRunsView(listed, {}, () => true).runs).toEqual([]);
    expect(readCardsView(listed, {}, () => true, { now: 1 }).ideas).toEqual([]);
  });

  it("остановленная после пуска заявка в списке остаётся", () => {
    const w = world();
    const id = w.made(true);
    expect(w.on("pipeline.run.stop", id).status).toBe("ok");
    expect(readRunsView(w.st.port, {}, () => true).runs.map((run) => run.state)).toEqual(["stopped"]);
  });

  it("исправленный в бэклоге текст уходит в работу", () => {
    const w = world();
    const id = w.made(false);
    change(w, id, "update", { text: "Другое задание" });
    expect(w.on("pipeline.run.start", id).status).toBe("ok");
    expect(written(w).requirement).toBe("Другое задание");
  });
});

describe("идея из чата: контракт принимает владелец (T1575)", () => {
  /** Как её кладёт инструмент агента: кампания без контракта и заявка в бэклоге. */
  const noted = (w: ReturnType<typeof world>) => {
    let ids = 0;
    w.write((tx) => void addChatIdea(tx, { nodeId: "n1", runs: pipelineRunsPort, contract: contractTransitions, newId: () => (ids++ === 0 ? "chat-1" : `chat-1-${ids}`) },
      { title: "Тёмная тема", text: "Сделать тёмную тему", bbProjectId: "bb1", threadId: "thr_1", now: 10_000 }));
    return "chat-1";
  };
  const change = (w: ReturnType<typeof world>, id: string, name: "update" | "delete", payload: unknown = {}) =>
    w.run(`pipeline.run.${name}`, { scope: { campaign: id }, payload, expected_rev: readRun(w.st.port, id)!.rev });
  const contract = (w: ReturnType<typeof world>) => w.all(
    "SELECT r.text AS requirement, r.created_by AS author, p.purpose, p.status, d.authorized_by AS by, d.basis, d.created_by AS decided FROM campaign c JOIN product_contract_revision p ON p.id = c.contract_rev_id JOIN requirement r ON r.contract_rev_id = p.id JOIN decision d ON d.id = p.accepted_by_decision_id");
  const BASIS = "идея из чата, текст показан при запуске";

  it("владелец правит текст — контракт не принят, автором текста становится он", () => {
    const w = world();
    const id = noted(w);
    expect(change(w, id, "update", { title: "Ночная тема", text: "Тёмное оформление" })).toMatchObject({ status: "ok" });
    expect(w.all("SELECT title, goal, contract_rev_id FROM campaign")).toEqual([{ title: "Ночная тема", goal: "Тёмное оформление", contract_rev_id: null }]);
    expect(w.all("SELECT r.text, r.created_by, p.status, p.purpose, p.created_by AS author FROM requirement r JOIN product_contract_revision p ON p.id = r.contract_rev_id"))
      .toEqual([{ text: "Тёмное оформление", created_by: "owner", status: "draft", purpose: "Тёмное оформление", author: "owner" }]);
  });

  it("правка одного названия автором текста владельца не делает", () => {
    const w = world();
    const id = noted(w);
    expect(change(w, id, "update", { title: "Ночная тема" })).toMatchObject({ status: "ok" });
    expect(w.all("SELECT r.created_by AS requirement, p.created_by AS revision, p.purpose, p.scope_json AS scope FROM requirement r JOIN product_contract_revision p ON p.id = r.contract_rev_id"))
      .toEqual([{ requirement: "thread:n1:thr_1", revision: "thread:n1:thr_1", purpose: "Сделать тёмную тему", scope: expect.stringContaining("Ночная тема") }]);
  });

  it("«Отдать в работу» принимает черновик от имени владельца; автор текста — агент", () => {
    const w = world();
    const id = noted(w);
    expect(w.on("pipeline.run.start", id).status).toBe("ok");
    expect(w.state(id)).toBe("running");
    expect(contract(w)).toEqual([{
      requirement: "Сделать тёмную тему", author: "thread:n1:thr_1", purpose: "Сделать тёмную тему", status: "accepted", by: "user", basis: BASIS, decided: "owner",
    }]);
  });

  it("после правки владельца принимается нынешний текст, и автор у него — владелец", () => {
    const w = world();
    const id = noted(w);
    change(w, id, "update", { text: "Тёмное оформление" });
    expect(w.on("pipeline.run.start", id).status).toBe("ok");
    expect(contract(w)).toMatchObject([{ requirement: "Тёмное оформление", author: "owner", purpose: "Тёмное оформление", basis: BASIS }]);
  });

  it("убрать можно и без принятого контракта", () => {
    const w = world();
    const id = noted(w);
    expect(change(w, id, "delete")).toMatchObject({ status: "ok" });
    expect(w.all("SELECT state FROM campaign")).toEqual([{ state: "cancelled" }]);
  });
});

it("обычные создание, смена конвейера и пуск заявки не выбирают знакомство", () => {
  const w = world();
  const built = existingProjectPipeline(model_id => ({ provider_id: "claude-code", model_id }));
  w.write(tx => {
    expect(saveVersion(tx, { id: built.id, name: built.name, definition: built.definition, base_version: 0 }, { actor: "seed", now: 1 })).toEqual({ ok: true, version: 1 });
  });
  const rejected = { status: "rejected", error: { code: "pipeline_not_found" } };
  expect(w.create({ pipeline_id: "existing-project" })).toMatchObject(rejected);
  const id = w.made(false);
  expect(w.run("pipeline.run.update", { scope: { campaign: id }, payload: { pipeline_id: "existing-project" }, expected_rev: 1 })).toMatchObject(rejected);
  expect(readRun(w.st.port, id)?.pipeline_id).toBe("development");
  w.st.port.run("UPDATE pipeline_run SET pipeline_id = 'existing-project' WHERE campaign_id = ?", [id]);
  expect(w.on("pipeline.run.start", id)).toMatchObject(rejected);
  expect(readRun(w.st.port, id)?.state).toBe("backlog");
});

it("владелец убирает идею из ревью и закрепляет отпечатки, сохраняя источник", () => {
  const w = world();
  const id = w.made(false);
  w.write(tx => linkReviewIdea(tx, { ideaId: id, projectId: "p1", prints: ["print-a", "print-b"],
    origin: { runId: "about-project", cardId: "about-part" }, now: 100, by: "owner" }));
  expect(w.on("pipeline.run.delete", id).status).toBe("ok");
  expect(w.state(id)).toBe("stopped");
  expect(w.all("SELECT value FROM meta WHERE key GLOB 'review-print:*' ORDER BY key")).toEqual([{ value: "dismissed" }, { value: "dismissed" }]);
  expect(w.all("SELECT COUNT(*) AS n FROM meta WHERE key GLOB 'idea:*'")).toEqual([{ n: 0 }]);
});

it.each([2, 40])("убирает одним вызовом показанные %i находок или сохраняет весь выбор при изменении", count => {
  const w = world();
  const ids = Array.from({ length: count }, () => w.made(false));
  w.write(tx => ids.forEach((ideaId, index) => linkReviewIdea(tx, { ideaId, projectId: "p1", prints: ["print-" + index],
    origin: { runId: "about-project", cardId: "about-part" }, now: 100, by: "owner" })));
  const entries = ids.map(campaign => ({ campaign, rev: 1 }));
  const last = ids.at(-1)!;
  expect(w.run("pipeline.run.update", { scope: { campaign: last }, payload: { title: "Нынешний заголовок" }, expected_rev: 1 }).status).toBe("ok");
  const remove = (items: typeof entries) => w.run("pipeline.run.delete.selected", { scope: {}, payload: { items } });
  expect(remove(entries)).toMatchObject({ status: "rejected", error: { code: "review_selection_changed" } });
  expect(w.all("SELECT COUNT(*) AS n FROM pipeline_run WHERE state = 'stopped'")).toEqual([{ n: 0 }]);
  expect(w.all("SELECT COUNT(*) AS n FROM meta WHERE key GLOB 'review-print:*' AND value = 'dismissed'")).toEqual([{ n: 0 }]);
  const removed = remove(entries.map(row => row.campaign === last ? { campaign: last, rev: 2 } : row));
  expect(removed.status).toBe("ok");
  expect(removed.entity_refs).toHaveLength(count);
  expect(w.all("SELECT COUNT(*) AS n FROM pipeline_run WHERE state = 'stopped'")).toEqual([{ n: count }]);
  expect(w.all("SELECT COUNT(*) AS n FROM meta WHERE key GLOB 'review-print:*' AND value = 'dismissed'")).toEqual([{ n: count }]);
});

it("принимает находку с основанием ревью и хранит совет отдельно от R-1", () => {
  const w = world();
  let id = "";
  w.write(tx => {
    id = writeBacklog(tx, { nodeId: "n1", runs: pipelineRunsPort, contract: contractTransitions, newId: w.newId }, {
      projectId: "p1", pipeline: "development", title: "Потеря записи", text: "Запись исчезает при повторе.",
      actor: { kind: "agent", id: "pipeline" }, now: 100,
    });
    linkReviewIdea(tx, { ideaId: id, projectId: "p1", prints: ["print"],
      origin: { runId: "about-project", cardId: "about-part" }, reference: "Попробовать отложенную запись.", now: 100, by: "owner" });
  });
  expect(w.on("pipeline.run.start", id).status).toBe("ok");
  expect(w.all("SELECT text FROM requirement WHERE code = 'R-1'")).toEqual([{ text: "Запись исчезает при повторе." }]);
  expect(w.all("SELECT basis FROM decision WHERE kind = 'contract_accept'")).toEqual([{ basis: "находка ревью" }]);
  expect(readRunView(w.st.port, id, () => true, 10_000)?.run).toMatchObject({ reference: "Попробовать отложенную запись." });
});
