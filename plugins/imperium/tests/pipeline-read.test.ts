// К8 (T1575, contract.md «Чтения», «Времена»): view.runs, view.run, view.changes. Настоящая база и хранилище К1; факты
// задач и попыток кладутся строками, ожидания — литералы контракта.
import { renderDigest } from "../assets/imperium-check.mjs";
import { afterEach, describe, expect, it } from "vitest";
import { readAttention } from "../src/core/application/view/attention-read.ts";
import { requireCardRound } from "../src/core/application/pipeline-gate.ts";
import { readChanges } from "../src/core/application/view/pipeline-changes-read.ts";
import { readCardsView } from "../src/core/application/view/pipeline-board.ts";
import { readPipelineWaiting, readRunView, readRunsView } from "../src/core/application/view/pipeline-read.ts";
import { failedCommands } from "../src/core/orchestration/pipeline/commands.ts";
import { developmentPipeline } from "../src/core/orchestration/pipeline/builtin-development.ts";
import { addCard, createRun, patchCard, patchRun, readRun, saveVersion, startRun, touchRun } from "../src/core/orchestration/pipeline/store.ts";
import { runMigrations } from "../src/core/storage/migrate.ts";
import { KNOWN_SCHEMA_VERSION, MIGRATION_DEFS } from "../src/core/storage/migrations/index.ts";
import { keepSkipped } from "../src/core/storage/skipped-paths.ts";
import { recordLeftover } from "../src/core/orchestration/pipeline/tidy.ts";
import { createUnitOfWork, type Tx } from "../src/core/storage/unit-of-work.ts";
import { createTestStorage } from "./support/sqlite-port.ts";

const open: ReturnType<typeof createTestStorage>[] = [];
afterEach(() => { for (const st of open.splice(0)) st.close(); });
const by = { actor: "seed", now: 1_000 };

function world(architectureQuality: boolean | "commands-first" = false, schemaVersion = KNOWN_SCHEMA_VERSION) {
  const commandsFirst = architectureQuality === "commands-first";
  const st = createTestStorage();
  open.push(st);
  if (!runMigrations({ holdBreaking: false, port: st.port, host: st.host, defs: MIGRATION_DEFS.filter(({ version }) => version <= schemaVersion), now: () => 0 }).ok) throw new Error("migrations");
  const uow = createUnitOfWork(st.port, () => null);
  const write = (work: (tx: Tx) => void) => {
    const done = uow.run(work);
    if (!done.ok) throw new Error(done.error.code);
  };
  const task = (tx: Tx, id: string, title: string, phase: string, createdAt: number) =>
    tx.run("INSERT INTO task (id, campaign_id, project_id, title, phase, availability, created_at, updated_at, created_by) VALUES (?, 'c1', 'p1', ?, ?, 'runnable', ?, ?, 'seed')", [id, title, phase, createdAt, createdAt]);
  const attempt = (tx: Tx, taskId: string, state: string, thread: string, createdAt: number) => {
    tx.run("INSERT INTO assignment (id, task_id, profile_revision_id, assignee_node_id, authority_json, state, created_at, updated_at, created_by) VALUES (?, ?, 'r', 'n1', '{}', 'active', 1, 1, 'seed')", [`as-${taskId}`, taskId]);
    tx.run("INSERT INTO execution_attempt (id, task_id, assignment_id, attempt_no, node_id, thread_node_id, thread_id, fence_epoch, fence_attempt, execution_state, created_at, updated_at, created_by) VALUES (?, ?, ?, 1, 'n1', 'n1', ?, 0, 1, ?, ?, ?, 'seed')", [`att-${taskId}`, taskId, `as-${taskId}`, thread, state, createdAt, createdAt]);
    tx.run("UPDATE task SET current_attempt_id = ?, current_assignment_id = ? WHERE id = ?", [`att-${taskId}`, `as-${taskId}`, taskId]);
  };
  let events = 0;
  const event = (tx: Tx, action: string, taskId: string, at: number, payload: object) => {
    events += 1;
    tx.run("INSERT INTO event (id, origin_node_id, origin_seq, source_ts, received_ts, confidence, action, entity_refs_json, result, payload_json, created_at, updated_at, created_by) VALUES (?, 'n1', ?, ?, ?, 'observed', ?, ?, 'ok', ?, ?, ?, 'seed')",
      [`e${events}`, events, at, at, action, JSON.stringify([{ type: "task", id: taskId, rev: 1 }]), JSON.stringify(payload), at, at]);
  };
  const card = (tx: Tx, task_id: string, stage_key: string, over: { kind?: "work" | "verify"; subject?: string; step?: number } = {}) => {
    const kind = over.kind ?? "work";
    const subject_task_id = over.subject ?? null;
    const step = over.step ?? null;
    if (schemaVersion === 23) {
      tx.run(`INSERT INTO pipeline_card(task_id,campaign_id,stage_key,kind,subject_task_id,step,round,created_at,updated_at,created_by)
        VALUES (?,'c1',?,?,?,?,1,1,1,'seed')`, [task_id, stage_key, kind, subject_task_id, step]);
    } else addCard(tx, { task_id, campaign_id: "c1", stage_key, kind, plan_key: null, role: null, label: null, what: null, commands: null,
      subject_task_id, step, round: 1 }, by);
  };

  write((tx) => {
    tx.run("INSERT INTO project (id, name, created_at, updated_at, created_by) VALUES ('p1', 'Проект', 1, 1, 'seed')");
    tx.run("INSERT INTO campaign (id, project_id, title, goal, state, created_at, updated_at, created_by) VALUES ('c1', 'p1', 'Todo', 'Сделать', 'active', 1, 1, 'seed')");
    for (const [id, name] of [["imperium-architect", "Архитектор"], ["imperium-reviewer", "Ревьюер"]]) {
      tx.run("INSERT INTO agent_role (id, name, name_key, department, permissions_json, created_at, updated_at, created_by) VALUES (?, ?, ?, 'mechanicus', '[]', 1, 1, 'seed')", [id!, name!, name!]);
    }
    const { id, name, definition: builtin } = developmentPipeline((family) => ({ provider_id: "claude-code", model_id: `claude-${family}-5-6` }));
    const definition = architectureQuality ? { ...builtin, stages: builtin.stages.map((stage) => {
      if (commandsFirst && stage.key === "dev-build" && stage.kind === "fanout") return { ...stage, verify: stage.verify.slice(0, 3) };
      if (commandsFirst || stage.key !== "dev-architecture" || stage.kind === "owner") return stage;
      return { ...stage, verify: [
        { kind: "quality" as const, mode: "no-regression" as const, limits: { complexity: 10, functionLines: 80, fileLines: 600 }, byLanguage: { go: { complexity: 15 } } },
        ...stage.verify,
      ] };
    }) } : builtin;
    if (!saveVersion(tx, { id, name, definition, base_version: 0 }, by).ok) throw new Error("pipeline");
    createRun(tx, { campaign_id: "c1", pipeline_id: id, branch: "imperium/c1" }, by);
    // Заявка со схемы 23 уже запущена её версией плагина, где ещё нет правил проекта.
    if (schemaVersion === 23) {
      tx.run("UPDATE pipeline_run SET version=1,state='running',stage_key=?,limits_json=?,started_at=?,deadline_at=? WHERE campaign_id='c1'",
        [definition.stages[0]!.key, JSON.stringify(definition.limits), 1_000, 43_201_000]);
    } else startRun(tx, "c1", by);
    task(tx, "t-req", "Требования к списку", "accepted", 1_100);
    attempt(tx, "t-req", "finished", "th-q", 1_200);
    card(tx, "t-req", "dev-requirements");
    tx.run("INSERT INTO acceptance (id, task_id, by_identity, result, created_at, updated_at, created_by) VALUES ('ac1', 't-req', 'pipeline', 'accepted', 3000, 3000, 'seed')");
    task(tx, "t-arch", "Архитектура работ", "review", 2_000);
    attempt(tx, "t-arch", "running", "th-a", 4_000);
    const checkedStage = commandsFirst ? "dev-build" : "dev-architecture";
    card(tx, "t-arch", checkedStage);
    event(tx, "result.report", "t-arch", 4_900, { task_id: "t-arch", attempt_id: "att-t-arch", summary: "Готово" });
    event(tx, "task.transition", "t-arch", 5_000, { from: "work", to: "review" });
    task(tx, "v1", "Ревью архитектуры", "work", 5_050);
    attempt(tx, "v1", "running", "th-r", 5_100);
    card(tx, "v1", checkedStage, { kind: "verify", subject: "t-arch", step: commandsFirst ? 2 : architectureQuality ? 1 : 0 });
  });
  const view = () => uow.read((reader) => readRunView(reader, "c1", () => true, 9_000));
  return { st, uow, write, view };
}

const reviewer = { kind: "reviewer", roleTitle: "Ревьюер", model: { providerId: "claude-code", modelId: "claude-opus-5-6" }, threadRef: { nodeId: "n1", threadId: "th-r" } };

describe("view.run", () => {
  it.each(["выключена", "сброшена", "другая вершина", "итог снят"])("не отдаёт прежнюю проверку (%s)", (change) => {
    const w = world();
    const candidateHead = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    const resultHead = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
    w.write(tx => {
      tx.run("UPDATE pipeline_run SET state='waiting_owner',result_head=?,wait_reason='result_ready',wait_since=1,wait_params_json=? WHERE campaign_id='c1'",
        [resultHead, JSON.stringify({ checkedHead: candidateHead, checkedResultHead: resultHead, checkedCommands: 1 })]);
      tx.run("INSERT INTO project_passport(project_id,check_json,updated_at,updated_by) VALUES ('p1',?,1,'owner')",
        [JSON.stringify({ command: "make check", source: "Владелец", by: "owner" })]);
      tx.run("INSERT INTO meta(key,value,created_at,updated_at,created_by) VALUES ('pipeline:whole-check:c1',?,1,1,'seed')",
        [JSON.stringify({ runId: "c1", candidateHead, outcome: "pass", checks: [], projectCheck: {
          command: "make check", source: "Владелец", outcome: "pass", candidate: { head: candidateHead, exitCode: 0, summary: "ОК" },
        } })]);
    });
    expect(w.view()?.run.projectCheck).toMatchObject({ command: "make check", outcome: "pass" });
    w.write(tx => {
      if (change === "выключена") tx.run("UPDATE project_passport SET check_off=1 WHERE project_id='p1'");
      if (change === "сброшена") tx.run("UPDATE project_passport SET check_json=NULL WHERE project_id='p1'");
      if (change === "другая вершина") patchRun(tx, "c1", { result_head: "cccccccccccccccccccccccccccccccccccccccc" }, by);
      if (change === "итог снят") {
        tx.run("UPDATE pipeline_run SET state='running',wait_reason=NULL,wait_params_json=NULL,wait_since=NULL,result_head=NULL WHERE campaign_id='c1'");
      }
    });
    expect(w.view()?.run.projectCheck).toBeUndefined();
  });

  it("очистка автонайденной команды владельцем скрывает итог, пустая опись другой ветки сохраняет", () => {
    const w = world();
    const candidateHead = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    const resultHead = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
    w.write(tx => {
      tx.run("UPDATE pipeline_run SET state='waiting_owner',result_head=?,wait_reason='result_ready',wait_since=1,wait_params_json=? WHERE campaign_id='c1'",
        [resultHead, JSON.stringify({ checkedHead: candidateHead, checkedResultHead: resultHead, checkedCommands: 1 })]);
      tx.run("INSERT INTO project_passport(project_id,check_json,updated_at,updated_by) VALUES ('p1',NULL,1,'pipeline')");
      tx.run("INSERT INTO meta(key,value,created_at,updated_at,created_by) VALUES ('pipeline:whole-check:c1',?,1,1,'seed')",
        [JSON.stringify({ runId: "c1", candidateHead, outcome: "pass", checks: [], projectCheck: {
          command: "make check", source: "Makefile: check", outcome: "pass", candidate: { head: candidateHead, exitCode: 0, summary: "ОК" },
        } })]);
    });
    expect(w.view()?.run.projectCheck).toMatchObject({ command: "make check", outcome: "pass" });
    w.write(tx => void tx.run("UPDATE project_passport SET updated_by='owner' WHERE project_id='p1'"));
    expect(w.view()?.run.projectCheck).toBeUndefined();
    w.write(tx => void tx.run("UPDATE meta SET value=? WHERE key='pipeline:whole-check:c1'",
      [JSON.stringify({ runId: "c1", candidateHead, outcome: "pass", checks: [], projectCheck: { command: "make check", source: "Makefile: check",
        outcome: "unavailable", reason: "истёк срок", candidate: { head: candidateHead, exitCode: null, summary: "истёк срок" } } })]));
    expect(w.view()?.run.projectCheck).toMatchObject({ outcome: "unavailable", reason: "истёк срок" });
  });

  it("ошибка чтения расхода оставляет заявку, карточки и историю доступными", () => {
    const w = world();
    w.st.port.run("DROP TABLE context_measure");
    const result = w.view();
    expect(result).toMatchObject({
      run: { runId: "c1", state: "running" }, usage: null,
      cards: [
        { cardId: "t-req", state: "accepted", usage: null },
        { cardId: "t-arch", state: "review", usage: null, attempts: [
          { attemptId: "att-t-arch", threadRef: { threadId: "th-a" } },
          { attemptId: "att-v1", threadRef: { threadId: "th-r" } },
        ] },
      ],
    });
  });

  it("отдаёт заявку, стадии и видимые карточки с временами", () => {
    const w = world();
    const found = w.view()!;
    expect(found.now).toBe(9_000);
    expect(found.run).toEqual({
      runId: "c1", title: "Todo", projectId: "p1", projectName: "Проект", pipelineId: "development", pipelineName: "Разработка", version: 1,
      state: "running", stageKey: "dev-architecture", stageTitle: "Архитектура", accepted: 1, total: 2, waitingCards: 0, now: { kind: "checking", cardNo: 2 },
      rev: readRun(w.st.port, "c1")!.rev, branch: "imperium/c1", text: "Сделать", permissionMode: "full", result: null, resultHead: null, mainThread: null, prompt: null,
      limits: { cards: 40, runHours: 12 }, startedAt: 1_000, endedAt: null, waiting: null, note: null, source: "owner", thread: null, leftovers: [],
      links: { parentRunId: null, childRunId: null }, decision: null, mergeUnconfirmed: false,
    });
    expect(found.stages.map((stage) => [stage.key, stage.state, stage.roleTitle, stage.parallel])).toEqual([
      ["dev-requirements", "done", "imperium-analyst", 1], ["dev-architecture", "current", "Архитектор", 1], ["dev-plan", "ahead", "imperium-lead", 1],
      ["dev-build", "ahead", "imperium-developer", 5], ["dev-acceptance", "ahead", "", 0],
    ]);
    expect(found.cards.map((card) => [card.cardId, card.no, card.state, card.endedAt])).toEqual([["t-req", 1, "accepted", 3_000], ["t-arch", 2, "review", null]]);
    const { attempts, usage, ...card } = found.cards[1]!;
    expect(attempts.map(({ attemptId, threadRef }) => [attemptId, threadRef?.threadId])).toEqual([["att-t-arch", "th-a"], ["att-v1", "th-r"]]);
    expect(usage).toMatchObject({ knownTokens: null, newTokens: null, measured: 0, sources: 2, incomplete: true });
    expect(card).toEqual({
      cardId: "t-arch", rev: 1, no: 2, title: "Архитектура работ", what: "", kind: "work", stageKey: "dev-architecture", label: null,
      state: "review", round: 1, returns: { used: 0, limit: 3 }, createdAt: 2_000, startedAt: 4_000, endedAt: null,
      holder: reviewer, after: [], blocks: [], waiting: null, heldBy: null, waitingForSlot: false, modelOverride: null,
      steps: [
        { taskId:"t-arch", attemptId:"att-t-arch", threadRef:{nodeId:"n1",threadId:"th-a"}, kind: "author", round: 1, state: "pass", startedAt: 4_000, endedAt: 5_000, text: "Готово" },
        { taskId:"t-arch", step:0, verifyTaskId:"v1", attemptId:"att-v1", threadRef:{nodeId:"n1",threadId:"th-r"}, kind: "review", round: 1, state: "running", startedAt: 5_100, endedAt: null, text: null },
      ],
    });
  });

  it("закрытая заявка показывает остаток проверяющей на её предмете и хранит ссылки на треды", () => {
    const w = world();
    w.write((tx) => {
      tx.run("UPDATE pipeline_run SET state = 'stopped' WHERE campaign_id = 'c1'");
      tx.run("UPDATE task SET phase = 'cancelled' WHERE id = 't-arch'");
      recordLeftover(tx, "n1", "c1", "th-r", "/копии/ревью", 3, 10_000);
    });
    const { run, cards } = w.view()!;
    expect(run.leftovers).toEqual([{ cardId: "t-arch", no: 2, path: "/копии/ревью", files: 3 }]);
    expect(cards[1]).toMatchObject({ cardId: "t-arch", threadHistory: ["th-a", "th-r"] });
  });

  it("шаг автора называет, что из его копии не вошло в ветку", () => {
    const w = world();
    w.write((tx) => keepSkipped(tx, "t-arch", 1, { paths: ["app/node_modules/"], count: 1 }, 6_000));
    expect(w.view()!.cards[1]!.steps[0]!.text).toBe("Готово\n\nНе вошли в ветку: app/node_modules/");
  });

  it("вердикт проверяющей работы закрывает её шаг", () => {
    const w = world();
    w.write((tx) => void patchCard(tx, "v1", { verdict: "fail", verdict_text: "Нет раздела о данных", verdict_at: 6_000 }, by));
    expect(w.view()!.cards[1]!.steps[1]).toEqual({ taskId:"t-arch", step:0, verifyTaskId:"v1", attemptId:"att-v1", threadRef:{nodeId:"n1",threadId:"th-r"}, kind: "review", round: 1, state: "fail", startedAt: 5_100, endedAt: 6_000, text: "Нет раздела о данных" });
  });

  it("вопрос по карточке заявку не останавливает: он на карточке, у заявки — только их число", () => {
    const w = world();
    w.write((tx) => void patchCard(tx, "t-arch", { wait_reason: "returns_exceeded", wait_params: { step: 0 }, wait_since: 6_500, asked_round: 1 }, by));
    const found = w.view()!;
    const waiting = { reason: "returns_exceeded", cardId: "t-arch", since: 6_500, params: { step: 0 }, actions: ["repeat", "open_thread", "stop"] };
    expect([found.cards[1]!.state, found.cards[1]!.waiting, found.run.waiting]).toEqual(["waiting_owner", waiting, null]);
    expect([found.run.state, found.run.waitingCards, found.run.now]).toEqual(["running", 1, { kind: "waiting_owner", cardNo: 2 }]);
  });

  it.each([
    ["проверяется — тред проверяющей", "review", "running", { nodeId: "n1", threadId: "th-r" }, "reviewer"],
    ["в работе — тред автора", "work", "running", { nodeId: "n1", threadId: "th-a" }, "author"],
    ["автор упал — его же тред", "work", "failed_agent", { nodeId: "n1", threadId: "th-a" }, "author"],
  ])("вопрос называет тред, который владелец откроет: карточка %s", (_, phase, execution, threadRef, kind) => {
    const w = world();
    w.write((tx) => {
      tx.run("UPDATE task SET phase = ? WHERE id = 't-arch'", [phase]);
      tx.run("UPDATE execution_attempt SET execution_state = ? WHERE id = 'att-t-arch'", [execution]);
      patchCard(tx, "t-arch", { wait_reason: "permission_pending", wait_params: {}, wait_since: 6_500 }, by);
    });
    const [, found] = w.view()!.cards;
    expect([found!.state, found!.holder?.kind, found!.holder?.threadRef]).toEqual(["waiting_owner", kind, threadRef]);
  });

  const answer = ["repeat", "open_thread", "stop"];
  it.each([
    ["returns_exceeded", answer], ["conflict_unresolved", answer], ["check_cancelled", answer], ["command_unavailable", answer],
    ["thread_failed", answer], ["silent", answer], ["permission_pending", answer], ["merge_filter", ["repeat", "stop"]],
  ])("действия вопроса карточки %s — по стыку 13", (reason, actions) => {
    const w = world();
    w.write((tx) => void patchCard(tx, "t-arch", { wait_reason: reason as "silent", wait_params: {}, wait_since: 6_500, asked_round: 1 }, by));
    expect(w.view()!.cards[1]!.waiting!.actions).toEqual(actions);
  });

  it.each([
    ["result_ready", ["accept_merge", "accept_keep", "return", "stop"]], ["stage_ready", ["resume", "return", "stop"]], ["plan_rejected", ["repeat", "stop"]],
    ["limit_time", ["resume", "stop"]], ["limit_cards", ["resume", "stop"]], ["profile_missing", ["resume", "stop"]],
    ["reconcile_question", ["open_thread", "stop"]], ["cards_waiting", ["stop"]],
  ])("действия вопроса заявки %s", (reason, actions) => {
    const w = world();
    w.write((tx) => void patchRun(tx, "c1", { wait_reason: reason as "limit_time", wait_params: {}, wait_since: 6_500 }, by));
    expect(w.view()!.run.waiting!.actions).toEqual(actions);
  });

  /** Прогон автора по той же задаче: новый пуск после прежнего. */
  const relaunch = (tx: Tx, no: number, state: string, createdAt: number) => {
    tx.run("INSERT INTO execution_attempt (id, task_id, assignment_id, attempt_no, node_id, thread_node_id, thread_id, fence_epoch, fence_attempt, execution_state, created_at, updated_at, created_by) VALUES (?, 't-arch', 'as-t-arch', ?, 'n1', 'n1', 'th-a', 0, ?, ?, ?, ?, 'seed')",
      [`att-${no}`, no, no, state, createdAt, createdAt]);
    tx.run("UPDATE task SET current_attempt_id = ? WHERE id = 't-arch'", [`att-${no}`]);
  };
  const returned = (w: ReturnType<typeof world>) => w.write((tx) => {
    patchCard(tx, "v1", { verdict: "fail", verdict_text: "Переделать", verdict_at: 5_500 }, by);
    tx.run("UPDATE pipeline_card SET round = 2 WHERE task_id = 't-arch'");
    tx.run("UPDATE task SET phase = 'work' WHERE id = 't-arch'");
    tx.run("UPDATE execution_attempt SET execution_state = 'finished' WHERE id = 'att-t-arch'");
  });
  const authored = (w: ReturnType<typeof world>) => w.view()!.cards[1]!.steps.map((step) => [step.kind, step.round, step.state, step.startedAt, step.endedAt]);

  it("возвращённая сдача — не ошибка автора и остаётся в своём круге, пока новый пуск не начат", () => {
    const w = world();
    returned(w);
    expect(authored(w)).toEqual([["author", 1, "pass", 4_000, 5_000], ["review", 1, "fail", 5_100, 5_500]]);
  });

  it("сбой и перепуск после возврата — оба в круге 2", () => {
    const w = world();
    returned(w);
    w.write((tx) => {
      relaunch(tx, 2, "failed_agent", 6_000);
      relaunch(tx, 3, "running", 7_000);
    });
    expect(authored(w)).toEqual([
      ["author", 1, "pass", 4_000, 5_000], ["review", 1, "fail", 5_100, 5_500],
      ["author", 2, "fail", 6_000, null], ["author", 2, "running", 7_000, null],
    ]);
  });

  it("шаг команд отдаёт вывод каждой команды своего запуска", () => {
    const w = world();
    w.write((tx) => {
      tx.run("INSERT INTO pipeline_check (task_id, step, round, run_id, commit_sha, started_at, finished_at, outcome, created_at, updated_at, created_by) VALUES ('t-arch', 1, 1, 'r1', 'abc', 6000, 7000, 'fail', 1, 1, 'seed')");
      const output = "INSERT INTO check_command_output (run_id, criterion_id, command, exit_code, timed_out, tail, duration_ms, created_at, updated_at, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, 1, 1, 'seed')";
      tx.run(output, ["r1", "cr1", "npm run lint", 1, 0, "1 problem", 1_200]);
      tx.run(output, ["r1", "cr2", "npm test", null, 1, "", 60_000]);
      tx.run(output, ["other", "cr1", "npm run build", 0, 0, "", 10]);
    });
    expect(w.view()!.cards[1]!.steps.at(-1)).toEqual({
      taskId:"t-arch", step:1, checkRunId:"r1", kind: "commands", round: 1, state: "fail", startedAt: 6_000, endedAt: 7_000, text: null,
      commands: [
        { criterionId:"cr1", command: "npm run lint", exitCode: 1, timedOut: false, tail: "1 problem", durationMs: 1_200 },
        { criterionId:"cr2", command: "npm test", exitCode: null, timedOut: true, tail: "", durationMs: 60_000 },
      ],
    });
  });

  it("после 23 → 24 начатый шаг и старый вывод сохраняются", () => {
    const w = world(false, 23);
    w.write((tx) => {
      tx.run("INSERT INTO pipeline_check (task_id, step, round, run_id, commit_sha, started_at, outcome, created_at, updated_at, created_by) VALUES ('t-arch', 1, 1, 'old', 'abc', 6000, NULL, 1, 1, 'seed')");
      tx.run("INSERT INTO check_command_output (run_id, criterion_id, command, exit_code, timed_out, tail, duration_ms, created_at, updated_at, created_by) VALUES ('old','cr1','npm test',1,0,'Прежняя ошибка',500,1,1,'seed')");
    });
    expect(runMigrations({ holdBreaking: false, port: w.st.port, host: w.st.host, defs: MIGRATION_DEFS, now: () => 7_000 }).ok).toBe(true);
    expect(w.st.port.all("SELECT digest_json FROM check_command_output")).toEqual([{ digest_json: null }]);
    expect(w.st.port.all("SELECT started_at, finished_at, outcome FROM pipeline_check")).toEqual([{ started_at: 6000, finished_at: null, outcome: null }]);
    expect(w.uow.read((rd) => failedCommands(rd, "t-arch", 1, 1))).toBe("npm test\nПрежняя ошибка");
  });

  it("из 300 сбоев в замечании остаются полная ошибка и имена, скрытые подсчитаны", () => {
    const w = world();
    w.write((tx) => {
      tx.run("INSERT INTO pipeline_check (task_id, step, round, run_id, commit_sha, started_at, finished_at, outcome, created_at, updated_at, created_by) VALUES ('t-arch', 1, 1, 'r1', 'abc', 6000, 7000, 'fail', 1, 1, 'seed')");
      const digest = { tool: "vitest", unit: "tests", passed: 0, failed: 300, skipped: null, warnings: null, lines: 700,
        failures: [{ name: "Не найден ответ", text: "Ожидался ответ 200" }, ...Array.from({ length: 8 }, (_, i) =>
          ({ name: `Сценарий ${i + 2}`, text: "д".repeat(3980) + "\nПоследняя строка" })),
          { name: "Ещё в выводе:", text: "Дополнительная диагностика" }],
        more: Array.from({ length: 200 }, (_, i) => `Вариант ${i + 10}`), hidden: 91 };
      tx.run("INSERT INTO check_command_output (run_id, criterion_id, command, exit_code, timed_out, tail, duration_ms, digest_json, created_at, updated_at, created_by) VALUES ('r1','cr1','npm test',1,0,?,1200,?,1,1,'seed')", ["х".repeat(4000), JSON.stringify(digest)]);
    });
    const note = w.uow.read((rd) => failedCommands(rd, "t-arch", 1, 1, renderDigest));
    expect(note).toContain("Не найден ответ");
    expect(note).toContain("Ожидался ответ 200");
    expect(note).toContain("Сценарий 2");
    expect(note).toContain("Вариант 209");
    expect(note).toContain("Не показано: 91. Остальное покажет повторный запуск проверки у себя.");
    expect(note.length).toBeLessThanOrEqual(3960);
    expect(w.view()!.cards[1]!.steps.at(-1)?.commands).toMatchObject([{ digest: { failed: 300, hidden: 91 } }]);
  });

  it("неузнанный формат в архиве проверки возвращает конец вывода через общий форматтер", () => {
    const w = world();
    w.write((tx) => {
      tx.run("INSERT INTO pipeline_check (task_id, step, round, run_id, commit_sha, started_at, finished_at, outcome, created_at, updated_at, created_by) VALUES ('t-arch', 1, 1, 'r1', 'abc', 6000, 7000, 'fail', 1, 1, 'seed')");
      const digest = '{"tool":null,"unit":null,"passed":null,"failed":null,"skipped":null,"warnings":null,"failures":[],"more":[],"hidden":0,"lines":4}';
      tx.run("INSERT INTO check_command_output (run_id, criterion_id, command, exit_code, timed_out, tail, duration_ms, digest_json, created_at, updated_at, created_by) VALUES ('r1','cr1','npm test',1,0,'Сбой на строке 4',1200,?,1,1,'seed')", [digest]);
    });
    const note = w.uow.read((rd) => failedCommands(rd, "t-arch", 1, 1, renderDigest));
    expect(note).toContain("npm test");
    expect(note).toContain("Сбой на строке 4");
    expect(w.view()!.cards[1]!.steps.at(-1)?.commands).toMatchObject([{ digest: { tool: null, lines: 4 } }]);
  });

  it("ожидание самой заявки — без карточки", () => {
    const w = world();
    w.write((tx) => void patchRun(tx, "c1", { wait_reason: "limit_time", wait_params: {}, wait_since: 7_000 }, by));
    expect(w.view()!.run.waiting).toEqual({ reason: "limit_time", cardId: null, since: 7_000, params: {}, actions: ["resume", "stop"] });
  });

  it("чужой проект неотличим от отсутствующей заявки", () => {
    const w = world();
    expect(w.uow.read((reader) => readRunView(reader, "c1", () => false, 1))).toBeUndefined();
    expect(w.uow.read((reader) => readRunView(reader, "нет", () => true, 1))).toBeUndefined();
  });
});

describe("view.run: закрытый лимитом провайдер виден на ждущих карточках", () => {
  /** Три вопроса о лимите и ещё одна карточка, которой пуск не достаётся. */
  function limited(since: number) {
    const w = world();
    w.write((tx) => {
      for (const id of ["l1", "l2", "l3", "waits"]) {
        tx.run("INSERT INTO task (id, campaign_id, project_id, title, phase, availability, created_at, updated_at, created_by) VALUES (?, 'c1', 'p1', ?, 'work', 'runnable', 8000, 8000, 'seed')", [id, id]);
        addCard(tx, { task_id: id, campaign_id: "c1", stage_key: "dev-architecture", kind: "work", plan_key: id, role: null, label: null, what: null, commands: null, subject_task_id: null, step: null, round: 1 }, by);
        if (id !== "waits") patchCard(tx, id, { wait_reason: "thread_failed", wait_params: { limit: "claude-code" }, wait_since: since, asked_round: 1 }, by);
      }
    });
    return w;
  }
  const held = (w: ReturnType<typeof world>) => Object.fromEntries(w.view()!.cards.map((card) => [card.title, card.heldBy]));

  it("ждущая пуска называет провайдера; спрошенная, идущая и принятая — нет", () => {
    expect(held(limited(8_500))).toEqual({ "Требования к списку": null, "Архитектура работ": null, l1: null, l2: null, l3: null, waits: "claude-code" });
  });

  it.each(["paused", "stopped"])("у заявки %s лимит причиной не называется: пусков нет и без него", (state) => {
    const w = limited(8_500);
    w.write((tx) => void tx.run("UPDATE pipeline_run SET state = ?", [state]));
    expect(held(w).waits).toBeNull();
  });
});

describe("view.run: note — кто кого ждёт", () => {
  /** Две новые карточки той же стадии, обе после архитектуры (№2). */
  const blocked = (w: ReturnType<typeof world>) => w.write((tx) => {
    for (const id of ["t-b", "t-c"]) {
      tx.run("INSERT INTO task (id, campaign_id, project_id, title, phase, availability, created_at, updated_at, created_by) VALUES (?, 'c1', 'p1', ?, 'ready', 'runnable', 1, 1, 'seed')", [id, id]);
      tx.run("INSERT INTO task_dependency (task_id, depends_on_task_id, kind, created_at, updated_at, created_by) VALUES (?, 't-arch', 'blocks', 1, 1, 'seed')", [id]);
      addCard(tx, { task_id: id, campaign_id: "c1", stage_key: "dev-architecture", kind: "work", plan_key: id, role: null, label: null, what: null, commands: null, subject_task_id: null, step: null, round: 1 }, by);
    }
  });
  const reworked = (w: ReturnType<typeof world>) => w.write((tx) => {
    patchCard(tx, "v1", { verdict: "fail", verdict_text: "Переделать", verdict_at: 5_500 }, by);
    tx.run("UPDATE pipeline_card SET round = 2 WHERE task_id = 't-arch'");
    tx.run("UPDATE task SET phase = 'work' WHERE id = 't-arch'");
  });
  const note = (w: ReturnType<typeof world>) => w.view()!.run.note;

  it("обычный ход зависимостей не комментируется", () => {
    const w = world();
    blocked(w);
    expect(note(w)).toBeNull();
  });

  it("предшественник переделывается — названы те, кто его ждёт", () => {
    const w = world();
    blocked(w);
    reworked(w);
    expect(note(w)).toBe("№3 и №4 ждут доработки №2");
  });

  it("предшественник ждёт владельца — это и сказано", () => {
    const w = world();
    blocked(w);
    w.write((tx) => void patchCard(tx, "t-arch", { wait_reason: "silent", wait_params: {}, wait_since: 6_500, asked_round: 1 }, by));
    expect(note(w)).toBe("№3 и №4 ждут вашего ответа по №2");
  });

  it("один ждущий — в единственном числе; никто не ждёт — null", () => {
    const w = world();
    blocked(w);
    reworked(w);
    w.write((tx) => void tx.run("DELETE FROM task_dependency WHERE task_id = 't-c'"));
    expect(note(w)).toBe("№3 ждёт доработки №2");
    w.write((tx) => void tx.run("DELETE FROM task_dependency WHERE task_id = 't-b'"));
    expect(note(w)).toBeNull();
  });

  it.each(["stopped", "done"] as const)("у заявки %s никто никого не ждёт", (state) => {
    const w = world();
    blocked(w);
    reworked(w);
    w.write((tx) => void tx.run("UPDATE pipeline_run SET state = ? WHERE campaign_id = 'c1'", [state]));
    expect(note(w)).toBeNull();
  });
});

describe("view.runs", () => {
  it("строка заявки; фильтры по проекту и конвейеру", () => {
    const w = world();
    const runs = (filter: { projectId?: string; pipelineId?: string }, allowed = true) =>
      w.uow.read((reader) => readRunsView(reader, filter, () => allowed)).runs.map((run) => [run.runId, run.state, run.accepted, run.total]);
    expect(runs({})).toEqual([["c1", "running", 1, 2]]);
    expect(runs({ projectId: "p1", pipelineId: "development" })).toEqual([["c1", "running", 1, 2]]);
    expect(runs({ projectId: "p2" })).toEqual([]);
    expect(runs({ pipelineId: "other" })).toEqual([]);
    expect(runs({}, false)).toEqual([]);
  });

  it("строка заявки в бэклоге несёт полный текст; записанная из чата — и тред", () => {
    const w = world();
    const text = "я".repeat(16_000);
    w.write((tx) => {
      tx.run("INSERT INTO campaign (id, project_id, title, goal, state, created_at, updated_at, created_by) VALUES ('c2', 'p1', 'Идея', ?, 'active', 1, 1, 'seed')", [text]);
      createRun(tx, { campaign_id: "c2", pipeline_id: "development", branch: "imperium/c2" }, by);
    });
    const rows = () => w.uow.read((reader) => readRunsView(reader, {}, () => true)).runs.map((run) => [run.runId, run.source, run.thread, run.text]);
    expect(rows()).toEqual([["c1", "owner", null, undefined], ["c2", "owner", null, text]]);
    w.write((tx) => void tx.run("INSERT INTO meta (key, value, created_at, updated_at, created_by) VALUES ('idea:c2', ?, 1, 1, 'agent')", [JSON.stringify({ thread: { nodeId: "n1", threadId: "thr_9" } })]));
    const chat = { source: "chat", thread: { nodeId: "n1", threadId: "thr_9" } };
    expect(rows()[1]).toEqual(["c2", chat.source, chat.thread, text]);
    expect(w.uow.read((reader) => readRunView(reader, "c2", () => true, 9_000))!.run).toMatchObject({ ...chat, text, rev: readRun(w.st.port, "c2")!.rev });
  });

  it("строка называет число ждущих карточек; журнал для списка не читается", () => {
    const w = world();
    w.write((tx) => {
      patchCard(tx, "t-arch", { wait_reason: "silent", wait_params: {}, wait_since: 6_500, asked_round: 1 }, by);
    });
    const asked: string[] = [];
    const rows = w.uow.read((reader) => readRunsView({
      get: (sql, params) => (asked.push(sql), reader.get(sql, params)),
      all: (sql, params) => (asked.push(sql), reader.all(sql, params)),
    }, {}, () => true)).runs;
    expect(rows.map((run) => [run.state, run.waitingCards])).toEqual([["running", 1]]);
    // Журнал растёт без конца: проход по нему на каждую строку списка занимал сервер на секунду.
    expect(asked.filter((sql) => /\bFROM event\b/.test(sql))).toEqual([]);
  });

  it("два прогона читают приёмки одним запросом, сохраняя счёт каждой заявки", () => {
    const w = world();
    w.write((tx) => {
      tx.run("INSERT INTO campaign (id, project_id, title, state, created_at, updated_at, created_by) VALUES ('c2', 'p1', 'Вторая', 'completed', 1, 1, 'seed')");
      createRun(tx, { campaign_id: "c2", pipeline_id: "development", branch: "imperium/c2" }, by);
      startRun(tx, "c2", by);
      tx.run("UPDATE pipeline_run SET state = 'done' WHERE campaign_id = 'c2'");
    });
    const asked: string[] = [];
    const result = w.uow.read((reader) => readRunsView({
      get: (sql, params) => reader.get(sql, params),
      all: (sql, params) => (asked.push(sql), reader.all(sql, params)),
    }, {}, () => true));
    expect(result.runs.map(({ runId, state, accepted, total }) => [runId, state, accepted, total]))
      .toEqual([["c1", "running", 1, 2], ["c2", "done", 0, 0]]);
    expect(asked.filter((sql) => /\bFROM acceptance\b/.test(sql))).toHaveLength(1);
  });
});

describe("view.changes", () => {
  const changes = (w: ReturnType<typeof world>, since: number | null) => w.uow.read((reader) => readChanges(reader, since, () => true));

  it("в первый раз называет всё, дальше — только изменившееся", () => {
    const w = world();
    const first = changes(w, null);
    expect(first).toMatchObject({ runs: ["c1"], pipelines: true, list: true });
    expect(changes(w, first.seq)).toEqual({ seq: first.seq, runs: [], pipelines: false, list: false });
    w.write((tx) => touchRun(tx, "c1"));
    const next = changes(w, first.seq);
    expect([next.runs, next.pipelines, next.list, next.seq > first.seq]).toEqual([["c1"], false, true, true]);
  });

  it("изменения чужого проекта не называются", () => {
    const w = world();
    const first = changes(w, null);
    w.write((tx) => touchRun(tx, "c1"));
    const foreign = w.uow.read((reader) => readChanges(reader, first.seq, (project) => project !== "p1"));
    expect([foreign.runs, foreign.list]).toEqual([[], false]);
  });
});

describe("«Ждут вас»: вопросы конвейера в view.attention", () => {
  const items = (w: ReturnType<typeof world>, project = "p1") => {
    const read = w.uow.read((reader) => readAttention(reader, new Set(["p1", "p2"]), { projectId: project }, () => ({ ok: true, rounds: [] })));
    if (!read.ok) throw new Error(read.code);
    return read.value;
  };
  const ask = (w: ReturnType<typeof world>, reason: "thread_failed" | "silent") =>
    w.write((tx) => void patchCard(tx, "t-arch", { wait_reason: reason, wait_params: { step: 0 }, wait_since: 6_500, asked_round: 1 }, by));
  const asking = (w: ReturnType<typeof world>, reason: "limit_time" | "cards_waiting", since = 7_000) =>
    w.write((tx) => void patchRun(tx, "c1", { wait_reason: reason, wait_params: {}, wait_since: since }, by));

  it("вопрос карточки — запись с причиной, действиями и ревизией задачи", () => {
    const w = world();
    ask(w, "thread_failed");
    expect(items(w)).toEqual({ total: 1, truncated: false, items: [{
      id: "pipeline:c1:t-arch", dedupeKey: "pipeline:c1:t-arch:6500", rev: 2, kind: "pipeline", text: "Todo: №2 Архитектура работ",
      options: [], recommendedOptionId: null, blockedTaskIds: ["t-arch"], dangerous: false, source: "pipeline", reconcile: null,
      pipeline: { runId: "c1", cardId: "t-arch", reason: "thread_failed", params: { step: 0 }, since: 6_500, actions: ["repeat", "open_thread", "stop"] },
    }] });
  });

  it("вопрос заявки — своя запись; карточки — впереди него, если спросили раньше", () => {
    const w = world();
    ask(w, "silent");
    asking(w, "limit_time");
    const found = items(w).items;
    expect(found.map((item) => item.id)).toEqual(["pipeline:c1:t-arch", "pipeline:c1:"]);
    expect(found[1]).toMatchObject({
      text: "Todo", blockedTaskIds: [], rev: readRun(w.st.port, "c1")!.rev,
      pipeline: { runId: "c1", cardId: null, reason: "limit_time", since: 7_000, actions: ["resume", "stop"] },
    });
  });

  it("cards_waiting отдельной записью не показывается: его карточки уже в списке", () => {
    const w = world();
    ask(w, "silent");
    asking(w, "cards_waiting");
    expect(items(w).items.map((item) => item.id)).toEqual(["pipeline:c1:t-arch"]);
  });

  it.each(["stopped", "done"] as const)("заявка %s ничего не спрашивает; чужой проект не виден", (state) => {
    const w = world();
    ask(w, "silent");
    w.write((tx) => void tx.run("INSERT INTO project (id, name, created_at, updated_at, created_by) VALUES ('p2', 'Другой', 1, 1, 'seed')"));
    expect(items(w, "p2").items).toEqual([]);
    w.write((tx) => void tx.run("UPDATE pipeline_run SET state = ? WHERE campaign_id = 'c1'", [state]));
    expect(items(w).items).toEqual([]);
  });
});

describe("view.cards: доска проекта и бэклог идей", () => {
  const cards = (w: ReturnType<typeof world>, filter: { projectId?: string } = {}, allowed = (_: string) => true) =>
    w.uow.read((reader) => readCardsView(reader, filter, allowed, { now: 9_000 }));
  /** Вторая заявка проекта, ещё идея. */
  const idea = (w: ReturnType<typeof world>, id = "c2", project = "p1") => w.write((tx) => {
    tx.run("INSERT OR IGNORE INTO project (id, name, created_at, updated_at, created_by) VALUES (?, 'Другой', 1, 1, 'seed')", [project]);
    tx.run("INSERT INTO campaign (id, project_id, title, goal, state, created_at, updated_at, created_by) VALUES (?, ?, 'Тёмная тема', 'Сделать тёмную тему', 'active', 1, 1, 'seed')", [id, project]);
    createRun(tx, { campaign_id: id, pipeline_id: "development", branch: `imperium/${id}` }, { actor: "owner", now: 2_000 });
  });

  it("карточки идущей заявки — с заявкой и проектом, без шагов и проверяющих работ", () => {
    const w = world();
    const found = cards(w);
    expect(found.now).toBe(9_000);
    expect(found.cards.map((card) => [card.cardId, card.runId, card.runTitle, card.projectId, card.projectName, card.state])).toEqual([
      ["t-req", "c1", "Todo", "p1", "Проект", "accepted"], ["t-arch", "c1", "Todo", "p1", "Проект", "review"],
    ]);
    expect(Object.keys(found.cards[1]!)).not.toContain("steps");
    expect(found.cards[1]).toMatchObject({ no: 2, round: 1, label: null, holder: reviewer, waiting: null, heldBy: null, waitingForSlot: false });
    expect(found.ideas).toEqual([]);
    expect(found.questions).toEqual([]);
  });

  it("идея — заявка в бэклоге: текст, конвейер, когда записана и кем", () => {
    const w = world();
    idea(w);
    expect(cards(w).ideas).toEqual([{
      runId: "c2", rev: readRun(w.st.port, "c2")!.rev, title: "Тёмная тема", text: "Сделать тёмную тему", projectId: "p1", projectName: "Проект",
      pipelineId: "development", pipelineName: "Разработка", createdAt: 2_000, source: "owner", thread: null,
    }]);
    w.write((tx) => void tx.run("INSERT INTO meta (key, value, created_at, updated_at, created_by) VALUES ('idea:c2', ?, 1, 1, 'agent')", [JSON.stringify({ thread: { nodeId: "n1", threadId: "thr_9" } })]));
    expect(cards(w).ideas[0]).toMatchObject({ source: "chat", thread: { nodeId: "n1", threadId: "thr_9" } });
  });

  it("проект и право отсеивают и карточки, и идеи", () => {
    const w = world();
    idea(w, "c2", "p2");
    expect([cards(w, { projectId: "p2" }).cards, cards(w, { projectId: "p2" }).ideas.map((one) => one.runId)]).toEqual([[], ["c2"]]);
    expect([cards(w, {}, (project) => project !== "p1").cards, cards(w, {}, (project) => project !== "p2").ideas]).toEqual([[], []]);
  });

  it("карточка несёт состояние и ревизию заявки; описания в списке нет — оно в view.run", () => {
    const w = world();
    w.write((tx) => void tx.run("UPDATE pipeline_run SET state = 'paused' WHERE campaign_id = 'c1'"));
    const found = cards(w).cards;
    expect(found.map((card) => [card.runState, card.runRev])).toEqual([["paused", readRun(w.st.port, "c1")!.rev], ["paused", readRun(w.st.port, "c1")!.rev]]);
    expect(Object.keys(found[0]!)).not.toContain("what");
    // `blocks` — обратная сторона `after` соседей: в списке не повторяется.
    expect([Object.keys(found[0]!).includes("after"), Object.keys(found[0]!).includes("blocks")]).toEqual([true, false]);
  });

  it("заявки на паузе — отдельным перечнем, и без единой карточки", () => {
    const w = world();
    expect(cards(w).paused).toEqual([]);
    w.write((tx) => {
      tx.run("INSERT INTO campaign (id, project_id, title, goal, state, created_at, updated_at, created_by) VALUES ('c2', 'p1', 'Пустая', 'Сделать', 'active', 1, 1, 'seed')");
      createRun(tx, { campaign_id: "c2", pipeline_id: "development", branch: "imperium/c2" }, by);
      startRun(tx, "c2", by);
      tx.run("UPDATE pipeline_run SET state = 'paused' WHERE campaign_id = 'c2'");
    });
    expect(cards(w).paused).toEqual([{ runId: "c2", runTitle: "Пустая", projectId: "p1", projectName: "Проект", rev: readRun(w.st.port, "c2")!.rev }]);
    expect(cards(w, {}, () => false).paused).toEqual([]);
  });

  /** `count` принятых карточек заявки `c1`: у `old-N` время принятия — `N`. */
  const accepted = (w: ReturnType<typeof world>, count: number) => w.write((tx) => {
    for (let n = 1; n <= count; n++) {
      tx.run("INSERT INTO task (id, campaign_id, project_id, title, phase, availability, created_at, updated_at, created_by) VALUES (?, 'c1', 'p1', ?, 'accepted', 'runnable', 1, 1, 'seed')", [`old-${n}`, `old-${n}`]);
      addCard(tx, { task_id: `old-${n}`, campaign_id: "c1", stage_key: "dev-build", kind: "work", plan_key: `old-${n}`, role: null, label: null, what: null, commands: null, subject_task_id: null, step: null, round: 1 }, by);
      tx.run("INSERT INTO acceptance (id, task_id, by_identity, result, created_at, updated_at, created_by) VALUES (?, ?, 'pipeline', 'accepted', ?, ?, 'seed')", [`ac-${n}`, `old-${n}`, n, n]);
    }
  });

  it("«Готово» — не больше 50 последних принятых; общее число — все, прочие карточки не режутся", () => {
    const w = world();
    accepted(w, 60);
    const found = cards(w);
    expect(found.doneTotal).toBe(61);
    const done = found.cards.filter((card) => card.state === "accepted").map((card) => card.cardId);
    expect(done).toHaveLength(50);
    // `t-req` принята позже всех (3000), из остальных остаются 12..60.
    expect([done.includes("t-req"), done.includes("old-60"), done.includes("old-12"), done.includes("old-11")]).toEqual([true, true, true, false]);
    expect(found.cards.some((card) => card.cardId === "t-arch")).toBe(true);
  });

  it("принятый «Итог» без записи приёмки заканчивается тогда, когда принят", () => {
    const w = world();
    w.write((tx) => {
      tx.run("INSERT INTO task (id, campaign_id, project_id, title, phase, availability, created_at, updated_at, created_by) VALUES ('sum', 'c1', 'p1', 'Итог', 'accepted', 'runnable', 1, 7777, 'seed')");
      addCard(tx, { task_id: "sum", campaign_id: "c1", stage_key: "dev-acceptance", kind: "summary", plan_key: null, role: null, label: null, what: null, commands: null, subject_task_id: null, step: null, round: 1 }, by);
    });
    expect(cards(w).cards.find((card) => card.cardId === "sum")!.endedAt).toBe(7_777);
    expect(w.view()!.cards.find((card) => card.cardId === "sum")!.endedAt).toBe(7_777);
  });

  it("законченная заявка держит в «Готово» принятые карточки семь дней", () => {
    const w = world();
    w.write((tx) => void tx.run("UPDATE pipeline_run SET state = 'done', ended_at = 1000 WHERE campaign_id = 'c1'"));
    const at = (now: number) => w.uow.read((reader) => readCardsView(reader, {}, () => true, { now }));
    const week = 7 * 24 * 60 * 60 * 1000;
    expect(at(1000 + week).cards.map((card) => [card.cardId, card.runState])).toEqual([["t-req", "done"]]);
    expect([at(1000 + week).doneTotal, at(1000 + week).questions]).toEqual([1, []]);
    expect([at(1001 + week).cards, at(1001 + week).doneTotal]).toEqual([[], 0]);
  });

  it("временный лимит действует на доске только в своей заявке и сохраняется при открытом вопросе", () => {
    const w = world();
    idea(w);
    w.write((tx) => {
      startRun(tx, "c2", by);
      for (const [task, campaign] of [["ready-1", "c1"], ["ready-2", "c2"]] as const) {
        tx.run("INSERT INTO task (id, campaign_id, project_id, title, phase, availability, created_at, updated_at, created_by) VALUES (?, ?, 'p1', ?, 'ready', 'runnable', 1, 1, 'seed')", [task, campaign, task]);
        addCard(tx, { task_id: task, campaign_id: campaign, stage_key: "dev-architecture", kind: "work", plan_key: task, role: null, label: null, what: null, commands: null, subject_task_id: null, step: null, round: 1 }, by);
      }
      tx.run("INSERT INTO meta (key, value, created_at, updated_at, created_by) VALUES ('watch:limit:c1:claude-code', ?, 1, 1, 'seed')",
        [JSON.stringify({ provider: "claude-code", until: 10_000, owner: "t-arch" })]);
    });
    const holds = () => cards(w).cards.filter((one) => one.cardId.startsWith("ready-")).map((one) => [one.cardId, one.heldBy]);
    expect(holds()).toEqual([["ready-1", "claude-code"], ["ready-2", null]]);

    w.write((tx) => void tx.run("UPDATE meta SET value = json_set(value, '$.until', 9000) WHERE key = 'watch:limit:c1:claude-code'"));
    expect(holds()).toEqual([["ready-1", null], ["ready-2", null]]);

    w.write((tx) => void patchCard(tx, "t-arch",
      { wait_reason: "thread_failed", wait_params: { rate_limit: "claude-code" }, wait_since: 5_000, asked_round: 1 }, by));
    expect(holds()).toEqual([["ready-1", "claude-code"], ["ready-2", null]]);
  });

  it("число запросов не растёт с числом заявок и карточек", () => {
    const w = world();
    const queries = () => w.uow.read((reader) => {
      let count = 0;
      const counting = new Proxy(reader, { get: (target, key) => {
        const value = Reflect.get(target, key) as unknown;
        return typeof value !== "function" ? value : (...args: unknown[]) => { count += 1; return (value as (...a: unknown[]) => unknown).apply(target, args); };
      } });
      readCardsView(counting, {}, () => true, { now: 9_000 });
      return count;
    });
    const one = queries();
    accepted(w, 20);
    w.write((tx) => {
      for (const id of ["c2", "c3"]) {
        tx.run("INSERT INTO campaign (id, project_id, title, goal, state, created_at, updated_at, created_by) VALUES (?, 'p1', ?, 'Сделать', 'active', 1, 1, 'seed')", [id, id]);
        createRun(tx, { campaign_id: id, pipeline_id: "development", branch: `imperium/${id}` }, by);
        startRun(tx, id, by);
      }
    });
    idea(w, "i1");
    idea(w, "i2");
    expect(queries()).toBeLessThanOrEqual(one + 1);
    expect(one).toBeLessThan(15);
  });

  it.each(["paused", "waiting_owner"] as const)("карточки заявки %s на доске; законченной давно и остановленной — нет", (state) => {
    const w = world();
    const at = (value: string) => w.write((tx) => void tx.run("UPDATE pipeline_run SET state = ? WHERE campaign_id = 'c1'", [value]));
    at(state);
    expect(cards(w).cards).toHaveLength(2);
    for (const value of ["done", "stopped"]) {
      at(value);
      expect([cards(w).cards, cards(w).ideas]).toEqual([[], []]);
    }
  });

  it("вопрос самой заявки — отдельным перечнем; «ждут карточки» не повторяется", () => {
    const w = world();
    w.write((tx) => void patchRun(tx, "c1", { wait_reason: "result_ready", wait_params: {}, wait_since: 7_000 }, by));
    expect(cards(w).questions).toEqual([{
      runId: "c1", runTitle: "Todo", projectId: "p1", projectName: "Проект", rev: readRun(w.st.port, "c1")!.rev,
      waiting: { reason: "result_ready", cardId: null, since: 7_000, params: {}, actions: ["accept_merge", "accept_keep", "return", "stop"] },
    }]);
    w.write((tx) => void patchRun(tx, "c1", { wait_reason: "cards_waiting", wait_params: {}, wait_since: 7_000 }, by));
    expect(cards(w).questions).toEqual([]);
  });

  it("ожидание места видно на карточке и в списке заявок, после освобождения метки исчезают", () => {
    const w = world();
    const card = () => cards(w).cards.find((one) => one.cardId === "t-arch");
    const now = () => w.uow.read((reader) => readRunsView(reader, {}, () => true)).runs[0]?.now;

    w.write((tx) => {
      tx.run("UPDATE pipeline_run SET paused_at = 1000 WHERE campaign_id = 'c1'");
      tx.run("INSERT INTO meta (key, value, created_at, updated_at, created_by) VALUES ('pipeline:seat-queue:c1', ?, 1, 1, 'seed')", ['["t-arch"]']);
    });
    expect(card()?.waitingForSlot).toBe(true);
    expect(now()).toEqual({ kind: "waiting_slot" });

    w.write((tx) => {
      tx.run("UPDATE pipeline_run SET paused_at = NULL WHERE campaign_id = 'c1'");
      tx.run("DELETE FROM meta WHERE key = 'pipeline:seat-queue:c1'");
    });
    expect(card()?.waitingForSlot).toBe(false);
    expect(now()).toEqual({ kind: "checking", cardNo: 2 });
  });

  it("«ждёт места» — только тред в очереди BB: готовая к пуску без треда его не ждёт; метка проверяющей — на карточке предмета", () => {
    const w = world();
    w.write((tx) => {
      tx.run("INSERT INTO task (id, campaign_id, project_id, title, phase, availability, created_at, updated_at, created_by) VALUES ('t-free', 'c1', 'p1', 't-free', 'ready', 'runnable', 1, 1, 'seed')");
      addCard(tx, { task_id: "t-free", campaign_id: "c1", stage_key: "dev-build", kind: "work", plan_key: "t-free", role: null, label: null, what: null, commands: null, subject_task_id: null, step: null, round: 1 }, by);
    });
    const slots = () => cards(w).cards.map((card) => [card.cardId, card.waitingForSlot]);
    expect(slots()).toEqual([["t-req", false], ["t-arch", false], ["t-free", false]]);
    w.write((tx) => void tx.run(
      "INSERT INTO meta (key, value, created_at, updated_at, created_by) SELECT 'watch:queued:' || t.current_attempt_id, '1', 1, 1, 'pipeline' " +
      "FROM pipeline_card c JOIN task t ON t.id = c.task_id WHERE c.kind = 'verify' AND c.subject_task_id = 't-arch'"));
    expect(slots()).toEqual([["t-req", false], ["t-arch", true], ["t-free", false]]);
  });
});
// T1575, ворота качества: вид шага в чтениях доски.
describe("view.run: шаг «качество кода»", () => {
  /** «Разработка», где архитектуру проверяют качеством и ревью. */
  function worldForCheck(outcome: "pass" | "fail" | null, head: string, report: object | null, order: true | "commands-first" = true) {
    const w = world(order);
    w.write((tx) => {
      tx.run("UPDATE pipeline_card SET head_commit = ? WHERE task_id = 't-arch'", [head]);
      tx.run("INSERT INTO pipeline_check (task_id, step, round, run_id, commit_sha, started_at, finished_at, outcome, report_json, created_at, updated_at, created_by) VALUES ('t-arch', ?, 1, NULL, 'abc', 6000, ?, ?, ?, 1, 1, 'seed')",
        [order === "commands-first" ? 1 : 0, outcome === null ? null : 7000, outcome, report === null ? null : JSON.stringify(report)]);
    });
    return w;
  }

  const gated = (outcome: "pass" | "fail" | null, head = "abc", report: object | null = null) =>
    worldForCheck(outcome, head, report).view()!;

  it("идёт — состояние, держатель и строка шага «quality»", () => {
    const found = gated(null);
    expect(found.cards[1]).toMatchObject({ state: "quality", holder: { kind: "quality", roleTitle: null, model: null, threadRef: null } });
    expect(found.cards[1]!.steps[1]).toEqual({ kind: "quality", round: 1, state: "running", startedAt: 6_000, endedAt: null, text: null });
    expect(found.run.now).toEqual({ kind: "checking", cardNo: 2 });
  });

  it("пройден — дальше ревью", () => {
    expect(gated("pass").cards[1]).toMatchObject({ state: "review" });
  });

  it("на новой вершине — снова качество", () => {
    expect(gated("pass", "def").cards[1]).toMatchObject({ state: "quality", holder: { kind: "quality" } });
  });

  it("не измерено — шаг с причиной, карточка в ревью до смены вершины", () => {
    const report = {
      base: "base", head: "abc", status: "unmeasured", unmeasuredFiles: 1, mode: "no-regression", policy: "pipeline",
      blocked: [], measured: [], findings: [],
      unmeasured: [{ language: "rust", metric: "complexity", reason: "unsupported_language", files: 1 }],
    };
    const card = gated("fail", "abc", report).cards[1]!;
    expect(card.state).toBe("review");
    expect(card.steps[1]).toMatchObject({ state: "unmeasured", quality: {
      unmeasuredFiles: 1, unmeasured: [{ language: "rust", metric: "complexity", reason: "unsupported_language", files: 1 }],
    } });
    expect(gated("fail", "def", report).cards[1]!.state).toBe("quality");
  });

  it("прежний порядок команд сохраняет отметку о качестве и требует обе проверки на одной вершине", () => {
    const w = worldForCheck("fail", "abc", {
      base: "base", head: "abc", status: "unmeasured", unmeasuredFiles: 1, mode: "no-regression", policy: "pipeline",
      blocked: [], measured: [], findings: [],
      unmeasured: [{ language: "rust", metric: "complexity", reason: "unsupported_language", files: 1 }],
    }, "commands-first");
    expect(w.view()?.cards[1]?.state).toBe("commands");
    w.write((tx) => {
      tx.run("INSERT INTO pipeline_check (task_id,step,round,commit_sha,started_at,finished_at,outcome,created_at,updated_at,created_by) VALUES ('t-arch',0,1,'abc',7100,7300,'pass',1,1,'seed')");
      patchCard(tx, "t-arch", { merge: { outcome: "merged", round: 1, files: [] } }, by);
      patchCard(tx, "v1", { verdict: "pass", verdict_at: 7500 }, by);
    });
    expect(w.view()?.cards[1]?.steps).toContainEqual(expect.objectContaining({ kind: "quality", state: "unmeasured", quality: expect.objectContaining({
      unmeasured: [{ language: "rust", metric: "complexity", reason: "unsupported_language", files: 1 }],
    }) }));
    const permit = () => requireCardRound(w.st.port, { kind: "automation", id: "pipeline" }, "t-arch");
    expect(permit).not.toThrow();
    w.write((tx) => {
      patchCard(tx, "t-arch", { head_commit: "def" }, by);
      tx.run("UPDATE pipeline_check SET commit_sha='def' WHERE task_id='t-arch' AND step=0");
    });
    expect(permit).toThrow(expect.objectContaining({ body: expect.objectContaining({ params: { reason: "commands_stale" } }) }));
  });

  it("приёмка разрешена с неизмеренным качеством именно на вливаемой вершине", () => {
    const w = worldForCheck("fail", "abc", {
      base: null, head: "abc", status: "unmeasured", mode: "no-regression", policy: "pipeline",
      blocked: [], measured: [], findings: [], unmeasured: [],
    });
    w.write((tx) => {
      patchCard(tx, "t-arch", { merge: { outcome: "merged", round: 1, files: [] } }, by);
      patchCard(tx, "v1", { verdict: "pass", verdict_at: 7_500 }, by);
    });
    const permit = () => requireCardRound(w.st.port, { kind: "automation", id: "pipeline" }, "t-arch");
    expect(permit).not.toThrow();
    w.write((tx) => patchCard(tx, "t-arch", { head_commit: "def" }, by));
    expect(permit).toThrow(expect.objectContaining({ body: expect.objectContaining({ params: { reason: "commands_stale" } }) }));
  });
});


it("разрешение на начатый разбор изменения видно как вопрос заявки и карточки", () => {
  const w = world();
  w.write(tx => {
    tx.run("UPDATE pipeline_run SET finish_started=1 WHERE campaign_id='c1'");
    tx.run("UPDATE task SET title='Разбор изменения заявки',phase='work' WHERE id='t-arch'");
    tx.run("UPDATE pipeline_card SET plan_key='change:invoice-history' WHERE task_id='t-arch'");
    patchCard(tx, "t-arch", { asked_round: 1, wait_reason: "permission_pending", wait_params: {}, wait_since: 6_000 }, by);
  });
  expect.soft(w.view()?.run).toMatchObject({ now: { kind: "waiting_owner" }, waitingCards: 1 });
  expect(readPipelineWaiting(w.st.port, "p1")).toMatchObject([
    { runId: "c1", cardId: "t-arch", reason: "permission_pending", since: 6_000,
      card: { no: 2, title: "Разбор изменения заявки" }, actions: ["repeat", "open_thread", "stop"] },
  ]);
});

it.each([
  ["finish_started_done", "{}", { finishStartedDone: true }],
  ["finish_started_blocked", '{"blockers":"№3 Сохранить историю счетов"}', { finishStartedBlocked: "№3 Сохранить историю счетов" }],
])("автопауза %s не считается вопросом ни в своём, ни в другом проекте", (reason, params, label) => {
  const w = world();
  w.write(tx => {
    tx.run("INSERT INTO project (id,name,created_at,updated_at,created_by) VALUES ('p2','Расчёты',1,1,'seed')");
    tx.run(`UPDATE pipeline_run SET state='paused',wait_reason=?,
      wait_params_json=?,wait_since=7000 WHERE campaign_id='c1'`, [reason, params]);
  });
  const board = (projectId: string) => readCardsView(w.st.port, { projectId }, () => true, { now: 9_000 });
  expect(board("p1")).toMatchObject({ questions: [], otherQuestions: 0, paused: [{ runId: "c1", ...label }] });
  expect(board("p2")).toMatchObject({ questions: [], otherQuestions: 0 });
  expect(readPipelineWaiting(w.st.port, "p1")).toEqual([]);
});
