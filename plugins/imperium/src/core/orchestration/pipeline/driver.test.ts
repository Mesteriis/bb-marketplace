import { renderCheckFixture } from "../../../../tests/support/check-digest.ts";
import { schemeContextDocument } from "./scheme-compose.ts";
import { projectSchemePipeline } from "./builtin-scheme.ts";
import { proposeScheme, readScheme, readSchemeProposal, saveScheme } from "../../storage/project-scheme.ts";
import { saveProjectMap } from "../../storage/project-map.ts";
import { saveIntroduction } from "../../storage/pipeline-introduction.ts";
import { existingProjectPipeline } from "./builtin-existing-project.ts";
import { recordScope } from "./card-scope.ts";
import { DEFAULT_CHANGE_BUDGET } from "../../domain/card-scope.ts";
import { scopeNote } from "../../storage/pipeline-card-scope.ts";
import { sealAppliedChange } from "../../storage/applied-change-record.ts";
import { openQuestion } from "../../storage/questions.ts";
import { hasOpenProposal } from "../../storage/applied-pipeline-change.ts";
// К6 (T1575): исполнение действий шага на настоящей базе. Команды ядра, git и профиль подставляет тест: здесь проверяется
// порядок действий, записи конвейера и то, что сбой между любыми двумя действиями не заводит вторых.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { insertPipelineChange } from "../../storage/pipeline-changes.ts";
import { withPipelineGit, type PipelineGitFixture } from "../../../../tests/support/pipeline-git.ts";
import { seedAssignedTask, seedLaunchWorld, seedRevision } from "../../../../tests/support/launch-world.ts";
import { watchTestDispatcher } from "../../../../tests/support/pipeline-watchdog.ts";
import { createTestStorage, type TestStorage } from "../../../../tests/support/sqlite-port.ts";
import { runMigrations } from "../../storage/migrate.ts";
import { MIGRATION_DEFS } from "../../storage/migrations/index.ts";
import { createUnitOfWork, type Tx, type UnitOfWork } from "../../storage/unit-of-work.ts";
import { limitedProviders } from "../../storage/provider-limits.ts";
import { lastSeatTurns } from "../../storage/pipeline-seats.ts";
import { replacedPreparationKey } from "../../storage/applied-pipeline-change.ts";
import { supervise } from "./watch.ts";
import { skippedLine } from "../../storage/skipped-paths.ts";
import { priorQualityReturns, readQuality, saveQualityResult } from "../../storage/pipeline-quality.ts";
import type { QualityFinding, QualityReport } from "../../domain/quality-report.ts";
import type { CopyChange } from "../../domain/test-files.ts";
import { adapterError } from "../../ports/errors.ts";
import type { QualityMeasure } from "../../ports/quality-measure.ts";
import { occupiedPlaces } from "../dispatch/launch.ts";
import { drive, type DriverCommand, type DriverPorts, type DriverResult } from "./driver.ts";
import { launchSweep } from "./fair-seats.ts";
import { cancelCheckStarts, cardCheckStarts, interruptedTooOften, recordCheckBoot, recordCheckStart, wholeCheckStarts } from "./check-attempts.ts";
import { pipelineRunsPort } from "./run-port.ts";
import { newProjectPipeline } from "./builtin-new-project.ts";
import { qualityReviewNote } from "./quality-notes.ts";
import { readStageBrief } from "./brief.ts";
import { addCard, createRun, finishCheck, patchCard, patchRun, readCard, readCards, readRun, recordCardReturn, saveVersion, setRunState, startCheck, startRun, type CardReturn } from "./store.ts";
import { SPECIALIST_ROLE } from "../../domain/pipeline-specialist.ts";
import { recordSpecialist } from "../../storage/pipeline-specialist.ts";
import { specialistCandidate } from "./specialist.ts";
import { saveChangeProposal } from "../../storage/pipeline-change-analysis.ts";
import { bindAnalysisTask } from "./change-analysis.ts";
import { wholeCheckOf, wholeOfferState } from "./whole-check.ts";
import { projectCommandEvidence } from "./project-check.ts";
import type { CheckDigestRenderer } from "../../domain/check-digest.ts";
import type { CommandResult } from "../../storage/pipeline-whole-check.ts";
import { bindCleaner, createCleaner } from "../../storage/sanitizer.ts";
import { cardScheme } from "../../storage/pipeline-scheme-check.ts";
import type { VerifyStep } from "./types.ts";
import { markRequirementsRun, saveRequirementsEdition } from "../../storage/pipeline-requirements.ts";
import { savePlanWorkOrigin } from "../../storage/pipeline-requirement-snapshot.ts";
import { coveredRequirementPlan } from "../../storage/pipeline-requirement-plan.ts";
import { bindLiveLaunch } from "../../storage/live-plan.ts";
import { beginLiveSession, markLiveAction, markLiveReady, readLive, readLiveAttempt, recordLiveReport } from "../../storage/live-store.ts";

const STAGE = {
  key: "a", title: "Требования", kind: "agent" as const, roles: [{ role: "role-dev", model: { provider_id: "claude-code", model_id: "claude-sonnet-5-6" } }],
  permissionMode: "full" as const, parallel: 1, verify: [], waitOwner: false, returns: 3, cardMinutes: 60,
};
const DEFINITION = { stages: [STAGE, { key: "o", title: "Приёмка", kind: "owner" as const }], limits: { cards: 10, runHours: 12 } };

let st: TestStorage;
let uow: UnitOfWork;
let ids: number;

const run = <T>(fn: (tx: Tx) => T): T => {
  const done = uow.run(fn);
  if (!done.ok) throw new Error(`${done.error.code}/${done.error.reason}`);
  return done.value;
};
const exec = (sql: string, params: readonly (string | number | null)[] = []) => run((tx) => void tx.run(sql, params));
const all = <T = Record<string, unknown>>(sql: string, params: readonly (string | number)[] = []) => st.port.all<T & object>(sql, params) as T[];

/** Команды ядра в объёме, нужном шагу; повтор с тем же идентификатором отдаёт прежний ответ, как приложение. */
function world(options: { profile?: string | undefined; crashAfter?: number } = {}) {
  const answered = new Map<string, DriverResult>();
  const commands: DriverCommand[] = [];
  const git: string[] = [];
  /** Что записано в ветку заявки файлом; `refuse` — host отказал. */
  const puts: { path: string; text: string }[] = [];
  const disk = { refuse: false };
  /** Что копия проверяющей несёт сверх вершины предмета. */
  const copy = { changed: [] as CopyChange[] };
  let applied = 0;
  /** Чем кончается следующий `check.run`. */
  const checks: { result: "pass" | "fail" | "inconclusive"; reason: string | null; runs: number; complete?: boolean; kept?: { sha: string; files: string[] } } = { result: "pass", reason: null, runs: 0 };
  const pending: Promise<void>[] = [];
  const apply = (command: DriverCommand): DriverResult => {
    const task = command.scope.task ?? "";
    if (command.name === "check.run") {
      const id = `run-${++ids}`;
      const head = all<{ head: string }>("SELECT head_commit AS head FROM pipeline_card WHERE task_id = ?", [task])[0]!.head;
      const attempt = st.port.get<{ id: string | null }>("SELECT current_attempt_id AS id FROM task WHERE id=?", [task])?.id ?? "at";
      exec("INSERT INTO check_run (run_id, task_id, attempt_id, run_no, command_id, candidate, simulated, complete, version_sources_json, commit_sha, created_at, updated_at, created_by) VALUES (?, ?, ?, ?, ?, ?, 0, ?, '{}', ?, 1, 1, 'check')", [id, task, attempt, ++checks.runs, command.commandId, checks.complete ? "c".repeat(64) : null, Number(checks.complete ?? false), checks.result === "inconclusive" ? null : head]);
      exec("INSERT INTO check_result (run_id, criterion_id, criterion_version, criterion_text, result, reason, created_at, updated_at, created_by) VALUES (?, 'k1', 1, 'Команда', ?, ?, 1, 1, 'check')", [id, checks.result, checks.reason]);
      exec("INSERT INTO check_command_output (run_id, criterion_id, command, exit_code, timed_out, tail, duration_ms, created_at, updated_at, created_by) VALUES (?, 'k1', 'go test', ?, 0, 'FAIL TestList', 5, 1, 1, 'check')", [id, checks.result === "fail" ? 1 : 0]);
      if (checks.kept !== undefined) exec(
        "INSERT INTO event (id, origin_node_id, origin_seq, source_ts, received_ts, confidence, action, command_id, result, payload_json, created_at, updated_at, created_by) " +
          "VALUES (?, 'n1', ?, 1, 1, 'observed', 'check.run', ?, 'ok', ?, 1, 1, 'pipeline')",
        ["event-" + id, ids, command.commandId, JSON.stringify({ run_id: id, kept_copy: checks.kept })],
      );
      return { ok: true, refs: [{ type: "check_run", id }] };
    }
    const payload = command.payload as Record<string, string>;
    if (command.name === "task.create") {
      const id = `task-${++ids}`;
      exec("INSERT INTO task (id, campaign_id, project_id, title, phase, availability, rev, created_at, updated_at, created_by) VALUES (?, 'c1', 'p1', ?, 'inbox', 'runnable', 1, 1, 1, 'pipeline')", [id, payload.title!]);
      return { ok: true, refs: [{ type: "task", id }] };
    }
    if (command.name === "task.transition") exec("UPDATE task SET phase = ?, rev = rev + 1 WHERE id = ?", [payload.to!, task]);
    if (command.name === "task.assign") {
      const id = `as-${++ids}`;
      exec("INSERT INTO assignment (id, task_id, profile_revision_id, assignee_node_id, assignee_host_id, authority_json, state, epoch, created_at, updated_at, created_by) VALUES (?, ?, ?, 'n1', 'h1', '{}', 'offered', 1, 1, 1, 'pipeline')", [id, task, payload.profile_revision_id!]);
      exec("UPDATE task SET current_assignment_id = ?, rev = rev + 1 WHERE id = ?", [id, task]);
    }
    if (command.name === "attempt.start") {
      const id = `at-${++ids}`;
      exec("INSERT INTO execution_attempt (id, task_id, assignment_id, attempt_no, node_id, host_id, fence_epoch, fence_attempt, execution_state, thread_id, created_at, updated_at, created_by) SELECT ?, id, current_assignment_id, (SELECT COUNT(*) + 1 FROM execution_attempt WHERE task_id = task.id), 'n1', 'h1', 1, 1, 'running', ?, 1, 1, 'pipeline' FROM task WHERE id = ?", [id, `thread-${task}`, task]);
      exec("UPDATE task SET current_attempt_id = ?, phase = 'work', rev = rev + 1 WHERE id = ?", [id, task]);
      expect(run(tx => bindLiveLaunch(tx, task, id))).toBe(true);
    }
    if (command.name === "task.accept") {
      exec("UPDATE task SET phase = 'accepted', rev = rev + 1 WHERE id = ?", [task]);
      // Ядро закрывает попытку приёмкой: принятая карточка места не держит.
      exec("UPDATE execution_attempt SET execution_state = 'finished' WHERE task_id = ?", [task]);
    }
    if (command.name === "review.reject") {
      const { pipeline_return: returned } = command.payload as { pipeline_return?: CardReturn };
      if (returned !== undefined) run((tx) => recordCardReturn(tx, task, returned, { actor: "pipeline", now: 1 }));
    }
    if (command.name === "task.dependency_add") exec("INSERT OR IGNORE INTO task_dependency (task_id, depends_on_task_id, kind, created_at, updated_at, created_by) VALUES (?, ?, 'blocks', 1, 1, 'pipeline')", [task, payload.depends_on!]);
    return { ok: true, refs: [] };
  };
  /** Что лежит в копии треда вместо `plan.json`; по умолчанию — план из двух задач, вторая после первой. */
  const files: { plan: Awaited<ReturnType<DriverPorts["readFile"]>>; read: string[] } = {
    plan: { kind: "text", text: JSON.stringify({ cards: [{ key: "a", title: "Модель", what: "Сделать модель", after: [], commands: ["go test"] }, { key: "b", title: "Окно", what: "Сделать окно", after: ["a"], commands: ["go test"] }] }) },
    read: [],
  };
  let at = 1_000;
  const wait = (ms: number) => void (at += ms);
  const errors: unknown[] = [];
  const unloaded = { now: false };
  const ports: DriverPorts = {
    stopped: () => unloaded.now,
    report: (error) => void errors.push(error),
    refusals: new Map(),
    running: new Set<string>(),
    detach: (work) => void pending.push(work()),
    // Ядро графа: все рёбра новые, цикла нет.
    core: { call: (_op, payload) => ({ edges: Array.from({ length: (payload.batch?.length ?? 0) / 3 }, (_, i) => [i, false, 0]).flat() }) },
    readFile: async (_hostId, root, path) => (files.read.push(`${root}/${path}`), files.plan),
    uow, nodeId: "n1", now: () => at, newId: () => `01930000-0000-7000-8000-${String(++ids).padStart(12, "0")}`,
    command: async (command) => {
      commands.push(command);
      const before = answered.get(command.commandId);
      if (before !== undefined) return before;
      const result = apply(command);
      answered.set(command.commandId, result);
      if (++applied === options.crashAfter) throw new Error("перезагрузка");
      return result;
    },
    machine: async () => ({ hostId: "h1", repository: "/srv/web", head: "a".repeat(40) }),
    profile: () => ("profile" in options ? options.profile : "pr1"),
    caps: () => ({ authors: 2, reviewers: 1 }),
    turnStates: async (threads) => new Map(threads.map((thread) => [thread, { active: false, seat: "idle" }])),
    branch: {
      head: async () => ({ ok: true, value: "e".repeat(40) }),
      open: async () => (git.push("open"), { ok: true, value: { branch: "imperium/c1", head: "a".repeat(40), created: true } }),
      put: async (_target, path, text) => {
        if (disk.refuse) return { ok: false, error: { code: "AdapterRejected", message: "нет места", retryable: false } };
        puts.push({ path, text });
        return { ok: true, value: { head: "e".repeat(40) } };
      },
      changes: async () => ({ ok: true, value: copy.changed }),
      cardScope: async () => ({ ok: true, value: [] }),
      workspaceOf: async (threadId) => ({ ok: true, value: { environmentId: "env", hostId: "h1", path: `/wt/${threadId}`, branch: `br-${threadId}` } }),
      branchOf: async (threadId) => ({ ok: true, value: `br-${threadId}` }),
      ahead: async () => ({ ok: true, value: false }),
      commit: async (_target, path) => (git.push(`commit ${path}`), { ok: true, value: { outcome: "committed", head: "b".repeat(40) } }),
      merge: async (_target, source) => (git.push(`merge ${source.slice(0, 4)}`), { ok: true, value: { outcome: "merged", head: "c".repeat(40) } }),
    },
  };
  /** Дождаться запущенного в фоне. */
  const settle = async () => void (await Promise.all(pending.splice(0)));
  return { ports, commands, git, puts, disk, copy, files, checks, settle, wait, errors, unloaded, names: () => commands.map((command) => command.name) };
}

const writer = (role: string) => exec(
  "INSERT INTO agent_role (id, name, name_key, department, permissions_json, created_at, updated_at, created_by) VALUES (?, ?, ?, 'mechanicus', '[\"workspace.write\"]', 1, 1, 'seed')",
  [role, role, role],
);

it.each(["previous_thread_refused", "previous_thread_stopping", "previous_thread_background", "previous_thread_unread"])(
  "сохраняет причину %s в вопросе о повторном пуске", async (reason) => {
    const w = world();
    const command = w.ports.command;
    w.ports.command = async (request) => request.name === "attempt.start"
      ? { ok: false, code: "attempt_still_open", reason }
      : command(request);
    for (let turn = 0; turn < 4; turn++) {
      await drive(w.ports, "c1");
      w.wait(60_000);
    }
    expect(readCards(st.port, "c1")[0]).toMatchObject({ wait_reason: "step_refused", wait_params: { code: "attempt_still_open", reason } });
  },
);

describe("сохранение прежней копии при перепуске", () => {
  async function replacement(w = world(), previousThread?: string) {
    await drive(w.ports, "c1");
    await drive(w.ports, "c1");
    const task = readCards(st.port, "c1")[0]!.task_id;
    exec("UPDATE execution_attempt SET execution_state = 'stopped', thread_id = ? WHERE task_id = ?", [previousThread ?? `thread-${task}`, task]);
    exec(`INSERT INTO execution_attempt (id, task_id, assignment_id, attempt_no, node_id, host_id, fence_epoch, fence_attempt, execution_state, created_at, updated_at, created_by)
      SELECT 'replacement', task_id, assignment_id, 2, node_id, host_id, fence_epoch, 2, 'queued', 1, 1, 'seed' FROM execution_attempt WHERE task_id = ?`, [task]);
    exec("UPDATE task SET current_attempt_id = 'replacement' WHERE id = ?", [task]);
    exec("UPDATE pipeline_card SET relaunched_round = 1 WHERE task_id = ?", [task]);
    return { w, task };
  }

  it("до пуска фиксирует незакоммиченное и называет ветку прежней попытки", async () => {
    await withPipelineGit(async ({ s, repo, base, branch, copyAt, putFile }) => {
      const worldWithGit = world();
      Object.assign(worldWithGit.ports, { machine: async () => ({ hostId: "h1", repository: repo, head: base }), branch });
      const { w, task } = await replacement(worldWithGit);
      const copy = await copyAt(task, "prior-author", "imperium/c1");
      putFile(copy, "work.txt", "сохранённый черновик\n");
      const command = w.ports.command;
      w.ports.command = async (request) => {
        if (request.name === "attempt.start") {
          expect(await s.git(repo, "show", "prior-author:work.txt")).toBe("сохранённый черновик");
          expect(readStageBrief(st.port, task)?.instructions).toContain("Прежняя работа этой карточки — в ветке `prior-author`: начни с её вливания (`git merge prior-author`).");
        }
        return command(request);
      };
      await drive(w.ports, "c1");
      expect(w.errors).toEqual([]);
      expect(w.names().filter((name) => name === "attempt.start")).toHaveLength(2);
    });
  });

  it("пускает с путём прежней копии, если её не удалось зафиксировать", async () => {
    const { w, task } = await replacement(world(), "old-author");
    w.ports.branch.commit = async () => ({ ok: true, value: { outcome: "conflict_markers", files: ["work.txt"], head: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb" } });
    await drive(w.ports, "c1");
    expect(readStageBrief(st.port, task)?.instructions).toContain("Не удалось целиком зафиксировать прежнюю работу. Её копия — `/wt/old-author`.");
    expect(w.names().filter((command) => command === "attempt.start")).toHaveLength(2);
  });
});

beforeEach(() => {
  st = createTestStorage();
  if (!runMigrations({ holdBreaking: false, port: st.port, host: st.host, defs: MIGRATION_DEFS, now: () => 0 }).ok) throw new Error("migrations");
  uow = createUnitOfWork(st.port, () => null);
  ids = 0;
  run(seedLaunchWorld);
  // Тестировщик вправе писать в копию, ревьюер — нет: по этому праву решается, берётся ли его работа.
  writer("role-test");
  run((tx) => {
    const by = { actor: "owner", now: 1 };
    expect(saveVersion(tx, { id: "pipe", name: "Проба", definition: DEFINITION, base_version: 0 }, by)).toMatchObject({ ok: true });
    createRun(tx, { campaign_id: "c1", pipeline_id: "pipe", branch: "imperium/c1" }, by);
    expect(startRun(tx, "c1", by, null)).toBe(true);
  });
});
afterEach(() => st.close());

/** Исполнитель сдал работу: задача на проверке, ход кончен. */
/** Новые файлы в копии проверяющей. */
const added = (...paths: string[]): CopyChange[] => paths.map((path) => ({ path, kind: "new" }));
const submit = () => exec("UPDATE task SET phase = 'review', rev = rev + 1 WHERE phase = 'work'");
const state = () => ({
  run: readRun(st.port, "c1")!.state,
  cards: readCards(st.port, "c1").map((card) => `${card.kind}:${card.stage_key}:${all<{ phase: string }>("SELECT phase FROM task WHERE id = ?", [card.task_id])[0]!.phase}`),
});

const ORIGINAL = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";

function seedCheckScheme() {
  run(tx => {
    tx.run("INSERT OR IGNORE INTO project(id,name,created_at,updated_at,created_by) VALUES ('p1','Стенд',1,1,'seed')");
    saveProjectMap(tx, { projectId: "p1", runId: "c1", commit: ORIGINAL, now: 1,
      map: { overview: "Стенд", howTo: { build: null, run: null, install: null, check: null }, external: [], unread: [], parts: [
        { key: "web", title: "Веб", purpose: "Маршруты", paths: ["web.go", "web/known.go", "mixed/web.go"], mainFiles: [], dependsOn: [], tests: [] },
        { key: "core", title: "Ядро", purpose: "Вычисления", paths: ["core/main.go", "mixed/core.go"], mainFiles: [], dependsOn: [], tests: [] },
      ] } });
    saveScheme(tx, "p1", { blocks: [
      { key: "web", title: "Веб", purpose: "Маршруты", parts: ["web"] },
      { key: "core", title: "Ядро", purpose: "Вычисления", parts: ["core"] },
    ], rules: [] }, 1);
  });
}

it.each([
  ["imperium-architect", true, "Новое название", ["docs/imperium/c1/scheme-changes.json"],
    '{"blocks":[{"key":"api","title":"Старое название","purpose":"","parts":[]}],"rules":[]}'],
  ["imperium-architect", false, "Старое название", [],
    '{"blocks":[{"key":"api","title":"Старое название","purpose":"","parts":[]}],"rules":[]}'],
  ["imperium-developer", true, "Старое название", [], undefined],
] as const)("читает файл схемы только из правок карточки архитектора: %s, изменён %s", async (role, own, title, paths, brief) => {
  const arch = { ...STAGE, roles: [{ ...STAGE.roles[0]!, role }], produces: "docs/imperium/{run}/design.md" };
  run(tx => expect(saveVersion(tx, { id: "pipe", name: "Проба", base_version: 1,
    definition: { ...DEFINITION, stages: [arch, DEFINITION.stages[1]!] } }, { actor: "owner", now: 1 }))
    .toMatchObject({ ok: true, version: 2 }));
  exec("UPDATE pipeline_run SET version=2 WHERE campaign_id='c1'");
  exec("INSERT OR IGNORE INTO project(id,name,created_at,updated_at,created_by) VALUES ('p1','Стенд',1,1,'seed')");
  const base = JSON.stringify({ blocks: [{ key: "api", title: "Старое название", purpose: "", parts: [] }], rules: [] });
  exec("INSERT INTO project_scheme_proposal(campaign_id,project_id,base_json,scheme_json,updated_at) VALUES ('c1','p1',?,?,1)", [base, base]);
  const w = world();
  w.ports.branch.cardScope = async () => ({ ok: true, value: own
    ? [{ path: "docs/imperium/c1/scheme-changes.json", previous: null, kind: "source", lines: 1 }] : [] });
  const readBlob = vi.fn<NonNullable<DriverPorts["readBlob"]>>(async () => ({ kind: "text", text: JSON.stringify([
    { op: "put_block", block: { key: "api", title: "Новое название", purpose: "", parts: [] }, why: "Уточнить" },
  ]) }));
  Object.assign(w.ports, { readBlob });
  await drive(w.ports, "c1");
  await drive(w.ports, "c1");
  const taskId = readCards(st.port, "c1")[0]!.task_id;
  expect(readStageBrief(st.port, taskId)?.architectureScheme).toEqual(brief);
  submit();
  await drive(w.ports, "c1");
  expect(w.errors).toEqual([]);
  expect(readBlob.mock.calls.map(([, , path]) => path)).toEqual(paths);
  expect(st.port.get("SELECT json_extract(scheme_json,'$.blocks[0].title') AS title FROM project_scheme_proposal")).toEqual({ title });
});

it.each([
  ["вливание", "merged", false, "Порт", "done"],
  ["ветка оставлена", "branch_kept", false, "Приём", "done"],
  ["остановлена до подтверждения слияния", "merged", true, "Приём", "stopped"],
] as const)("закрепляет схему при старте и учитывает итог заявки: %s", (_label, result, stopped, title, state) => {
  const by = { actor: "owner", now: 1 };
  run(tx => {
    tx.run("INSERT OR IGNORE INTO project(id,name,created_at,updated_at,created_by) VALUES ('p1','Стенд',1,1,'seed')");
    tx.run("INSERT INTO campaign (id,project_id,title,state,created_at,updated_at,created_by) VALUES ('design','p1','Изменение','active',1,1,'seed')");
    const stage = { ...STAGE, roles: [{ ...STAGE.roles[0]!, role: "imperium-architect" }] };
    expect(saveVersion(tx, { id: "design", name: "Архитектура", base_version: 0,
      definition: { ...DEFINITION, stages: [stage, DEFINITION.stages[1]!] } }, by)).toMatchObject({ ok: true });
    createRun(tx, { campaign_id: "design", pipeline_id: "design", branch: "imperium/design" }, by);
    saveScheme(tx, "p1", { blocks: [{ key: "api", title: "Приём", purpose: "", parts: [] }], rules: [] }, 1);
    expect(pipelineRunsPort.start(tx, "design", by, null)).toBe(true);
    expect(readSchemeProposal(tx, "design")?.base.blocks).toEqual([{ key: "api", title: "Приём", purpose: "", parts: [] }]);
    expect(proposeScheme(tx, "design", [{ op: "put_block", block: { key: "api", title: "Порт", purpose: "", parts: [] }, why: "Уточнение" }], 2).ok).toBe(true);
    if (stopped) pipelineRunsPort.stop(tx, "design", by);
    pipelineRunsPort.finish(tx, "design", result, by);
  });
  expect(readScheme(st.port, "p1")?.blocks).toEqual([{ key: "api", title, purpose: "", parts: [] }]);
  expect(readRun(st.port, "design")?.state).toBe(state);
});

function specialistWork(verify: readonly VerifyStep[] = [], commands = ["go test"]) {
  run((tx) => {
    const by = { actor: "owner", now: 1 };
    const stage = { ...STAGE, kind: "fanout" as const, returns: 0, verify: [...verify, {
      kind: "agent" as const, role: "role-rev", model: { provider_id: "claude-code", model_id: "opus" },
    }] };
    const plan = { ...STAGE, key: "plan", kind: "plan" as const, produces: "docs/{run}/plan.json" };
    const definition = { ...DEFINITION, stages: [plan, stage, DEFINITION.stages[1]!] };
    const saved = saveVersion(tx, { id: "special", name: "Специалист", definition, base_version: 0 }, by);
    expect(saved, JSON.stringify(saved)).toMatchObject({ ok: true });
    tx.run("UPDATE pipeline_run SET pipeline_id = 'special', stage_key = 'a' WHERE campaign_id = 'c1'");
    tx.run("INSERT INTO task (id, campaign_id, project_id, title, phase, availability, rev, created_at, updated_at, created_by) VALUES ('tp', 'c1', 'p1', 'План', 'accepted', 'runnable', 1, 1, 1, 'seed')");
    const work = { key: "card", title: "Подсчёт", what: "Исправить подсчёт", role: null, label: null, after: [], commands };
    addCard(tx, { task_id: "tp", campaign_id: "c1", stage_key: "plan", kind: "work", plan_key: null, role: null, label: null,
      what: null, commands: null, subject_task_id: null, step: null, round: 1 }, by);
    patchCard(tx, "tp", { plan: { ok: true, cards: [work] }, plan_round: 1 }, by);
    addCard(tx, { task_id: "t1", campaign_id: "c1", stage_key: "a", kind: "work", plan_key: "card", role: null, label: null,
      what: work.what, commands: work.commands, subject_task_id: null, step: null, round: 1 }, by);
    tx.run("INSERT INTO execution_attempt (id, task_id, assignment_id, attempt_no, node_id, host_id, fence_epoch, fence_attempt, execution_state, thread_id, created_at, updated_at, created_by) VALUES ('att', 't1', 'as1', 1, 'n1', 'h1', 3, 1, 'running', 'special-thread', 1, 1, 'seed')");
    tx.run("UPDATE task SET phase = 'review', current_attempt_id = 'att' WHERE id = 't1'");
  });
}

it("поручение специалиста берёт ожидаемые пути из принятой редакции", () => {
  specialistWork();
  specialistMark();
  run((tx) => {
    const plan = readCards(tx, "c1").find((item) => item.task_id === "tp")!;
    patchCard(tx, "tp", { head_commit: ORIGINAL, plan: { ok: true, cards: [{ key: "card", paths: ["ios/"] }] } }, { actor: "seed", now: 1 });
    const author = { key: "card", title: "Подсчёт", what: "Исправить подсчёт", role: null, label: null,
      after: [], commands: ["go test"], paths: ["android/"] };
    tx.run(`INSERT INTO change_request (id,campaign_id,kind,state,impact_json,created_at,updated_at,created_by)
      VALUES ('change-scope','c1','proposal','applied',?,1,1,'seed')`, [JSON.stringify({
      v: 1, basis: { contractRevisionId: null, requirements: null, plan: { taskId: plan.task_id, round: 1, head: ORIGINAL } },
      proposal: { v: 1, kind: "plan", previewHash: "scope", requirements: [], changes: [], plan: [author], positions: [] },
    })]);
    tx.run("INSERT INTO plan_revision (id,campaign_id,rev_no,change_request_id,created_at,updated_at,created_by) VALUES ('scope-v2','c1',2,'change-scope',1,1,'seed')");
    expect(sealAppliedChange(tx, "c1", "change-scope", { actor: "seed", now: 1 })).toBe(true);
    tx.run("INSERT INTO meta (key,value,created_at,updated_at,created_by) VALUES ('pipeline:change-file:change-scope','{}',1,1,'seed')");
  });
  const brief = readStageBrief(st.port, "t1");
  expect(brief?.priorAttemptData).toContain('Ожидаемые места правок: "android/".');
  expect(brief?.rules?.join("\n")).not.toContain("Ожидаемые места правок");
});

it("тот же перечень на новом круге не создаёт второе замечание", () => {
  specialistWork();
  const saved = readCards(st.port, "c1").find((card) => card.task_id === "t1")!;
  run((tx) => {
    const file = { path: "other.ts", previous: null, lines: 50, kind: "source" as const };
    const repeated = { ...file, lines: 70 };
    recordScope(tx, saved, "first", [file], DEFAULT_CHANGE_BUDGET, ["src/"], 1);
    expect(scopeNote(tx, "t1", 1)).toContain('Вне ожидаемых мест: "other.ts".');
    recordScope(tx, { ...saved, round: 2 }, "second", [repeated], DEFAULT_CHANGE_BUDGET, ["src/"], 2);
    expect(scopeNote(tx, "t1", 2)).toBeUndefined();
    recordScope(tx, { ...saved, round: 3 }, "third", [{ ...file, path: "new.ts" }], DEFAULT_CHANGE_BUDGET, ["src/"], 3);
    expect(scopeNote(tx, "t1", 3)).toContain('Вне ожидаемых мест: "new.ts".');
  });
});

function specialistMark() {
  run((tx) => {
    recordSpecialist(tx, { taskId: "t1", round: 1, attemptId: "att", assignmentId: "as1", previousAttempt: "old", previousAssignment: "old-as",
      previousProfile: "pr1", packet: { schema: 1, cause: "verdict", head: ORIGINAL, base: ORIGINAL, runHead: ORIGINAL, facts: "Старый вердикт" } }, 1);
    tx.run(`INSERT INTO event (id, origin_node_id, origin_seq, source_ts, received_ts, confidence, action, result, payload_json, created_at, updated_at, created_by)
      VALUES ('special-report', 'n1', 200, 1, 1, 'observed', 'result.report', 'ok', ?, 1, 1, 'seed')`, [JSON.stringify({
      task_id: "t1", attempt_id: "att", result: "pass", summary: "Изменил начальное значение",
      diagnosis: { reproduced: true, cause: "Единица вместо нуля", fix: "Начал с нуля", regression: "Добавил случай пустого списка" },
    })]);
  });
}

function terminalCheck(reason: string) {
  exec(`INSERT INTO pipeline_check (task_id, step, round, run_id, commit_sha, started_at, finished_at, outcome, created_at, updated_at, created_by)
    VALUES ('t1', 0, 1, 'failed-run', ?, 1, 2, 'fail', 1, 1, 'seed')`, [ORIGINAL]);
  exec(`INSERT INTO check_result (run_id, criterion_id, criterion_version, criterion_text, result, reason, created_at, updated_at, created_by)
    VALUES ('failed-run', 'k1', 1, 'Команда', 'fail', ?, 1, 1, 'seed')`, [reason]);
  exec(`INSERT INTO check_command_output (run_id, criterion_id, command, exit_code, timed_out, tail, duration_ms, created_at, updated_at, created_by)
    VALUES ('failed-run', 'k1', 'go test', ?, ?, 'FAIL TestEmpty', 5, 1, 1, 'seed')`, [reason === "command_timeout" ? null : 1, Number(reason === "command_timeout")]);
}

describe("ревью последнего захода специалиста", () => {
  it.each([
    { path: "list.test.ts", kind: "deleted", location: "list.test.ts" },
    { path: "list.test.ts", kind: "reduced", line: 7, location: "list.test.ts:7" },
    { path: "web/package.json", kind: "reduced", location: "web/package.json" },
    { path: "Makefile", kind: "extended", location: "Makefile" },
  ] as const)("не принимает сдачу с нарушением в $location", async ({ location, ...change }) => {
    specialistWork([{ kind: "commands" }]);
    specialistMark();
    const w = world();
    const compared: unknown[] = [];
    w.ports.branch.changes = async (_target, path, sha, options) => (compared.push([path, sha, options]), { ok: true, value: [change] });
    await drive(w.ports, "c1");
    await w.settle();
    expect(compared).toEqual([["/wt/special-thread", "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      { submittedHead: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb" }]]);
    expect(readCards(st.port, "c1").find((card) => card.task_id === "t1")).toMatchObject({ head_commit: null, wait_reason: "returns_exceeded", wait_params: { cause: "tester_scope", files: location } });
    expect(w.checks.runs).toBe(0);
  });

  it("сверяет сдачу с веткой заявки и защищает скрипт из команды карточки", async () => {
    specialistWork([{ kind: "commands" }], ["sh scripts/check.sh"]);
    specialistMark();
    const w = world();
    const compared: unknown[] = [];
    w.ports.branch.changes = async (_target, path, sha, options) => {
      compared.push([path, sha, options]);
      return { ok: true, value: [{ path: "scripts/check.sh", kind: "extended", line: 3 }] };
    };
    await drive(w.ports, "c1");
    await w.settle();
    expect(compared).toEqual([["/wt/special-thread", "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      { submittedHead: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb" }]]);
    expect(readCards(st.port, "c1").find((card) => card.task_id === "t1"))
      .toMatchObject({ head_commit: null, wait_reason: "returns_exceeded", wait_params: { files: "scripts/check.sh:3" } });
    expect(w.checks.runs).toBe(0);
  });

  it("при правке кода и добавлении теста запускает обычную проверку", async () => {
    specialistWork([{ kind: "commands" }]);
    specialistMark();
    const w = world();
    w.copy.changed = [{ path: "src/list.ts", kind: "reduced" }, { path: "list.test.ts", kind: "new" }];
    await drive(w.ports, "c1");
    await w.settle();
    expect(readCards(st.port, "c1").find((card) => card.task_id === "t1")).toMatchObject({ head_commit: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb", wait_reason: null });
    expect(w.checks.runs).toBe(1);
  });

  it.each([["command_timeout", null], ["command_not_run", null], ["command_failed", "spec"]] as const)(
    "подтверждение дефекта при %s: %s", (reason, expectedProfile) => {
      specialistWork([{ kind: "commands" }]);
      const permissions = SPECIALIST_ROLE.permissions.map((action) => ({ action }));
      run((tx) => {
        seedRevision(tx, { id: "author", set: {
          "authority.permissions": permissions, "execution.write_scope": ["."], "execution.commands": [],
        } });
        tx.run("UPDATE assignment SET profile_revision_id = 'author' WHERE id = 'as1'");
        seedRevision(tx, { id: "spec", set: { "authority.permissions": permissions } });
        tx.run("UPDATE agent_profile SET department = 'assassinorum', kind = 'assassin_specialist', current_published_rev = 'spec' WHERE id = 'profile-spec'");
        for (const [id, role, tools] of [["author", "role-dev", "[]"], ["spec", "imperium-assassinorum", '["result.report","task.transition"]']]) {
          tx.run("INSERT INTO agent_profile_revision_source VALUES (?, ?, ?, 'h1', 'claude-code', 'claude-sonnet-5-6', 1, 1, 'seed')", [id!, role!, tools!]);
        }
        patchCard(tx, "t1", { head_commit: ORIGINAL }, { actor: "seed", now: 1 });
      });
      terminalCheck(reason);
      expect(specialistCandidate(st.port, "t1", { reason: "commands", step: 0 }, 3)?.specialist ?? null).toBe(expectedProfile);
    },
  );

  it("показывает отдельно последний провал проверки и сделанное специалистом", async () => {
    specialistWork([{ kind: "commands" }]);
    specialistMark();
    run((tx) => patchCard(tx, "t1", { head_commit: ORIGINAL }, { actor: "seed", now: 1 }));
    terminalCheck("command_failed");
    const w = world();
    await drive(w.ports, "c1");
    expect(readCards(st.port, "c1").find((card) => card.task_id === "t1")).toMatchObject({ wait_reason: "returns_exceeded", wait_params: {
      cause: "commands", note: "go test\nFAIL TestEmpty", specialist_failure: "Команды проверки не прошли",
      specialist_fix: "Начал с нуля", specialist_regression: "Добавил случай пустого списка",
    } });
  });

  it("передаёт владельцу текст последнего вердикта рядом с отчётом специалиста", async () => {
    specialistWork();
    specialistMark();
    run((tx) => {
      const by = { actor: "seed", now: 1 };
      patchCard(tx, "t1", { head_commit: ORIGINAL }, by);
      tx.run("INSERT INTO task (id, campaign_id, project_id, title, phase, availability, rev, created_at, updated_at, created_by) VALUES ('reviewer', 'c1', 'p1', 'Ревью', 'accepted', 'runnable', 1, 1, 1, 'seed')");
      addCard(tx, { task_id: "reviewer", campaign_id: "c1", stage_key: "a", kind: "verify", plan_key: null, role: null, label: null,
        what: null, commands: null, subject_task_id: "t1", step: 0, round: 1 }, by);
      patchCard(tx, "reviewer", { verdict: "fail", verdict_text: "Пустой список всё ещё даёт единицу", verdict_at: 5 }, by);
    });
    await drive(world().ports, "c1");
    expect(readCards(st.port, "c1").find((card) => card.task_id === "t1")).toMatchObject({ wait_reason: "returns_exceeded", wait_params: {
      cause: "verdict", note: "Пустой список всё ещё даёт единицу", specialist_fix: "Начал с нуля",
    } });
  });
});

async function minutes(w: ReturnType<typeof world>, ports: DriverPorts, hold: boolean, count: number) {
  for (let i = 0; i < count; i++) {
    w.wait(60_000);
    await drive(ports, "c1", hold);
  }
}

it.each([false, true])("разбирает изменение без записей в ветку и отмен, два места заняты: %s", async (contended) => {
  await withPipelineGit(async ({ s, repo, base, branch }) => {
    const w = world();
    const by = { actor: "pipeline", now: 1 };
    const analyst = { ...STAGE, parallel: 2, roles: [{ ...STAGE.roles[0]!, role: "imperium-analyst" }],
      produces: "docs/imperium/{run}/requirements.md" };
    const plan = { ...STAGE, kind: "plan" as const, key: "plan", produces: "docs/imperium/{run}/plan.json" };
    const fanout = { ...STAGE, kind: "fanout" as const, key: "build", verify: [{ kind: "commands" as const }] };
    writer("imperium-analyst");
    run(tx => {
      expect(saveVersion(tx, { id: "pipe", name: "Проба", base_version: 1,
        definition: { ...DEFINITION, stages: [analyst, plan, fanout, DEFINITION.stages[1]!] } }, by)).toMatchObject({ ok: true });
      tx.run("UPDATE pipeline_run SET version=2 WHERE campaign_id='c1'");
      addCard(tx, { task_id: "t1", campaign_id: "c1", stage_key: "a", kind: "work", plan_key: null,
        subject_task_id: null, step: null, round: 1, role: "imperium-analyst", label: null, what: null, commands: null }, by);
      tx.run(`INSERT INTO execution_attempt (id,task_id,assignment_id,attempt_no,node_id,host_id,fence_epoch,fence_attempt,execution_state,thread_id,created_at,updated_at,created_by)
        SELECT 'main-attempt',id,current_assignment_id,1,'n1','h1',1,1,'running','author-thread',1,1,'seed' FROM task WHERE id='t1'`);
      tx.run("UPDATE task SET current_attempt_id='main-attempt',phase='work' WHERE id='t1'");
      if (contended) {
        tx.run("INSERT INTO campaign (id, project_id, title, state, created_at, updated_at, created_by) VALUES ('c2','p1','Соседняя','active',1,1,'seed')");
        createRun(tx, { campaign_id: "c2", pipeline_id: "pipe", branch: "imperium/c2" }, by);
        startRun(tx, "c2", by, null);
        tx.run("INSERT INTO task (id,campaign_id,project_id,title,phase,availability,created_at,updated_at,created_by) VALUES ('peer','c2','p1','Работа','work','runnable',1,1,'seed')");
        addCard(tx, { task_id: "peer", campaign_id: "c2", stage_key: "a", kind: "work", plan_key: null,
          subject_task_id: null, step: null, round: 1, role: null, label: null, what: null, commands: null }, by);
        tx.run(`INSERT INTO execution_attempt (id,task_id,assignment_id,attempt_no,node_id,host_id,fence_epoch,fence_attempt,execution_state,thread_id,created_at,updated_at,created_by)
          VALUES ('peer-attempt','peer','peer-assignment',1,'n1','h1',1,1,'running','peer-thread',2,2,'seed')`);
      }
      tx.run("INSERT INTO meta (key,value,created_at,updated_at,created_by) VALUES ('pipeline:requirements-version:c1','1',1,1,'seed')");
      insertPipelineChange(tx, { commandId: "ch1", runId: "c1", text: "Добавь Android", source: { kind: "panel", actorId: "owner" },
        sourceTs: 1, now: 1, actor: "owner" });
    });
    const target = { hostId: "h1", repository: repo, request: "c1" };
    expect((await branch.open(target, base)).ok).toBe(true);
    const command = w.ports.command;
    const proposal = { requirements: [{ kind: "add", title: "Android", check: "Открыть", expected: "Открывается" }],
      positions: [], interfaces: [], scenarios: [] };
    const ports: DriverPorts = {
      ...w.ports, machine: async () => ({ hostId: "h1", repository: repo, head: base }), branch,
      async command(request) {
        const result = await command(request);
        if (result.ok && request.name === "task.create" && (request.payload as { change_analysis_id?: string }).change_analysis_id) {
          expect(run(tx => bindAnalysisTask(tx, "ch1", "c1", result.refs[0]!.id, by))).toBe(true);
        }
        return result;
      },
      async reviewChange(source, body) {
        expect(source.text).toBe("Добавь Android");
        expect(body).toEqual(proposal);
        return { ok: true, proposal: { v: 1, kind: "requirements", previewHash: "fixture" } };
      },
    };
    await drive(ports, "c1");
    if (contended) {
      const gather = async () => {
        const sweep = launchSweep(uow, () => false);
        await drive(ports, "c1", false, false, sweep);
        await sweep.drain();
      };
      await gather();
      expect(w.names()).toEqual(["task.create"]);
      expect(occupiedPlaces(st.port)).toBe(2);
      exec("UPDATE execution_attempt SET execution_state='finished' WHERE id='peer-attempt'");
      await gather();
      expect(occupiedPlaces(st.port)).toBe(2);
      exec(`UPDATE execution_attempt SET created_at=3 WHERE task_id IN (SELECT task_id FROM pipeline_card WHERE plan_key='change:ch1')`);
      expect(lastSeatTurns(st.port, ["c1"]).get("c1")).toEqual({ author: [3, 3] });
      const offered: string[] = [];
      const sweep = launchSweep(uow, () => false);
      for (const id of ["c1", "c2"]) sweep.offer({ runId: id, taskId: id, seat: "author", startedAt: 1,
        launch: async () => { offered.push(id); return true; } });
      await sweep.drain();
      expect(offered).toEqual(["c2", "c1"]);
    }
    await drive(ports, "c1");
    const service = readCards(st.port, "c1").find(card => card.plan_key === "change:ch1")!.task_id;
    const active = all<{ id: string }>("SELECT id FROM execution_attempt WHERE task_id=?", [service])[0]!;
    expect(run(tx => saveChangeProposal(tx, service, active.id, proposal, { id: "analyst", now: 1000 }))).toMatchObject({ id: "ch1" });
    await drive(ports, "c1");
    await drive(ports, "c1");
    expect(all("SELECT kind,state FROM change_request")).toEqual([{ kind: "proposal", state: "awaiting_decision" }]);
    expect(all("SELECT id,phase,current_attempt_id AS attempt FROM task WHERE id='t1'")).toEqual([{ id: "t1", phase: "work", attempt: "main-attempt" }]);
    expect(w.names()).toEqual(["task.create", "task.transition", "task.transition", "task.assign", "attempt.start", "task.transition", "task.accept"]);
    expect(await s.git(repo, "rev-parse", "imperium/c1")).toBe(base);
    expect(w.errors).toEqual([]);
  });
});

function changeWorld(text: string, review: NonNullable<DriverPorts["reviewChange"]>, refuse: () => boolean = () => false, returns = 3, refuseReturn = false) {
  const w = world();
  const by = { actor: "pipeline", now: 1 };
  const analyst = { ...STAGE, returns, parallel: 2, roles: [{ ...STAGE.roles[0]!, role: "imperium-analyst" }],
    produces: "docs/imperium/{run}/requirements.md" };
  const plan = { ...STAGE, kind: "plan" as const, key: "plan", produces: "docs/imperium/{run}/plan.json" };
  const build = { ...STAGE, kind: "fanout" as const, key: "build", verify: [{ kind: "commands" as const }] };
  writer("imperium-analyst");
  run(tx => {
    expect(saveVersion(tx, { id: "pipe", name: "Проба", base_version: 1,
      definition: { ...DEFINITION, stages: [analyst, plan, build, DEFINITION.stages[1]!] } }, by).ok).toBe(true);
    tx.run("UPDATE pipeline_run SET version=2 WHERE campaign_id='c1'");
    tx.run("INSERT INTO meta (key,value,created_at,updated_at,created_by) VALUES ('pipeline:requirements-version:c1','1',1,1,'seed')");
    addCard(tx, { task_id: "t1", campaign_id: "c1", stage_key: "a", kind: "work", plan_key: null,
      subject_task_id: null, step: null, round: 1, role: "imperium-analyst", label: null, what: null, commands: null }, by);
    tx.run("UPDATE task SET phase='work' WHERE id='t1'");
    insertPipelineChange(tx, { commandId: "ch1", runId: "c1", text, source: { kind: "panel", actorId: "owner" },
      sourceTs: 1, now: 1, actor: "owner" });
  });
  const commands: string[] = [];
  const ports: DriverPorts = {
    ...w.ports, reviewChange: review,
    async command(command) {
      if (refuseReturn && command.name === "review.reject") return { ok: false, code: "host_unavailable" };
      const changeId = command.name === "task.create" && (command.payload as { change_analysis_id?: string }).change_analysis_id;
      if (changeId) {
        commands.push(changeId);
        if (refuse()) return { ok: false, code: "host_unavailable" };
      }
      const result = await w.ports.command(command);
      if (changeId && result.ok) expect(run(tx => bindAnalysisTask(tx, changeId, "c1", result.refs[0]!.id, by))).toBe(true);
      return result;
    },
  };
  const tick = () => drive(ports, "c1");
  const rounds = () => all("SELECT round FROM pipeline_card WHERE plan_key='change:ch1' ORDER BY round");
  const active = () => all<{ task: string; id: string }>(`SELECT c.task_id AS task,a.id FROM pipeline_card c JOIN task t ON t.id=c.task_id
    JOIN execution_attempt a ON a.id=t.current_attempt_id WHERE c.plan_key='change:ch1' ORDER BY c.round DESC LIMIT 1`)[0]!;
  const read = () => all(`SELECT state,rev,json_extract(impact_json,'$.text') AS text,
    json_extract(impact_json,'$.reanalysis.count') AS rounds,json_extract(impact_json,'$.failure.code') AS failure,
    json_extract(impact_json,'$.proposal.forecast.remainingMs') AS remaining FROM change_request WHERE id='ch1'`)[0];
  return { w, commands, tick, rounds, active, read, ports };
}

const emptyDraft = { requirements: [], positions: [], interfaces: [], scenarios: [] };
const emptyPreview = { v: 1, kind: "plan", previewHash: "fixture", plan: [], requirements: [], changes: [],
  positions: [{ key: "obsolete", effect: "remove", reason: "Больше не нужна" }] };

const submitAnalysis = (job: ReturnType<ReturnType<typeof changeWorld>["active"]>) =>
  run(tx => saveChangeProposal(tx, job.task, job.id, emptyDraft, { id: "analyst", now: 1000 }));

function damageEdition() {
  run(tx => {
    tx.run(`INSERT INTO change_request (id,campaign_id,kind,state,impact_json,created_at,updated_at,created_by)
      VALUES ('broken','c1','proposal','applied','{}',1,1,'seed')`);
    tx.run(`INSERT INTO plan_revision (id,campaign_id,rev_no,change_request_id,created_at,updated_at,created_by)
      VALUES ('v2','c1',2,'broken',1,1,'seed')`);
  });
}

function withChangeQuestion(id: string) {
  const questionId = run(tx => {
    const made = openQuestion(tx, { now: 1, actor: { kind: "system", id: "pipeline" }, originNodeId: "n1",
      correlationId: "fixture", newId: () => `question-event-${++ids}` }, {
      campaign_id: "c1", dedupe_key: "a".repeat(64), text: "Выберите вариант", kind: "routine", blocks: [],
      options: [{ id: "apply", label: "Применить", consequence: "Заявка изменится" },
        { id: "reject", label: "Отклонить", consequence: "Заявка сохранится" }],
    });
    if (!made.ok) throw new Error(made.code);
    tx.run("INSERT INTO meta (key,value,created_at,updated_at,created_by) VALUES (?,?,1,1,'seed')",
      ["pipeline:change-question:" + id, made.question.id]);
    return made.question.id;
  });
  return () => st.port.get("SELECT status FROM question WHERE id=?", [questionId]);
}

it("такт удерживает повреждённую заявку до любых действий с тредами и Git", async () => {
  const w = world();
  damageEdition();
  const question = withChangeQuestion("broken");
  const turnStates = vi.fn(w.ports.turnStates);
  await drive({ ...w.ports, turnStates }, "c1");
  expect(all("SELECT state,wait_reason,wait_params_json FROM pipeline_run")).toEqual([
    { state: "waiting_owner", wait_reason: "change_damaged", wait_params_json: '{"id":"broken","revision":2}' },
  ]);
  expect(turnStates).not.toHaveBeenCalled();
  expect(w.commands).toEqual([]);
  expect(w.git).toEqual([]);
  expect(question()).toEqual({ status: "superseded" });
});

it("пересчитывает старую сдачу, если план принят во время анализа", async () => {
  const fixture = changeWorld("Добавь Android", async () => ({ ok: true, proposal: emptyPreview }));
  await fixture.tick();
  await fixture.tick();
  const job = fixture.active();
  run(tx => {
    tx.run(`INSERT INTO task (id,campaign_id,project_id,title,phase,availability,created_at,updated_at,created_by)
      VALUES ('new-plan','c1','p1','Принятый план','accepted','runnable',1,1,'seed')`);
    addCard(tx, { task_id: "new-plan", campaign_id: "c1", stage_key: "plan", kind: "work", plan_key: null,
      subject_task_id: null, step: null, round: 1, role: null, label: null, what: null, commands: null }, { actor: "pipeline", now: 1 });
    patchCard(tx, "new-plan", { head_commit: "new-plan-head" }, { actor: "pipeline", now: 1 });
  });
  expect(submitAnalysis(job)).toMatchObject({ id: "ch1" });
  await fixture.tick();
  expect(fixture.read()).toMatchObject({ state: "received", rounds: 1, text: "Добавь Android" });
  await fixture.tick();
  expect(fixture.rounds()).toEqual([{ round: 1 }, { round: 2 }]);
});

it("три отказа создания разбора с паузой освобождают очередь", async () => {
  const fixture = changeWorld("Добавь Android", async () => ({ ok: true, proposal: emptyPreview }), () => true);
  await fixture.tick();
  await fixture.tick();
  expect(fixture.commands).toEqual(["ch1"]);
  fixture.w.wait(5_000);
  await fixture.tick();
  expect(fixture.commands).toEqual(["ch1", "ch1"]);
  fixture.w.wait(5_000);
  await fixture.tick();
  expect(fixture.commands).toEqual(["ch1", "ch1"]);
  fixture.w.wait(5_000);
  await fixture.tick();
  expect(fixture.commands).toEqual(["ch1", "ch1", "ch1"]);
  expect(fixture.read()).toMatchObject({ state: "clarifying", failure: "host_unavailable" });
  expect(hasOpenProposal(st.port, "c1")).toBe(false);
  await fixture.tick();
  expect(fixture.commands).toHaveLength(3);
  expect(run(tx => insertPipelineChange(tx, { commandId: "ch2", runId: "c1", text: "Другая поправка",
    source: { kind: "panel", actorId: "owner" }, sourceTs: 2, now: 2, actor: "owner" }))).toMatchObject({ id: "ch2" });
  await fixture.tick();
  expect(fixture.commands).toEqual(["ch1", "ch1", "ch1", "ch2"]);
});

it.each([
  ["meaningful_checks_required R1", 0, false],
  ["analysis_unavailable", 3, false],
  ["invalid_proposal", 3, true],
] as const)("отказ разбора %s освобождает очередь, если продолжение невозможно", async (code, returns, refuseReturn) => {
  const fixture = changeWorld("Добавь Android", async () => ({ ok: false, code }), () => false, returns, refuseReturn);
  await fixture.tick();
  await fixture.tick();
  expect(submitAnalysis(fixture.active())).toMatchObject({ id: "ch1" });
  await fixture.tick();
  expect.soft(fixture.read()).toMatchObject({ state: "clarifying", failure: code });
  expect.soft(hasOpenProposal(st.port, "c1")).toBe(false);
  expect(run(tx => insertPipelineChange(tx, { commandId: "ch2", runId: "c1", text: "Другая поправка",
    source: { kind: "panel", actorId: "owner" }, sourceTs: 2, now: 2, actor: "owner" }))).toMatchObject({ id: "ch2" });
  await fixture.tick();
  expect(fixture.commands).toEqual(["ch1", "ch2"]);
});

it("отказ разбора закрывает прежний выбор владельца", async () => {
  const fixture = changeWorld("Добавь Android", async () => ({ ok: false, code: "meaningful_checks_required R1" }), () => false, 0);
  await fixture.tick();
  await fixture.tick();
  expect(submitAnalysis(fixture.active())).toMatchObject({ id: "ch1" });
  const question = withChangeQuestion("ch1");
  await fixture.tick();
  expect.soft(fixture.read()).toMatchObject({ state: "clarifying", failure: "meaningful_checks_required R1" });
  expect(question()).toEqual({ status: "superseded" });
});

it.each([false, true])("возврат служебной карточки ждёт общей раздачи мест, порча после постановки: %s", async damaged => {
  const fixture = changeWorld("Добавь Android", async () => ({ ok: false, code: "meaningful_checks_required R1" }));
  await fixture.tick();
  await fixture.tick();
  const job = fixture.active();
  const launches = () => fixture.w.commands.filter(command => command.name === "attempt.start" && command.scope.task === job.task).map(command => command.name);
  expect(submitAnalysis(job)).toMatchObject({ id: "ch1" });
  await fixture.tick();
  expect(fixture.rounds()).toEqual([{ round: 2 }]);
  expect(launches()).toEqual(["attempt.start"]);
  // В настоящей команде возврат уже закрыл старую попытку и подготовил следующую.
  run(tx => {
    tx.run("UPDATE execution_attempt SET execution_state='finished' WHERE id=?", [job.id]);
    tx.run("UPDATE task SET phase='work',current_attempt_id=NULL WHERE id=?", [job.task]);
    tx.run(`INSERT INTO change_request (id,campaign_id,kind,state,impact_json,created_at,updated_at,created_by)
      VALUES ('earlier','c1','proposal','applied',?,1,1,'seed')`, [JSON.stringify({
      v: 1, basis: { contractRevisionId: null, requirements: null, plan: null },
      proposal: { v: 1, kind: "requirements", previewHash: "earlier", requirements: [], changes: [] },
    })]);
    tx.run("INSERT INTO plan_revision (id,campaign_id,rev_no,change_request_id,created_at,updated_at,created_by) VALUES ('v2','c1',2,'earlier',1,1,'seed')");
    expect(sealAppliedChange(tx, "c1", "earlier", { actor: "seed", now: 1 })).toBe(true);
    tx.run("INSERT INTO meta (key,value,created_at,updated_at,created_by) VALUES ('pipeline:change-file:earlier','{}',1,1,'seed')");
  });
  const offers: { taskId: string; seat: string; launch: () => Promise<boolean | void> }[] = [];
  await drive(fixture.ports, "c1", false, false, { offer: offer => { offers.push(offer); }, after: () => undefined });
  expect(offers.map(({ taskId, seat }) => [taskId, seat])).toEqual([["task-1", "author"]]);
  expect(launches()).toEqual(["attempt.start"]);
  if (damaged) exec("UPDATE change_request SET impact_json=json_set(impact_json,'$.v',0) WHERE id='earlier'");
  await offers[0]!.launch();
  expect(launches()).toEqual(damaged ? ["attempt.start"] : ["attempt.start", "attempt.start"]);
});

it("движение независимой работы обновляет прогноз без смены редакции выбора", async () => {
  let remainingMs = 9000;
  const fixture = changeWorld("Добавь Android", async () => ({ ok: true, proposal: { ...emptyPreview, forecast: { remainingMs } } }));
  await fixture.tick();
  await fixture.tick();
  expect(submitAnalysis(fixture.active())).toMatchObject({ id: "ch1" });
  await fixture.tick();
  expect(fixture.read()).toMatchObject({ state: "awaiting_decision", rev: 4, remaining: 9000 });
  const shown = all("SELECT json_extract(impact_json,'$.proposal.previewHash') AS hash FROM change_request");
  remainingMs = 2000;
  exec("UPDATE task SET phase='accepted' WHERE id='t1'");
  await fixture.tick();
  expect(fixture.read()).toMatchObject({ state: "awaiting_decision", rev: 4, remaining: 2000 });
  expect(all("SELECT json_extract(impact_json,'$.proposal.previewHash') AS hash FROM change_request")).toEqual(shown);
});

it("дважды заново разбирает устаревшее снятие и остаётся ждать владельца", async () => {
  let merged = false;
  const fixture = changeWorld("Убери прежний поиск", async () => merged
    ? { ok: false, code: "compensation_required obsolete" } : { ok: true, proposal: emptyPreview });
  exec("UPDATE pipeline_card SET plan_key='obsolete' WHERE task_id='t1'");
  for (const [phase, count] of [["review", 1], ["work", 2], ["accepted", 2]] as const) {
    merged = false;
    await fixture.tick();
    await fixture.tick();
    expect(submitAnalysis(fixture.active())).toMatchObject({ id: "ch1" });
    await fixture.tick();
    expect(fixture.read()).toMatchObject({ state: "awaiting_decision", failure: null });
    merged = true;
    exec("UPDATE task SET phase=? WHERE id='t1'", [phase]);
    await fixture.tick();
    expect(fixture.read()).toMatchObject({ state: phase === "accepted" ? "awaiting_decision" : "received", rounds: count,
      text: "Убери прежний поиск", failure: phase === "accepted" ? "change_reanalysis_exhausted" : null });
  }
  await fixture.tick();
  expect(fixture.rounds()).toEqual([{ round: 1 }, { round: 2 }, { round: 3 }]);
});

it("пуск ждёт общей раздачи мест, назначение и пуск сохраняют порядок", async () => {
  const w = world();
  await drive(w.ports, "c1");
  const offers: { taskId: string; seat: string; launch: () => Promise<boolean | void> }[] = [];
  const completed: (() => Promise<void>)[] = [];
  await drive(w.ports, "c1", false, false, {
    offer: value => { offers.push(value); },
    after: fn => { completed.push(fn); },
  });
  expect(w.names()).toEqual(["task.create"]);
  expect(offers.map(({ taskId, seat }) => [taskId, seat])).toEqual([["task-1", "author"]]);
  await offers[0]!.launch();
  await completed[0]!();
  expect(w.names()).toEqual(["task.create", "task.transition", "task.transition", "task.assign", "attempt.start"]);
});

it.each(["author", "review"] as const)("раздаёт места %s по давности пуска и дате начала заявки", async seat => {
  const sweep = launchSweep(uow, () => false);
  const started: string[] = [];
  const offer = (runId: string, taskId: string, startedAt: number) => sweep.offer({
    runId, taskId, startedAt, seat, launch: async () => { started.push(taskId); },
  });
  const w = world();
  await drive(w.ports, "c1");
  await drive(w.ports, "c1");
  if (seat === "review") exec("UPDATE pipeline_card SET kind = 'verify' WHERE task_id = 'task-1'");
  offer("c1", "первая крупной", 1);
  offer("c1", "вторая крупной", 2);
  offer("c2", "первая новой", 3);
  offer("c3", "первая ждущей", 5);
  await sweep.drain();
  expect(started).toEqual(["первая новой", "первая ждущей", "первая крупной", "вторая крупной"]);
  expect(all("SELECT task_id FROM execution_attempt WHERE execution_state = 'running'")).toEqual([{ task_id: "task-1" }]);
});

it("одно место, 50 карточек и одна: после перезапуска второй пуск получает меньшая заявка", async () => {
  const started: string[] = [];
  const pass = async (count: number) => {
    const sweep = launchSweep(uow, () => false);
    for (let i = 51 - count; i <= 50; i++) sweep.offer({ runId: "c1", taskId: `a${i}`, seat: "author", startedAt: 1,
      launch: async () => { if (started.length === 50 - count) started.push(`a${i}`); } });
    sweep.offer({ runId: "c2", taskId: "b1", seat: "author", startedAt: 2,
      launch: async () => { if (started.length === 50 - count) started.push("b1"); } });
    await sweep.drain();
  };
  await pass(50);
  const w = world();
  await drive(w.ports, "c1");
  await drive(w.ports, "c1");
  exec("UPDATE execution_attempt SET execution_state = 'finished' WHERE task_id = 'task-1'");
  await pass(49);
  expect(started).toEqual(["a1", "b1"]);
});

it("при двух местах долгий пуск не мешает заявкам чередоваться", async () => {
  const slow = world();
  await drive(slow.ports, "c1");
  await drive(slow.ports, "c1");
  exec("INSERT INTO campaign (id, project_id, title, state, created_at, updated_at, created_by) VALUES ('c2','p1','Соседняя','active',1,1,'seed')");
  exec("INSERT INTO task (id,campaign_id,project_id,title,phase,availability,created_at,updated_at,created_by) VALUES ('peer','c2','p1','Работа','work','runnable',1,1,'seed')");
  run(tx => addCard(tx, { task_id: "peer", campaign_id: "c2", stage_key: "a", kind: "work", plan_key: "peer", round: 1,
    subject_task_id: null, step: null, role: null, label: null, what: null, commands: null }, { actor: "seed", now: 1 }));
  const started: string[] = [];
  const attempt = (task: string, at: number) => exec(`INSERT INTO execution_attempt (id,task_id,assignment_id,attempt_no,node_id,host_id,thread_id,
    fence_epoch,fence_attempt,execution_state,created_at,updated_at,created_by)
    VALUES (?,?, 'as1',?, 'n1','h1',?,1,1,'finished',?,?,'seed')`, [`short-${at}`, task, at, `thread-${at}`, at, at]);
  attempt("peer", 2);
  for (const at of [3, 4, 5, 6]) {
    const sweep = launchSweep(uow, () => false);
    let remaining = 1;
    for (const [runId, taskId] of [["c1", "task-1"], ["c2", "peer"]] as const) sweep.offer({
      runId, taskId, seat: "author", startedAt: runId === "c1" ? 0 : 1,
      async launch() {
        if (remaining === 0) return false;
        remaining -= 1;
        started.push(runId);
        attempt(taskId, at);
        return true;
      },
    });
    await sweep.drain();
  }
  expect(started).toEqual(["c1", "c2", "c1", "c2"]);
  expect(occupiedPlaces(st.port)).toBe(1);
});

it("несостоявшийся пуск уступает другой заявке только до следующего прохода", async () => {
  const started: string[] = [];
  for (const pass of [1, 2]) {
    const sweep = launchSweep(uow, () => false);
    for (const [runId, taskId] of [["a", "a1"], ["a", "a2"], ["b", "b1"]] as const) sweep.offer({
      runId, taskId, seat: "author", startedAt: 1,
      async launch() { started.push(`${pass}:${taskId}`); return taskId !== "a1" || pass === 2; },
    });
    await sweep.drain();
  }
  expect(started).toEqual(["1:a1", "1:b1", "1:a2", "2:a1", "2:a2", "2:b1"]);
});

describe("простой заявки", () => {
  it("сохраняет отсчёт после перезапуска, задаёт один вопрос и снимает при движении", async () => {
    const w = world();
    await drive(w.ports, "c1", true);
    await drive(w.ports, "c1", true);
    const question = () => readCards(st.port, "c1").filter((card) => card.wait_reason === "run_stalled");
    expect(question()).toEqual([]);
    await minutes(w, w.ports, true, 4);
    w.wait(59_999);
    const restarted = { ...w.ports, refusals: new Map(), running: new Set<string>() };
    await drive(restarted, "c1", true);
    expect(question()).toEqual([]);
    w.wait(1);
    await drive(restarted, "c1", true);
    expect(question()).toMatchObject([{ wait_since: 1000, wait_params: { cause: "main_not_ready" } }]);
    await drive(restarted, "c1", true);
    expect(question()).toHaveLength(1);
    await drive(restarted, "c1");
    expect(question()).toEqual([]);
    expect(w.names()).toContain("attempt.start");
  });

  it("сон сбрасывает отсчёт, а разрыв ровно в два такта засчитывается", async () => {
    const w = world();
    await drive(w.ports, "c1", true);
    await drive(w.ports, "c1", true);
    await minutes(w, w.ports, true, 4);
    w.wait(120_001);
    const restarted = { ...w.ports, refusals: new Map(), running: new Set<string>() };
    await drive(restarted, "c1", true);
    expect(readCards(st.port, "c1")[0]!.wait_reason).toBeNull();

    w.wait(120_000);
    await drive(restarted, "c1", true);
    await minutes(w, restarted, true, 2);
    w.wait(59_999);
    await drive(restarted, "c1", true);
    expect(readCards(st.port, "c1")[0]!.wait_reason).toBeNull();
    w.wait(1);
    await drive(restarted, "c1", true);
    expect(readCards(st.port, "c1")[0]).toMatchObject({ wait_since: 361_001, wait_reason: "run_stalled" });

    w.wait(120_001);
    await drive(restarted, "c1", true);
    expect(readCards(st.port, "c1")[0]!.wait_reason).toBeNull();
  });

  it("передвинувшаяся ветка заявки начинает отсчёт заново", async () => {
    const w = world();
    let head = "1111111111111111111111111111111111111111";
    const ports = { ...w.ports, branch: { ...w.ports.branch, head: async () => ({ ok: true as const, value: head }) } };
    await drive(ports, "c1", true);
    await drive(ports, "c1", true);
    w.wait(299_999);
    head = "2222222222222222222222222222222222222222";
    await drive(ports, "c1", true);
    w.wait(1);
    await drive(ports, "c1", true);
    expect(readCards(st.port, "c1")[0]!.wait_reason).toBeNull();
    await minutes(w, ports, true, 4);
    w.wait(59_999);
    await drive(ports, "c1", true);
    expect(readCards(st.port, "c1")[0]).toMatchObject({ wait_reason: "run_stalled", wait_since: 300_999 });
  });

  it.each([
    ["claude-code", null],
    ["codex", "run_stalled"],
  ] as const)("чужой временный запрет пуска (%s) учитывается только для нужной модели", async (provider, expected) => {
    const w = world();
    w.ports.caps = (reader, campaign) => ({ authors: 2, reviewers: 1, halted: limitedProviders(reader, w.ports.now(), campaign) });
    run((tx) => {
      const by = { actor: "seed", now: 1000 };
      tx.run("INSERT INTO campaign (id, project_id, title, state, created_at, updated_at, created_by) VALUES ('c2', 'p1', 'Соседняя', 'active', 1, 1, 'seed')");
      createRun(tx, { campaign_id: "c2", pipeline_id: "pipe", branch: "imperium/c2" }, by);
      startRun(tx, "c2", by, null);
      for (const id of ["other-1", "other-2", "other-3"]) {
        tx.run("INSERT INTO task (id, campaign_id, project_id, title, phase, availability, created_at, updated_at, created_by) VALUES (?, 'c2', 'p1', ?, 'work', 'runnable', 1, 1, 'seed')", [id, id]);
        addCard(tx, { task_id: id, campaign_id: "c2", stage_key: "a", kind: "work", round: 1, plan_key: id,
          role: null, label: null, what: null, commands: null, subject_task_id: null, step: null }, by);
        patchCard(tx, id, { asked_round: 1, wait_reason: "thread_failed", wait_since: 1000, wait_params: { limit: provider } }, by);
      }
    });
    await drive(w.ports, "c1", true);
    await drive(w.ports, "c1", true);
    await minutes(w, w.ports, true, 6);
    expect(readCards(st.port, "c1")[0]!.wait_reason).toBe(expected);
    expect(w.names()).not.toContain("attempt.start");
    await minutes(w, w.ports, true, 10);
    await drive(w.ports, "c1");
    expect(w.names()).toContain("attempt.start");
    expect(readCards(st.port, "c1")[0]!.wait_reason).toBeNull();
  });

  it("у своей карточки idle с фоном откладывает вопрос до конца фоновой работы", async () => {
    const w = world();
    w.ports.turnStates = async (ids) => new Map(ids.map((id) => [id, { active: false, seat: "busy" }]));
    for (let i = 0; i < 3; i++) await drive(w.ports, "c1");
    await minutes(w, w.ports, false, 6);
    expect(readCards(st.port, "c1")[0]!.wait_reason).toBeNull();

    w.ports.turnStates = async (ids) => new Map(ids.map((id) => [id, { active: false, seat: "idle" }]));
    await drive(w.ports, "c1");
    await minutes(w, w.ports, false, 5);
    expect(readCards(st.port, "c1")[0]).toMatchObject({ wait_since: 361_000, wait_reason: "run_stalled" });
  });

  it("ждёт места, занятого фоном чужого idle, а после затишья сообщает причину и принимает повтор", async () => {
    const w = world();
    w.ports.caps = () => ({ authors: 1, reviewers: 1 });
    occupyOutside();
    w.ports.turnStates = async (ids) => new Map(ids.map((id) => [id, { active: false, seat: "busy" }]));
    for (let i = 0; i < 3; i++) await drive(w.ports, "c1");
    w.wait(600_000);
    await drive(w.ports, "c1");
    const visible = () => readCards(st.port, "c1").find((card) => card.kind === "work")!;
    expect(visible().wait_reason).toBeNull();

    w.ports.turnStates = async (ids) => new Map(ids.map((id) => [id, { active: false, seat: "idle" }]));
    await drive(w.ports, "c1");
    await minutes(w, w.ports, false, 5);
    expect(visible()).toMatchObject({ wait_since: 601_000, wait_reason: "run_stalled", wait_params: { cause: "seat_without_turn" } });
    run((tx) => {
      const by = { actor: "owner", now: 901_000 };
      const answer = pipelineRunsPort.answer(tx, "c1", visible().task_id, null);
      expect(answer).toEqual({ ok: true, actions: [{ kind: "unmark", task_id: "task-1" }] });
      const action = answer.ok ? answer.actions[0] : undefined;
      if (action?.kind !== "unmark") throw new Error("Повтор должен снять вопрос");
      pipelineRunsPort.markCard(tx, action, by);
    });
    await drive(w.ports, "c1");
    expect(visible().wait_reason).toBeNull();
    expect(w.names()).not.toContain("attempt.start");
  });
});

describe("веха: стадия agent и итог владельцу", () => {
  it("без сданных планов такт читает отчёты один раз и оставляет ход исполнителю", async () => {
    const w = world();
    await drive(w.ports, "c1");
    await drive(w.ports, "c1");
    const asked: string[] = [];
    const counted: UnitOfWork = { ...uow, read: (fn) => uow.read((reader) => fn({
      get: (sql, params) => reader.get(sql, params),
      all: (sql, params) => (asked.push(sql), reader.all(sql, params)),
    })) };
    await drive({ ...w.ports, uow: counted }, "c1");
    expect(state()).toEqual({ run: "running", cards: ["work:a:work"] });
    expect(w.names()).toEqual(["task.create", "task.transition", "task.transition", "task.assign", "attempt.start"]);
    expect(asked.filter((sql) => /\bFROM event\b/.test(sql))).toHaveLength(1);
  });

  it("большая сдача получает одно замечание и вливается без возврата или вопроса", async () => {
    const w = world();
    const seen: string[] = [];
    w.ports.branch.cardScope = async (_target, head) => {
      seen.push(head);
      return { ok: true, value: [{ path: "src/too-large.ts", previous: null, lines: 901, kind: "source" }] };
    };
    for (let turn = 0; turn < 3; turn++) await drive(w.ports, "c1");
    submit();
    await drive(w.ports, "c1");
    const card = readCards(st.port, "c1")[0]!;
    expect(w.git).toEqual(["open", "commit /wt/thread-task-1", "merge bbbb"]);
    expect(seen).toEqual(["bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"]);
    expect(card).toMatchObject({ returns: 0, wait_reason: null });
    expect(scopeNote(st.port, card.task_id, 1)).toBe(
      'Объём правки: 1 файлов (предел 16), 901 строк (предел 900), строк тестов 0.\nФайлы сдачи: "src/too-large.ts".',
    );
  });

  it("защищённый путь задаёт вопрос на той же сдаче, не тратя возврат", async () => {
    const w = world();
    w.ports.branch.cardScope = async () => ({ ok: true,
      value: [{ path: "docs/policy.json", previous: ".BB/Quality-Guard.json", lines: 0, kind: "source" }],
    });
    for (let turn = 0; turn < 3; turn++) await drive(w.ports, "c1");
    submit();
    await drive(w.ports, "c1");
    expect(w.git).toEqual(["open", "commit /wt/thread-task-1"]);
    expect(readCards(st.port, "c1")[0]).toMatchObject({
      round: 1, returns: 0, wait_reason: "protected_paths",
      head_commit: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb", wait_params: { files: '".BB/Quality-Guard.json"' },
    });
    expect(w.names()).not.toContain("review.reject");
  });

  it.each([false, true])("защищает политику Империума, сохранено прежнее умолчание: %s", async (legacy) => {
    if (legacy) run((tx) => {
      const by = { actor: "owner", now: 2 };
      const saved = { ...STAGE, changeBudget: { maxFiles: 16, maxLines: 900, protectedPaths: [".bb/quality-guard.json"] } };
      expect(saveVersion(tx, { id: "pipe", name: "Проба", base_version: 1,
        definition: { ...DEFINITION, stages: [saved, DEFINITION.stages[1]!] } }, by)).toMatchObject({ ok: true });
      tx.run("UPDATE pipeline_run SET version = 2 WHERE campaign_id = 'c1'");
    });
    const w = world();
    w.ports.branch.cardScope = async () => ({ ok: true,
      value: [{ path: ".bb/imperium-quality.json", previous: null, lines: 1, kind: "source" }],
    });
    for (let turn = 0; turn < 3; turn++) await drive(w.ports, "c1");
    submit();
    await drive(w.ports, "c1");
    expect(readCards(st.port, "c1")[0]).toMatchObject({
      wait_reason: "protected_paths", returns: 0, wait_params: { protectedPaths: '[".bb/imperium-quality.json"]' },
    });
    expect(w.git).toEqual(["open", "commit /wt/thread-task-1"]);
  });

  it("защита дерева слияния оставляет тот же коммит до выдачи точного допуска", async () => {
    const w = world();
    const seen: Array<{ source: string; protection: unknown }> = [];
    const checkedAgainst: string[] = [];
    let requestHead = ORIGINAL;
    w.ports.branch.cardScope = async () => {
      checkedAgainst.push(requestHead);
      return { ok: true, value: [] };
    };
    w.ports.branch.merge = async (_target, source, options) => {
      seen.push({ source, protection: options?.protection });
      return { ok: true, value: seen.length === 1
        ? { outcome: "protected_paths", files: [".bb/quality-guard.json"], head: ORIGINAL }
        : { outcome: "merged", head: "cccccccccccccccccccccccccccccccccccccccc" } };
    };
    for (let turn = 0; turn < 3; turn++) await drive(w.ports, "c1");
    submit();
    await drive(w.ports, "c1");
    const card = readCards(st.port, "c1")[0]!;
    expect(card).toMatchObject({ merge: null, wait_reason: "protected_paths", round: 1, returns: 0,
      wait_params: { protectedPaths: '[".bb/quality-guard.json"]', protectedHead: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb" } });
    await drive(w.ports, "c1");
    expect(seen).toHaveLength(1);
    run((tx) => {
      const by = { actor: "owner", now: 1 };
      pipelineRunsPort.allowProtectedPaths(tx, "c1", [".bb/quality-guard.json"], by);
      pipelineRunsPort.answered(tx, "c1", by);
    });
    requestHead = "dddddddddddddddddddddddddddddddddddddddd";
    for (let turn = 0; turn < 3; turn++) await drive(w.ports, "c1");
    expect(checkedAgainst).toEqual(["aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", "dddddddddddddddddddddddddddddddddddddddd"]);
    expect(seen).toEqual([
      { source: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb", protection: { protectedPaths: [".bb/quality-guard.json", ".bb/imperium-quality.json"], allowedPaths: [] } },
      { source: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb", protection: { protectedPaths: [".bb/quality-guard.json", ".bb/imperium-quality.json"], allowedPaths: [".bb/quality-guard.json"] } },
    ]);
    expect(w.git).toEqual(["open", "commit /wt/thread-task-1"]);
    expect(readCards(st.port, "c1")[0]).toMatchObject({ merge: { outcome: "merged" }, round: 1, returns: 0 });
  });

  it("при смене вершины во время сверки проверяет новую сдачу до слияния", async () => {
    const w = world();
    for (let turn = 0; turn < 3; turn++) await drive(w.ports, "c1");
    submit();
    const card = readCards(st.port, "c1")[0]!;
    const prior = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
    const next = "dddddddddddddddddddddddddddddddddddddddd";
    const compared: string[] = [];
    run((tx) => patchCard(tx, card.task_id, { head_commit: prior }, { actor: "seed", now: 1 }));
    w.ports.branch.cardScope = async (_target, head) => {
      compared.push(head);
      if (head === prior) run((tx) => patchCard(tx, card.task_id, { head_commit: next }, { actor: "seed", now: 2 }));
      return { ok: true, value: head === prior
        ? [{ path: ".bb/quality-guard.json", previous: null, lines: 1, kind: "source" }] : [] };
    };
    await drive(w.ports, "c1");
    expect(w.git).toEqual(["open"]);
    expect(readCards(st.port, "c1")[0]).toMatchObject({ returns: 0 });
    await drive(w.ports, "c1");
    expect(compared).toEqual(["bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb", "dddddddddddddddddddddddddddddddddddddddd"]);
    expect(w.git).toEqual(["open", "merge dddd"]);
  });

  it("карточку отменили, пока такт фиксировал её копию, — в ветку заявки она не вливается (ревью К11)", async () => {
    const w = world();
    await drive(w.ports, "c1");
    await drive(w.ports, "c1");
    await drive(w.ports, "c1");
    submit();
    const commit = w.ports.branch.commit;
    w.ports.branch.commit = async (...args) => {
      const done = await commit(...args);
      // Возврат владельца пришёл посреди такта.
      exec("UPDATE task SET phase = 'cancelled', rev = rev + 1 WHERE phase = 'review'");
      return done;
    };
    await drive(w.ports, "c1");
    expect(w.git).toEqual(["open", "commit /wt/thread-task-1"]);
  });

  it("от отдачи в работу до ожидания владельца: карточка, назначение, пуск, фиксация, слияние, приёмка, итог", async () => {
    const w = world();
    await drive(w.ports, "c1");
    expect(state()).toEqual({ run: "running", cards: ["work:a:inbox"] });
    await drive(w.ports, "c1");
    expect(state().cards).toEqual(["work:a:work"]);
    await drive(w.ports, "c1");
    submit();
    let message = "";
    const commit = w.ports.branch.commit;
    w.ports.branch.commit = async (...args) => {
      message = args[2];
      return commit(...args);
    };
    await drive(w.ports, "c1");
    expect(message).toBe("Требования (№1, круг 1)");
    expect(w.git).toEqual(["open", "commit /wt/thread-task-1", "merge bbbb"]);
    await drive(w.ports, "c1");
    await drive(w.ports, "c1");
    await drive(w.ports, "c1");
    expect(state()).toEqual({ run: "waiting_owner", cards: ["work:a:accepted", "summary:o:inbox"] });
    expect(readRun(st.port, "c1")).toMatchObject({ wait_reason: "result_ready" });
    // Вопрос о самой заявке: на карточке только отметка «спрошено», причина — у заявки (стык 13).
    expect(readCards(st.port, "c1")[1]).toMatchObject({ asked_round: 1, wait_reason: null });
    expect(w.names()).toEqual(["task.create", "task.transition", "task.transition", "task.assign", "attempt.start", "task.accept", "task.create"]);
    await drive(w.ports, "c1");
    expect(w.commands).toHaveLength(7);
  });

  it("текст заявки целиком пишется файлом в её ветку до первого пуска; не записался — пуска нет", async () => {
    const text = "Сделать список дел. ".repeat(800);
    exec("UPDATE requirement SET text = ? WHERE campaign_id = 'c1' AND code = 'R-1'", [text]);
    const w = world();
    w.disk.refuse = true;
    await drive(w.ports, "c1");
    expect(w.names()).not.toContain("attempt.start");
    w.disk.refuse = false;
    // Повтор — после паузы, как у всякого отказа шага.
    w.wait(5_000);
    await drive(w.ports, "c1");
    expect(w.names()).toContain("attempt.start");
    expect(w.puts).toEqual([{ path: "docs/imperium/c1/request.md", text: `${text}\n` }]);
  });

  it("готовит файл даже коротких правил до старта автора, чтобы его унаследовал ревьюер", async () => {
    exec("UPDATE pipeline_run SET rules_json=? WHERE campaign_id='c1'", [
      '[{"id":"rule-a","text":"Сохранять формат выгрузки","command":"make lint"}]',
    ]);
    const w = world();
    const command = w.ports.command;
    w.ports.command = async input => {
      if (input.name === "attempt.start") expect(w.puts).toContainEqual({
        path: "docs/imperium/c1/project-rules-1.txt", text: "1. Сохранять формат выгрузки",
      });
      return command(input);
    };
    await drive(w.ports, "c1");
    await drive(w.ports, "c1");
    expect(w.names()).toContain("attempt.start");
  });

  it("готового профиля нет — не пускается и не публикуется: заявка ждёт с profile_missing", async () => {
    const w = world({ profile: undefined });
    await drive(w.ports, "c1");
    await drive(w.ports, "c1");
    expect(w.names()).not.toContain("attempt.start");
    expect(w.names()).not.toContain("task.assign");
    expect(readRun(st.port, "c1")).toMatchObject({ state: "waiting_owner", wait_reason: "profile_missing", wait_params: { role: "role-dev", model: "claude-sonnet-5-6" } });
  });

  it.each([1, 2, 3, 4, 5, 6, 7])("перезагрузка сразу после команды %i — вторых задач, карточек и пусков нет", async (crashAfter) => {
    const w = world({ crashAfter });
    for (let tick = 0; tick < 12; tick += 1) {
      await drive(w.ports, "c1");
      submit();
      w.wait(5_000);
    }
    expect(state()).toEqual({ run: "waiting_owner", cards: ["work:a:accepted", "summary:o:inbox"] });
    expect(all("SELECT id FROM task WHERE created_by = 'pipeline'")).toHaveLength(2);
    expect(all("SELECT id FROM execution_attempt")).toHaveLength(1);
    expect(all("SELECT id FROM assignment WHERE created_by = 'pipeline'")).toHaveLength(1);
  });

  it.each(["conflict_markers", "nested_repository", "excluded_only"] as const)("фиксация отвечает %s — возврат автору с перечнем, новый круг, слияния нет", async (outcome) => {
    const w = world();
    w.ports.branch.commit = async () => ({ ok: true, value: { outcome, files: ["app/", "a.ts"], head: "b".repeat(40) } });
    await drive(w.ports, "c1");
    await drive(w.ports, "c1");
    await drive(w.ports, "c1");
    submit();
    await drive(w.ports, "c1");
    const back = w.commands.find((command) => command.name === "review.reject")!;
    expect((back.payload as { comment: string }).comment).toContain("app/, a.ts");
    expect(readCards(st.port, "c1")[0]).toMatchObject({ round: 2, returns: 1, return_cause: { reason: "commit", kind: outcome }, merge: null });
    expect(w.git.filter((step) => step.startsWith("merge"))).toEqual([]);
  });

  it("проверяющая работа с вердиктом перед приёмкой переводится в review: ядро принимает только из него", async () => {
    const w = world();
    await drive(w.ports, "c1");
    await drive(w.ports, "c1");
    const subject = readCards(st.port, "c1")[0]!.task_id;
    exec("INSERT INTO task (id, campaign_id, project_id, parent_id, title, phase, availability, rev, created_at, updated_at, created_by) VALUES ('v1', 'c1', 'p1', ?, 'проверка', 'work', 'runnable', 1, 1, 1, 'pipeline')", [subject]);
    run((tx) => addCard(tx, { task_id: "v1", campaign_id: "c1", stage_key: "a", kind: "verify", plan_key: null, role: null, label: null, what: null, commands: null, subject_task_id: subject, step: 0, round: 1 }, { actor: "pipeline", now: 1 }));
    exec("UPDATE pipeline_card SET verdict = 'pass' WHERE task_id = 'v1'");
    await drive(w.ports, "c1");
    expect(w.commands.filter((command) => command.scope.task === "v1").map((command) => [command.name, command.payload])).toEqual([
      ["task.transition", { to: "review" }], ["task.accept", {}],
    ]);
  });

  describe("проверяющая стадии", () => {
    const REVIEWED = { ...STAGE, verify: [{ kind: "agent" as const, role: "role-rev", model: { provider_id: "claude-code", model_id: "claude-opus-5-6" } }], returns: 1 };
    beforeEach(() => {
      run((tx) => {
        const by = { actor: "owner", now: 1 };
        expect(saveVersion(tx, { id: "rev", name: "С ревью", definition: { ...DEFINITION, stages: [REVIEWED, DEFINITION.stages[1]!] }, base_version: 0 }, by)).toMatchObject({ ok: true });
        tx.run("UPDATE pipeline_run SET pipeline_id = 'rev' WHERE campaign_id = 'c1'");
      });
    });
    const cards = () => readCards(st.port, "c1");
    /** Карточка сдана, проверяющая работа заведена и пущена. */
    async function reviewing(w: ReturnType<typeof world>) {
      for (const _tick of [1, 2, 3]) await drive(w.ports, "c1");
      submit();
      await drive(w.ports, "c1");
      await drive(w.ports, "c1");
      return cards().find((card) => card.kind === "verify" && card.round === cards()[0]!.round)!;
    }
    const verdict = (task: string, value: "pass" | "fail", text: string) =>
      exec("UPDATE pipeline_card SET verdict = ?, verdict_text = ?, verdict_at = 5 WHERE task_id = ?", [value, text, task]);

    it("дочерняя работа на предмет; поручение даёт право вердикта только о нём", async () => {
      const w = world();
      const review = await reviewing(w);
      const subject = cards()[0]!.task_id;
      expect(review).toMatchObject({ kind: "verify", subject_task_id: subject, step: 0, round: 1 });
      const made = w.commands.filter((command) => command.name === "task.create")[1]!;
      // Название треда — по карточке, а не по стадии: в списке тредов их различают.
      expect(made.payload).toMatchObject({ parent_id: subject, title: "Проверка: Требования" });
      const granted = w.commands.filter((command) => command.name === "task.assign").map((command) => (command.payload as { authority?: unknown }).authority);
      expect(granted).toEqual([undefined, { review_tasks: [subject] }]);
    });

    it("вердикт fail — возврат с замечанием и новый круг; после предела вопрос на карточке, потом заявка ждёт ответа на неё", async () => {
      const w = world();
      const first = await reviewing(w);
      verdict(first.task_id, "fail", "нет обработки пустого списка");
      await drive(w.ports, "c1");
      await drive(w.ports, "c1");
      const back = w.commands.find((command) => command.name === "review.reject")!;
      expect(back.payload).toEqual({ comment: "нет обработки пустого списка", pipeline_return: { round: 1, cause: { reason: "verdict", step: 0 } } });
      expect(cards()[0]).toMatchObject({ round: 2, returns: 1 });
      // Автор переделал: задача снова на проверке, проверяющая работа второго круга.
      exec("UPDATE task SET phase = 'review', rev = rev + 1 WHERE id = ?", [cards()[0]!.task_id]);
      exec("UPDATE execution_attempt SET execution_state = 'running' WHERE task_id = ?", [cards()[0]!.task_id]);
      for (const _tick of [1, 2, 3]) await drive(w.ports, "c1");
      const second = cards().find((card) => card.kind === "verify" && card.round === 2)!;
      verdict(second.task_id, "fail", "всё ещё");
      await drive(w.ports, "c1");
      await drive(w.ports, "c1");
      expect(readRun(st.port, "c1")).toMatchObject({ state: "running", wait_reason: null });
      expect(cards()[0]).toMatchObject({ asked_round: 2, wait_reason: "returns_exceeded" });
      await drive(w.ports, "c1");
      await drive(w.ports, "c1");
      expect(readRun(st.port, "c1")).toMatchObject({ state: "waiting_owner", wait_reason: "cards_waiting", wait_params: { cards: 1 } });
      expect(w.commands.filter((command) => command.name === "review.reject")).toHaveLength(1);
    });

    it("проверяющую работу отменили — вопрос на карточке, заявка идёт", async () => {
      const w = world();
      const review = await reviewing(w);
      exec("UPDATE task SET phase = 'cancelled' WHERE id = ?", [review.task_id]);
      await drive(w.ports, "c1");
      expect(cards()[0]).toMatchObject({ asked_round: 1, wait_reason: "check_cancelled" });
      expect(readRun(st.port, "c1")).toMatchObject({ state: "running", wait_reason: null });
    });

    const commits = (w: ReturnType<typeof world>) => w.git.filter((step) => !step.startsWith("open"));

    async function gitWorld({ repo, base, branch, copyAt }: PipelineGitFixture) {
      const w = world();
      Object.assign(w.ports, { machine: async () => ({ hostId: "h1", repository: repo, head: base }), branch });
      for (const _tick of [1, 2, 3]) await drive(w.ports, "c1");
      const subject = cards()[0]!.task_id;
      const author = await copyAt(subject, "author", "imperium/c1");
      return { w, author, subject };
    }

    it("clean-work review: тестировщик не получает исключение автора карточки", async () => {
      writer("role-rev");
      await withPipelineGit(async (git) => {
        const { s, repo, copyAt, putFile } = git;
        const { w, author, subject } = await gitWorld(git);
        exec("UPDATE pipeline_card SET what = ? WHERE task_id = ?", ["Добавь `.vscode/settings.json` и `.zed/author.json`", subject]);
        putFile(author, ".zed/author.json", "автор\n");
        putFile(author, "work.go", "package work\n");
        submit();
        await drive(w.ports, "c1");
        await drive(w.ports, "c1");
        const review = cards().find((card) => card.kind === "verify")!;
        const tester = await copyAt(review.task_id, "tester", "author");
        putFile(tester, ".vscode/settings.json", "служебное тестировщика\n");
        putFile(tester, ".zed/local.json", "соседний служебный файл\n");
        putFile(tester, "work_test.go", "package work\n");
        await s.git(tester, "add", "-f", ".vscode/settings.json", ".zed/local.json", "work_test.go");
        await s.git(tester, "commit", "-qm", "работа тестировщика");
        verdict(review.task_id, "pass", "");
        for (const _tick of [1, 2, 3]) await drive(w.ports, "c1");
        expect(w.errors).toEqual([]);
        expect(await s.git(tester, "log", "-1", "--format=%s")).toBe("Империум: служебные папки машины сняты");
        expect(await s.git(repo, "ls-tree", "-r", "--name-only", "imperium/c1", ".vscode", ".zed", "work.go", "work_test.go"))
          .toBe(".zed/author.json\nwork.go\nwork_test.go");
        expect(s.read(`${tester}/.vscode/settings.json`)).toBe("служебное тестировщика\n");
      });
    });

    it("clean-work review: RESULT.md сообщает о путях за пределом перечня", async () => {
      await withPipelineGit(async (git) => {
        const { s, repo, copyAt, putFile } = git;
        const { w, author, subject } = await gitWorld(git);
        for (let i = 0; i < 201; i++) putFile(author, `dir${String(i).padStart(3, "0")}/.zed/local`, "локальное\n");
        putFile(author, "work.txt", "работа\n");
        submit();
        await drive(w.ports, "c1");
        await drive(w.ports, "c1");
        const review = cards().find((card) => card.kind === "verify" && card.subject_task_id === subject)!;
        await copyAt(review.task_id, "reviewer", "author");
        verdict(review.task_id, "pass", "");
        for (const _tick of [1, 2, 3, 4, 5]) await drive(w.ports, "c1");
        const result = await s.git(repo, "show", "imperium/c1:docs/imperium/c1/RESULT.md");
        expect(result).toContain("dir000/.zed/local");
        expect(result).toContain("dir019/.zed/local и ещё 181");
      });
    });

    it("проверяющий пускается после фиксации копии автора: вершина записана карточке (стык 8)", async () => {
      const w = world();
      await reviewing(w);
      const subject = cards()[0]!.task_id;
      expect(cards()[0]).toMatchObject({ head_commit: "b".repeat(40), head_branch: `br-thread-${subject}` });
      expect(w.git).toEqual(["open", `commit /wt/thread-${subject}`, "open"]);
    });

    it("проверяющий ничего не менял — вливается вершина автора, копия автора заново не фиксируется", async () => {
      const w = world();
      const review = await reviewing(w);
      const subject = cards()[0]!.task_id;
      verdict(review.task_id, "pass", "");
      for (const _tick of [1, 2, 3]) await drive(w.ports, "c1");
      // Копию ревьюера не фиксируют вовсе.
      expect(commits(w)).toEqual([`commit /wt/thread-${subject}`, "merge bbbb"]);
      expect(cards()[0]).toMatchObject({ head_branch: `br-thread-${subject}` });
    });

    it.each([
      ["ревьюер закоммитил файл", false, ["web-ui-merge-review.md"]],
    ])("%s — его копия в карточку не берётся, вливается вершина автора", async (_name, writes, changed) => {
      if (writes) writer("role-rev");
      const w = world();
      const review = await reviewing(w);
      w.ports.branch.commit = async (_target, path) => (w.git.push(`commit ${path}`), { ok: true, value: { outcome: "committed", head: "d".repeat(40) } });
      w.copy.changed = added(...changed);
      verdict(review.task_id, "pass", "");
      for (const _tick of [1, 2, 3]) await drive(w.ports, "c1");
      expect(cards()[0]).toMatchObject({ head_commit: "b".repeat(40) });
      expect(w.git.filter((step) => step.startsWith("merge"))).toEqual(["merge bbbb"]);
    });

    it("тестировщик дописал только тесты — вершиной карточки становится его ветка, вливается она", async () => {
      writer("role-rev");
      const w = world();
      const review = await reviewing(w);
      w.copy.changed = added("store_test.go", "package-lock.json");
      w.ports.branch.commit = async (_target, path) => (w.git.push(`commit ${path}`), { ok: true, value: { outcome: "committed", head: "d".repeat(40) } });
      verdict(review.task_id, "pass", "");
      for (const _tick of [1, 2, 3]) await drive(w.ports, "c1");
      expect(cards()[0]).toMatchObject({ head_commit: "d".repeat(40), head_branch: `br-thread-${review.task_id}` });
      expect(w.git).toContain("merge dddd");
    });

    /** Тестировщик вынес вердикт, а в копии сверх тестов ещё `main.go` и убранные строки в тесте автора. */
    async function intruded(value: "pass" | "fail") {
      writer("role-rev");
      const w = world();
      const review = await reviewing(w);
      w.ports.branch.commit = async (_target, path) => (w.git.push(`commit ${path}`), { ok: true, value: { outcome: "committed", head: "d".repeat(40) } });
      w.copy.changed = [
        { path: "a_test.go", kind: "new" }, { path: "main.go", kind: "extended" }, { path: "old_test.go", kind: "reduced" },
        { path: "skip.test.ts", kind: "reduced", line: 7 },
      ];
      verdict(review.task_id, value, "пустой список не показан");
      exec("INSERT INTO meta (key,value,created_at,updated_at,created_by) VALUES (?, ?, 1, 1, 'test')",
        [`pipeline:requirement-verdict:${review.task_id}`, '{"proofs":[{"id":"R1","state":"pass","observed":"Проверено"}]}']);
      for (const _tick of [1, 2, 3]) await drive(w.ports, "c1");
      return { w, review, rejected: w.commands.filter((command) => command.name === "review.reject") };
    }

    it("pass с лишним в копии — проверка возвращается тестировщику с причиной, ничего не влито и молча не пропало", async () => {
      const { w, review, rejected } = await intruded("pass");
      expect(rejected).toHaveLength(1);
      expect(rejected[0]!.scope.task).toBe(review.task_id);
      const { comment } = rejected[0]!.payload as { comment: string };
      expect(comment).toContain("main.go, old_test.go, skip.test.ts:7");
      expect(comment).toContain(`br-thread-${review.task_id}`);
      expect(cards().find((card) => card.task_id === review.task_id)).toMatchObject({ verdict: null, returns: 1, return_cause: { reason: "tester_scope" } });
      expect(cards()[0]).toMatchObject({ head_commit: "b".repeat(40), round: 1 });
      expect(w.ports.uow.read((reader) => reader.get("SELECT 1 FROM meta WHERE key = ?", [`pipeline:requirement-verdict:${review.task_id}`]))).toBeUndefined();
      expect(w.git.filter((step) => step.startsWith("merge"))).toEqual([]);
    });

    it("fail с лишним — проверка принята, а в замечании автору названо, что из копии проверяющей не взято", async () => {
      const { w, review, rejected } = await intruded("fail");
      expect(rejected).toHaveLength(1);
      expect(rejected[0]!.scope.task).toBe(cards()[0]!.task_id);
      const { comment } = rejected[0]!.payload as { comment: string };
      expect(comment).toContain("пустой список не показан");
      expect(comment).toContain("a_test.go, main.go, old_test.go, skip.test.ts:7");
      expect(comment).toContain(`br-thread-${review.task_id}`);
      expect(w.git.filter((step) => step.startsWith("merge"))).toEqual([]);
    });

    it("автора пускают заново — прежняя вершина снята, ветка для поручения осталась", async () => {
      const w = world();
      const review = await reviewing(w);
      const subject = cards()[0]!.task_id;
      verdict(review.task_id, "fail", "переделай");
      await drive(w.ports, "c1");
      await drive(w.ports, "c1");
      expect(cards()[0]).toMatchObject({ round: 2, head_commit: "b".repeat(40) });
      // Возврат ядра: задача снова в работе, попытка ждёт пуска.
      exec("UPDATE task SET phase = 'work', rev = rev + 1 WHERE id = ?", [subject]);
      exec("UPDATE execution_attempt SET execution_state = 'queued' WHERE task_id = ?", [subject]);
      await drive(w.ports, "c1");
      expect(cards()[0]).toMatchObject({ head_commit: null, head_branch: `br-thread-${subject}` });
    });

    it("фиксацию перед проверкой хост отклонил — возврат автору, проверяющий не пускается", async () => {
      const w = world();
      w.ports.branch.commit = async () => ({ ok: true, value: { outcome: "conflict_markers", files: ["a.ts"], head: "b".repeat(40) } });
      await reviewing(w);
      expect(w.names().filter((name) => name === "attempt.start")).toHaveLength(1);
      expect(w.names()).toContain("review.reject");
      expect(cards()[0]).toMatchObject({ round: 2, returns: 1, return_cause: { reason: "commit", kind: "conflict_markers" } });
    });

    it("копия занята git — проверяющий не пускается, следующий проход повторяет", async () => {
      const w = world();
      const commit = w.ports.branch.commit;
      w.ports.branch.commit = async () => ({ ok: true, value: { outcome: "busy", head: "b".repeat(40) } });
      await reviewing(w);
      expect(w.names().filter((name) => name === "attempt.start")).toHaveLength(1);
      w.ports.branch.commit = commit;
      // Повтор — после паузы.
      w.wait(5_000);
      await drive(w.ports, "c1");
      expect(w.names().filter((name) => name === "attempt.start")).toHaveLength(2);
    });

    it("копия проверяющей занята в момент вердикта — слияния нет, пока вершина не прочитана", async () => {
      writer("role-rev");
      const w = world();
      const review = await reviewing(w);
      w.ports.branch.commit = async () => ({ ok: true, value: { outcome: "busy", head: "b".repeat(40) } });
      verdict(review.task_id, "pass", "");
      for (const _tick of [1, 2, 3]) await drive(w.ports, "c1");
      expect(w.git.filter((step) => step.startsWith("merge"))).toEqual([]);
      expect(w.names()).not.toContain("task.accept");
      w.ports.branch.commit = async () => ({ ok: true, value: { outcome: "committed", head: "d".repeat(40) } });
      w.wait(5_000);
      for (const _tick of [1, 2, 3]) await drive(w.ports, "c1");
      expect(w.git.filter((step) => step.startsWith("merge"))).toEqual(["merge dddd"]);
      expect(cards()[0]).toMatchObject({ head_commit: "d".repeat(40) });
    });

    it("копию проверяющей зафиксировать нельзя — карточка возвращается автору, слияния нет", async () => {
      writer("role-rev");
      const w = world();
      const review = await reviewing(w);
      w.ports.branch.commit = async () => ({ ok: true, value: { outcome: "conflict_markers", files: ["a.test.ts"], head: "b".repeat(40) } });
      verdict(review.task_id, "pass", "");
      await drive(w.ports, "c1");
      expect(w.commands.find((command) => command.name === "review.reject")!.payload).toEqual({
        comment: "В копии проверяющей: В файлах остались метки конфликта: a.test.ts",
        pipeline_return: { round: 1, cause: { reason: "commit", kind: "conflict_markers", files: ["a.test.ts"] } },
      });
      expect(cards()[0]).toMatchObject({ round: 2, returns: 1 });
      expect(w.git.filter((step) => step.startsWith("merge"))).toEqual([]);
    });

    it("в копии проверяющей только каталоги пакетов (она их сама ставила) — вердикт в счёт, карточку это не возвращает", async () => {
      const w = world();
      const review = await reviewing(w);
      w.ports.branch.commit = async () => ({ ok: true, value: { outcome: "excluded_only", files: ["node_modules/"], head: "b".repeat(40) } });
      verdict(review.task_id, "pass", "");
      for (const _tick of [1, 2, 3]) await drive(w.ports, "c1");
      expect(w.commands.map((command) => command.name)).not.toContain("review.reject");
      expect(w.git.filter((step) => step.startsWith("merge"))).toHaveLength(1);
    });

    it("не вошедшее из копии автора запоминается у карточки; копия проверяющей его не заменяет", async () => {
      const w = world();
      const commit = w.ports.branch.commit;
      let copy = 0;
      w.ports.branch.commit = async (...args) => {
        const done = await commit(...args);
        const paths = [copy++ === 0 ? "app/node_modules/" : "tester.pyc"];
        return done.ok ? { ok: true, value: { outcome: "committed", head: done.value.head, skipped: { paths, count: 1 } } } : done;
      };
      const review = await reviewing(w);
      verdict(review.task_id, "pass", "");
      for (const _tick of [1, 2, 3]) await drive(w.ports, "c1");
      expect(skippedLine(st.port, cards()[0]!.task_id, 1)).toBe("Не вошли в ветку: app/node_modules/");
    });

    it("вердикт pass — фиксация, слияние и приёмка сначала проверяющей, потом карточки", async () => {
      const w = world();
      const review = await reviewing(w);
      verdict(review.task_id, "pass", "");
      for (const _tick of [1, 2, 3]) await drive(w.ports, "c1");
      const accepted = w.commands.filter((command) => command.name === "task.accept").map((command) => command.scope.task);
      expect(accepted).toEqual([review.task_id, cards()[0]!.task_id]);
      expect(w.git.filter((step) => step.startsWith("merge"))).toHaveLength(1);
    });
  });

  it("стадия ждёт владельца после себя — один вопрос на стадию", async () => {
    run((tx) => {
      const by = { actor: "owner", now: 1 };
      expect(saveVersion(tx, { id: "wait", name: "Ждать", definition: { ...DEFINITION, stages: [{ ...STAGE, waitOwner: true }, DEFINITION.stages[1]!] }, base_version: 0 }, by)).toMatchObject({ ok: true });
      tx.run("UPDATE pipeline_run SET pipeline_id = 'wait' WHERE campaign_id = 'c1'");
    });
    const w = world();
    for (const _tick of [1, 2, 3]) await drive(w.ports, "c1");
    submit();
    for (const _tick of [1, 2, 3, 4]) await drive(w.ports, "c1");
    expect(readRun(st.port, "c1")).toMatchObject({ state: "waiting_owner", wait_reason: "stage_ready", wait_params: { stageKey: "a" } });
    expect(state().cards).toEqual(["work:a:accepted"]);
  });

  function survey() {
    run((tx) => {
      const by = { actor: "owner", now: 1 };
      const first = { ...STAGE, roles: [{ ...STAGE.roles[0]!, role: "imperium-staff" }], waitOwner: true, produces: "docs/{run}/questions.md" };
      const last = { ...DEFINITION.stages[1]!, kind: "owner" as const, decision: "new-project" as const };
      expect(saveVersion(tx, { id: "survey", name: "Опрос", definition: { ...DEFINITION, stages: [first, last] }, base_version: 0 }, by)).toMatchObject({ ok: true });
      tx.run("UPDATE pipeline_run SET pipeline_id = 'survey' WHERE campaign_id = 'c1'");
    });
  }

  it.each([
    ["   \n", "Файл вопросов пуст"],
    ["а".repeat(16_001), "В файле вопросов больше 16 000 символов"],
  ])("возвращает недействительный файл опроса автору", async (text, reason) => {
    survey();
    const w = world();
    w.files.plan = { kind: "text", text };
    for (let i = 0; i < 3; i++) await drive(w.ports, "c1");
    submit();
    for (let i = 0; i < 4; i++) await drive(w.ports, "c1");
    expect(w.names()).not.toContain("task.accept");
    expect(w.commands.find((command) => command.name === "review.reject")?.payload).toMatchObject({ comment: reason });
    expect(readRun(st.port, "c1")).toMatchObject({ state: "running", wait_reason: null });
  });

  it("временный отказ чтения дважды повторяется, третий предлагает повтор", async () => {
    survey();
    const w = world();
    w.files.plan = undefined;
    for (let i = 0; i < 3; i++) await drive(w.ports, "c1");
    submit();
    for (let i = 0; i < 4; i++) await drive(w.ports, "c1");
    expect(w.names()).not.toContain("task.accept");
    expect(w.files.read).toHaveLength(1);
    expect(readCards(st.port, "c1")[0]).toMatchObject({ wait_reason: null });
    const restarted = { ...w.ports, refusals: new Map() };
    w.wait(4_999);
    await drive(restarted, "c1");
    expect(w.files.read).toHaveLength(1);
    w.wait(1);
    await drive(restarted, "c1");
    expect(w.files.read).toHaveLength(2);
    w.wait(15_000);
    await drive(restarted, "c1");
    expect(w.files.read).toHaveLength(3);
    expect(readCards(st.port, "c1")[0]).toMatchObject({ wait_reason: "step_refused", wait_params: { code: "survey_unavailable" } });
  });

  it("опрос показывает файл и через семь дней ждёт того же ручного ответа", async () => {
    survey();
    const w = world();
    w.files.plan = { kind: "text", text: "Кто будет пользоваться продуктом?" };
    for (let i = 0; i < 3; i++) await drive(w.ports, "c1");
    submit();
    for (let i = 0; i < 4; i++) await drive(w.ports, "c1");
    const waiting = readRun(st.port, "c1");
    expect(waiting).toMatchObject({ state: "waiting_owner", wait_reason: "stage_ready", wait_params: {
      stageKey: "a", questionsPath: "docs/c1/questions.md", questions: "Кто будет пользоваться продуктом?",
    } });
    const commands = w.commands.length;
    await drive({ ...w.ports, now: () => 604_800_001 }, "c1");
    expect(readRun(st.port, "c1")).toEqual(waiting);
    expect(w.commands).toHaveLength(commands);
    expect(w.files.read).toHaveLength(1);
  });

  describe("проба проекта", () => {
    function trial(stageIndex = 4) {
      const by = { actor: "owner", now: 1 };
      const { definition } = newProjectPipeline(() => STAGE.roles[0]!.model);
      const selected = { ...definition, stages: [definition.stages[stageIndex]!, definition.stages[7]!] };
      run((tx) => {
        expect(saveVersion(tx, { id: "trial", name: "Проба проекта", definition: selected, base_version: 0 }, by)).toMatchObject({ ok: true });
        tx.run("UPDATE pipeline_run SET pipeline_id = 'trial' WHERE campaign_id = 'c1'");
      });
    }

    it("без отчёта проба возвращается без слияния", async () => {
      trial();
      const w = world();
      w.files.plan = { kind: "missing" };
      for (let i = 0; i < 3; i++) await drive(w.ports, "c1");
      submit();
      await drive(w.ports, "c1");
      expect(w.git).toEqual(["open"]);
      expect(w.commands.find((one) => one.name === "review.reject")?.payload).toMatchObject({
        comment: "Нет файла пробы: docs/imperium/c1/trial.md",
      });
    });

    it("отчёт, прочитанный до фиксации, должен попасть в сам коммит", async () => {
      trial();
      await withPipelineGit(async ({ repo, base, copyAt, branch }) => {
        const w = world();
        Object.assign(w.ports, { machine: async () => ({ hostId: "h1", repository: repo, head: base }), branch });
        for (let i = 0; i < 3; i++) await drive(w.ports, "c1");
        await copyAt(readCards(st.port, "c1")[0]!.task_id, "missing-trial-copy", "imperium/c1");
        w.files.plan = { kind: "text", text: "Не проверено: нет доступа\n" };
        submit();
        await drive(w.ports, "c1");
        expect(w.commands.find((one) => one.name === "review.reject")?.payload).toMatchObject({
          comment: "Нет файла пробы: docs/imperium/c1/trial.md",
        });
      });
    });

    it.each([
      [4, "docs/imperium/c1/trial.md", "Файл стадии не обновлён: docs/imperium/c1/trial.md"],
      [3, "docs/imperium/c1/compare.md", "Файл стадии не обновлён: docs/imperium/c1/compare.md"],
    ] as const)("унаследованный файл стадии %i не принимается повторно", async (stageIndex, path, comment) => {
      trial(stageIndex);
      await withPipelineGit(async ({ s, repo, base, copyAt, putFile, branch }) => {
        const w = world();
        Object.assign(w.ports, { machine: async () => ({ hostId: "h1", repository: repo, head: base }), branch });
        for (let i = 0; i < 3; i++) await drive(w.ports, "c1");
        const target = { hostId: "h1", repository: repo, request: "c1" };
        const before = await branch.put(target, path, "Итог о прежнем лидере\n", "Прежний круг", null);
        expect(before.ok).toBe(true);
        const task = readCards(st.port, "c1")[0]!.task_id;
        const copy = await copyAt(task, "inherited", "imperium/c1");
        putFile(copy, "docs/imperium/c1/notes.md", "Новая заметка без повторной пробы\n");
        submit();
        await drive(w.ports, "c1");
        expect(w.commands.find((one) => one.name === "review.reject")?.payload).toMatchObject({ comment });
        expect(await s.git(repo, "show", `imperium/c1:${path}`)).toBe("Итог о прежнем лидере");
        expect(await s.git(repo, "log", "-1", "--format=%s", "imperium/c1")).toBe("Прежний круг");
      });
    });

    it("в ветке и её истории остаются только материалы этой заявки", async () => {
      trial();
      await withPipelineGit(async ({ s, repo, base, copyAt, putFile, branch }) => {
        const w = world();
        Object.assign(w.ports, { machine: async () => ({ hostId: "h1", repository: repo, head: base }), branch });
        for (let i = 0; i < 3; i++) await drive(w.ports, "c1");
        const target = { hostId: "h1", repository: repo, request: "c1" };
        const path = "docs/imperium/c1/trial.md";
        expect(await branch.put(target, path, "Прежний лидер\n", "Прежняя проба", null)).toMatchObject({ ok: true });
        const task = readCards(st.port, "c1")[0]!.task_id;
        const copy = await copyAt(task, "trial-copy", "imperium/c1");
        putFile(copy, path, "Новый лидер, круг 2\nНе проверено: нет доступа\n");
        putFile(copy, "docs/imperium/other/trial.md", "чужая заявка\n");
        putFile(copy, "docs/imperium/c1/input.json", "{}\n");
        putFile(copy, "docs/imperium/c1/nested/report.md", "вложенный отчёт\n");
        putFile(copy, "docs/imperium/c1/scratch.py", "print(42)\n");
        putFile(copy, "sample.txt", "данные пробы\n");
        await s.git(copy, "add", "-A");
        const source = await s.commit(copy, "материалы и временные данные");
        const merged: unknown[] = [];
        const original = branch.merge;
        branch.merge = async (...args) => {
          const outcome = await original(...args);
          merged.push(outcome);
          return outcome;
        };
        submit();
        for (let i = 0; i < 3; i++) await drive(w.ports, "c1");
        expect(merged, JSON.stringify(merged)).toMatchObject([{ ok: true, value: { outcome: "merged" } }]);
        expect(await s.git(repo, "ls-tree", "-r", "--name-only", "imperium/c1")).toBe("docs/imperium/c1/input.json\ndocs/imperium/c1/request.md\ndocs/imperium/c1/trial.md\nf1.txt");
        expect(await s.git(repo, "show", "imperium/c1:docs/imperium/c1/trial.md")).toBe("Новый лидер, круг 2\nНе проверено: нет доступа");
        expect((await s.git(repo, "rev-list", "imperium/c1")).includes(source)).toBe(false);
        expect(await original(target, source, { discussion: { requiredFile: path } })).toMatchObject({
          ok: true, value: { outcome: "already" },
        });
        expect(s.read(`${copy}/docs/imperium/c1/nested/report.md`)).toBe("вложенный отчёт\n");
        expect(s.read(`${copy}/docs/imperium/c1/scratch.py`)).toBe("print(42)\n");
        expect(s.read(`${copy}/sample.txt`)).toBe("данные пробы\n");
      });
    });
  });

  describe("команды проверки", () => {
    it("команда Штаба проверяет поля brief.md до слияния предложения", async () => {
      const { definition } = newProjectPipeline(() => STAGE.roles[0]!.model);
      run((tx) => {
        const by = { actor: "owner", now: 1 };
        expect(saveVersion(tx, { id: "proposal", name: "Предложение проекта", definition: { ...definition, stages: definition.stages.slice(5) },
          base_version: 0 }, by)).toMatchObject({ ok: true });
        tx.run("UPDATE pipeline_run SET pipeline_id = 'proposal' WHERE campaign_id = 'c1'");
      });
      const w = world();
      for (let i = 0; i < 3; i++) await drive(w.ports, "c1");
      const proposal = readCards(st.port, "c1")[0]!;
      expect(proposal.commands).toHaveLength(1);
      expect(proposal.commands?.[0]).toContain("docs/imperium/c1/brief.md");
      expect(proposal.commands?.[0]).toContain("Отклонено:");
      w.checks.result = "fail";
      submit();
      for (let i = 0; i < 2; i++) {
        await drive(w.ports, "c1");
        await w.settle();
      }
      expect(w.commands.filter((one) => one.name === "check.run")).toHaveLength(1);
      expect(readCards(st.port, "c1")[0]).toMatchObject({ round: 2, returns: 1 });
      expect(w.git.filter((line) => line.startsWith("merge"))).toEqual([]);
    });
    const COMMANDS = { kind: "commands" as const };
    const QUALITY = { kind: "quality" as const, mode: "no-regression" as const, limits: { complexity: 10, functionLines: 80, fileLines: 600 }, byLanguage: {} };
    const TESTER = { kind: "agent" as const, role: "role-test", model: { provider_id: "claude-code", model_id: "claude-haiku-5-5" } };
    /** План из одной задачи принят; стадия исполнения проверяет названными шагами. */
    function staged(verify: readonly (typeof COMMANDS | typeof TESTER | typeof QUALITY)[], withArchitect = false, clientPlan = false) {
      run((tx) => {
        const by = { actor: "owner", now: 1 };
        const build = { ...STAGE, key: "build", kind: "fanout" as const, returns: 2, verify: [...verify] };
        const design = { ...STAGE, key: "arch", roles: [{ ...STAGE.roles[0]!, role: "imperium-architect" }] };
        const definition = { stages: [...(withArchitect ? [design] : []), { ...STAGE, key: "plan", kind: "plan" as const, produces: "docs/{run}/plan.json" }, build, DEFINITION.stages[1]!], limits: { cards: 10, runHours: 12 } };
        expect(saveVersion(tx, { id: "cmd", name: "Команды", definition, base_version: 0 }, by)).toMatchObject({ ok: true });
        tx.run("UPDATE pipeline_run SET pipeline_id = 'cmd' WHERE campaign_id = 'c1'");
        if (withArchitect) {
          tx.run("INSERT INTO task (id,campaign_id,project_id,title,phase,availability,created_at,updated_at,created_by) VALUES ('ta','c1','p1','Архитектура','accepted','runnable',1,1,'pipeline')");
          addCard(tx, { task_id: "ta", campaign_id: "c1", stage_key: "arch", kind: "work", plan_key: null, role: null, label: null,
            what: null, commands: null, subject_task_id: null, step: null, round: 1 }, by);
        }
        tx.run("INSERT INTO task (id, campaign_id, project_id, title, phase, availability, rev, created_at, updated_at, created_by) VALUES ('tp', 'c1', 'p1', 'план', 'accepted', 'runnable', 1, 1, 1, 'pipeline')");
        addCard(tx, { task_id: "tp", campaign_id: "c1", stage_key: "plan", kind: "work", plan_key: null, role: null, label: null, what: null, commands: null, subject_task_id: null, step: null, round: 1 }, by);
        const cards = clientPlan ? [
          { key: "a", title: "Клиент API", what: "Добавить повтор запроса в client.go", role: null, label: "Бэкенд", after: [], commands: ["go test"],
            estimate: { author: [600, 900, 1200], verify: [[110, 180, 280], [180, 360, 540], [240, 420, 600]], finish: [10, 20, 40] } },
          { key: "b", title: "Панель состояния", what: "Показать статус запроса", role: null, label: "Интерфейс", after: ["a"], commands: ["npm test"],
            estimate: { author: [360, 600, 900], verify: [[60, 110, 150], [120, 160, 280], [100, 160, 220]], finish: [10, 20, 30] } },
        ] : [{ key: "a", title: "Модель", what: "Сделать", role: null, label: null, after: [], commands: ["go test"] }];
        patchCard(tx, "tp", { plan: { ok: true, cards }, plan_round: 1 }, by);
      });
    }
    const built = () => readCards(st.port, "c1").find((card) => card.stage_key === "build" && card.kind === "work")!;
    const checksOf = () => all<{ step: number; round: number; outcome: string | null; commit: string; run: string | null }>("SELECT step, round, outcome, commit_sha AS \"commit\", run_id AS run FROM pipeline_check ORDER BY step, round");
    const tick = async (w: ReturnType<typeof world>) => {
      await drive(w.ports, "c1");
      await w.settle();
    };
    /** Карточка исполнения сдана. */
    async function handedIn(w: ReturnType<typeof world>) {
      for (const _tick of [1, 2, 3]) await tick(w);
      submit();
    }

    const newSchemeLink = { kind: "graph", before: [], added: [], after: [{ from: "web.go", to: "core/main.go", line: 29 }] } as const;

    function schemeReport(task: string, seq: number, reason: string | null) {
      const attempt = st.port.get<{ id: string }>("SELECT current_attempt_id AS id FROM task WHERE id=?", [task])!.id;
      const payload = JSON.stringify({ task_id: task, attempt_id: attempt, result: reason ? "pass" : "fail",
        ...(reason ? { architectureReason: reason } : { summary: "Перенеси вызов в ядро" }) });
      exec(`INSERT INTO event (id,origin_node_id,origin_seq,source_ts,received_ts,confidence,action,result,payload_json,created_at,updated_at,created_by)
        VALUES (?,'n1',?,1,1,'reported','result.report','ok',?,1,1,'test')`, [`scheme-${seq}`, seq, payload]);
    }

    it("лишняя связь после команд даёт возврат с координатой до ревью, даже после перезапуска", async () => {
      staged([COMMANDS, TESTER]);
      seedCheckScheme();
      const w = world();
      const scan = vi.fn(async () => newSchemeLink);
      Object.assign(w.ports, { schemeGraph: scan });
      await handedIn(w);
      await tick(w);
      await tick(w);
      const reloaded = { ...w, ports: { ...w.ports, running: new Set<string>(), refusals: new Map() } };
      await tick(reloaded);
      expect(scan).toHaveBeenCalledOnce();
      expect(readCards(st.port, "c1").filter(card => card.kind === "verify")).toEqual([]);
      expect(built()).toMatchObject({ round: 2, returns: 1, return_cause: { reason: "scheme" } });
      expect(w.commands.find(command => command.name === "review.reject")?.payload).toMatchObject({
        comment: "Убери лишнюю связь или обоснуй её в поле architectureReason отчёта.\nСверка архитектурной схемы выявила новые связи:\nweb.go:29 — web → core (нет направления)",
      });
    });

    it.each([
      ["web/new.go", "web/new.go:29 — web → core (нет направления)"],
      ["web/extra/deeper/new.go", "web/extra/deeper/new.go:29 — web → core (нет направления)"],
    ])("возвращает лишний импорт нового файла %s в однозначной папке", async (path, line) => {
      staged([COMMANDS, TESTER]);
      seedCheckScheme();
      const w = world();
      Object.assign(w.ports, { schemeGraph: async () => ({ kind: "graph", before: [], added: [path],
        after: [{ from: path, to: "core/main.go", line: 29 }] }) });
      await handedIn(w);
      for (let i = 0; i < 4; i++) await tick(w);
      expect(built()).toMatchObject({ round: 2, returns: 1, return_cause: { reason: "scheme" } });
      expect(w.commands.find(command => command.name === "review.reject")?.payload).toMatchObject({ comment:
        `Убери лишнюю связь или обоснуй её в поле architectureReason отчёта.\nСверка архитектурной схемы выявила новые связи:\n${line}`,
      });
    });

    it.each([
      ["mixed/new.go", { count: 1, paths: ["mixed/new.go"] }],
      ["root.go", { count: 1, paths: ["root.go"] }],
    ])("сохраняет непроверенный файл %s и принимает карточку", async (path, unchecked) => {
      staged([COMMANDS]);
      seedCheckScheme();
      const w = world();
      Object.assign(w.ports, { schemeGraph: async () => ({ kind: "graph", before: [], after: [], added: [path] }) });
      await handedIn(w);
      for (let i = 0; i < 7; i++) await tick(w);
      expect(state().cards).toContain("work:build:accepted");
      expect(cardScheme(st.port, built())?.outcome).toEqual({ kind: "passed", unchecked });
    });

    it("у идущей при обновлении заявки прошлые карточки проходят прежним порядком", async () => {
      staged([COMMANDS, TESTER]);
      seedCheckScheme();
      const w = world();
      w.ports.branch.open = async () => ({ ok: true, value: { branch: "imperium/c1", head: ORIGINAL, created: false } });
      const graph = vi.fn(async () => newSchemeLink);
      Object.assign(w.ports, { schemeGraph: graph });
      await handedIn(w);
      for (let i = 0; i < 3; i++) await tick(w);
      expect(graph).not.toHaveBeenCalled();
      expect(readCards(st.port, "c1").filter(card => card.kind === "verify").map(card => card.role)).toEqual(["role-test"]);
      expect(built().round).toBe(1);
    });

    it("одно обоснование заводит одну карточку архитектора, даже после возврата автора", async () => {
      staged([COMMANDS], true);
      seedCheckScheme();
      const w = world();
      Object.assign(w.ports, { schemeGraph: async () => newSchemeLink });
      const command = w.ports.command;
      w.ports.command = async request => {
        const reply = await command(request);
        if (reply.ok && request.name === "review.reject") exec("UPDATE task SET phase='work' WHERE id=?", [request.scope.task!]);
        return reply;
      };
      await handedIn(w);
      schemeReport(built().task_id, 101, "Нужен общий расчёт");
      for (let i = 0; i < 5; i++) await tick(w);
      const advice = readCards(st.port, "c1").filter(card => card.kind === "verify");
      expect(advice).toHaveLength(1);
      expect(advice[0]).toMatchObject({ role: "imperium-architect", step: -1 });
      schemeReport(advice[0]!.task_id, 102, null);
      for (let i = 0; i < 5; i++) await tick(w);
      expect(built().round).toBe(2);
      schemeReport(built().task_id, 103, "Нужен  общий расчёт");
      submit();
      for (let i = 0; i < 4; i++) await tick(w);
      expect(readCards(st.port, "c1").filter(card => card.kind === "verify")).toHaveLength(1);
      expect(built().round).toBe(3);
    });

    it("исчезновение профиля архитектора при назначении возвращает карточку исполнителю", async () => {
      staged([COMMANDS], true);
      seedCheckScheme();
      const w = world();
      let available = true;
      Object.assign(w.ports, { schemeGraph: async () => newSchemeLink,
        profile: (_reader: unknown, role: { role: string }) => available || role.role !== "imperium-architect" ? "pr1" : undefined,
      });
      await handedIn(w);
      schemeReport(built().task_id, 101, "Нужен общий расчёт");
      for (let i = 0; i < 3; i++) await tick(w);
      expect(readCards(st.port, "c1").filter(card => card.step === -1)).toHaveLength(1);
      available = false;
      for (let i = 0; i < 2; i++) await tick(w);
      expect(built()).toMatchObject({ round: 2, returns: 1, wait_reason: null, return_cause: { reason: "scheme" } });
      expect(w.commands.find(command => command.name === "review.reject")?.payload).toMatchObject({
        comment: "Архитектор недоступен.\nУбери лишнюю связь.\nСверка архитектурной схемы выявила новые связи:\nweb.go:29 — web → core (нет направления)",
      });
    });

    it.each([[0, 2, 1, null], [2, 1, 2, "returns_exceeded"]] as const)("без архитектора учитывает число возвратов %i", async (used, round, returns, waitReason) => {
      staged([COMMANDS]);
      seedCheckScheme();
      const w = world();
      Object.assign(w.ports, { schemeGraph: async () => newSchemeLink });
      await handedIn(w);
      exec("UPDATE pipeline_card SET returns=? WHERE task_id=?", [used, built().task_id]);
      schemeReport(built().task_id, 101, "Нужен общий расчёт");
      for (let i = 0; i < 3; i++) await tick(w);
      expect(built()).toMatchObject({ round, returns, wait_reason: waitReason });
      expect(readCards(st.port, "c1").filter(card => card.step === -1)).toEqual([]);
    });

    it("карточка архитектора и отметка обоснования переживают сбой записи вместе", async () => {
      staged([COMMANDS], true);
      seedCheckScheme();
      const w = world();
      Object.assign(w.ports, { schemeGraph: async () => newSchemeLink });
      await handedIn(w);
      schemeReport(built().task_id, 101, "Нужен общий расчёт");
      exec(`CREATE TRIGGER refused_scheme_advice BEFORE INSERT ON meta WHEN NEW.key GLOB 'pipeline:scheme-advice:*'
        BEGIN SELECT RAISE(ABORT, 'сбой отметки обоснования'); END`);
      for (let i = 0; i < 3; i++) await tick(w);
      expect(w.errors.map(String).join(" ")).toContain("сбой отметки обоснования");
      expect(readCards(st.port, "c1").filter(card => card.step === -1)).toEqual([]);
      exec("DROP TRIGGER refused_scheme_advice");
      w.wait(60_000);
      for (let i = 0; i < 3; i++) await tick(w);
      expect(readCards(st.port, "c1").filter(card => card.step === -1)).toHaveLength(1);
      expect(all("SELECT key FROM meta WHERE key GLOB 'pipeline:scheme-advice:*'")).toHaveLength(1);
    });

    const finding = (path: string, kind: QualityFinding["kind"], metric: QualityFinding["metric"] = "complexity"): QualityFinding => ({
      id: path, path, kind, metric, line: 7, symbol: null, value: 15, limit: 10, base: null,
    });

    function savedQuality(findings: QualityFinding[], outcome: "fail" | "pass") {
      const { task_id } = built();
      const key = { task_id, round: 1, step: 0 };
      const report: QualityReport = {
        base: "a".repeat(40), head: "b".repeat(40), mode: "no-regression", policy: "pipeline", findings, measured: [], unmeasured: [],
      };
      run((tx) => {
        patchCard(tx, task_id, { head_commit: report.head }, { actor: "pipeline", now: 1 });
        startCheck(tx, { ...key, run_id: null, commit_sha: report.head }, { actor: "pipeline", now: 1 });
        saveQualityResult(tx, key, 1, { outcome, blocked: outcome === "fail" ? ["logic.ts"] : [], report }, 2);
      });
      return key;
    }

    it("хранит до 500 находок качества, сохраняя блокирующую и общее число из 4000", async () => {
      staged([QUALITY]);
      const w = world();
      await handedIn(w);
      const old = Array.from({ length: 3999 }, (_, i) => finding(`i18n/key${i}`, "debt", "i18n"));
      const key = savedQuality([...old, finding("logic.ts", "new", "i18n")], "fail");
      const report = readQuality(st.port, key.task_id, key.round, key.step);
      expect(report?.findings).toHaveLength(500);
      expect(report).toMatchObject({ findingsTotal: 4000, blocked: ["logic.ts"] });
      expect(report?.findings.map(({ path }) => path)).toContain("logic.ts");
    });

    it.each([false, true])("отказы записи возврата качества не продвигают круг, перезапуск %s", async (restart) => {
      staged([QUALITY]);
      const w = world();
      await handedIn(w);
      const key = savedQuality([finding("logic.ts", "new")], "fail");
      const real = w.ports.command;
      w.ports.command = async (command) => {
        if (command.name !== "review.reject") return real(command);
        w.commands.push(command);
        return { ok: false, code: "attempt_still_open" };
      };
      const step = async (ports: DriverPorts) => {
        w.wait(60_000);
        await drive(ports, "c1");
      };
      await step(w.ports);
      await drive(w.ports, "c1");
      expect(w.names().filter((name) => name === "review.reject")).toHaveLength(1);
      const ports = restart ? { ...w.ports, refusals: new Map(), running: new Set<string>() } : w.ports;
      await step(ports);
      expect(built()).toMatchObject({ round: 1, returns: 0, return_cause: null, wait_reason: null });
      expect(readQuality(st.port, key.task_id, 1, 0)?.returned).toBeUndefined();
      expect(priorQualityReturns(st.port, { ...key, round: 3 })).toEqual([]);
      if (restart) await step(ports);
      await step(ports);
      expect(built()).toMatchObject({ round: 1, returns: 0, asked_round: 1, wait_reason: "step_refused", wait_params: { code: "attempt_still_open" } });
      expect(w.names().filter((name) => name === "review.reject")).toHaveLength(restart ? 4 : 3);
      expect(w.names().filter((name) => name === "attempt.start")).toHaveLength(1);
      expect(w.names()).not.toContain("task.accept");
      expect(state().cards).toEqual(["work:plan:accepted", "work:build:review"]);
    });

    it.each([
      [17, "- size-16.ts:7 — строк в файле 15, предел 10"],
      [20, "- Не уместилось замечаний: 4"],
    ])("поручение ревьюера сначала называет waived и новые нарушения, замечаний о размере %i", async (count, last) => {
      staged([QUALITY, TESTER]);
      const w = world();
      await handedIn(w);
      savedQuality([
        ...Array.from({ length: count }, (_, i) => finding(`size-${i}.ts`, "remark", "file_lines")),
        finding("new.ts", "new"), finding("warn.ts", "waived"), finding("grown.ts", "grown"),
        // Прежний долг ревьюеру не поручается и в счёт неуместившихся не идёт.
        ...Array.from({ length: 20 }, (_, i) => finding(`old-${i}.ts`, "debt")),
      ], "pass");
      await tick(w);
      const review = readCards(st.port, "c1").find((card) => card.kind === "verify")!;
      const note = qualityReviewNote(st.port, review, built(), { ...STAGE, verify: [QUALITY, TESTER] });
      const [heading, ...lines] = note?.split("\n") ?? [];
      expect(heading).toBe("Замечания качества");
      expect(lines).toHaveLength(20);
      expect(lines.slice(0, 4)).toEqual([
        "- warn.ts:7 — сложность 15, предел 10 — автор дважды не устранил. Ложная тревога — прими, иначе верни с замечанием.",
        "- new.ts:7 — сложность 15, предел 10",
        "- grown.ts:7 — сложность 15, предел 10",
        "- size-0.ts:7 — строк в файле 15, предел 10",
      ]);
      expect(lines.at(-1)).toBe(last);
    });

    it("шаг качества без исполнителя: отказ шага, на третий — вопрос по карточке, а не молчание", async () => {
      staged([QUALITY]);
      const w = world();
      await handedIn(w);
      for (const _tick of [1, 2]) {
        await tick(w);
        expect(built()!.wait_reason).toBeNull();
        w.wait(60_000);
      }
      await tick(w);
      expect(built()).toMatchObject({ wait_reason: "step_refused", wait_params: { code: "quality_unavailable" } });
      expect([checksOf(), w.names().filter((name) => name === "check.run")]).toEqual([[], []]);
    });

    const failingQuality = () => ({
      allowed: () => true,
      measure: async () => ({ ok: false as const, error: adapterError("AdapterRejected", "Измеритель недоступен") }),
      decide: () => { throw new Error("Нет измерений"); },
    });

    it("сбой измерителя оставляет пустой исход; после третьего продолжает с пометкой для ревьюера", async () => {
      staged([QUALITY, TESTER]);
      const base = world();
      const w = { ...base, ports: { ...base.ports, quality: failingQuality() } };
      await handedIn(w);
      for (const _tick of [1, 2]) {
        await tick(w);
        expect([built().wait_reason, checksOf()[0]?.outcome]).toEqual([null, null]);
        w.wait(60_000);
      }
      await tick(w);
      await tick(w);
      expect(built()).toMatchObject({ round: 1, returns: 0, wait_reason: null });
      expect(readQuality(st.port, built().task_id, 1, 0)).toMatchObject({ status: "unmeasured", base: null });
      const review = readCards(st.port, "c1").find((card) => card.kind === "verify")!;
      expect(qualityReviewNote(st.port, review, built(), { ...STAGE, verify: [QUALITY, TESTER] }))
        .toContain("Качество не измерено");
    });

    it("ревью качества: отказы подготовки не расходуют три попытки измерителя", async () => {
      staged([QUALITY, TESTER]);
      const base = world();
      const faulty = failingQuality();
      let prepared = true;
      let measured = 0;
      const w = { ...base, ports: { ...base.ports, quality: {
        ...faulty, allowed: () => prepared,
        measure: async () => { measured += 1; return faulty.measure(); },
      } } };
      await handedIn(w);
      prepared = false;
      for (const _tick of [1, 2]) {
        await tick(w);
        w.wait(60_000);
      }
      expect([measured, checksOf()]).toEqual([0, []]);
      prepared = true;
      for (const _tick of [1, 2]) {
        await tick(w);
        expect([measured, checksOf()[0]?.outcome, built().wait_reason]).toEqual([_tick, null, null]);
        w.wait(60_000);
      }
      await tick(w);
      expect(measured).toBe(3);
      expect(readQuality(st.port, built().task_id, 1)?.status).toBe("unmeasured");
    });

    function gapQuality(reason: "unsupported_language" | "timeout" | "parse_error"): NonNullable<DriverPorts["quality"]> {
      const unsupported = reason === "unsupported_language";
      const path = unsupported ? "src/model.rs" : "src/model.ts";
      const language = unsupported ? "rust" : "typescript";
      return {
        allowed: () => true,
        measure: async (_project: string, input: { head: string }) => ({ ok: true as const, value: {
          base: "a".repeat(40), head: input.head, policy: null, changed: [{ path, previous: null, status: "A" }],
          files: [{ path, language, isTest: false, isNew: true, base: null, head: { lines: 2, symbols: null } }],
          unmeasured: [{ path, language, metric: "complexity", reason }, { path, language, metric: "function_lines", reason }],
        } satisfies QualityMeasure }),
        decide: (step, input) => ({
          outcome: reason === "parse_error" ? "fail" : "unmeasured", blocked: [], retry: reason === "timeout",
          report: { base: input.base, head: input.head, mode: step.mode, policy: "pipeline", findings: [], measured: [], unmeasuredFiles: 1,
            unmeasured: input.unmeasured.map(({ language, metric, reason }) => ({ language, metric, reason, files: 1 })),
            ...(reason === "parse_error" ? { syntaxErrors: ["src/model.ts"] } : {}),
          },
        }),
      };
    }

    it("частичный таймаут повторяется, переживает перезапуск, затем сохраняет причину без вопроса", async () => {
      staged([QUALITY, TESTER]);
      const base = world();
      const w = { ...base, ports: { ...base.ports, quality: gapQuality("timeout") } };
      await handedIn(w);
      await tick(w);
      expect(checksOf()[0]?.outcome).toBeNull();
      const restarted = { ...w, ports: { ...w.ports, refusals: new Map(), running: new Set<string>() } };
      w.wait(60_000);
      await tick(restarted);
      expect(checksOf()[0]?.outcome).toBeNull();
      w.wait(60_000);
      await tick(restarted);
      await tick(restarted);
      expect(built()).toMatchObject({ round: 1, returns: 0, wait_reason: null });
      expect(readQuality(st.port, built().task_id, 1)).toMatchObject({
        status: "unmeasured", unmeasuredFiles: 1,
        unmeasured: [
          { language: "typescript", metric: "complexity", files: 1, reason: "timeout" },
          { language: "typescript", metric: "function_lines", files: 1, reason: "timeout" },
        ],
      });
      expect(readCards(st.port, "c1").filter((card) => card.kind === "verify")).toHaveLength(1);
    });

    it("неполный замер переводов удерживает следующий шаг до успешного повтора", async () => {
      staged([COMMANDS, QUALITY, TESTER], false, true);
      const base = world();
      let readable = false;
      let available = true;
      const attempt = gapQuality("timeout");
      const measure: NonNullable<DriverPorts["quality"]>["measure"] = (project, input) => available
        ? attempt.measure(project, input)
        : Promise.resolve({ ok: false, error: adapterError("AdapterRejected", "Недоступно") });
      const decide: NonNullable<DriverPorts["quality"]>["decide"] = (step, input) => ({
        outcome: readable ? "pass" : "unmeasured", blocked: [], retry: !readable,
        report: { base: input.base, head: input.head, mode: step.mode, policy: "repository", findings: [], measured: [],
          unmeasured: readable ? [] : [{ language: "other", metric: "i18n", reason: "catalog_missing", location: "i18n/en.json", files: 1 }] },
      });
      const w = { ...base, ports: { ...base.ports, quality: { ...attempt, measure, decide } } };
      await handedIn(w);
      for (const _try of [1, 2, 3]) {
        w.wait(60_000);
        await tick(w);
        available = false;
        w.ports.refusals.clear();
      }
      await tick(w);
      const { task_id } = built();
      expect(checksOf()[0]?.outcome).toBeNull();
      expect(readQuality(st.port, task_id, 1)).toMatchObject({
        status: "unmeasured", unmeasured: [{ metric: "i18n", reason: "catalog_missing", location: "i18n/en.json" }],
      });
      expect(built()).toMatchObject({ round: 1, returns: 0, wait_reason: "step_refused", wait_params: { code: "quality_measure_failed" } });
      expect(readCards(st.port, "c1").filter((card) => card.kind === "verify")).toHaveLength(0);
      expect(w.names()).not.toContain("check.run");
      w.ports.refusals.clear();
      run((tx) => {
        const by = { actor: "owner", now: w.ports.now() };
        expect(pipelineRunsPort.answer(tx, "c1", task_id, null)).toEqual({ ok: true, actions: [{ kind: "unmark", task_id }] });
        pipelineRunsPort.markCard(tx, { kind: "unmark", task_id }, by);
        pipelineRunsPort.answered(tx, "c1", by);
      });
      available = true;
      readable = true;
      await tick(w);
      await tick(w);
      await tick(w);
      expect(checksOf()).toMatchObject([{ step: 0, outcome: "pass" }, { step: 1, outcome: "pass" }]);
      expect(w.names().filter(name => name === "check.run")).toEqual(["check.run"]);
      expect(readCards(st.port, "c1").filter((card) => card.kind === "verify")).toHaveLength(1);
      exec("UPDATE pipeline_check SET report_json = ? WHERE task_id = ? AND round = 1 AND step = 0", ['{"failed":[]}', task_id]);
      expect(readQuality(st.port, task_id, 1)).toMatchObject({ mode: "no-regression", unmeasured: [] });
    });

    it("неподдерживаемый язык выпускает к ревью без повтора", async () => {
      staged([QUALITY, TESTER]);
      const base = world();
      const w = { ...base, ports: { ...base.ports, quality: gapQuality("unsupported_language") } };
      await handedIn(w);
      await tick(w);
      await tick(w);
      expect(readQuality(st.port, built().task_id, 1)).toMatchObject({
        status: "unmeasured", unmeasuredFiles: 1,
        unmeasured: [
          { language: "rust", metric: "complexity", files: 1, reason: "unsupported_language" },
          { language: "rust", metric: "function_lines", files: 1, reason: "unsupported_language" },
        ],
      });
      expect(readCards(st.port, "c1").filter((card) => card.kind === "verify")).toHaveLength(1);
    });

    it.each(["новый запуск", "возобновление со старыми результатами"] as const)(
      "неподдерживаемый язык с командами: %s до приёмки без возврата", async scenario => {
        staged([COMMANDS, QUALITY, TESTER], false, true);
        exec("INSERT OR IGNORE INTO project(id,name,created_at,updated_at,created_by) VALUES ('p1','Клиент API',1,1,'seed')");
        const base = world();
        const quality = gapQuality("unsupported_language");
        const measure = vi.fn(quality.measure);
        const w = { ...base, ports: { ...base.ports, quality: { ...quality, measure } } };
        await handedIn(w);
        const taskId = built().task_id;
        const head = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
        if (scenario === "возобновление со старыми результатами") {
          run(tx => {
            const by = { actor: "pipeline", now: 500 };
            patchCard(tx, taskId, { head_commit: head, head_branch: "br-client" }, by);
            const commands = { task_id: taskId, step: 0, round: 1 };
            startCheck(tx, { ...commands, commit_sha: head, run_id: null }, by);
            finishCheck(tx, { ...commands, outcome: "pass" }, { ...by, now: 600 });
            const check = { task_id: taskId, step: 1, round: 1 };
            startCheck(tx, { ...check, commit_sha: head, run_id: null }, { ...by, now: 700 });
            saveQualityResult(tx, check, 700, { outcome: "unmeasured", blocked: [], report: {
              base: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", head, mode: "no-regression", policy: "pipeline",
              findings: [], measured: [], unmeasuredFiles: 1,
              unmeasured: [{ language: "rust", metric: "complexity", files: 1, reason: "unsupported_language" }],
            } }, 800);
          });
        } else {
          await tick(w);
          expect(w.names()).not.toContain("check.run");
          expect(checksOf()).toMatchObject([{ step: 1, round: 1, outcome: "fail" }]);
          await tick(w);
        }
        expect(checksOf()).toMatchObject([{ step: 0, outcome: "pass" }, { step: 1, outcome: "fail" }]);
        expect(readQuality(st.port, taskId, 1, 1)).toMatchObject({
          status: "unmeasured", unmeasuredFiles: 1,
          unmeasured: expect.arrayContaining([{ language: "rust", metric: "complexity", reason: "unsupported_language", files: 1 }]),
        });
        await tick(w);
        await tick(w);
        const review = readCards(st.port, "c1").find(card => card.subject_task_id === taskId && card.kind === "verify")!;
        expect(w.commands.some(command => command.name === "attempt.start" && command.scope.task === review.task_id)).toBe(true);
        run(tx => patchCard(tx, review.task_id, { verdict: "pass", verdict_at: 1_000 }, { actor: "pipeline", now: 1_000 }));

        for (const _tick of [1, 2, 3]) await tick(w);
        expect(w.commands.filter(command => command.name === "task.accept" && command.scope.task === taskId)).toHaveLength(1);
        expect(w.errors.map(String)).toEqual([]);
        expect(st.port.get("SELECT phase FROM task WHERE id=?", [taskId])).toEqual({ phase: "accepted" });
        expect(built()).toMatchObject({ round: 1, returns: 0, wait_reason: null });
        expect(w.names()).not.toContain("review.reject");
        if (scenario === "новый запуск") {
          expect(measure).toHaveBeenCalledOnce();
          expect(w.names().filter(name => name === "check.run")).toEqual(["check.run"]);
        } else {
          expect(measure).not.toHaveBeenCalled();
          expect(w.names()).not.toContain("check.run");
        }
      },
    );

    it("синтаксическая ошибка возвращает автору путь до команд и ревью даже при прежнем порядке стадии", async () => {
      staged([COMMANDS, QUALITY, TESTER], false, true);
      const base = world();
      const w = { ...base, ports: { ...base.ports, quality: gapQuality("parse_error") } };
      await handedIn(w);
      await tick(w);
      await tick(w);
      expect(w.commands.find((command) => command.name === "review.reject")).toMatchObject({
        payload: { comment: "Проверка качества не пройдена: src/model.ts — ошибка разбора" },
      });
      expect(w.names()).not.toContain("check.run");
      expect(readCards(st.port, "c1").filter(card => card.kind === "verify")).toEqual([]);
      expect(built()).toMatchObject({ round: 2, returns: 1 });
    });

    it("пауза при фиксации вершины откладывает запуск измерения", async () => {
      staged([QUALITY]);
      const base = world();
      const branch = { ...base.ports.branch, commit: async (...args: Parameters<DriverPorts["branch"]["commit"]>) => {
        exec("UPDATE pipeline_run SET state = 'paused' WHERE campaign_id = 'c1'");
        return base.ports.branch.commit(...args);
      } };
      const w = { ...base, ports: { ...base.ports, branch, quality: failingQuality() } };
      await handedIn(w);
      await tick(w);
      expect(readRun(st.port, "c1")?.state).toBe("paused");
      expect(checksOf()).toEqual([]);
    });

    it("вершина записана до запуска; прошли — карточка вливается и принимается", async () => {
      staged([COMMANDS]);
      const w = world();
      await handedIn(w);
      await tick(w);
      expect(checksOf()).toEqual([{ step: 0, round: 1, outcome: "pass", commit: "b".repeat(40), run: expect.stringMatching(/^run-/) }]);
      for (const _tick of [1, 2, 3]) await tick(w);
      expect(w.names().filter((name) => name === "check.run")).toHaveLength(1);
      expect(w.git.filter((step) => step.startsWith("merge"))).toEqual(["merge bbbb"]);
    });

    it("не прошли — возврат автору с командой и хвостом вывода", async () => {
      staged([COMMANDS]);
      const w = world();
      w.checks.result = "fail";
      await handedIn(w);
      await tick(w);
      await tick(w);
      expect(w.commands.find((command) => command.name === "review.reject")!.payload).toEqual({
        comment: "Команды проверки не прошли: go test\nFAIL TestList", pipeline_return: { round: 1, cause: { reason: "commands", step: 0 } },
      });
      expect(built()).toMatchObject({ round: 2, returns: 1 });
    });

    const REVIEWER = { ...TESTER, role: "role-review", model: { ...TESTER.model, model_id: "claude-opus-5-5" } };

    function recordPreviousChecks(w: ReturnType<typeof world>, old: string[], fresh: string[] = []) {
      w.checks.result = "fail";
      w.checks.reason = "command_failed";
      w.checks.complete = true;
      const command = w.ports.command;
      w.ports.command = async input => {
        const response = await command(input);
        if (input.name === "check.run" && response.ok) {
          const id = response.refs.find(ref => ref.type === "check_run")!.id;
          exec(`INSERT INTO event (id,origin_node_id,origin_seq,source_ts,received_ts,confidence,action,command_id,result,payload_json,created_at,updated_at,created_by)
            VALUES (?,'n1',?,1,1,'observed','check.run',?,'ok',?,1,1,'test')`, [`proof-${id}`, 800 + w.checks.runs, input.commandId, JSON.stringify({
            run_id: id, previous_failures: [{ confirmed: true, criterionId: "k1", command: "go test", base: ORIGINAL, tool: "go test",
              old, fresh }],
          })]);
        }
        return response;
      };
    }

    it.each([false, true])("сверка прежних тестов на текущем круге, новый тест: %s", async mixed => {
      staged([COMMANDS, REVIEWER, TESTER], false, true);
      const w = world();
      recordPreviousChecks(w, ["client > TestList"], mixed ? ["client > TestRetry"] : []);
      await handedIn(w);
      await tick(w);
      await tick(w);
      expect(w.errors.map(String)).toEqual([]);
      expect(checksOf()[0]).toMatchObject({ step: 0, round: 1, outcome: "fail" });
      if (mixed) {
        expect(built()).toMatchObject({ round: 2, returns: 1 });
        expect(w.commands.find(one => one.name === "review.reject")?.payload).toMatchObject({
          comment: "Команды проверки не прошли: go test\nclient > TestRetry\n\nПадало до этой карточки:\nclient > TestList",
        });
        return;
      }
      const review = readCards(st.port, "c1").find(card => card.role === "role-review")!;
      const brief = readStageBrief(st.port, review.task_id);
      expect(brief?.instructions).toContain("Падало до этой карточки\n- go test: client > TestList");
      expect(brief?.rules).toContain("Если исправить эти тесты входит в задачу карточки, верни её автору с замечанием.");
      expect(built()).toMatchObject({ round: 1, returns: 0, wait_reason: null });
      expect(w.names()).not.toContain("review.reject");
    });

    it("55 длинных имён прежних падений возвращают карточку до ревью", async () => {
      staged([COMMANDS, REVIEWER, TESTER], false, true);
      const w = world();
      const names = Array.from({ length: 55 }, (_, i) => `client.test/transport > TestRetry${i}`.padEnd(105, "x"));
      recordPreviousChecks(w, names);
      await handedIn(w);
      await tick(w);
      await tick(w);
      expect(built()).toMatchObject({ round: 2, returns: 1 });
      expect(readCards(st.port, "c1").filter(card => card.kind === "verify")).toEqual([]);
      expect(w.commands.find(one => one.name === "review.reject")?.payload).toMatchObject({
        comment: "Список прежних падений целиком не помещается в поручение проверяющему. Команда считается непройденной.",
      });
    });

    it("вопрос без специалиста объясняет, что новой вершине нужно ревью прежних падений", async () => {
      staged([COMMANDS, REVIEWER, TESTER, COMMANDS], false, true);
      const w = world();
      recordPreviousChecks(w, ["client > TestList"]);
      w.ports.branch.commit = async (_target, path) => ({ ok: true, value: {
        outcome: "committed", head: (path.endsWith(`thread-${built().task_id}`) ? "b" : "d").repeat(40),
      } });
      await handedIn(w);
      const id = built().task_id;
      run(tx => patchCard(tx, id, { returns: 2 }, { actor: "pipeline", now: 1 }));
      const attempt = st.port.get<{ id: string }>("SELECT current_attempt_id AS id FROM task WHERE id=?", [id])!.id;
      exec(`INSERT INTO event (id,origin_node_id,origin_seq,source_ts,received_ts,confidence,action,result,payload_json,created_at,updated_at,created_by)
        VALUES ('api-report','n1',899,1,1,'reported','result.report','ok',?,1,1,'test')`,
      [JSON.stringify({ task_id: id, attempt_id: attempt, result: "pass", summary: "Добавил повтор запроса" })]);
      for (let turn = 0; turn < 12; turn++) {
        await tick(w);
        exec("UPDATE pipeline_card SET verdict='pass', verdict_at=1, reviewed_head=? WHERE kind='verify' AND verdict IS NULL AND task_id IN (SELECT id FROM task WHERE phase='work')", ["b".repeat(40)]);
      }
      expect(built()).toMatchObject({ head_commit: "dddddddddddddddddddddddddddddddddddddddd", wait_reason: "returns_exceeded", wait_params: {
        cause: "commands", detail: "Прежние падения нужно разобрать на ревью этой версии карточки.", authorReport: "Добавил повтор запроса",
      } });
      expect(built().wait_params).not.toHaveProperty("specialist");
      expect(w.git.filter(line => line.startsWith("merge"))).toEqual([]);
    });

    it("после лимита возвратов отделяет провал команды от отчёта автора", async () => {
      staged([COMMANDS]);
      const w = world();
      w.checks.result = "fail";
      await handedIn(w);
      const id = built().task_id;
      run(tx => patchCard(tx, id, { returns: 2 }, { actor: "pipeline", now: 1 }));
      const attempt = st.port.get<{ id: string }>("SELECT current_attempt_id AS id FROM task WHERE id=?", [id])!.id;
      exec(`INSERT INTO event (id,origin_node_id,origin_seq,source_ts,received_ts,confidence,action,result,payload_json,created_at,updated_at,created_by)
        VALUES ('api-report','n1',801,1,1,'reported','result.report','ok',?,1,1,'test')`,
      [JSON.stringify({ task_id: id, attempt_id: attempt, result: "pass", summary: "а".repeat(500) + "Служебное продолжение отчёта" })]);
      await tick(w);
      await tick(w);
      expect(built().wait_reason).toBe("returns_exceeded");
      expect(built().wait_params).toEqual({
        cause: "commands", step: 0, detail: "go test\nFAIL TestList", authorReport: "а".repeat(500),
      });
    });

    it("нет программы — вопрос на карточке с её командой, один раз", async () => {
      staged([COMMANDS]);
      const w = world();
      Object.assign(w.checks, { result: "inconclusive", reason: "command_missing" });
      await handedIn(w);
      for (const _tick of [1, 2, 3]) await tick(w);
      expect(built()).toMatchObject({ asked_round: 1, wait_reason: "command_unavailable", wait_params: { command: "go test" }, returns: 0 });
      expect(w.names().filter((name) => name === "check.run")).toHaveLength(1);
    });

    it("в копии изменены файлы — возврат автору в общем пределе, владельца не спрашивают", async () => {
      staged([COMMANDS]);
      const w = world();
      Object.assign(w.checks, { result: "inconclusive", reason: "copy_changed" });
      await handedIn(w);
      await tick(w);
      expect(w.commands.find((command) => command.name === "review.reject")!.payload).toEqual({
        comment: "После сдачи изменены файлы", pipeline_return: { round: 1, cause: { reason: "commit", kind: "copy_changed" } },
      });
      expect(built()).toMatchObject({ round: 2, returns: 1, wait_reason: null });
    });

    it("исчерпанный лимит показывает владельцу причину изменённой копии", async () => {
      staged([COMMANDS]);
      const w = world();
      Object.assign(w.checks, { result: "inconclusive", reason: "copy_changed" });
      await handedIn(w);
      run(tx => patchCard(tx, built().task_id, { returns: 2 }, { actor: "pipeline", now: 1 }));
      const id = built().task_id;
      const attempt = st.port.get<{ id: string }>("SELECT current_attempt_id AS id FROM task WHERE id=?", [id])!.id;
      exec(`INSERT INTO event (id,origin_node_id,origin_seq,source_ts,received_ts,confidence,action,result,payload_json,created_at,updated_at,created_by)
        VALUES ('api-report','n1',801,1,1,'reported','result.report','ok',?,1,1,'test')`,
      [JSON.stringify({ task_id: id, attempt_id: attempt, result: "pass", summary: "Добавил повтор запроса" })]);
      await tick(w);
      expect(built()).toMatchObject({ wait_reason: "returns_exceeded", wait_params: {
        cause: "commit", detail: "После сдачи изменены файлы", authorReport: "Добавил повтор запроса",
      } });
      expect(built().wait_params).not.toHaveProperty("note");
      expect(w.names()).not.toContain("review.reject");
    });

    it("после временного отказа проверки изменённая копия ведёт к повтору, а не возврату", async () => {
      staged([COMMANDS]);
      const w = world();
      Object.assign(w.checks, { result: "inconclusive", reason: "copy_changed" });
      const real = w.ports.command;
      let first = true;
      w.ports.command = async (command) => {
        if (command.name === "check.run" && first) {
          first = false;
          return { ok: false, code: "check_not_prepared" };
        }
        return real(command);
      };
      await handedIn(w);
      await tick(w);
      w.ports.refusals.clear();
      w.wait(60_000);
      await tick(w);
      expect(w.commands.filter((command) => command.name === "check.run")).toHaveLength(1);
      expect(w.commands.find((command) => command.name === "review.reject")).toBeUndefined();
      expect(built()).toMatchObject({ round: 1, returns: 0 });
      expect(checksOf()).toEqual([{ step: 0, round: 1, outcome: null, commit: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb", run: null }]);
    });

    it("после третьего отказа, перезапуска и повтора пропавшая копия не возвращает карточку", async () => {
      staged([COMMANDS]);
      const w = world();
      const command = w.ports.command;
      let prepared = false;
      w.ports.command = async (input) => input.name === "check.run" && !prepared
        ? { ok: false, code: "check_not_prepared" } : command(input);
      await handedIn(w);
      for (const delay of [0, 5_000, 15_000]) {
        w.wait(delay);
        await tick(w);
      }
      expect(built()).toMatchObject({ round: 1, returns: 0, asked_round: 1, wait_reason: "step_refused", wait_params: { code: "check_not_prepared" } });
      w.ports.refusals.clear();
      const task_id = built().task_id;
      run((tx) => {
        const by = { actor: "owner", now: 22_000 };
        expect(pipelineRunsPort.answer(tx, "c1", task_id, null)).toEqual({ ok: true, actions: [{ kind: "unmark", task_id }] });
        pipelineRunsPort.markCard(tx, { kind: "unmark", task_id }, by);
        pipelineRunsPort.answered(tx, "c1", by);
      });
      prepared = true;
      Object.assign(w.checks, { result: "inconclusive", reason: "copy_missing" });
      await tick(w);
      expect(w.checks.runs).toBe(1);
      expect(w.names()).not.toContain("review.reject");
      expect(built()).toMatchObject({ round: 1, returns: 0, asked_round: null, wait_reason: null });
      expect(checksOf()).toMatchObject([{ step: 0, round: 1, outcome: null, run: null }]);
    });

    it("временная недоступность машины не снимает отказ из-за изменённой копии", async () => {
      staged([COMMANDS]);
      const w = world();
      const { command, machine } = w.ports;
      let prepared = false;
      w.ports.command = async (input) => input.name === "check.run" && !prepared
        ? { ok: false, code: "check_not_prepared" } : command(input);
      await handedIn(w);
      await tick(w);
      w.wait(5_000);
      w.ports.machine = async () => undefined;
      await tick(w);
      expect([...w.ports.refusals.values()]).toContainEqual(expect.objectContaining({ code: "machine_unavailable" }));
      w.ports.machine = machine;
      w.ports.refusals.clear();
      w.wait(15_000);
      prepared = true;
      Object.assign(w.checks, { result: "inconclusive", reason: "copy_changed" });
      await tick(w);
      expect(w.checks.runs).toBe(1);
      expect(w.names()).not.toContain("review.reject");
      expect([...w.ports.refusals.values()]).toContainEqual(expect.objectContaining({ code: "check_not_prepared" }));
      expect(built()).toMatchObject({ round: 1, returns: 0, asked_round: null, wait_reason: null });
      expect(checksOf()).toMatchObject([{ step: 0, round: 1, outcome: null, run: null }]);
    });

    it("снимок у прошедшей проверки не запускает возврат автору", async () => {
      staged([COMMANDS]);
      const w = world();
      w.checks.kept = { sha: "ab1234567890ab1234567890ab1234567890ab12", files: ["code.txt", "new.txt"] };
      await handedIn(w);
      await tick(w);
      expect(w.commands.find((command) => command.name === "review.reject")).toBeUndefined();
      expect(built()).toMatchObject({ round: 1, returns: 0, wait_reason: null });
      expect(all("SELECT outcome FROM pipeline_check")).toContainEqual({ outcome: "pass" });
    });

    it("копии нет — автор делает новый круг один раз, потом вопрос на карточке", async () => {
      staged([COMMANDS]);
      const w = world();
      Object.assign(w.checks, { result: "inconclusive", reason: "copy_missing" });
      await handedIn(w);
      await tick(w);
      expect(built()).toMatchObject({ round: 2, returns: 1 });
      // Ядро вернуло задачу в работу, автор сдал новый круг.
      exec("UPDATE task SET phase = 'review', rev = rev + 1 WHERE id = ?", [built().task_id]);
      await tick(w);
      expect(built()).toMatchObject({ round: 2, asked_round: 2, wait_reason: "check_cancelled" });
      expect(w.commands.filter((command) => command.name === "review.reject")).toHaveLength(1);
    });

    it("прерванный перезагрузкой запуск повторяется, идущий — не дублируется", async () => {
      staged([COMMANDS]);
      const w = world();
      w.ports.detach = () => undefined;
      await handedIn(w);
      await drive(w.ports, "c1");
      await drive(w.ports, "c1");
      expect(checksOf()).toMatchObject([{ outcome: null, run: null }]);
      expect(w.ports.running.size).toBe(1);
      // Новый запуск плагина не помнит идущих.
      const after = world();
      await tick(after);
      expect(checksOf()).toMatchObject([{ outcome: "pass" }]);
    });

    it("после обрыва записи шага берёт уже подтверждённый результат команд", async () => {
      staged([COMMANDS]);
      const w = world();
      const real = w.ports.command;
      w.ports.command = async (command) => {
        if (command.name !== "check.run") return real(command);
        exec(`INSERT INTO check_run (run_id,task_id,attempt_id,run_no,command_id,candidate,simulated,complete,version_sources_json,commit_sha,created_at,updated_at,created_by)
          SELECT 'saved-check',t.id,t.current_attempt_id,1,?,'candidate',0,1,'{}',p.commit_sha,1100,1100,'seed'
          FROM task t JOIN pipeline_check p ON p.task_id = t.id WHERE t.id = ?`, [command.commandId, command.scope.task!]);
        exec("INSERT INTO check_result (run_id,criterion_id,criterion_version,criterion_text,result,created_at,updated_at,created_by) VALUES ('saved-check','k1',1,'Команда','pass',1100,1100,'seed')");
        throw new Error("Ответ о проверке потерян");
      };
      await handedIn(w);
      await tick(w);
      expect(checksOf()).toMatchObject([{ step: 0, round: 1, outcome: null }]);
      const restarted = world();
      await tick(restarted);
      expect(restarted.names()).not.toContain("check.run");
      expect(checksOf()).toEqual([{ step: 0, round: 1, outcome: "pass", commit: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb", run: "saved-check" }]);
    });

    it("после обрыва не подставляет чужую проверку того же SHA и той же миллисекунды", async () => {
      staged([COMMANDS]);
      const w = world();
      w.ports.detach = () => undefined;
      await handedIn(w);
      await drive(w.ports, "c1");
      exec(`INSERT INTO check_run (run_id,task_id,attempt_id,run_no,command_id,candidate,simulated,complete,version_sources_json,commit_sha,created_at,updated_at,created_by)
        SELECT 'other-check',t.id,t.current_attempt_id,2,'other-command','candidate',0,1,'{}',p.commit_sha,p.started_at,p.started_at,'owner'
        FROM task t JOIN pipeline_check p ON p.task_id = t.id WHERE t.id = ?`, [built().task_id]);
      exec("INSERT INTO check_result (run_id,criterion_id,criterion_version,criterion_text,result,created_at,updated_at,created_by) VALUES ('other-check','k1',1,'Команда','fail',1100,1100,'owner')");
      const restarted = world();
      await tick(restarted);
      expect(restarted.names().filter(name => name === "check.run")).toEqual(["check.run"]);
      expect(checksOf()).toMatchObject([{ step: 0, round: 1, outcome: "pass" }]);
    });

    it("замена карточки после подготовки повтора прерванной проверки отменяет её пуск", async () => {
      staged([COMMANDS]);
      const w = world();
      w.ports.detach = () => undefined;
      await handedIn(w);
      await drive(w.ports, "c1");
      expect(checksOf()).toMatchObject([{ step: 0, round: 1, outcome: null }]);
      const resumed = world();
      const pending: (() => Promise<void>)[] = [];
      resumed.ports.detach = command => { pending.push(command); };
      await drive(resumed.ports, "c1");
      expect(pending).toHaveLength(1);
      exec("INSERT INTO meta (key,value,created_at,updated_at,created_by) VALUES (?,'c1',1,1,'owner')", [replacedPreparationKey(built().task_id)]);
      await pending[0]!();
      expect(resumed.names()).toEqual([]);
      expect(checksOf()).toMatchObject([{ step: 0, round: 1, outcome: null, run: null }]);
    });

    it("повреждение редакции перед выдачей повтора прерванной проверки отменяет её пуск", async () => {
      staged([COMMANDS]);
      const w = world();
      w.ports.detach = () => undefined;
      await handedIn(w);
      await drive(w.ports, "c1");
      expect(checksOf()).toMatchObject([{ step: 0, round: 1, outcome: null }]);
      const resumed = world();
      const pending: (() => Promise<void>)[] = [];
      resumed.ports.detach = command => { pending.push(command); };
      await drive(resumed.ports, "c1");
      expect(pending).toHaveLength(1);
      damageEdition();
      await pending[0]!();
      expect(resumed.names()).toEqual([]);
      expect(checksOf()).toMatchObject([{ step: 0, round: 1, outcome: null, run: null }]);
    });

    it("три обрыва до ответа проверки карточки оставляют вопрос вместо четвёртого пуска", async () => {
      staged([COMMANDS]);
      let started = 0;
      const crashing = () => {
        const w = world();
        w.ports.detach = () => { started += 1; };
        return w;
      };
      const initial = crashing();
      await handedIn(initial);
      await tick(initial);
      for (const _ of [1, 2, 3]) await tick(crashing());
      expect(started).toBe(3);
      expect(built()).toMatchObject({ round: 1, returns: 0, wait_reason: "step_refused", wait_params: { code: "check_interrupted" } });
      run(tx => pipelineRunsPort.markCard(tx, { kind: "unmark", task_id: built().task_id }, { actor: "owner", now: 1001 }));
      await tick(crashing());
      expect(started).toBe(4);
      await tick(world());
      expect(checksOf()).toMatchObject([{ step: 0, round: 1, outcome: "pass" }]);
    });

    it("три паузы проверки карточки позволяют четвёртый пуск", async () => {
      staged([COMMANDS]);
      const initial = world();
      await handedIn(initial);
      let started = 0;
      for (const _ of [1, 2, 3]) {
        const w = world();
        const pending: (() => Promise<void>)[] = [];
        w.ports.detach = work => { pending.push(work); started++; };
        await drive(w.ports, "c1");
        expect(pending).toHaveLength(1);
        run(tx => pipelineRunsPort.pause(tx, "c1", { actor: "owner", now: 1001 }));
        await pending[0]!();
        run(tx => setRunState(tx, "c1", "running", { actor: "owner", now: 1002 }));
      }
      const fourth = world();
      await tick(fourth);
      expect(started).toBe(3);
      expect(fourth.names()).toContain("check.run");
      expect(checksOf()).toMatchObject([{ step: 0, round: 1, outcome: "pass" }]);
    });

    it("тестировщик сменил вершину — последний шаг команд идёт ещё раз на ней, один раз", async () => {
      staged([COMMANDS, TESTER, COMMANDS]);
      const w = world();
      w.ports.branch.commit = async (_target, path) => ({ ok: true, value: { outcome: "committed", head: (path.endsWith(`thread-${built().task_id}`) ? "b" : "d").repeat(40) } });
      await handedIn(w);
      for (let turn = 0; turn < 10; turn += 1) {
        await tick(w);
        exec("UPDATE pipeline_card SET verdict = 'pass', verdict_at = 1 WHERE kind = 'verify' AND verdict IS NULL AND task_id IN (SELECT id FROM task WHERE phase = 'work')");
      }
      expect(checksOf().map((check) => [check.step, check.outcome, check.commit.slice(0, 1)])).toEqual([[0, "pass", "b"], [2, "pass", "d"]]);
      expect(w.git.filter((step) => step.startsWith("merge"))).toEqual(["merge dddd"]);
    });
  });

  it.each([["imperium-reviewer", "Ревью: Панель фильтра"], ["imperium-tester", "Тест: Панель фильтра"]])("проверяющая роли %s называется по карточке", async (role, title) => {
    run((tx) => {
      const by = { actor: "owner", now: 1 };
      const build = { ...STAGE, verify: [{ kind: "agent" as const, role, model: { provider_id: "claude-code", model_id: "claude-opus-5-6" } }] };
      expect(saveVersion(tx, { id: "named", name: "Имена", definition: { ...DEFINITION, stages: [build, DEFINITION.stages[1]!] }, base_version: 0 }, by)).toMatchObject({ ok: true });
      tx.run("UPDATE pipeline_run SET pipeline_id = 'named' WHERE campaign_id = 'c1'");
    });
    const w = world();
    await drive(w.ports, "c1");
    exec("UPDATE task SET title = 'Панель фильтра' WHERE id = ?", [readCards(st.port, "c1")[0]!.task_id]);
    await drive(w.ports, "c1");
    submit();
    await drive(w.ports, "c1");
    const made = w.commands.filter((command) => command.name === "task.create")[1]!;
    expect((made.payload as { title: string }).title).toBe(title);
  });

  describe("конфликт слияния", () => {
    it("карточке конфликта нет места в пределе — вопрос на карточке, чьё слияние не прошло; ответ поднимает предел", async () => {
      run((tx) => {
        const definition = { ...DEFINITION, limits: { cards: 1, runHours: 12 } };
        expect(saveVersion(tx, { id: "tight", name: "Тесно", definition, base_version: 0 }, { actor: "owner", now: 1 })).toMatchObject({ ok: true });
        tx.run("UPDATE pipeline_run SET pipeline_id = 'tight', limits_json = '{\"cards\":1,\"runHours\":12}' WHERE campaign_id = 'c1'");
      });
      const w = world();
      w.ports.branch.merge = async () => ({ ok: true, value: { outcome: "conflict", files: ["a.ts"], head: "c".repeat(40) } });
      for (const _tick of [1, 2, 3]) await drive(w.ports, "c1");
      submit();
      for (const _tick of [1, 2, 3]) await drive(w.ports, "c1");
      const origin = readCards(st.port, "c1")[0]!;
      expect(origin).toMatchObject({ asked_round: 1, wait_reason: "limit_cards" });
      expect(readRun(st.port, "c1")!.wait_reason).not.toBe("limit_cards");
      run((tx) => pipelineRunsPort.markCard(tx, { kind: "unmark", task_id: origin.task_id }, { actor: "owner", now: 1 }));
      expect(readRun(st.port, "c1")!.limits).toEqual({ cards: 2, runHours: 12 });
      await drive(w.ports, "c1");
      await drive(w.ports, "c1");
      expect(readCards(st.port, "c1").map((card) => card.kind)).toContain("conflict");
    });

    it("вопрос о повторном конфликте перечисляет новые файлы", async () => {
      const w = world();
      const names = [["src/api.ts"], ["src/retry.ts", "src/cache.ts"]];
      let merges = 0;
      w.ports.branch.merge = async () => ({ ok: true, value: {
        outcome: "conflict", files: names[Math.min(merges++, 1)]!, head: "c".repeat(40),
      } });
      for (let turn = 0; turn < 3; turn++) await drive(w.ports, "c1");
      submit();
      for (let turn = 0; turn < 2; turn++) await drive(w.ports, "c1");
      const fix = readCards(st.port, "c1").find(card => card.kind === "conflict")!;
      run(tx => patchCard(tx, fix.task_id, { returns: 5 }, { actor: "pipeline", now: 1 }));
      for (let turn = 0; turn < 5; turn++) {
        await drive(w.ports, "c1");
        submit();
      }
      expect(readCard(st.port, fix.task_id)).toMatchObject({ wait_reason: "conflict_unresolved", wait_params: {
        cause: "merge_conflict", files: "src/retry.ts, src/cache.ts",
      } });
    });

    it("при одном месте после сдачи пускается разрешение конфликта и заявка завершается", async () => {
      const w = world();
      w.ports.caps = () => ({ authors: 1, reviewers: 1 });
      const merged: string[] = [];
      w.ports.branch.merge = async (_target, source) => {
        merged.push(source.slice(0, 4));
        return { ok: true, value: merged.length === 1 ? { outcome: "conflict", files: ["a.ts", "b.ts"], head: "c".repeat(40) } : { outcome: "merged", head: "c".repeat(40) } };
      };
      const fixation: { keep: readonly string[]; since: string | null }[] = [];
      w.ports.branch.commit = async (_target, path, _message, _author, keep, options) => {
        fixation.push({ keep, since: options?.since ?? null });
        return { ok: true, value: { outcome: "committed", head: (path.endsWith("task-1") ? "b" : "e").repeat(40) } };
      };
      for (const _tick of [1, 2, 3]) await drive(w.ports, "c1");
      // Разрешение действует у автора. Копия для устранения конфликта наследует его коммит.
      exec("UPDATE pipeline_card SET what = 'Добавь `.vscode/tasks.json`'");
      submit();
      for (const _tick of [1, 2]) await drive(w.ports, "c1");
      const [origin, fix] = readCards(st.port, "c1");
      expect(fix).toMatchObject({ kind: "conflict", subject_task_id: origin!.task_id, what: "Влей ветку заявки `imperium/c1` в свою копию и разреши конфликты. Файлы: a.ts, b.ts" });
      expect(all<{ title: string }>("SELECT title FROM task WHERE id = ?", [fix!.task_id])[0]!.title).toBe("Конфликт слияния: Требования");
      for (let tick = 0; tick < 6; tick += 1) {
        await drive(w.ports, "c1");
        submit();
      }
      expect(merged).toEqual(["bbbb", "eeee"]);
      expect(state()).toEqual({ run: "waiting_owner", cards: ["work:a:accepted", "conflict:a:accepted", "summary:o:inbox"] });
      expect(readRun(st.port, "c1")).toMatchObject({ wait_reason: "result_ready" });
      run((tx) => pipelineRunsPort.finish(tx, "c1", "branch_kept", { actor: "owner", now: 1000 }));
      expect(readRun(st.port, "c1")).toMatchObject({ state: "done", result: "branch_kept" });
      expect(fixation).toEqual([
        { keep: [".vscode/tasks.json"], since: null },
        { keep: [], since: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb" },
      ]);
    });
  });

  describe("отказ приёмки", () => {
    /** Ядро отвергает приёмку карточки названной причиной. */
    const refusing = (code: string, reason?: string) => {
      const w = world();
      const real = w.ports.command;
      w.ports.command = async (command) => (command.name === "task.accept"
        ? (w.commands.push(command), { ok: false, code, ...(reason === undefined ? {} : { reason }) })
        : real(command));
      return w;
    };
    const tries = (w: ReturnType<typeof world>) => w.names().filter((name) => name === "task.accept").length;
    const work = async (w: ReturnType<typeof world>) => {
      for (const _tick of [1, 2, 3]) await drive(w.ports, "c1");
      submit();
      for (const _tick of [1, 2, 3, 4, 5]) await drive(w.ports, "c1");
    };

    it.each([
      ["acceptance_not_permitted", "not_merged"], ["acceptance_not_permitted", "round_not_passed"], ["acceptance_requires_evidence", undefined],
    ])("%s (%s) — вопрос на карточке один раз, а не повтор; заявка из-за него не встаёт", async (code, reason) => {
      const w = refusing(code, reason);
      await work(w);
      expect(tries(w)).toBe(1);
      expect(readCards(st.port, "c1")[0]).toMatchObject({ asked_round: 1, wait_reason: "reconcile_question", wait_params: { reason: reason ?? code } });
      // Других карточек нет — только поэтому заявка ждёт, и ждёт карточек.
      expect(readRun(st.port, "c1")).toMatchObject({ state: "waiting_owner", wait_reason: "cards_waiting" });
    });

    it.each([
      ["acceptance_not_permitted", "commands_stale"], ["acceptance_open_subtask", undefined], ["rev_conflict", undefined],
    ])("%s (%s) — не вопрос владельцу: шаг доделает и повторит", async (code, reason) => {
      const w = refusing(code, reason);
      await work(w);
      expect(tries(w)).toBe(1);
      w.wait(5_000);
      await drive(w.ports, "c1");
      expect(tries(w)).toBe(2);
      expect(readRun(st.port, "c1")).toMatchObject({ state: "running", wait_reason: null });
      expect(readCards(st.port, "c1")[0]).toMatchObject({ asked_round: null });
    });
  });

  describe("чтение плана", () => {
    const PLAN = { ...STAGE, key: "plan", kind: "plan" as const, produces: "docs/{run}/plan.json" };
    const BUILD = { ...STAGE, key: "build", kind: "fanout" as const, verify: [{ kind: "agent" as const, role: "role-rev", model: { provider_id: "claude-code", model_id: "claude-opus-5-6" } }] };
    beforeEach(() => {
      run((tx) => {
        const definition = { stages: [PLAN, BUILD, DEFINITION.stages[1]!], limits: { cards: 10, runHours: 12 } };
        expect(saveVersion(tx, { id: "read", name: "Чтение", definition, base_version: 0 }, { actor: "owner", now: 1 })).toMatchObject({ ok: true });
        tx.run("UPDATE pipeline_run SET pipeline_id = 'read' WHERE campaign_id = 'c1'");
      });
    });
    /** Карточка плана сдана: её копию пора читать. */
    async function submitted(w: ReturnType<typeof world>) {
      for (const _tick of [1, 2, 3]) await drive(w.ports, "c1");
      submit();
    }
    const planCard = () => readCards(st.port, "c1").find((card) => card.stage_key === "plan")!;

    it("сданный план: копия зафиксирована, файл прочитан из неё, разбор закреплён за кругом, дальше — разворот", async () => {
      const w = world();
      await submitted(w);
      await drive(w.ports, "c1");
      expect(w.files.read).toEqual([`/wt/thread-${planCard().task_id}/docs/c1/plan.json`]);
      expect(planCard()).toMatchObject({ plan_round: 1, head_commit: "b".repeat(40), plan: { ok: true } });
      for (let tick = 0; tick < 6; tick += 1) await drive(w.ports, "c1");
      expect(planCard().plan_round).toBe(1);
      expect(w.files.read).toHaveLength(1);
      // Команды плана уходят в создание задачи: по ним ядро заводит обязательные критерии.
      const made = w.commands.filter((command) => command.name === "task.create").map((command) => command.payload as { title: string; commands?: string[] });
      expect(made.filter((payload) => payload.commands !== undefined).map((payload) => [payload.title, payload.commands]))
        .toEqual([["Модель", ["go test"]], ["Окно", ["go test"]]]);
      expect(readCards(st.port, "c1").filter((card) => card.stage_key === "build").map((card) => card.plan_key)).toEqual(["a", "b"]);
    });

    it.each([
      ["не разбирается", { kind: "text" as const, text: "план" }, "not_json", "План не разобран: not_json"],
      ["без команд", { kind: "text" as const, text: JSON.stringify({ cards: [{ key: "a", title: "т", what: "ч", after: [] }] }) }, "no_commands", "План не разобран: no_commands (карточка a)"],
      ["файла нет", { kind: "missing" as const }, "missing", "План не разобран: missing"],
    ])("план %s — возврат техлиду с причиной, карточек стадии нет", async (_name, file, code, comment) => {
      const w = world();
      w.files.plan = file;
      await submitted(w);
      await drive(w.ports, "c1");
      expect(planCard()).toMatchObject({ plan_round: 1, plan: { ok: false, code }, round: 2, returns: 1 });
      expect(w.commands.find((command) => command.name === "review.reject")!.payload).toEqual({
        comment, pipeline_return: { round: 1, cause: { reason: "plan" } },
      });
      expect(readCards(st.port, "c1")).toHaveLength(1);
    });

    it("копию прочитать не удалось — ничего не закреплено и не возвращено, следующий проход читает снова", async () => {
      const w = world();
      w.files.plan = undefined;
      await submitted(w);
      await drive(w.ports, "c1");
      w.wait(5_000);
      await drive(w.ports, "c1");
      expect(planCard()).toMatchObject({ plan_round: null, round: 1 });
      expect(w.names()).not.toContain("review.reject");
      expect(w.files.read).toHaveLength(2);
    });
  });

  describe("разворот плана", () => {
    const REVIEW = { kind: "agent" as const, role: "role-rev", model: { provider_id: "claude-code", model_id: "claude-opus-5-6" } };
    const BUILD = { ...STAGE, key: "build", kind: "fanout" as const, parallel: 2, verify: [REVIEW] };
    const PLANNED = {
      stages: [{ ...STAGE, key: "plan", kind: "plan" as const, produces: "docs/{run}/plan.json" }, BUILD, DEFINITION.stages[1]!],
      limits: { cards: 10, runHours: 12 },
    };
    const plan = (key: string, after: string[]) => ({ key, title: key, what: `Сделать ${key}`, role: null, label: null, after, commands: ["true"] });
    /** План принят и закреплён на своей карточке; `b` стоит в плане раньше своей предшественницы `a`. */
    beforeEach(() => {
      run((tx) => {
        const by = { actor: "owner", now: 1 };
        expect(saveVersion(tx, { id: "fan", name: "План", definition: PLANNED, base_version: 0 }, by)).toMatchObject({ ok: true });
        tx.run("UPDATE pipeline_run SET pipeline_id = 'fan' WHERE campaign_id = 'c1'");
        tx.run("INSERT INTO task (id, campaign_id, project_id, title, phase, availability, rev, created_at, updated_at, created_by) VALUES ('tp', 'c1', 'p1', 'план', 'accepted', 'runnable', 1, 1, 1, 'pipeline')");
        addCard(tx, { task_id: "tp", campaign_id: "c1", stage_key: "plan", kind: "work", plan_key: null, role: null, label: null, what: null, commands: null, subject_task_id: null, step: null, round: 1 }, by);
        patchCard(tx, "tp", { plan: { ok: true, cards: [plan("b", ["a"]), plan("a", [])] }, plan_round: 1 }, by);
      });
    });
    const taskOf = (key: string) => readCards(st.port, "c1").find((card) => card.plan_key === key)?.task_id;
    it("при одном месте после отказа остановки сразу пускает следующую карточку", async () => {
      run(tx => patchCard(tx, "tp", { plan: { ok: true, cards: [plan("b", []), plan("a", [])] }, plan_round: 1 }, { actor: "seed", now: 1 }));
      const w = world();
      w.ports.caps = () => ({ authors: 1, reviewers: 1 });
      await drive(w.ports, "c1", true);
      expect([taskOf("b"), taskOf("a")]).toEqual(["task-1", "task-2"]);
      const command = w.ports.command;
      w.ports.command = async request => request.name === "attempt.start" && request.scope.task === "task-1"
        ? { ok: false, code: "attempt_still_open", reason: "previous_thread_stopping" } : command(request);
      const sweep = launchSweep(uow, () => false);
      await drive(w.ports, "c1", false, false, sweep);
      await sweep.drain();
      expect(all("SELECT task_id FROM execution_attempt WHERE execution_state = 'running'")).toEqual([{ task_id: "task-2" }]);
    });
    const phaseOf = (id: string) => all<{ phase: string }>("SELECT phase FROM task WHERE id = ?", [id])[0]!.phase;

    it("замена между предложением места и пуском отдаёт место следующей карточке", async () => {
      run(tx => patchCard(tx, "tp", { plan: { ok: true, cards: [plan("b", []), plan("a", [])] }, plan_round: 1 }, { actor: "seed", now: 1 }));
      const w = world();
      w.ports.caps = () => ({ authors: 1, reviewers: 1 });
      await drive(w.ports, "c1", true);
      const sweep = launchSweep(uow, () => false);
      await drive(w.ports, "c1", false, false, sweep);
      exec("INSERT INTO meta (key,value,created_at,updated_at,created_by) VALUES (?,'c1',1,1,'owner')", [replacedPreparationKey("task-1")]);
      await sweep.drain();
      expect(w.commands.filter(command => command.name === "attempt.start").map(command => command.scope.task)).toEqual(["task-2"]);
      expect(all("SELECT task_id FROM execution_attempt")).toEqual([{ task_id: "task-2" }]);
    });

    it("пауза во время подготовки выданного места отменяет пуск", async () => {
      run(tx => patchCard(tx, "tp", { plan: { ok: true, cards: [plan("b", []), plan("a", [])] }, plan_round: 1 }, { actor: "seed", now: 1 }));
      const w = world();
      w.ports.caps = () => ({ authors: 1, reviewers: 1 });
      await drive(w.ports, "c1", true);
      const sweep = launchSweep(uow, () => false);
      await drive(w.ports, "c1", false, false, sweep);
      const open = w.ports.branch.open;
      w.ports.branch.open = async (...args) => {
        run(tx => setRunState(tx, "c1", "paused", { actor: "owner", now: 1001 }));
        return open(...args);
      };
      await sweep.drain();
      expect(w.errors).toEqual([]);
      expect(readRun(st.port, "c1")?.state).toBe("paused");
      expect(all("SELECT task_id FROM execution_attempt")).toEqual([]);
    });

    it("при одном месте очередь временного лимита не держит независимую карточку другого поставщика", async () => {
      const by = { actor: "owner", now: 1 };
      const roles = [...STAGE.roles, { role: "role-test", model: { provider_id: "codex", model_id: "gpt-6.2-sol" } }];
      run((tx) => {
        const definition = { ...PLANNED, stages: [PLANNED.stages[0]!, { ...BUILD, roles }, DEFINITION.stages[1]!] };
        expect(saveVersion(tx, { id: "two-providers", name: "Два поставщика", definition, base_version: 0 }, by)).toMatchObject({ ok: true });
        tx.run("UPDATE pipeline_run SET pipeline_id = 'two-providers' WHERE campaign_id = 'c1'");
        patchCard(tx, "tp", { plan: { ok: true, cards: [plan("a", []), { ...plan("b", []), role: "role-test" }] } }, by);
      });
      const w = world();
      w.ports.caps = (reader, campaign) => ({ authors: 1, reviewers: 1, halted: limitedProviders(reader, w.ports.now(), campaign) });
      const providers: string[] = [];
      w.ports.profile = (_reader, pair) => (providers.push(pair.model.provider_id), "pr1");
      await drive(w.ports, "c1");
      await drive(w.ports, "c1");
      const first = taskOf("a")!;
      const other = taskOf("b")!;
      const starts = () => w.commands.filter(({ name }) => name === "attempt.start").map(({ scope }) => scope.task);
      expect(starts()).toEqual([first]);
      expect(occupiedPlaces(st.port)).toBe(1);

      exec("UPDATE assignment SET state = 'active' WHERE task_id = ?", [first]);
      exec("UPDATE execution_attempt SET provider_id = 'claude-code' WHERE task_id = ?", [first]);
      await supervise({
        uow, nodeId: "n1", now: w.ports.now, newId: w.ports.newId, pin: () => undefined,
        thread: async () => ({ status: "failed", failure: "rate-limit", retryAt: 121_000, asking: false }),
        lastText: async () => undefined,
      }, "c1");
      expect(st.port.get("SELECT a.execution_state, a.thread_id FROM task t JOIN execution_attempt a ON a.id = t.current_attempt_id WHERE t.id = ?", [first]))
        .toEqual({ execution_state: "queued", thread_id: null });
      expect([...limitedProviders(st.port, 1000, "c1")]).toEqual(["claude-code"]);
      expect(occupiedPlaces(st.port)).toBe(0);

      await drive(w.ports, "c1");
      expect(starts()).toEqual([first, other]);
      expect(providers).toEqual(["claude-code", "codex"]);
      expect(occupiedPlaces(st.port)).toBe(1);
    });

    it.each([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12])("перезагрузка после команды %i: зависимая не пускается раньше связи и приёмки предшественницы", async (crashAfter) => {
      const w = world({ crashAfter });
      const early: string[] = [];
      const real = w.ports.command;
      w.ports.command = async (command) => {
        if (command.name === "attempt.start" && command.scope.task === taskOf("b")) {
          const linked = all("SELECT 1 FROM task_dependency WHERE task_id = ?", [command.scope.task!]).length === 1;
          if (!linked || phaseOf(taskOf("a")!) !== "accepted") early.push(command.commandId);
        }
        return real(command);
      };
      for (let tick = 0; tick < 40; tick += 1) {
        w.wait(5_000);
        await drive(w.ports, "c1");
        submit();
        exec("UPDATE pipeline_card SET verdict = 'pass', verdict_at = 1 WHERE kind = 'verify' AND verdict IS NULL AND task_id IN (SELECT id FROM task WHERE phase = 'review')");
      }
      expect(early).toEqual([]);
      expect([phaseOf(taskOf("a")!), phaseOf(taskOf("b")!)]).toEqual(["accepted", "accepted"]);
      expect(all("SELECT task_id FROM task_dependency")).toHaveLength(1);
      expect(readCards(st.port, "c1").filter((card) => card.stage_key === "build" && card.kind === "work")).toHaveLength(2);
      // По пуску на карточку плана и на её проверяющую работу.
      expect(all("SELECT id FROM execution_attempt")).toHaveLength(4);
    });
  });

  describe("любое действие, не удавшееся трижды подряд, даёт причину на карточке", () => {
    const REVIEW = { kind: "agent" as const, role: "role-rev", model: { provider_id: "claude-code", model_id: "claude-opus-5-6" } };
    const two = [{ key: "a", title: "Модель", what: "Сделать", role: null, label: null, after: [] as string[], commands: ["go test"] },
      { key: "b", title: "Окно", what: "Сделать", role: null, label: null, after: ["a"], commands: ["go test"] }];
    /** План из двух задач принят; стадия исполнения проверяет командами и ревью. */
    function staged(cards: typeof two = two) {
      run((tx) => {
        const by = { actor: "owner", now: 1 };
        const build = { ...STAGE, key: "build", kind: "fanout" as const, returns: 5, parallel: 2, verify: [{ kind: "commands" as const }, REVIEW] };
        const definition = { stages: [{ ...STAGE, key: "plan", kind: "plan" as const, produces: "docs/{run}/plan.json" }, build, DEFINITION.stages[1]!], limits: { cards: 10, runHours: 12 } };
        expect(saveVersion(tx, { id: "all", name: "Всё", definition, base_version: 0 }, by)).toMatchObject({ ok: true });
        tx.run("UPDATE pipeline_run SET pipeline_id = 'all' WHERE campaign_id = 'c1'");
        tx.run("INSERT INTO task (id, campaign_id, project_id, title, phase, availability, rev, created_at, updated_at, created_by) VALUES ('tp', 'c1', 'p1', 'план', 'accepted', 'runnable', 1, 1, 1, 'pipeline')");
        addCard(tx, { task_id: "tp", campaign_id: "c1", stage_key: "plan", kind: "work", plan_key: null, role: null, label: null, what: null, commands: null, subject_task_id: null, step: null, round: 1 }, by);
        patchCard(tx, "tp", { plan: { ok: true, cards: [...cards] }, plan_round: 1 }, by);
      });
    }
    /** Проходы с паузами между повторами; исполнители сдают, проверяющие выносят `pass`. */
    async function working(w: ReturnType<typeof world>) {
      for (let turn = 0; turn < 40; turn += 1) {
        w.wait(60_000);
        await drive(w.ports, "c1");
        await w.settle();
        submit();
        exec("UPDATE pipeline_card SET verdict = 'pass', verdict_at = 1 WHERE kind = 'verify' AND verdict IS NULL AND task_id IN (SELECT id FROM task WHERE phase = 'review')");
      }
    }
    const refused = () => [
      ...readCards(st.port, "c1").filter((card) => card.wait_reason === "step_refused").map((card) => card.wait_params!.code),
      ...(readRun(st.port, "c1")!.wait_reason === "step_refused" ? [readRun(st.port, "c1")!.wait_params!.code] : []),
    ];
    type World = ReturnType<typeof world>;
    const command = (name: string, when: (payload: Record<string, unknown>) => boolean = () => true) => (w: World) => {
      const real = w.ports.command;
      w.ports.command = async (one) => (one.name === name && when(one.payload as Record<string, unknown>) ? (w.commands.push(one), { ok: false, code: "refused_here" }) : real(one));
    };
    const adapter = { ok: false as const, error: { code: "AdapterRejected" as const, message: "нет", originalDetail: "refused_here" } };

    it.each([
      ["создание карточки", command("task.create", (payload) => !("parent_id" in payload))],
      ["создание проверяющей работы", command("task.create", (payload) => "parent_id" in payload)],
      ["связь карточек", command("task.dependency_add")],
      ["перевод задачи перед пуском", command("task.transition", (payload) => payload.to === "analysis")],
      ["назначение", command("task.assign")],
      ["пуск", command("attempt.start")],
      ["запуск команд", command("check.run")],
      ["возврат", (w: World) => { w.checks.result = "fail"; command("review.reject")(w); }],
      ["приёмка", command("task.accept")],
      ["слияние", (w: World) => void (w.ports.branch.merge = async () => adapter)],
    ])("%s", async (_name, broken) => {
      staged();
      const w = world();
      broken(w);
      await working(w);
      expect(refused()).toContain("refused_here");
    });

    it("чтение файла плана, который host не отдаёт", async () => {
      run((tx) => {
        const definition = { stages: [{ ...STAGE, key: "plan", kind: "plan" as const, produces: "docs/{run}/plan.json" }, { ...STAGE, key: "build", kind: "fanout" as const, verify: [REVIEW] }, DEFINITION.stages[1]!], limits: { cards: 10, runHours: 12 } };
        expect(saveVersion(tx, { id: "read", name: "Чтение", definition, base_version: 0 }, { actor: "owner", now: 1 })).toMatchObject({ ok: true });
        tx.run("UPDATE pipeline_run SET pipeline_id = 'read' WHERE campaign_id = 'c1'");
      });
      const w = world();
      w.files.plan = undefined;
      await working(w);
      expect(refused()).toEqual(["file_unavailable"]);
    });

    it("действие бросает исключение — тот же счёт, исключение в журнале, остальные карточки идут", async () => {
      staged([two[0]!, { ...two[1]!, after: [] }]);
      const w = world();
      const real = w.ports.command;
      w.ports.command = async (one) => {
        if (one.name === "attempt.start" && readCards(st.port, "c1").some((card) => card.task_id === one.scope.task && card.plan_key === "a" && card.kind === "work")) throw new Error("сбой порта");
        return real(one);
      };
      await working(w);
      expect(refused()).toEqual(["internal_error"]);
      expect(w.errors.length).toBeGreaterThanOrEqual(3);
      const phases = all<{ plan_key: string; phase: string }>("SELECT c.plan_key, t.phase FROM pipeline_card c JOIN task t ON t.id = c.task_id WHERE c.stage_key = 'build' AND c.kind = 'work' ORDER BY c.plan_key");
      expect(phases).toEqual([{ plan_key: "a", phase: "ready" }, { plan_key: "b", phase: "accepted" }]);
    });

    it("ветку заявки держит копия другой карточки — спрашивают по ней, а не по той, чьё слияние отклонено", async () => {
      staged([two[0]!, { ...two[1]!, after: [] }]);
      const w = world();
      const keyOf = (threadId: string) => readCards(st.port, "c1").find((card) => `thread-${card.task_id}` === threadId)?.plan_key;
      const workspaceOf = w.ports.branch.workspaceOf;
      w.ports.branch.workspaceOf = async (threadId) => {
        const found = await workspaceOf(threadId);
        return found.ok && keyOf(threadId) === "b" ? { ok: true, value: { ...found.value, branch: "imperium/c1" } } : found;
      };
      const holds = { ok: false as const, error: { code: "AdapterRejected" as const, message: "нет", originalDetail: "branch_in_use" } };
      w.ports.branch.merge = async () => holds;
      await working(w);
      const waiting = readCards(st.port, "c1").filter((card) => card.wait_reason !== null).map((card) => [card.plan_key, card.wait_reason, card.wait_params]);
      expect(waiting).toEqual([["b", "step_refused", { code: "branch_in_use" }]]);
      const sent = w.commands.length;
      w.wait(600_000);
      await drive(w.ports, "c1");
      expect(w.commands).toHaveLength(sent);
    });
  });

  describe("итог заявки", () => {
    function livePlan(level: "тест" | "окно" | "запуск", enabled = true, returns = 2, ids = ["R1"]) {
      const by = { actor: "owner", now: 1 };
      const model = { provider_id: "claude-code", model_id: "claude-haiku-4-5" };
      const stage = { key: "o", title: "Приёмка", kind: "owner" as const,
        ...(enabled ? { live: { role: "imperium-acceptor", model, returns, cardMinutes: 30 } } : {}) };
      const head = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
      const revision = { taskId: "analyst", round: 1, head, path: "docs/requirements.md", fileHash: "fixture" };
      run(tx => {
        const definition = { stages: [
          { ...STAGE, produces: "docs/requirements.md", roles: [{ role: "imperium-analyst", model }] },
          { ...STAGE, key: "plan", kind: "plan" as const, produces: "docs/{run}/plan.json" },
          { ...STAGE, key: "build", kind: "fanout" as const, verify: [{ kind: "commands" as const }] }, stage,
        ], limits: { cards: 12, runHours: 12 } };
        expect(saveVersion(tx, { id: "live", name: "Живая разработка", definition, base_version: 0 }, by)).toMatchObject({ ok: true });
        tx.run("UPDATE pipeline_run SET pipeline_id = 'live', stage_key = 'o' WHERE campaign_id = 'c1'");
        markRequirementsRun(tx, "c1", by);
        for (const [id, key, planKey] of [["analyst", "a", null], ["plan", "plan", null], ["ui", "build", "ui"]] as const) {
          tx.run("INSERT INTO task (id,campaign_id,project_id,title,phase,availability,rev,created_at,updated_at,created_by) VALUES (?,'c1','p1',?,'accepted','runnable',1,1,1,'seed')", [id, id]);
          addCard(tx, { task_id: id, campaign_id: "c1", stage_key: key, kind: "work", plan_key: planKey, role: null, label: null,
            what: null, commands: planKey ? ["npm test"] : null, subject_task_id: null, step: null, round: 1 }, by);
          patchCard(tx, id, { head_commit: head, merge: { round: 1, outcome: "merged", files: [] } }, by);
        }
        tx.run("UPDATE task SET phase='review' WHERE id='analyst'");
        saveRequirementsEdition(tx, "c1", revision, { ok: true, items: ids.map(id => ({ id, title: "Окно", check: "Нажать кнопку", expected: "Видна запись", level, notes: [], missing: [] })) }, by);
        tx.run("UPDATE task SET phase='accepted' WHERE id='analyst'");
        patchCard(tx, "plan", { plan_round: 1, plan: { ok: true, requirementsRevision: revision,
          cards: [{ key: "ui", title: "Окно", covers: ids, after: [], commands: ["npm test"] }] } }, by);
        savePlanWorkOrigin(tx, "ui", { planTaskId: "plan", planRound: 1, planHead: head, fanoutKey: "build", planKey: "ui" }, 1);
        tx.run("INSERT INTO pipeline_check (task_id,step,round,commit_sha,started_at,finished_at,outcome,created_at,updated_at,created_by) VALUES ('ui',0,1,?,1,1,'pass',1,1,'seed')", [head]);
      });
    }

    function liveWorld() {
      const w = world();
      Object.assign(w.ports, { wholeCheck: { allowed: () => true, run: async () => ({ ok: true, value: { checks: [{ exitCode: 0, timedOut: false }], tail: "" } }) } });
      w.ports.turnStates = async threads => new Map(threads.map(thread => [thread, { active: true, seat: "busy" }]));
      return w;
    }

    function acceptorAttempt() {
      return st.port.get<{ task: string; id: string }>(`SELECT c.task_id AS task,t.current_attempt_id AS id FROM pipeline_card c
        JOIN task t ON t.id=c.task_id WHERE c.step=-2 ORDER BY c.round DESC LIMIT 1`)!;
    }

    it("после общей проверки создаёт одного приёмщика и продолжает его после перезапуска", async () => {
      livePlan("окно");
      expect(coveredRequirementPlan(st.port, "c1")?.items).toMatchObject([{ id: "R1", level: "окно" }]);
      const w = liveWorld();
      await tickWhole(w, w.ports, 7);
      await tickWhole(w, { ...w.ports, running: new Set(), refusals: new Map() }, 3);
      expect(w.errors).toEqual([]);
      expect(wholeCheckOf(st.port, "c1")).toMatchObject({ outcome: "pass", candidateHead: "eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee" });
      expect(readCards(st.port, "c1").filter(card => card.step === -2)).toMatchObject([{ kind: "verify", role: "imperium-acceptor", round: 1 }]);
      expect(w.commands.filter(({ name }) => name === "attempt.start")).toHaveLength(1);
      expect(readRun(st.port, "c1")).toMatchObject({ state: "running", result_head: null });
      expect(w.git).not.toContain("merge eeee");
    });

    it.each([["тест",true], ["окно",false]] as const)("путь %s с настройкой %s не пускает новых тредов", async (level, enabled) => {
      livePlan(level, enabled);
      const w = liveWorld();
      await tickWhole(w, w.ports, 7);
      expect(w.commands.filter(({ name }) => name === "attempt.start")).toEqual([]);
      expect(readRun(st.port, "c1")).toMatchObject({ state: "waiting_owner", wait_reason: "result_ready" });
      if (!enabled) expect(w.puts.at(-1)?.text).toContain("Живая приёмка не настроена в версии заявки");
    });

    it("по сроку сохраняет причину, после перезапуска предъявляет результат без второго приёмщика", async () => {
      livePlan("окно");
      const w = liveWorld();
      await tickWhole(w, w.ports, 6);
      w.wait(1_801_000);
      await tickWhole(w, { ...w.ports, running: new Set(), refusals: new Map() }, 3);
      expect(readLive(st.port, "c1")?.rows).toEqual([{ id: "R1", state: "unchecked", reason: "Истёк срок живой приёмки" }]);
      expect(readRun(st.port, "c1")).toMatchObject({ state: "waiting_owner", wait_reason: "result_ready" });
      expect(w.commands.filter(({ name }) => name === "attempt.start")).toHaveLength(1);
      expect(w.puts.at(-1)?.text).toContain("Истёк срок живой приёмки");
    });

    it("ожидание места не расходует срок приёмщика", async () => {
      livePlan("окно");
      const w = liveWorld();
      let reviewers = 0;
      w.ports.caps = () => ({ authors: 2, reviewers });
      await tickWhole(w, w.ports, 6);
      expect(readCards(st.port, "c1").filter(card => card.step === -2)).toHaveLength(1);
      exec("UPDATE meta SET value=json_set(value,'$.deadline',1801000) WHERE key GLOB 'pipeline:live-plan:*'");
      w.wait(1_801_000);
      await tickWhole(w, w.ports, 3);
      expect(readRun(st.port, "c1")).toMatchObject({ state: "running", result_head: null });
      expect(w.commands.filter(({ name }) => name === "attempt.start")).toHaveLength(0);
      reviewers = 1;
      await tickWhole(w, w.ports, 1);
      const attempt = acceptorAttempt();
      expect(attempt.id).toBeTruthy();
      exec("UPDATE execution_attempt SET created_at=? WHERE id=?", [w.ports.now(), attempt.id]);
      w.wait(1_799_999);
      await tickWhole(w, w.ports, 2);
      expect(readLive(st.port, "c1")).toBeUndefined();
      w.wait(1);
      await tickWhole(w, w.ports, 3);
      expect(readLive(st.port, "c1")?.rows).toEqual([{ id: "R1", state: "unchecked", reason: "Истёк срок живой приёмки" }]);
    });

    it.each([["task.assign", "storage_busy"], ["attempt.start", "host_unavailable"]] as const)(
      "временный отказ %s переживает перезапуск, затем приёмщик запускается", async (operation, code) => {
        livePlan("окно");
        const w = liveWorld();
        const command = w.ports.command;
        let tries = 0;
        w.ports.command = async sent => sent.name === operation && ++tries === 1 ? { ok: false, code, retryable: true } : command(sent);
        await tickWhole(w, w.ports, 6);
        expect(tries).toBe(1);
        expect(readRun(st.port, "c1")).toMatchObject({ state: "running", result_head: null });
        const restarted = { ...w.ports, running: new Set<string>(), refusals: new Map() };
        w.wait(4_999);
        await tickWhole(w, restarted, 2);
        expect(tries).toBe(1);
        w.wait(1);
        await tickWhole(w, restarted, 3);
        expect(tries).toBe(2);
        expect(acceptorAttempt().id).toBeTruthy();
        expect(readLive(st.port, "c1")).toBeUndefined();
      });

    it("после третьего временного отказа пуска отдаёт итог с причиной", async () => {
      livePlan("окно");
      const w = liveWorld();
      const command = w.ports.command;
      const launch = vi.fn(() => ({ ok: false as const, code: "storage_busy", retryable: true }));
      w.ports.command = async sent => sent.name === "attempt.start" ? launch() : command(sent);
      await tickWhole(w, w.ports, 6);
      expect(launch).toHaveBeenCalledTimes(1);
      w.wait(5_000);
      await tickWhole(w, w.ports, 3);
      expect(launch).toHaveBeenCalledTimes(2);
      expect(readRun(st.port, "c1")).toMatchObject({ state: "running", result_head: null });
      w.wait(15_000);
      await tickWhole(w, w.ports, 3);
      expect(launch).toHaveBeenCalledTimes(3);
      expect(readRun(st.port, "c1")).toMatchObject({ state: "waiting_owner", wait_reason: "result_ready" });
      expect(w.puts.at(-1)?.text).toContain("Не удалось пустить приёмщика (storage\\_busy)");
    });

    it("постоянный отказ пуска сразу даёт непроверенный итог", async () => {
      livePlan("окно");
      const w = liveWorld();
      const command = w.ports.command;
      const launch = vi.fn(() => ({ ok: false as const, code: "permission_denied", retryable: false }));
      w.ports.command = async sent => sent.name === "attempt.start" ? launch() : command(sent);
      await tickWhole(w, w.ports, 8);
      expect(launch).toHaveBeenCalledTimes(1);
      expect(readRun(st.port, "c1")).toMatchObject({ state: "waiting_owner", wait_reason: "result_ready" });
      expect(w.puts.at(-1)?.text).toContain("Не удалось пустить приёмщика (permission\\_denied)");
    });

    it.each([["dispatching", "failed", "Приёмщик завершился без отчёта"], ["awaiting_input", "gone", "Приёмщик завершился без отчёта"],
      ["dispatching", "idle", "Приёмщик закончил ход без отчёта"]] as const)("попытка %s с оборванным ходом (%s) не держит заявку", async (state, seat, reason) => {
      livePlan("окно");
      const w = liveWorld();
      await tickWhole(w, w.ports, 7);
      const attempt = acceptorAttempt();
      exec("UPDATE execution_attempt SET execution_state=?, thread_id=coalesce(thread_id,'live-thread') WHERE id=?", [state, attempt.id]);
      w.ports.turnStates = async threads => new Map(threads.map(thread => [thread, { active: false, seat }]));
      w.ports.liveTurnEnded = async () => true;
      await tickWhole(w, { ...w.ports, running: new Set(), refusals: new Map() }, 4);
      expect(readLive(st.port, "c1")?.rows).toEqual([{ id: "R1", state: "unchecked", reason }]);
      expect(readRun(st.port, "c1")).toMatchObject({ state: "waiting_owner", wait_reason: "result_ready" });
    });

    it("простаивающий до первого хода тред приёмщика остаётся действующим", async () => {
      livePlan("окно");
      const w = liveWorld();
      w.ports.turnStates = async threads => new Map(threads.map(thread => [thread, { active: false, seat: "idle" }]));
      await tickWhole(w, w.ports, 9);
      expect(w.commands.filter(({ name }) => name === "attempt.start")).toHaveLength(1);
      expect(readLive(st.port, "c1")).toBeUndefined();
      expect(readRun(st.port, "c1")).toMatchObject({ state: "running", result_head: null });
      w.ports.liveTurnEnded = async () => true;
      await tickWhole(w, w.ports, 3);
      expect(readLive(st.port, "c1")?.rows).toEqual([{ id: "R1", state: "unchecked", reason: "Приёмщик закончил ход без отчёта" }]);
    });

    async function failLive(w: ReturnType<typeof liveWorld>, rows: Parameters<typeof recordLiveReport>[3]) {
      await tickWhole(w, w.ports, 6);
      const attempt = acceptorAttempt();
      run(tx => {
        const key = readLiveAttempt(tx, attempt.id)!;
        expect(beginLiveSession(tx, key, "launch", 1)).toBe(true);
        expect(markLiveReady(tx, key, "launch")).toBe(true);
        expect(markLiveAction(tx, key, "launch", "http", 1)).toBe(true);
        expect(recordLiveReport(tx, attempt.task, attempt.id, rows)).toEqual({ ok: true, repeated: false });
      });
      await tickWhole(w, { ...w.ports, running: new Set(), refusals: new Map() }, 5);
    }

    const liveRepairs = () => readCards(st.port, "c1").filter(card => card.plan_key?.startsWith("note:live-check:"));
    const failedScreen = { id: "R1", state: "fail", did: "Нажал кнопку", saw: "Ответ 500" } as const;

    it("принятые карточки входят в предел заявки для исправления приёмки", async () => {
      livePlan("запуск");
      st.port.run(`UPDATE pipeline_run SET limits_json='{"cards":4,"runHours":12}' WHERE campaign_id='c1'`);
      await failLive(liveWorld(), [failedScreen]);
      expect(liveRepairs()).toEqual([]);
      expect(readRun(st.port, "c1")).toMatchObject({ state: "waiting_owner", wait_reason: "limit_cards" });
    });

    it("оставляет место для действия и наблюдения каждого проваленного требования", async () => {
      const ids = ["R1", "R2", "R3", "R4"];
      livePlan("запуск", true, 2, ids);
      await failLive(liveWorld(), ids.map(id => ({ id, state: "fail", did: `Действие ${id} ` + "а".repeat(1450), saw: `Ответ ${id} ` + "б".repeat(1450) })));
      const what = liveRepairs()[0]?.what ?? "";
      expect(what.length).toBeLessThanOrEqual(4000);
      const rows = what.split("\n\n");
      expect(rows).toHaveLength(4);
      expect(rows.map(row => row.split("\n").map(line => [line.slice(0, 20).trimEnd(), line.at(-1)]))).toEqual([
        [["R1: Действие R1 аааа", "…"], ["Наблюдение: Ответ R1", "…"]],
        [["R2: Действие R2 аааа", "…"], ["Наблюдение: Ответ R2", "…"]],
        [["R3: Действие R3 аааа", "…"], ["Наблюдение: Ответ R3", "…"]],
        [["R4: Действие R4 аааа", "…"], ["Наблюдение: Ответ R4", "…"]],
      ]);
    });

    it("после предела повтор без примечания даёт одну доработку по последнему отчёту", async () => {
      livePlan("запуск", true, 0);
      const w = liveWorld();
      await failLive(w, [failedScreen]);
      expect(readRun(st.port, "c1")).toMatchObject({ state: "waiting_owner", wait_reason: "returns_exceeded", wait_params: { retryStage: "build" } });
      const request = { kind: "repeat", stage_key: "build", note: null } as const;
      expect(run(tx => pipelineRunsPort.control(tx, "c1", request))).toMatchObject({ ok: true, actions: [{ kind: "extra", stage_key: "build",
        what: "R1: Нажал кнопку\nНаблюдение: Ответ 500", commands: ["npm test"] }] });
      run(tx => {
        const result = pipelineRunsPort.control(tx, "c1", request);
        if (!result.ok || result.actions[0]?.kind !== "extra") throw new Error("Нет исправления приёмки");
        const by = { actor: "owner", now: 1 };
        tx.run("INSERT INTO task (id,campaign_id,project_id,title,phase,availability,created_at,updated_at,created_by) VALUES ('retry-live','c1','p1','Исправление','ready','runnable',1,1,'seed')");
        pipelineRunsPort.addControlCard(tx, "c1", "retry-live", result.actions[0], by);
        pipelineRunsPort.returned(tx, "c1", "build", by);
      });
      expect(liveRepairs()).toMatchObject([{ task_id: "retry-live" }]);
      expect(readRun(st.port, "c1")).toMatchObject({ state: "running", stage_key: "build", wait_reason: null });
      await mergeLiveRepair(w, "retry-live");
      expect(liveRepairs()).toMatchObject([{ task_id: "retry-live" }]);
    });

    async function mergeLiveRepair(w: ReturnType<typeof liveWorld>, taskId: string) {
      const head = "ffffffffffffffffffffffffffffffffffffffff";
      w.ports.branch.head = async () => ({ ok: true, value: head });
      run(tx => {
        tx.run("UPDATE task SET phase='accepted' WHERE id=?", [taskId]);
        tx.run("UPDATE execution_attempt SET execution_state='finished' WHERE task_id=?", [taskId]);
        patchCard(tx, taskId, { head_commit: head, merge: { round: 1, outcome: "merged", files: [] } }, { actor: "pipeline", now: 1 });
      });
      await tickWhole(w, { ...w.ports, running: new Set(), refusals: new Map() }, 7);
      expect(wholeCheckOf(st.port, "c1")).toMatchObject({ outcome: "pass", candidateHead: "ffffffffffffffffffffffffffffffffffffffff" });
      expect(readCards(st.port, "c1").filter(card => card.step === -2).map(card => card.round).sort()).toEqual([1, 2]);
      expect(st.port.all("SELECT head FROM live_run ORDER BY rowid")).toEqual([
        { head: "eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee" }, { head: "ffffffffffffffffffffffffffffffffffffffff" },
      ]);
    }

    it.each([2, 0])("предел %i: дефект даёт одну карточку или ожидание владельца", async returns => {
      livePlan("запуск", true, returns);
      const w = liveWorld();
      await failLive(w, [failedScreen]);
      const repairs = liveRepairs();
      if (returns === 0) {
        expect(repairs).toEqual([]);
        expect(readRun(st.port, "c1")).toMatchObject({ state: "waiting_owner", wait_reason: "returns_exceeded" });
      } else {
        expect(repairs).toMatchObject([{ kind: "work", stage_key: "build", what: "R1: Нажал кнопку\nНаблюдение: Ответ 500", commands: ["npm test"] }]);
        expect(readRun(st.port, "c1")).toMatchObject({ state: "running", result_head: null });
        await mergeLiveRepair(w, repairs[0]!.task_id);
      }
    });

    function mergedPlan(returns = 3) {
      run((tx) => {
        const by = { actor: "pipeline", now: 1 };
        const definition = { ...DEFINITION, stages: [
          { ...STAGE, key: "plan", kind: "plan" as const, produces: "docs/{run}/plan.json" },
          { ...STAGE, key: "build", kind: "fanout" as const, returns, verify: [{ kind: "commands" as const }] },
          DEFINITION.stages[1]!,
        ] };
        expect(saveVersion(tx, { id: "whole", name: "План", definition, base_version: 0 }, by)).toMatchObject({ ok: true });
        tx.run("UPDATE pipeline_run SET pipeline_id = 'whole', stage_key = 'o' WHERE campaign_id = 'c1'");
        const planned = [
          { key: "api", title: "Сервер", what: "Поправить ответ", role: null, label: null, after: [], commands: ["npm test", "npm run lint"] },
          { key: "ui", title: "Окно", what: "Использовать ответ", role: null, label: null, after: [], commands: ["npm test"] },
        ];
        for (const [id, stage, plan] of [["tp", "plan", null], ["api", "build", planned[0]!], ["ui", "build", planned[1]!]] as const) {
          tx.run("INSERT INTO task (id, campaign_id, project_id, title, phase, availability, rev, created_at, updated_at, created_by) VALUES (?, 'c1', 'p1', ?, 'accepted', 'runnable', 1, 1, 1, 'pipeline')", [id, plan?.title ?? "План"]);
          addCard(tx, { task_id: id, campaign_id: "c1", stage_key: stage, kind: "work", plan_key: plan?.key ?? null, role: null, label: null, what: null, commands: plan?.commands ?? null, subject_task_id: null, step: null, round: 1 }, by);
        }
        patchCard(tx, "tp", { plan: { ok: true, cards: planned }, plan_round: 1 }, by);
      });
    }

    const passedWhole = { ok: true, value: { checks: [{ exitCode: 0, timedOut: false }, { exitCode: 0, timedOut: false }], tail: "" } } as const;
    const failedWhole = { ok: true, value: { checks: [{ exitCode: 1, timedOut: false }, { exitCode: 0, timedOut: false }], tail: "FAIL Ответ не читается" } } as const;
    const tickWhole = async (w: ReturnType<typeof world>, ports: DriverPorts, count: number) => {
      for (let i = 0; i < count; i++) {
        await drive(ports, "c1");
        await w.settle();
      }
    };

    function seedPassport(command: string | null = null) {
      exec("INSERT OR IGNORE INTO project(id,name,created_at,updated_at,created_by) VALUES ('p1','Стенд',1,1,'seed')");
      if (command) exec("INSERT INTO project_passport(project_id,check_json,updated_at,updated_by) VALUES ('p1',?,1,'seed')",
        [JSON.stringify({ command, source: "Владелец", by: "owner" })]);
      exec("INSERT INTO meta(key,value,created_at,updated_at,created_by) VALUES ('pipeline:whole-check:c1:passport-base',?,1,1,'seed')", [ORIGINAL]);
    }

    function seedRules(...commands: string[]) {
      exec("UPDATE pipeline_run SET rules_json=? WHERE campaign_id='c1'", [JSON.stringify(commands.map((command, index) =>
        ({ id: `rule-${index + 1}`, text: "Проверять изменения проекта", command })))]);
    }

    it.each([
      { mixed: true, lintFailed: false }, { mixed: false, lintFailed: false }, { mixed: false, lintFailed: true },
    ])("известные падения каждого источника и общая проверка: новый тест $mixed, линтер $lintFailed", async ({ mixed, lintFailed }) => {
      mergedPlan();
      seedPassport("npm test");
      seedRules("npm test");
      const head = "b".repeat(40);
      for (const id of ["api", "ui"]) run(tx => {
        const by = { actor: "pipeline", now: 1 };
        patchCard(tx, id, { head_commit: head }, by);
        tx.run(`INSERT INTO pipeline_check (task_id,step,round,commit_sha,started_at,finished_at,outcome,report_json,created_at,updated_at,created_by)
          VALUES (?,0,1,?,1,2,'fail',?,1,2,'pipeline')`, [id, head, JSON.stringify({
          comparisonVersion: 2, preexisting: true, previousFailures: [{ confirmed: true, criterionId: "api-test", command: "npm test", base: ORIGINAL, tool: "vitest",
            old: ["client.test.ts > reads response"], fresh: [] }],
        })]);
      });
      const w = world();
      const runCheck = async () => ({ ok: true as const, value: { checks: [
        { exitCode: 1, timedOut: false, digest: { tool: "vitest", unit: "tests" as const, passed: 1, failed: mixed ? 2 : 1,
          skipped: 0, warnings: null, failures: [], more: [], hidden: 0, lines: 30,
          comparisonVersion: 2 as const, testFailures: mixed ? ["client.test.ts > reads response", "client.test.ts > retries"] : ["client.test.ts > reads response"] } },
        { exitCode: lintFailed ? 2 : 0, timedOut: false },
      ], tail: "FAIL client.test.ts", commandTails: ["FAIL client.test.ts", "Lint: src/api.ts"] } });
      await tickWhole(w, { ...w.ports, wholeCheck: { allowed: () => true, run: runCheck } }, 5);
      if (mixed) {
        expect(wholeCheckOf(st.port, "c1")).toMatchObject({ outcome: "fail", checks: [{ exitCode: 1 }, { exitCode: 0 }] });
      } else if (lintFailed) {
        const repair = readCards(st.port, "c1").find(card => card.plan_key?.startsWith("note:whole-check:"));
        expect(repair?.what).toContain("Команда: npm run lint\nКод выхода: 2.\n\nLint: src/api.ts");
        expect(repair?.what).not.toContain("FAIL client.test.ts");
      } else {
        expect(wholeCheckOf(st.port, "c1")).toMatchObject({ outcome: "pass",
          checks: [{ exitCode: 1, previousFailures: ["client.test.ts > reads response"] }, { exitCode: 0 }],
          projectCheck: { outcome: "preexisting", candidate: { exitCode: 1 } },
          ruleChecks: [{ outcome: "preexisting", candidate: { exitCode: 1 } }] });
        expect(readRun(st.port, "c1")).toMatchObject({ wait_reason: "result_ready", wait_params: { checkedCommands: 1 } });
        expect(w.puts.at(-1)?.text).toContain("Падало до этой карточки: client.test.ts");
      }
    });

    it("общая команда паспорта и двух правил запускается один раз", async () => {
      mergedPlan();
      seedPassport("make check");
      seedRules("make check", "make check");
      const w = world();
      const host = vi.fn<NonNullable<DriverPorts["wholeCheck"]>["run"]>(async (_where, _head, commands) =>
        ({ ok: true, value: { checks: commands.map(() => ({ exitCode: 0, timedOut: false })), tail: "" } }));
      await tickWhole(w, { ...w.ports, wholeCheck: { allowed: () => true, run: host } }, 5);
      expect(host.mock.calls.map(([, , commands]) => commands)).toEqual([["npm test", "npm run lint"], ["make check"]]);
      expect(wholeCheckOf(st.port, "c1")?.ruleChecks).toMatchObject([
        { command: "make check", ids: ["rule-1", "rule-2"], outcome: "pass" },
      ]);
      expect(w.puts.at(-1)?.text).toContain("Команды правил проекта");
    });

    it.each([
      { base: 0, timedOut: false, outcome: "fail", repair: ["make rule"], wait: null },
      { base: 2, timedOut: false, outcome: "preexisting", repair: undefined, wait: "result_ready" },
      { base: 0, timedOut: true, outcome: "unavailable", repair: undefined, wait: "result_ready" },
    ])("измеряет команду правила без паспорта: $outcome", async ({ base, timedOut, outcome, repair, wait }) => {
      mergedPlan();
      seedPassport();
      seedRules("make rule");
      const w = world();
      await tickWhole(w, { ...w.ports, wholeCheck: { allowed: () => true, run: async (_where, head, commands) =>
        commands[0] !== "make rule" ? passedWhole : { ok: true, value: {
          checks: [{ exitCode: head === ORIGINAL ? base : 2, timedOut: head !== ORIGINAL && timedOut }], tail: "Сбой правила",
        } } } }, 5);
      expect(wholeCheckOf(st.port, "c1")?.ruleChecks).toMatchObject([{ ids: ["rule-1"], outcome }]);
      const fix = readCards(st.port, "c1").find(card => card.plan_key === "note:whole-check:eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee");
      expect(fix?.commands).toEqual(repair);
      expect(readRun(st.port, "c1")?.wait_reason).toBe(wait);
    });

    it("выполняет только команду правила, когда выключен паспорт и у карточек нет команд", async () => {
      mergedPlan();
      seedPassport("make passport");
      seedRules("make rule");
      exec("UPDATE project_passport SET check_off=1 WHERE project_id='p1'");
      exec("UPDATE pipeline_card SET commands_json=NULL WHERE campaign_id='c1'");
      const w = world();
      const host = vi.fn<NonNullable<DriverPorts["wholeCheck"]>["run"]>(async () =>
        ({ ok: true, value: { checks: [{ exitCode: 0, timedOut: false }], tail: "" } }));
      await tickWhole(w, { ...w.ports, wholeCheck: { allowed: () => true, run: host } }, 5);
      expect(host.mock.calls.map(([, , commands]) => commands)).toEqual([["make rule"]]);
      expect(readRun(st.port, "c1")?.wait_params).toMatchObject({ checkedCommands: 1 });
      expect(wholeCheckOf(st.port, "c1")).toMatchObject({
        projectSetting: "off", ruleChecks: [{ command: "make rule", outcome: "pass" }],
      });
    });

    it("правила продолжают общую проверку после перезапуска с незавершённой исходной вершины", async () => {
      mergedPlan();
      seedPassport();
      seedRules("make first", "make second");
      const first = world();
      const restarted = world();
      const seen: [string, string[]][] = [];
      const check: NonNullable<DriverPorts["wholeCheck"]> = { allowed: () => true, run: async (_target, head, cmds) => {
        seen.push([head, [...cmds]]);
        if (cmds[0] === "npm test") return passedWhole;
        if (head === ORIGINAL && !first.unloaded.now) {
          first.unloaded.now = true;
          return { ok: false, error: { code: "AdapterUnavailable", message: "Перезапуск" } };
        }
        return { ok: true, value: { checks: [{ exitCode: cmds[0] === "make first" ? 0 : 2, timedOut: false }], tail: "Сбой" } };
      } };
      await tickWhole(first, { ...first.ports, wholeCheck: check }, 3);
      expect(first.unloaded.now).toBe(true);
      await tickWhole(restarted, { ...restarted.ports, wholeCheck: check }, 5);
      expect(seen).toEqual([
        ["eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee", ["npm test", "npm run lint"]],
        ["eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee", ["make first"]],
        ["eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee", ["make second"]],
        ["aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", ["make second"]],
        ["aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", ["make second"]],
      ]);
      expect(wholeCheckOf(st.port, "c1")?.ruleChecks).toMatchObject([
        { command: "make first", outcome: "pass" }, { command: "make second", outcome: "preexisting" },
      ]);
    });

    it("сдаёт общие команды карточек и правил один раз с отдельным хвостом по каждой", async () => {
      mergedPlan();
      seedPassport("npm test");
      seedRules("npm test", "npm run lint");
      const w = world();
      const host = vi.fn<NonNullable<DriverPorts["wholeCheck"]>["run"]>(async () => ({ ok: true, value: {
        ...failedWhole.value, tail: "Общий хвост",
        projectTails: [{ command: "npm test", tail: "Хвост тестов" }, { command: "npm run lint", tail: "Хвост линтера" }],
      } }));
      await tickWhole(w, { ...w.ports, wholeCheck: { allowed: () => true, run: host } }, 5);
      expect(host.mock.calls.map(([, , commands, , options]) => ({ commands, options }))).toEqual([
        { commands: ["npm test", "npm run lint"], options: { projectCommands: ["npm test", "npm run lint"] } },
      ]);
      expect(wholeCheckOf(st.port, "c1")?.ruleChecks).toMatchObject([
        { command: "npm test", outcome: "fail", candidate: { summary: "код 1\nХвост тестов" },
          sourceRefs: [{ taskId: "api", round: 1, commandNo: 1 }, { taskId: "ui", round: 1, commandNo: 1 }] },
        { command: "npm run lint", outcome: "pass", candidate: { summary: "код 0\nХвост линтера" } },
      ]);
      expect(readRun(st.port, "c1")?.wait_reason).toBeNull();
    });

    it("совпавшая команда паспорта запускается один раз, зелёная заявка не проверяет исходную вершину", async () => {
      mergedPlan();
      seedPassport("npm test");
      const w = world();
      const seen: [string, string[]][] = [];
      const ports: DriverPorts = { ...w.ports, wholeCheck: { allowed: () => true, run: async (_target, head, cmds) => {
        seen.push([head, [...cmds]]);
        return { ok: true, value: { checks: cmds.map(() => ({ exitCode: 0, timedOut: false })), tail: "" } };
      } } };
      await tickWhole(w, ports, 4);
      expect(seen).toEqual([
        ["eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee", ["npm test", "npm run lint"]],
      ]);
      expect(readRun(st.port, "c1")?.wait_reason).toBe("result_ready");
      expect(w.puts.at(-1)?.text).toContain("Команда проекта");
    });

    it("очищает вывод и поля разбора до построения и обрезки сводки", async () => {
      const fixture = "фиктивный-секрет-для-теста";
      const redact = <T>(value: T): T => typeof value === "string" ? (value.replaceAll(fixture, "[redacted]") as T) : value;
      bindCleaner(uow, createCleaner({ text: redact, record: redact, dirty: value => value !== redact(value), holds: () => false },
        () => { throw new Error("очистка"); }));
      const output: CommandResult = { exitCode: 1, timedOut: false, digest: {
        tool: "vitest", unit: "tests", passed: 0, failed: 1, skipped: 0, warnings: 0, hidden: 0, lines: 1,
        failures: [{ name: fixture, text: fixture }], more: [fixture],
      } };
      const render: CheckDigestRenderer = (_command, _result, digest, tail) => [digest.failures[0]?.name, digest.failures[0]?.text, digest.more[0], tail.slice(0, 12)].join(" ");
      const evidence = projectCommandEvidence("head", "make check", output, fixture, render, uow);
      expect(evidence.summary).toBe("[redacted] [redacted] [redacted] [redacted]");
      mergedPlan();
      seedPassport("make check");
      const w = world();
      await tickWhole(w, { ...w.ports, renderCheckDigest: render, wholeCheck: { allowed: () => true, run: async (_target, _head, cmds) =>
        cmds[0] === "make check" ? { ok: true, value: { checks: [output], tail: fixture } } : passedWhole } }, 5);
      const report = wholeCheckOf(st.port, "c1")?.projectCheck;
      expect(report?.outcome).toBe("preexisting");
      expect(report?.candidate.summary).toBe("[redacted] [redacted] [redacted] [redacted]");
      expect(w.puts.at(-1)?.text).toContain("[redacted] [redacted] [redacted] [redacted]");
      expect(w.puts.at(-1)?.text).not.toContain("фиктивный-се");
    });

    it("совпавшая команда паспорта обязательна и сохраняет связи с карточками", async () => {
      mergedPlan();
      seedPassport("npm test");
      const w = world();
      const host = vi.fn(async (_where, _head, cmds: readonly string[]) => cmds.length === 2 ? failedWhole : {
        ok: true as const, value: { checks: [{ exitCode: cmds[0] === "npm test" ? 1 : 0, timedOut: false }], tail: "ошибка" },
      });
      await tickWhole(w, { ...w.ports, wholeCheck: { allowed: () => true, run: host } }, 4);
      expect(host.mock.calls.map(([, , commands]) => commands)).toEqual([["npm test", "npm run lint"]]);
      expect(wholeCheckOf(st.port, "c1")?.projectCheck).toMatchObject({ outcome: "fail", sourceRefs: [
        { taskId: "api", round: 1, commandNo: 1 }, { taskId: "ui", round: 1, commandNo: 1 },
      ] });
    });

    it.each([
      [1, "no such host", 0, "", "fail"],
      [127, "", 0, "", "fail"],
      [1, "no such host", 1, "другая ошибка", "preexisting"],
    ] as const)("сравнивает признак инфраструктуры с исходной вершиной (%s %s)", async (exitCode, tail, baseCode, baseTail, outcome) => {
      mergedPlan();
      seedPassport("make check");
      const w = world();
      await tickWhole(w, { ...w.ports, wholeCheck: { allowed: () => true, run: async (_target, head, cmds) =>
        cmds[0] === "make check" ? { ok: true, value: { checks: [{ exitCode: head === ORIGINAL ? baseCode : exitCode, timedOut: false }],
          tail: head === ORIGINAL ? baseTail : tail } } : passedWhole } }, 5);
      expect(wholeCheckOf(st.port, "c1")?.projectCheck).toMatchObject({ outcome, baseline: { head: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" } });
    });

    it.each(["код", "владелец"] as const)("команда появилась в заявке (%s)", async origin => {
      mergedPlan();
      seedPassport(origin === "владелец" ? "make check" : null);
      const w = world();
      const host = vi.fn(async (_where, head: string, cmds: readonly string[]) => cmds[0] !== "make check" ? passedWhole : {
        ok: true as const, value: { checks: [{ exitCode: 2, timedOut: false }],
          tail: head === ORIGINAL ? "make: *** No rule to make target 'check'. Stop." : "FAIL" },
      });
      await tickWhole(w, { ...w.ports, wholeCheck: { allowed: () => true, run: host }, readPassportFiles: async (_where, head) =>
        new Map([["Makefile", head === ORIGINAL ? "test:\n" : "check:\n"]]) }, 5);
      expect(wholeCheckOf(st.port, "c1")?.projectCheck).toMatchObject({ outcome: "fail", reason: "до заявки такой команды не было" });
      expect(readCards(st.port, "c1").find(card => card.plan_key?.startsWith("note:whole-check:"))?.what).toContain("до заявки такой команды не было");
      if (origin === "код") expect(host.mock.calls.map(([, head]) => head)).toEqual([
        "eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee", "eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee",
      ]);
    });

    it.each(["нет ответа", "исключение", "чужая ветка"])("сбой чтения без известной команды явно виден при приёмке (%s)", async failure => {
      mergedPlan();
      seedPassport();
      exec("UPDATE pipeline_card SET commands_json = NULL WHERE campaign_id = 'c1'");
      if (failure === "чужая ветка") exec("INSERT INTO project_passport(project_id,check_json,updated_at,updated_by) VALUES ('p1',?,1,'pipeline')",
        [JSON.stringify({ command: "make test", source: "Makefile: test", by: "code" })]);
      const w = world();
      const readPassportFiles = async () => {
        if (failure === "исключение") throw new Error("Сбой чтения описи");
        return undefined;
      };
      await tickWhole(w, { ...w.ports, readPassportFiles }, 5);
      expect(readRun(st.port, "c1")).toMatchObject({ wait_reason: "result_ready", wait_params: {
        projectCheckNote: "Команда проекта не проверена: не удалось прочитать файлы проекта",
      } });
      expect(wholeCheckOf(st.port, "c1")?.projectCheck).toMatchObject({ outcome: "unavailable", reason: "не удалось прочитать файлы проекта" });
      expect(w.puts.at(-1)?.text).toContain("не проверено: не удалось прочитать файлы проекта");
    });

    it.each([null, "make check"])("команда владельца отменяет ранее показанный итог (%s)", async old => {
      mergedPlan();
      seedPassport(old);
      if (old === null) exec("UPDATE pipeline_card SET commands_json = NULL WHERE campaign_id = 'c1'");
      const w = world();
      const calls: string[] = [];
      const ports: DriverPorts = { ...w.ports, wholeCheck: { allowed: () => true, run: async (_where, _head, commands) => {
        calls.push(...commands);
        return { ok: true, value: { checks: commands.map(() => ({ exitCode: 0, timedOut: false })), tail: "" } };
      } } };
      await tickWhole(w, ports, 5);
      const offered = readRun(st.port, "c1")!;
      expect(offered.wait_reason).toBe("result_ready");
      exec("INSERT INTO project_passport(project_id,check_json,updated_at,updated_by) VALUES ('p1',?,2,'owner') ON CONFLICT(project_id) DO UPDATE SET check_json=excluded.check_json",
        [JSON.stringify({ command: "make verify", source: "Владелец", by: "owner" })]);
      expect(wholeOfferState(st.port, offered)).toBe("stale");
      await tickWhole(w, ports, 6);
      expect(calls.at(-1)).toBe("make verify");
      expect(w.puts.at(-1)?.text).toContain("make verify");
    });

    it("находка из другой ветки оставляет итог привязанным к своей вершине", async () => {
      mergedPlan();
      seedPassport();
      const w = world();
      await tickWhole(w, { ...w.ports, readPassportFiles: async () => new Map([["Makefile", "check:\n"]]), wholeCheck: {
        allowed: () => true, run: async (_where, _head, commands) => ({ ok: true, value: {
          checks: commands.map(() => ({ exitCode: 0, timedOut: false })), tail: "",
        } }),
      } }, 5);
      const offered = readRun(st.port, "c1")!;
      expect(wholeOfferState(st.port, offered)).toBe("bound");
      exec("UPDATE project_passport SET check_json=? WHERE project_id='p1'", [JSON.stringify({ command: "make test", source: "Makefile: test", by: "code" })]);
      expect(wholeOfferState(st.port, offered)).toBe("bound");
      expect(wholeCheckOf(st.port, "c1")?.projectCheck?.command).toBe("make check");
    });

    it.each(["карточки", "кандидат"])("выключение после %s сохраняет замеры карточек и прекращает проверку проекта", async phase => {
      mergedPlan();
      seedPassport("make check");
      const w = world();
      const calls: string[] = [];
      await tickWhole(w, { ...w.ports, wholeCheck: { allowed: () => true, run: async (_where, head, commands) => {
        calls.push(commands.join(", "));
        if ((phase === "карточки" && commands[0] === "npm test") || (phase === "кандидат" && commands[0] === "make check" && head !== ORIGINAL)) {
          exec("UPDATE project_passport SET check_off=1 WHERE project_id='p1'");
        }
        return commands[0] === "make check" ? { ok: true, value: { checks: [{ exitCode: 1, timedOut: false }], tail: "сбой" } } : passedWhole;
      } } }, 6);
      const expected = phase === "карточки" ? ["npm test, npm run lint"] : ["npm test, npm run lint", "make check"];
      expect(calls).toEqual(expected);
      expect(readRun(st.port, "c1")?.wait_reason).toBe("result_ready");
      expect(wholeCheckOf(st.port, "c1")?.checks.map(check => check.command)).toEqual(["npm test", "npm run lint"]);
    });

    it("исчезнувшая цель заменяется по собранной вершине", async () => {
      mergedPlan();
      seedPassport();
      exec("INSERT INTO project_passport(project_id,check_json,updated_at,updated_by) VALUES ('p1',?,1,'seed')",
        [JSON.stringify({ command: "make check", source: "Makefile: check", by: "code" })]);
      const w = world();
      const seen: string[] = [];
      const readPassportFiles = vi.fn(async (_where, head: string) => {
        expect(head).toBe("eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee");
        return new Map([["Makefile", "test:\n"], ["package.json", '{"scripts":{"verify":"v"}}'], ["package-lock.json", "{}"]]);
      });
      const ports: DriverPorts = { ...w.ports, readPassportFiles, wholeCheck: { allowed: () => true, run: async (_target, _head, cmds) => {
        seen.push(...cmds);
        return { ok: true, value: { checks: cmds.map(() => ({ exitCode: 0, timedOut: false })), tail: "" } };
      } } };
      await tickWhole(w, ports, 5);
      expect(seen).toEqual(["npm test", "npm run lint", "npm ci && npm run verify"]);
      expect(JSON.parse(all<{ check_json: string }>("SELECT check_json FROM project_passport")[0]!.check_json)).toEqual({
        command: "npm ci && npm run verify", source: "package.json: verify", by: "code",
      });
      expect(wholeCheckOf(st.port, "c1")?.projectCheck).toMatchObject({ command: "npm ci && npm run verify", outcome: "pass" });
    });

    it("сбой чтения файлов не отменяет команду, уже найденную на этой вершине", async () => {
      mergedPlan();
      seedPassport();
      const w = world();
      let readable = true;
      const seen: string[] = [];
      const readPassportFiles = async () => readable ? new Map([["Makefile", "check:\n"]]) : undefined;
      await tickWhole(w, { ...w.ports, readPassportFiles, wholeCheck: { allowed: () => true, run: async (_target, _head, cmds) => {
        seen.push(...cmds);
        if (cmds[0] === "make check") {
          readable = false;
          exec("UPDATE project_passport SET check_json=? WHERE project_id='p1'", [JSON.stringify({ command: "make test", source: "Makefile: test", by: "code" })]);
        }
        return { ok: true, value: { checks: cmds.map(() => ({ exitCode: 0, timedOut: false })), tail: "" } };
      } } }, 5);
      expect(seen).toEqual(["npm test", "npm run lint", "make check"]);
      expect(wholeCheckOf(st.port, "c1")?.projectCheck).toMatchObject({ command: "make check", outcome: "pass" });
      expect(readRun(st.port, "c1")?.wait_reason).toBe("result_ready");
    });

    it("после успеха паспорта временный отказ чтения вершины не теряет итог за 16 проходов", async () => {
      mergedPlan();
      seedPassport();
      const w = world();
      let reads = 0;
      const seen: string[][] = [];
      const head = w.ports.branch.head;
      w.ports.branch.head = async where => seen.some(commands => commands[0] === "make check") && ++reads % 2 === 1
        ? { ok: false, error: { code: "AdapterUnavailable", message: "Машина занята" } } : head(where);
      await tickWhole(w, { ...w.ports, readPassportFiles: async () => new Map([["Makefile", "check:\n"]]),
        wholeCheck: { allowed: () => true, run: async (_target, _head, commands) => {
          seen.push([...commands]);
          return { ok: true, value: { checks: commands.map(() => ({ exitCode: 0, timedOut: false })), tail: "" } };
        } } }, 16);
      expect(seen).toEqual([["npm test", "npm run lint"], ["make check"]]);
      expect(readRun(st.port, "c1")?.wait_reason).toBe("result_ready");
      expect(wholeCheckOf(st.port, "c1")?.projectCheck).toMatchObject({ command: "make check", outcome: "pass" });
    });

    it("постоянный отказ чтения вершины после записи итога учитывается как отказ и не гоняет предъявление", async () => {
      mergedPlan();
      seedPassport("make check");
      const w = world();
      const head = w.ports.branch.head;
      let checks = 0;
      w.ports.branch.head = async where => w.puts.length > 0
        ? { ok: false, error: { code: "AdapterUnavailable", message: "Машина занята" } } : head(where);
      await tickWhole(w, { ...w.ports, wholeCheck: { allowed: () => true, run: async (_target, _head, commands) => {
        checks++;
        return { ok: true, value: { checks: commands.map(() => ({ exitCode: 0, timedOut: false })), tail: "" } };
      } } }, 16);
      expect(checks).toBe(2);
      expect(w.puts.length).toBeLessThan(8);
      expect([...w.ports.refusals.values()].some(refusal => refusal.code === "AdapterUnavailable")).toBe(true);
    });

    it("чередование пустой описи и отказа чтения не повторяет команды карточек за 16 проходов", async () => {
      mergedPlan();
      seedPassport();
      const w = world();
      let scans = 0;
      const host = vi.fn(async () => passedWhole);
      await tickWhole(w, { ...w.ports, readPassportFiles: async () => ++scans % 2 === 1 ? new Map() : undefined,
        wholeCheck: { allowed: () => true, run: host } }, 16);
      expect(host).toHaveBeenCalledTimes(1);
      expect(readRun(st.port, "c1")?.wait_reason).toBe("result_ready");
      expect(wholeCheckOf(st.port, "c1")?.projectCheck).toBeUndefined();
    });

    it("сверяет ту же цель на исходной вершине её командой и показывает обе команды", async () => {
      mergedPlan(0);
      seedPassport();
      const w = world();
      const seen: string[][] = [];
      const ports: DriverPorts = { ...w.ports, readPassportFiles: async (_where, head) => new Map([
        ["package.json", '{"scripts":{"verify":"exit 0","check":"node check.js"}}'],
        ...(head === ORIGINAL ? [] : [["package-lock.json", "{}"]] as const),
      ]), wholeCheck: { allowed: () => true, run: async (_where, head, cmds) => {
        seen.push([...cmds]);
        if (cmds[0] === "npm test") return passedWhole;
        return { ok: true, value: { checks: [{ exitCode: head === ORIGINAL && cmds[0] === "npm run check" ? 0 : 1, timedOut: false }], tail: "Сводка" } };
      } } };
      await tickWhole(w, ports, 5);
      expect(seen).toEqual([["npm test", "npm run lint"], ["npm ci && npm run check"], ["npm run check"]]);
      expect(wholeCheckOf(st.port, "c1")?.projectCheck).toMatchObject({ outcome: "fail", baseline: { command: "npm run check", exitCode: 0 } });
      const summary = readCards(st.port, "c1").find(card => card.kind === "summary")!;
      expect(run(tx => pipelineRunsPort.showAsIs(tx, "c1", summary.task_id, { actor: "owner", now: 3 }))).toBe(true);
      await tickWhole(w, ports, 3);
      expect(w.puts.at(-1)?.text).toContain("npm ci && npm run check");
      expect(w.puts.at(-1)?.text).toContain("команда: npm run check");
    });

    it("совпавшая обязательная команда получает режим паспорта и показывает изменённые файлы", async () => {
      mergedPlan();
      seedPassport("npm test");
      const w = world();
      const host = vi.fn<NonNullable<DriverPorts["wholeCheck"]>["run"]>(async (_where, _head, _commands, _stopped, options) => ({
        ok: true, value: { checks: [{ exitCode: 0, timedOut: false, ...(options ? { changedPaths: ["src/formatted.ts"] } : {}) },
          { exitCode: 0, timedOut: false }], tail: "" },
      }));
      await tickWhole(w, { ...w.ports, wholeCheck: { allowed: () => true, run: host } }, 5);
      expect(host.mock.calls.map(([, , commands, , options]) => ({ commands, options }))).toEqual([
        { commands: ["npm test", "npm run lint"], options: { projectCommand: "npm test" } },
      ]);
      expect(wholeCheckOf(st.port, "c1")?.projectCheck?.candidate.changedPaths).toEqual(["src/formatted.ts"]);
      expect(w.puts.at(-1)?.text).toContain("команда меняет файлы: src/formatted.ts");
    });

    it("провал команды проекта при зелёной исходной вершине создаёт карточку исправления", async () => {
      mergedPlan();
      seedPassport("make check");
      const w = world();
      await tickWhole(w, { ...w.ports, wholeCheck: { allowed: () => true, run: async (_target, head, cmds) =>
        cmds[0] === "make check" ? { ok: true, value: { checks: [{ exitCode: head === ORIGINAL ? 0 : 2, timedOut: false }], tail: "Сбой проверки" } } : passedWhole } }, 5);
      const fix = readCards(st.port, "c1").find(card => card.plan_key === "note:whole-check:eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee");
      expect(fix?.commands).toEqual(["make check"]);
      expect(fix?.what).toContain("Сбой проверки");
      expect(readRun(st.port, "c1")?.wait_reason).toBeNull();
    });

    it("паспорт после перезапуска сравнивает только исходную вершину и показывает оба падения", async () => {
      mergedPlan();
      seedPassport("make check");
      const first = world();
      const restarted = world();
      const seen: [string, string[]][] = [];
      const check: NonNullable<DriverPorts["wholeCheck"]> = { allowed: () => true, run: async (_target, head, cmds) => {
        seen.push([head, [...cmds]]);
        if (cmds[0] !== "make check") return passedWhole;
        if (head === ORIGINAL && !first.unloaded.now) {
          first.unloaded.now = true;
          return { ok: false, error: { code: "AdapterUnavailable", message: "Перезапуск" } };
        }
        return { ok: true, value: { checks: [{ exitCode: 2, timedOut: false }], tail: head === ORIGINAL ? "Падение исходной" : "Падение собранной" } };
      } };
      await tickWhole(first, { ...first.ports, wholeCheck: check }, 3);
      expect(first.unloaded.now).toBe(true);
      await tickWhole(restarted, { ...restarted.ports, wholeCheck: check }, 5);
      expect(seen).toEqual([
        ["eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee", ["npm test", "npm run lint"]],
        ["eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee", ["make check"]],
        ["aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", ["make check"]],
        ["aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", ["make check"]],
      ]);
      expect(readRun(st.port, "c1")?.wait_reason).toBe("result_ready");
      expect(restarted.puts.at(-1)?.text).toContain("падало до заявки");
      expect(restarted.puts.at(-1)?.text).toContain("Падение исходной");
      expect(restarted.puts.at(-1)?.text).toContain("Падение собранной");
    });

    it.each([
      [{ exitCode: 127, timedOut: false, missing: true }, "", "нет программы"],
      [{ exitCode: 2, timedOut: false }, "make: *** [check] Error 127", "нет программы"],
      [{ exitCode: null, timedOut: true }, "", "истёк срок"],
      [{ exitCode: 1, timedOut: false }, "EAI_AGAIN registry.invalid", "недоступна сеть"],
      [{ exitCode: 0, timedOut: false, changedPaths: ["src/formatted.ts"] }, "", "команда меняет файлы: src/formatted.ts"],
    ] as const)("паспорт не удерживает приёмку при %j", async (output, tail, label) => {
      mergedPlan();
      seedPassport("make check");
      const w = world();
      await tickWhole(w, { ...w.ports, wholeCheck: { allowed: () => true, run: async (_target, _head, cmds) =>
        cmds[0] === "make check" ? { ok: true, value: { checks: [output], tail } } : passedWhole } }, 5);
      expect(readRun(st.port, "c1")?.wait_reason).toBe("result_ready");
      expect(w.puts.at(-1)?.text).toContain(label);
    });

    const knownPerformance = () => exec("INSERT INTO meta (key,value,created_at,updated_at,created_by) VALUES ('pipeline:performance-plan:c1','{\"budgetMs\":300000,\"onEachCard\":false}',1,1,'seed')");

    it("проверяет собранный коммит от начала заявки и открывает исправление общей сверки", async () => {
      mergedPlan();
      seedCheckScheme();
      exec("INSERT INTO meta (key,value,created_at,updated_at,created_by) VALUES ('pipeline:scheme-base:c1',?,1,1,'seed')", [ORIGINAL]);
      const w = world();
      const graph = vi.fn<NonNullable<DriverPorts["schemeGraph"]>>(async () => ({ kind: "graph", before: [], added: [],
        after: [{ from: "web.go", to: "core/main.go", line: 29 }] }));
      await tickWhole(w, { ...w.ports, schemeGraph: graph, wholeCheck: { allowed: () => true, run: async () => passedWhole } }, 4);
      expect(graph).toHaveBeenCalledExactlyOnceWith({ projectId: "p1", target: { request: "c1", repository: "/srv/web", hostId: "h1" },
        head: "eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee", initial: { commit: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" } });
      expect(readRun(st.port, "c1")?.wait_reason).toBeNull();
      expect(readCards(st.port, "c1").find(card => card.what?.includes("Общая сверка"))?.what)
        .toBe("Общая сверка архитектурной схемы не пройдена.\nweb.go:29 — web → core (нет направления)");
    });

    it("недоступная общая сверка видна в итоге и не мешает приёмке", async () => {
      mergedPlan();
      seedCheckScheme();
      exec("INSERT INTO meta (key,value,created_at,updated_at,created_by) VALUES ('pipeline:scheme-base:c1',?,1,1,'seed')", [ORIGINAL]);
      const w = world();
      await tickWhole(w, { ...w.ports, schemeGraph: async () => ({ kind: "unavailable", reason: "Построитель выключен" }),
        wholeCheck: { allowed: () => true, run: async () => passedWhole } }, 4);
      expect(w.puts.at(-1)?.text).toContain("## Сверка архитектурной схемы\n\n- Общая сверка не выполнена — Построитель выключен.");
      expect(readRun(st.port, "c1")?.wait_reason).toBe("result_ready");
    });

    it("общая сверка показывает число и первые пять путей неопределённых файлов", async () => {
      mergedPlan();
      seedCheckScheme();
      exec("INSERT INTO meta (key,value,created_at,updated_at,created_by) VALUES ('pipeline:scheme-base:c1',?,1,1,'seed')", [ORIGINAL]);
      const w = world();
      await tickWhole(w, { ...w.ports, schemeGraph: async () => ({ kind: "graph", before: [], after: [],
        added: ["z.go", "mixed/f.go", "mixed/d.go", "mixed/e.go", "mixed/c.go", "mixed/b.go", "mixed/a.go", "notes.md"] }),
        wholeCheck: { allowed: () => true, run: async () => passedWhole } }, 4);
      expect(w.puts.at(-1)?.text).toContain("- Общая сверка: Не проверены файлы (7): mixed/a.go, mixed/b.go, mixed/c.go, mixed/d.go, mixed/e.go.");
      expect(readRun(st.port, "c1")?.wait_reason).toBe("result_ready");
    });

    it.each([
      ["pass", "perf_regression", false, "pass", "pass"],
      ["fail", "perf_regression", false, "pass", "pass"],
      ["fail", "perf_error_rate", false, "fail", "fail"],
      ["fail", "perf_regression", true, "pass", "fail"],
    ] as const)("общая проверка качества без команд карточек: %s %s (правило проекта: %s)", async (outcome, rule, failedRule, qualityOutcome, expected) => {
      mergedPlan();
      knownPerformance();
      exec("UPDATE pipeline_card SET commands_json = NULL WHERE campaign_id = 'c1'");
      const w = world();
      const measure = vi.fn(async (_project: string, _input: unknown, _control?: { stopped: () => boolean }) => ({ ok: true as const, value: {
        base: "base", head: "head", policy: null, changed: [], files: [], unmeasured: [],
        performance: { scenarios: [{ scenario: "разбор", p95Us: 150_000, baseP95Us: 100_000 }], findings: [] },
      } }));
      w.ports.branch.head = async () => ({ ok: true, value: "head" });
      w.ports.branch.put = async () => ({ ok: true, value: { head: "head", changed: false } });
      const performance = { scenario: "разбор", p95Us: 150_000, baseP95Us: 100_000 };
      const findings = outcome === "pass" ? [] : [{
        id: "разбор", path: ".bb/imperium-quality.json", line: 0, symbol: "разбор", metric: "performance" as const,
        kind: rule === "perf_error_rate" ? "new" as const : "grown" as const, value: 500, limit: 150, base: 100_000,
        performance: { ...performance, rule, ruleLimit: 150 },
      }];
      const quality = { allowed: () => true, measure, decide: () => ({
        outcome, blocked: findings.map(({ id }) => id),
        report: { base: "base", head: "head", mode: "no-regression" as const, policy: "repository" as const,
          measured: [], unmeasured: [], findings, performance: [performance] },
      }) };
      if (failedRule) {
        seedPassport();
        seedRules("make rule");
      }
      const wholeCheck: NonNullable<DriverPorts["wholeCheck"]> = { allowed: () => true, run: async (_where, head) =>
        ({ ok: true, value: { checks: [{ exitCode: head === ORIGINAL ? 0 : 1, timedOut: false }], tail: "Сбой правила" } }) };
      await tickWhole(w, { ...w.ports, quality, ...(failedRule ? { wholeCheck } : {}) }, 4);
      expect(measure).toHaveBeenCalledTimes(1);
      expect(measure).toHaveBeenCalledWith(
        "p1", expect.objectContaining({ head: "head", performanceScope: "final" }), expect.objectContaining({ stopped: expect.anything() }), "c1",
      );
      expect(typeof measure.mock.calls[0]?.[2]?.stopped).toBe("function");
      expect(wholeCheckOf(st.port, "c1")).toMatchObject({
        outcome: expected, candidateHead: "head", checks: [], quality: { outcome: qualityOutcome },
      });
      if (expected === "pass") expect(readRun(st.port, "c1")).toMatchObject({ state: "waiting_owner", result_head: "head" });
      expect(readCards(st.port, "c1").some(({ plan_key }) => plan_key === "note:whole-check:head")).toBe(expected === "fail");
    });

    it.each(["paused", "stopped", "unloaded"] as const)("прерыванию %s не отвечает сохранённый замер", async (state) => {
      mergedPlan();
      knownPerformance();
      exec("UPDATE pipeline_card SET commands_json = NULL WHERE campaign_id = 'c1'");
      const w = world();
      let loaded = true;
      let interrupted = false;
      let release!: () => void;
      const wait = new Promise<void>(resolve => { release = resolve; });
      const measure = vi.fn(async (_project: string, _input: unknown, control?: { stopped: () => boolean }) => {
        await wait;
        interrupted = control?.stopped() ?? false;
        return { ok: true as const, value: {
          base: "base", head: "head", policy: null, changed: [], files: [], unmeasured: [],
          performance: { scenarios: [{ scenario: "замер", p95Us: 300_000 }], findings: [] },
        } };
      });
      const quality = { allowed: () => true, measure, decide: () => ({
        outcome: "pass" as const, blocked: [],
        report: { base: "base", head: "head", mode: "observe" as const, policy: "repository" as const,
          measured: [], unmeasured: [], findings: [], performance: [{ scenario: "замер", p95Us: 300_000 }] },
      }) };
      w.ports.branch.head = async () => ({ ok: true, value: "head" });
      const ports = { ...w.ports, quality, stopped: () => !loaded };
      await tickWhole(w, ports, 1);
      await drive(ports, "c1");
      try {
        await vi.waitFor(() => expect(measure).toHaveBeenCalledTimes(1));
        if (state === "unloaded") loaded = false;
        else exec(`UPDATE pipeline_run SET state = '${state}' WHERE campaign_id = 'c1'`);
      } finally {
        release();
        await w.settle();
      }
      expect(interrupted).toBe(true);
      expect(wholeCheckOf(st.port, "c1")).toBeUndefined();
    });

    it("без принятого раздела производительности сохраняет прежний путь к итогу", async () => {
      mergedPlan();
      exec("UPDATE pipeline_card SET commands_json = NULL WHERE campaign_id = 'c1'");
      const w = world();
      const measure = vi.fn(async () => { throw new Error("нет принятого сценария"); });
      const discover = vi.fn(async () => null);
      const quality = { allowed: () => true, discover, measure, decide: () => { throw new Error("нет замера"); } };
      await tickWhole(w, { ...w.ports, quality }, 3);
      expect(discover).toHaveBeenCalledTimes(1);
      expect(measure).not.toHaveBeenCalled();
      expect(wholeCheckOf(st.port, "c1")).toBeUndefined();
      expect(readRun(st.port, "c1")).toMatchObject({ state: "waiting_owner" });
    });

    it("находит принятый сценарий итогового замера и без шага качества", async () => {
      mergedPlan();
      exec("UPDATE pipeline_card SET commands_json = NULL WHERE campaign_id = 'c1'");
      const w = world();
      const discover = vi.fn(async () => ({ budgetMs: 300_000, onEachCard: false }));
      const measure = vi.fn(async () => ({ ok: true as const, value: {
        base: "base", head: "head", policy: null, changed: [], files: [], unmeasured: [],
        performance: { scenarios: [{ scenario: "замер" }], findings: [] },
      } }));
      w.ports.branch.head = async () => ({ ok: true, value: "head" });
      w.ports.branch.put = async () => ({ ok: true, value: { head: "head", changed: false } });
      const quality = { allowed: () => true, discover, measure, decide: () => ({
        outcome: "pass" as const, blocked: [], report: {
          base: "base", head: "head", mode: "no-regression" as const, policy: "repository" as const, measured: [],
          unmeasured: [], findings: [],
        },
      }) };
      await tickWhole(w, { ...w.ports, quality }, 3);
      expect(discover).toHaveBeenCalledTimes(1);
      expect(measure).toHaveBeenCalledTimes(1);
      expect(wholeCheckOf(st.port, "c1")).toMatchObject({ outcome: "pass", quality: { outcome: "pass" } });
    });

    it.each(["отказ", "нет сценария"] as const)("два отказа политики ждут повтора, третий ответ — %s", async (last) => {
      mergedPlan();
      exec("UPDATE pipeline_card SET commands_json = NULL WHERE campaign_id = 'c1'");
      const discover = vi.fn<() => Promise<null | undefined>>()
        .mockResolvedValueOnce(undefined).mockResolvedValueOnce(undefined).mockResolvedValue(last === "отказ" ? undefined : null);
      const measure = vi.fn(async () => { throw new Error("нет принятого сценария"); });
      const quality = { allowed: () => true, discover, measure, decide: () => { throw new Error("нет замера"); } };
      const first = world();
      await tickWhole(first, { ...first.ports, quality }, 2);
      expect(discover).toHaveBeenCalledTimes(1);
      expect(readRun(st.port, "c1")?.state).toBe("running");

      const reloaded = world();
      const ports = { ...reloaded.ports, quality };
      ports.branch.head = async () => ({ ok: true, value: "head" });
      ports.branch.put = async () => ({ ok: true, value: { head: "head", changed: false } });
      reloaded.wait(4_999);
      await tickWhole(reloaded, ports, 1);
      expect(discover).toHaveBeenCalledTimes(1);
      reloaded.wait(1);
      await tickWhole(reloaded, ports, 1);
      expect(discover).toHaveBeenCalledTimes(2);
      reloaded.wait(14_999);
      await tickWhole(reloaded, ports, 1);
      expect(discover).toHaveBeenCalledTimes(2);
      expect(wholeCheckOf(st.port, "c1")).toBeUndefined();
      reloaded.wait(1);
      await tickWhole(reloaded, ports, 3);
      expect(discover).toHaveBeenCalledTimes(3);
      expect(measure).not.toHaveBeenCalled();
      expect(readRun(st.port, "c1")).toMatchObject({ state: "waiting_owner", wait_reason: "result_ready" });
      if (last === "отказ") {
        expect(wholeCheckOf(st.port, "c1")).toMatchObject({ candidateHead: "head", outcome: "pass", quality: {
          outcome: "unmeasured", report: { status: "unmeasured", unmeasured: [
            { metric: "performance", reason: "policy_unavailable", location: ".bb/imperium-quality.json" },
          ] },
        } });
      } else {
        expect(wholeCheckOf(st.port, "c1")).toBeUndefined();
      }
    });

    it("три паузы общей проверки позволяют четвёртый пуск", async () => {
      mergedPlan();
      const runCheck = vi.fn(async () => passedWhole);
      const wholeCheck = { allowed: () => true, run: runCheck };
      for (const _ of [1, 2, 3]) {
        const w = world();
        const pending: (() => Promise<void>)[] = [];
        w.ports.detach = work => { pending.push(work); };
        for (let tick = 0; tick < 3 && pending.length === 0; tick++) await drive({ ...w.ports, wholeCheck }, "c1");
        expect(pending).toHaveLength(1);
        run(tx => pipelineRunsPort.pause(tx, "c1", { actor: "owner", now: 1001 }));
        await pending[0]!();
        run(tx => setRunState(tx, "c1", "running", { actor: "owner", now: 1002 }));
      }
      const fourth = world();
      await tickWhole(fourth, { ...fourth.ports, wholeCheck }, 3);
      expect(runCheck).toHaveBeenCalledTimes(1);
      expect(readRun(st.port, "c1")).toMatchObject({ state: "waiting_owner", wait_reason: "result_ready" });
    });

    it.each(["стоп", "выгрузка"] as const)("%s сохраняет прежние аварии всех проверок, поздняя выгрузка не снимает пуски новой загрузки", (action) => {
      mergedPlan();
      const keys = [wholeCheckStarts("c1"), cardCheckStarts("api", 1, 0), cardCheckStarts("ui", 1, 0)];
      run(tx => {
        recordCheckBoot(tx, "авария", 1);
        for (const key of keys) recordCheckStart(tx, key, "head", 1, "c1");
        recordCheckBoot(tx, "старый", 2);
        for (const key of keys) recordCheckStart(tx, key, "head", 2, "c1");
        if (action === "стоп") pipelineRunsPort.stop(tx, "c1", { actor: "owner", now: 3 });
        else cancelCheckStarts(tx, 3, undefined, "старый");
        recordCheckBoot(tx, "новый", 4);
        for (const key of keys) recordCheckStart(tx, key, "head", 4, "c1");
        cancelCheckStarts(tx, 5, undefined, "старый");
        expect(keys.map(key => interruptedTooOften(tx, key, "head"))).toEqual([false, false, false]);
        recordCheckBoot(tx, "после аварии", 6);
        for (const key of keys) recordCheckStart(tx, key, "head", 6, "c1");
        expect(keys.map(key => interruptedTooOften(tx, key, "head"))).toEqual([true, true, true]);
      });
    });

    it("в общую проверку входят команды обеих применённых редакций, черновик не влияет", async () => {
      mergedPlan();
      const w = world();
      run(tx => {
        for (const [id, rev, state, checks] of [
          ["first", 2, "applied", ["npm run smoke"]], ["second", 3, "applied", ["npm run types"]],
          ["pending", 4, "rejected", ["false"]],
        ] as const) {
          const preview = { ...emptyPreview, positions: [{ key: "ui", effect: "retest", reason: "Совместимость", checks }] };
          tx.run(`INSERT INTO change_request (id,campaign_id,kind,state,impact_json,created_at,updated_at,created_by)
            VALUES (?,'c1','proposal',?,?,1,1,'seed')`, [id, state, JSON.stringify({ v: 1, basis: { contractRevisionId: null, requirements: null, plan: { taskId: "plan", round: 1, head: "head" } }, proposal: preview })]);
          tx.run(`INSERT INTO plan_revision (id,campaign_id,rev_no,change_request_id,created_at,updated_at,created_by)
            VALUES (?,'c1',?,?,1,1,'seed')`, ["v" + rev, rev, id]);
          if (state === "applied") expect(sealAppliedChange(tx, "c1", id, { actor: "seed", now: 1 })).toBe(true);
          tx.run("INSERT INTO meta (key,value,created_at,updated_at,created_by) VALUES (?,'{}',1,1,'seed')", ["pipeline:change-file:" + id]);
        }
      });
      const seen: string[][] = [];
      const ports: DriverPorts = { ...w.ports, wholeCheck: { allowed: () => true, run: async (_target, _head, commands) => {
        seen.push([...commands]);
        return { ok: true, value: { checks: commands.map(() => ({ exitCode: 0, timedOut: false })), tail: "" } };
      } } };
      await tickWhole(w, ports, 3);
      expect(seen).toEqual([["npm test", "npm run lint", "npm run smoke", "npm run types"]]);
    });

    it("три обрыва до ответа общей проверки оставляют вопрос вместо четвёртого пуска", async () => {
      mergedPlan();
      let started = 0;
      for (const _ of [1, 2, 3, 4, 5]) {
        const w = world();
        w.ports.detach = () => { started += 1; };
        await tickWhole(w, { ...w.ports, wholeCheck: { allowed: () => true, run: async () => passedWhole } }, 1);
      }
      expect(started).toBe(3);
      expect(readCards(st.port, "c1").find(card => card.kind === "summary")).toMatchObject({
        wait_reason: "step_refused", wait_params: { code: "check_interrupted", wholeCheckHead: "eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee" },
      });
    });

    it("после обрыва повреждение редакции в очереди отменяет общую проверку", async () => {
      mergedPlan();
      const first = world();
      first.ports.detach = () => undefined;
      const check = { allowed: () => true, run: vi.fn(async () => passedWhole) };
      await tickWhole(first, { ...first.ports, wholeCheck: check }, 1);
      const restarted = world();
      const pending: (() => Promise<void>)[] = [];
      restarted.ports.detach = work => { pending.push(work); };
      await tickWhole(restarted, { ...restarted.ports, wholeCheck: check }, 1);
      expect(pending).toHaveLength(1);
      damageEdition();
      await pending[0]!();
      expect(check.run).not.toHaveBeenCalled();
      expect(wholeCheckOf(st.port, "c1")).toBeUndefined();
    });

    it("замечание владельца во время записи RESULT.md удерживает заявку на доработке", async () => {
      mergedPlan();
      const w = world();
      const ports = { ...w.ports, wholeCheck: { allowed: () => true, run: async () => passedWhole } };
      const put = ports.branch.put;
      ports.branch.put = async (...args) => {
        run((tx) => {
          const by = { actor: "owner", now: 3 };
          const plan = pipelineRunsPort.control(tx, "c1", { kind: "return", stage_key: "build", note: "Проверить контракт ответа" });
          expect(plan.ok).toBe(true);
          if (!plan.ok) throw new Error("нет доработки");
          const extra = plan.actions.find((action) => action.kind === "extra")!;
          tx.run("INSERT INTO task (id, campaign_id, project_id, title, phase, availability, rev, created_at, updated_at, created_by) VALUES ('owner-fix', 'c1', 'p1', 'Доработка', 'inbox', 'runnable', 1, 1, 1, 'owner')");
          pipelineRunsPort.addControlCard(tx, "c1", "owner-fix", extra, by);
          for (const action of plan.actions) if (action.kind === "cancel") tx.run("UPDATE task SET phase = 'cancelled' WHERE id = ?", [action.task_id]);
          pipelineRunsPort.returned(tx, "c1", "build", by);
        });
        return put(...args);
      };
      await tickWhole(w, ports, 3);
      expect(readRun(st.port, "c1")).toMatchObject({ state: "running", stage_key: "build", result_head: null, wait_reason: null });
      expect(readCards(st.port, "c1").find((card) => card.task_id === "owner-fix")?.what).toContain("Проверить контракт ответа");
    });

    it("после доработки сдвиг ветки снимает отметку с итога другой стадии и запускает проверку снова", async () => {
      mergedPlan();
      const w = world();
      const seen: string[] = [];
      let head = "eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee";
      w.ports.branch.head = async () => ({ ok: true, value: head });
      w.ports.branch.put = async (_target, _path, _text, _message, _author, options) => options?.resultBase === head
        ? { ok: true, value: { head } }
        : { ok: false, error: { code: "AdapterRejected", message: "ветка сдвинулась", originalDetail: "branch_moved", retryable: false } };
      const ports = { ...w.ports, wholeCheck: { allowed: () => true, run: async (_target: unknown, checked: string) => {
        seen.push(checked);
        return passedWhole;
      } } };
      await tickWhole(w, ports, 1);
      run((tx) => pipelineRunsPort.returned(tx, "c1", "build", { actor: "owner", now: 2 }));
      await tickWhole(w, ports, 3);
      expect(readRun(st.port, "c1")).toMatchObject({ state: "waiting_owner", stage_key: "build" });
      head = "ffffffffffffffffffffffffffffffffffffffff";
      await tickWhole(w, ports, 10);
      expect(seen).toEqual(["eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee", "ffffffffffffffffffffffffffffffffffffffff"]);
      expect(readRun(st.port, "c1")).toMatchObject({ state: "waiting_owner", result_head: "ffffffffffffffffffffffffffffffffffffffff" });
    });

    it("повтор владельца после исчерпания возвратов перечитывает общий результат той же вершины", async () => {
      mergedPlan(0);
      const w = world();
      let checks = 0;
      const ports = { ...w.ports, wholeCheck: { allowed: () => true, run: async () => ++checks === 1 ? failedWhole : passedWhole } };
      await tickWhole(w, ports, 4);
      const summary = readCards(st.port, "c1").find(({ kind }) => kind === "summary")!;
      expect(summary.wait_reason).toBe("returns_exceeded");
      run((tx) => {
        const by = { actor: "owner", now: 2 };
        const plan = pipelineRunsPort.answer(tx, "c1", summary.task_id, null);
        expect(plan.ok).toBe(true);
        if (plan.ok) for (const action of plan.actions) {
          if (action.kind !== "unmark" && action.kind !== "round") throw new Error("неожиданный шаг повтора");
          pipelineRunsPort.markCard(tx, action, by);
        }
        pipelineRunsPort.answered(tx, "c1", by);
      });
      await tickWhole(w, ports, 4);
      expect(checks).toBe(2);
      expect(readRun(st.port, "c1")).toMatchObject({ state: "waiting_owner", wait_reason: "result_ready" });
    });

    it("отменённый итог не занимает место карточки исправления", async () => {
      mergedPlan();
      run((tx) => {
        const by = { actor: "pipeline", now: 1 };
        patchRun(tx, "c1", { limits: { cards: 5, runHours: 12 } }, by);
        tx.run("INSERT INTO task (id, campaign_id, project_id, title, phase, availability, rev, created_at, updated_at, created_by) VALUES ('old-summary', 'c1', 'p1', 'Приёмка', 'cancelled', 'runnable', 1, 1, 1, 'pipeline')");
        addCard(tx, { task_id: "old-summary", campaign_id: "c1", stage_key: "o", kind: "summary", plan_key: null, role: null, label: null, what: null, commands: null, subject_task_id: null, step: null, round: 1 }, by);
      });
      const w = world();
      const ports = { ...w.ports, wholeCheck: { allowed: () => true, run: async () => failedWhole } };
      await tickWhole(w, ports, 4);
      expect(readCards(st.port, "c1").find((card) => card.plan_key?.startsWith("note:whole-check:"))).toMatchObject({ kind: "work", stage_key: "build" });
    });

    it("остановка заявки во время общей проверки отменяет остаток и не записывает результат", async () => {
      mergedPlan();
      const w = world();
      const observed: boolean[] = [];
      const ports: DriverPorts = { ...w.ports, wholeCheck: { allowed: () => true, run: async (_target, _head, _commands, stopped) => {
        observed.push(stopped!());
        run((tx) => pipelineRunsPort.stop(tx, "c1", { actor: "owner", now: 2 }));
        observed.push(stopped!());
        return passedWhole;
      } } };
      await tickWhole(w, ports, 3);
      expect(observed).toEqual([false, true]);
      expect(wholeCheckOf(st.port, "c1")).toBeUndefined();
      expect(readRun(st.port, "c1")).toMatchObject({ state: "stopped", result_head: null });
    });

    it("перед приёмкой проверяет общую вершину, сохраняет все ссылки команд и проверяет заново при её сдвиге", async () => {
      mergedPlan();
      const w = world();
      const checks: unknown[] = [];
      let head = "eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee";
      w.ports.branch.head = async () => ({ ok: true, value: head });
      const offered = "dddddddddddddddddddddddddddddddddddddddd";
      let lost = true;
      w.ports.branch.put = async (_target, path, text, _message, _author, options) => {
        w.puts.push({ path, text });
        if (options?.resultBase === "eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee" && head !== "ffffffffffffffffffffffffffffffffffffffff") head = offered;
        if (options?.resultBase === "eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee" && head === "ffffffffffffffffffffffffffffffffffffffff") {
          return { ok: false, error: { code: "AdapterRejected", message: "ветка сдвинулась", originalDetail: "branch_moved", retryable: false } };
        }
        if (lost) {
          lost = false;
          return { ok: false, error: { code: "AdapterUnknownOutcome", message: "потерян ответ", retryable: true } };
        }
        return { ok: true, value: { head } };
      };
      const ports = { ...w.ports, wholeCheck: { allowed: () => true, run: async (_target: unknown, checked: string, commands: readonly string[]) => {
        checks.push({ head: checked, commands, state: readRun(st.port, "c1")!.state });
        return { ok: true, value: { checks: [{ exitCode: 0, timedOut: false }, { exitCode: 0, timedOut: false }], tail: "" } } as const;
      } } };
      async function ticks() {
        for (let i = 0; i < 4; i++) {
          await drive(ports, "c1");
          await w.settle();
        }
      }
      await ticks();
      expect(checks).toEqual([{ head: "eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee", commands: ["npm test", "npm run lint"], state: "running" }]);
      expect(wholeCheckOf(st.port, "c1")).toEqual({
        runId: "c1", candidateHead: "eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee", outcome: "pass",
        checks: [
          { sourceRefs: [{ taskId: "api", round: 1, commandNo: 1 }, { taskId: "ui", round: 1, commandNo: 1 }], command: "npm test", exitCode: 0, timedOut: false },
          { sourceRefs: [{ taskId: "api", round: 1, commandNo: 2 }], command: "npm run lint", exitCode: 0, timedOut: false },
        ],
      });
      expect(readRun(st.port, "c1")!.state).toBe("running");
      w.wait(60_000);
      await drive({ ...ports, running: new Set(), refusals: new Map() }, "c1");
      expect(readRun(st.port, "c1")).toMatchObject({
        state: "waiting_owner", result_head: "dddddddddddddddddddddddddddddddddddddddd",
        wait_params: { checkedCommands: 2, checkedHead: "eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee" },
      });
      expect(results(w)[0]?.text).toContain("Проверено целиком: 2 команд, коммит eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee.");
      expect(checks).toHaveLength(1);
      head = "ffffffffffffffffffffffffffffffffffffffff";
      await ticks();
      expect(checks).toHaveLength(2);
      expect(checks[1]).toEqual({ head: "ffffffffffffffffffffffffffffffffffffffff", commands: ["npm test", "npm run lint"], state: "running" });
      expect(readRun(st.port, "c1")).toMatchObject({ state: "waiting_owner", result_head: "ffffffffffffffffffffffffffffffffffffffff", wait_params: { checkedCommands: 2 } });
    });

    it("карточка исправления получает ошибку из сводки общей проверки", async () => {
      mergedPlan();
      const w = world();
      const digest = { tool: "vitest", unit: "tests" as const, passed: 11, failed: 2, skipped: 0, warnings: null,
        failures: [{ name: "Ответ API", text: "Ожидалось 200, получено 503" }], more: [], hidden: 1, lines: 40 };
      const ports = { ...w.ports, renderCheckDigest: renderCheckFixture, wholeCheck: { allowed: () => true, run: async () => ({
        ok: true, value: { checks: [{ exitCode: 1, timedOut: false, durationMs: 42, digest }, { exitCode: 0, timedOut: false }], tail: "Конец вывода" },
      } as const) } };
      await tickWhole(w, ports, 4);
      const fix = readCards(st.port, "c1").find((card) => card.plan_key?.startsWith("note:"));
      expect(fix?.what).toContain("Ожидалось 200, получено 503");
      expect(fix?.what).toContain("Не показано: 1");
    });

    it("провал общей проверки заводит обычную карточку исправления с выводом, итог владельцу не предлагается", async () => {
      mergedPlan();
      const w = world();
      const ports = { ...w.ports, wholeCheck: { allowed: () => true, run: async () => ({
        ok: true, value: { checks: [{ exitCode: 1, timedOut: false }, { exitCode: 0, timedOut: false }], tail: "FAIL Ответ не читается, см. .vscode/settings.json" },
      } as const) } };
      for (let i = 0; i < 4; i++) {
        await drive(ports, "c1");
        await w.settle();
      }
      expect(readRun(st.port, "c1")).toMatchObject({ state: "running", stage_key: "build", wait_reason: null });
      const fix = readCards(st.port, "c1").find((card) => card.plan_key?.startsWith("note:"));
      expect(fix).toMatchObject({ stage_key: "build", kind: "work", commands: ["npm test"] });
      expect(fix?.what).toContain("FAIL Ответ не читается");
      const keep: unknown[] = [];
      const commit = w.ports.branch.commit;
      w.ports.branch.commit = async (...args) => {
        keep.push(args[4]);
        return commit(...args);
      };
      for (let i = 0; i < 3; i++) await drive(ports, "c1");
      submit();
      await drive(ports, "c1");
      expect(keep).toEqual([[]]);
    });

    it("исчерпанный предел возвратов оставляет вопрос на итоге без предложения приёмки", async () => {
      mergedPlan(0);
      const w = world();
      const ports = { ...w.ports, wholeCheck: { allowed: () => true, run: async () => ({
        ok: true, value: { checks: [{ exitCode: 1, timedOut: false }, { exitCode: 0, timedOut: false }], tail: "FAIL Ответ не читается" },
      } as const) } };
      for (let i = 0; i < 4; i++) {
        await drive(ports, "c1");
        await w.settle();
      }
      const cards = readCards(st.port, "c1");
      expect(cards).toHaveLength(4);
      expect(cards.find(({ kind }) => kind === "summary")).toMatchObject({ wait_reason: "returns_exceeded", wait_params: { cause: "commands" } });
      expect(readRun(st.port, "c1")).toMatchObject({ result_head: null });
    });

    it.each([null, "make check"])("после трёх отказов запуска общий итог можно явно показать с причиной и без отметки успеха (%s)", async command => {
      mergedPlan();
      if (command) seedPassport(command);
      const w = world();
      const ports: DriverPorts = { ...w.ports, wholeCheck: { allowed: () => true, run: async () => ({
        ok: false, error: { code: "AdapterUnavailable", message: "нет запуска", retryable: true },
      }) } };
      for (let i = 0; i < 5; i++) {
        await tickWhole(w, ports, 1);
        w.wait(60_000);
      }
      const summary = readCards(st.port, "c1").find(({ kind }) => kind === "summary")!;
      expect(summary).toMatchObject({ wait_reason: "step_refused", wait_params: {
        wholeCheckHead: "eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee",
        wholeCheckWarning: "Общая проверка не выполнена: команда не запустилась или машина не ответила",
      } });
      expect(readRun(st.port, "c1")!.wait_reason).not.toBe("result_ready");
      expect(run((tx) => pipelineRunsPort.showAsIs(tx, "c1", summary.task_id, { actor: "owner", now: 3 }))).toBe(true);
      await tickWhole(w, ports, 3);
      expect(readRun(st.port, "c1")).toMatchObject({ wait_reason: "result_ready", wait_params: {
        wholeCheckWarning: "Общая проверка не выполнена: команда не запустилась или машина не ответила",
      } });
      expect(wholeCheckOf(st.port, "c1")).toBeUndefined();
    });

    const results = (w: ReturnType<typeof world>) => w.puts.filter((put) => put.path.endsWith("RESULT.md"));
    const handIn = async (w: ReturnType<typeof world>) => {
      for (const _tick of [1, 2, 3]) await drive(w.ports, "c1");
      submit();
      for (const _tick of [1, 2, 3, 4]) await drive(w.ports, "c1");
    };

    it("записан в ветку заявки до того, как заявка ждёт владельца с итогом", async () => {
      const w = world();
      const put = w.ports.branch.put;
      const states: string[] = [];
      w.ports.branch.put = async (to, path, text, message, author) => {
        if (path.endsWith("RESULT.md")) states.push(readRun(st.port, "c1")!.state);
        return put(to, path, text, message, author);
      };
      await handIn(w);
      expect(states).toEqual(["running"]);
      expect(readRun(st.port, "c1")).toMatchObject({ state: "waiting_owner", wait_reason: "result_ready" });
      expect(results(w)[0]!.text).toContain("## Требования");
    });

    it("не записался — итог не предлагается; после третьего отказа причина на карточке итога", async () => {
      const w = world();
      const put = w.ports.branch.put;
      w.ports.branch.put = async (to, path, text, message, author) => (path.endsWith("RESULT.md")
        ? { ok: false, error: { code: "AdapterRejected", message: "нет", originalDetail: "git_failed", retryable: false } }
        : put(to, path, text, message, author));
      await handIn(w);
      for (const _tick of [1, 2, 3]) {
        w.wait(60_000);
        await drive(w.ports, "c1");
      }
      expect(readRun(st.port, "c1")!.wait_reason).not.toBe("result_ready");
      expect(readCards(st.port, "c1").find((card) => card.kind === "summary")).toMatchObject({ wait_reason: "step_refused", wait_params: { code: "git_failed" } });
    });
  });

  describe("заявка, ждущая только карточек, пересчитывается каждый проход", () => {
    const wait = () => exec("UPDATE pipeline_run SET state = 'waiting_owner', wait_reason = 'cards_waiting', wait_params_json = '{\"cards\":1}', wait_since = 1 WHERE campaign_id = 'c1'");

    it("появилось, что двигать, — снова идёт, и шаг продолжает", async () => {
      const w = world();
      await drive(w.ports, "c1");
      wait();
      await drive(w.ports, "c1");
      expect(readRun(st.port, "c1")).toMatchObject({ state: "running", wait_reason: null, wait_params: null, wait_since: null });
      expect(w.names()).toContain("attempt.start");
    });

    it("двигать по-прежнему нечего — ждёт, и записей нет", async () => {
      const w = world();
      await drive(w.ports, "c1");
      exec("UPDATE pipeline_card SET asked_round = 1, wait_reason = 'silent', wait_params_json = '{}', wait_since = 1");
      wait();
      const seq = readRun(st.port, "c1")!.seq;
      await drive(w.ports, "c1");
      expect(readRun(st.port, "c1")).toMatchObject({ state: "waiting_owner", seq });
      expect(w.names()).toEqual(["task.create"]);
    });

    it.each(["result_ready", "stage_ready", "limit_time"])("вопрос о самой заявке (%s) сам не снимается", async (reason) => {
      const w = world();
      await drive(w.ports, "c1");
      exec("UPDATE pipeline_run SET state = 'waiting_owner', wait_reason = ?, wait_params_json = '{}', wait_since = 1 WHERE campaign_id = 'c1'", [reason]);
      await drive(w.ports, "c1");
      expect(readRun(st.port, "c1")).toMatchObject({ state: "waiting_owner", wait_reason: reason });
    });

    it("действие соседней карточки отклонено и ждёт паузы повтора — это не тупик", async () => {
      const w = world();
      const real = w.ports.command;
      w.ports.command = async (command) => (command.name === "attempt.start" ? { ok: false, code: "refused_here" } : real(command));
      for (const _tick of [1, 2, 3, 4]) await drive(w.ports, "c1");
      expect(readRun(st.port, "c1")).toMatchObject({ state: "running", wait_reason: null });
    });
  });

  describe("отказы и ожидания", () => {
    const card = () => readCards(st.port, "c1")[0]!;
    const starts = (w: ReturnType<typeof world>) => w.names().filter((name) => name === "attempt.start").length;
    const refusing = (w: ReturnType<typeof world>, name: string, codes: () => string) => {
      const real = w.ports.command;
      w.ports.command = async (command) => (command.name === name ? (w.commands.push(command), { ok: false, code: codes() }) : real(command));
    };

    it("слишком большое поручение сразу видно как отказ пуска", async () => {
      const w = world();
      refusing(w, "attempt.start", () => "brief_too_large");
      await drive(w.ports, "c1");
      await drive(w.ports, "c1");
      expect(card()).toMatchObject({ asked_round: 1, wait_reason: "step_refused", wait_params: { code: "brief_too_large" } });
      expect(starts(w)).toBe(1);
    });

    it("отказ пуска повторяется через 5 и 15 с, на третий подряд — вопрос на карточке; ничего не меняя, заявку не трогает", async () => {
      const w = world();
      refusing(w, "attempt.start", () => "project_not_allowed");
      await drive(w.ports, "c1");
      await drive(w.ports, "c1");
      expect(starts(w)).toBe(1);
      const seq = readRun(st.port, "c1")!.seq;
      await drive(w.ports, "c1");
      w.wait(4_999);
      await drive(w.ports, "c1");
      expect([starts(w), readRun(st.port, "c1")!.seq]).toEqual([1, seq]);
      w.wait(1);
      await drive(w.ports, "c1");
      expect([starts(w), readRun(st.port, "c1")!.seq]).toEqual([2, seq]);
      w.wait(14_999);
      await drive(w.ports, "c1");
      expect(starts(w)).toBe(2);
      w.wait(1);
      await drive(w.ports, "c1");
      expect(starts(w)).toBe(3);
      expect(card()).toMatchObject({ asked_round: 1, wait_reason: "step_refused", wait_params: { code: "project_not_allowed" } });
      expect(readRun(st.port, "c1")!.state).toBe("running");
      w.wait(600_000);
      await drive(w.ports, "c1");
      expect(starts(w)).toBe(3);
    });

    it.each([
      ["git_busy", false], ["git_busy", true], ["repo_changed_during_read", false], ["repo_changed_during_read", true],
    ] as const)("Git ждёт до пяти минут после перезапуска (%s), освободился: %s", async (reason, released) => {
      const w = world();
      let busy = true;
      const real = w.ports.branch.open;
      let calls = 0;
      w.ports.branch.open = async (...args) => {
        calls++;
        return busy ? refusedBy(reason) : real(...args);
      };
      await drive(w.ports, "c1");
      await drive(w.ports, "c1");
      expect(calls).toBe(1);
      const restarted = { ...w.ports, refusals: new Map() };
      w.wait(4_999);
      await drive(restarted, "c1");
      expect(calls).toBe(1);
      for (const delay of [1, 15_000, 30_000, 60_000, 60_000, 60_000, 60_000]) {
        w.wait(delay);
        await drive(restarted, "c1");
        expect(card().wait_reason).toBeNull();
      }
      w.wait(9_999);
      await drive(restarted, "c1");
      expect(calls).toBe(8);
      expect(card().wait_reason).toBeNull();
      busy = !released;
      w.wait(1);
      await drive(restarted, "c1");
      expect(calls).toBe(9);
      expect(card().wait_reason).toBe(released ? null : "step_refused");
      expect(starts(w)).toBe(released ? 1 : 0);
    });

    it("владелец снял пометку — счёт отказов начинается заново", async () => {
      const w = world();
      refusing(w, "attempt.start", () => "model_unavailable");
      for (const pause of [0, 0, 5_000, 15_000]) {
        w.wait(pause);
        await drive(w.ports, "c1");
      }
      exec("UPDATE pipeline_card SET asked_round = NULL, wait_reason = NULL, wait_params_json = NULL, wait_since = NULL");
      w.wait(60_000);
      await drive(w.ports, "c1");
      expect(starts(w)).toBe(4);
      expect(card()).toMatchObject({ asked_round: null, wait_reason: null });
    });

    it("две причины вперемежку счёт не сбрасывают: после третьего отказа вопрос с последней причиной", async () => {
      const w = world();
      let turn = 0;
      refusing(w, "attempt.start", () => (turn++ % 2 === 0 ? "model_unavailable" : "host_unknown"));
      for (let tick = 0; tick < 6; tick += 1) {
        w.wait(60_000);
        await drive(w.ports, "c1");
      }
      expect(starts(w)).toBe(3);
      expect(card()).toMatchObject({ asked_round: 1, wait_reason: "step_refused", wait_params: { code: "model_unavailable", role: "role-dev", model: "claude-sonnet-5-6" } });
    });

    it("места нет — это не отказ: за 60 секунд ни команд, ни записей; освободилось — пуск", async () => {
      const w = world();
      w.ports.caps = () => ({ authors: 1, reviewers: 1 });
      await drive(w.ports, "c1");
      // Единственное место занято задачей вне этой заявки.
      exec("INSERT INTO task (id, campaign_id, project_id, title, phase, availability, rev, created_at, updated_at, created_by) VALUES ('own', 'c1', 'p1', 'своя', 'work', 'runnable', 1, 1, 1, 'owner')");
      exec("INSERT INTO assignment (id, task_id, profile_revision_id, assignee_node_id, assignee_host_id, authority_json, state, epoch, created_at, updated_at, created_by) VALUES ('as-own', 'own', 'pr1', 'n1', 'h1', '{}', 'offered', 1, 1, 1, 'owner')");
      exec("INSERT INTO execution_attempt (id, task_id, assignment_id, attempt_no, node_id, host_id, fence_epoch, fence_attempt, execution_state, thread_id, created_at, updated_at, created_by) VALUES ('at-own', 'own', 'as-own', 1, 'n1', 'h1', 1, 1, 'running', 'th', 1, 1, 'owner')");
      await drive(w.ports, "c1");
      const before = [w.commands.length, readRun(st.port, "c1")!.seq, w.git.length];
      for (let second = 0; second < 60; second += 1) {
        w.wait(1_000);
        await drive(w.ports, "c1");
      }
      expect([w.commands.length, readRun(st.port, "c1")!.seq, w.git.length]).toEqual(before);
      expect(starts(w)).toBe(0);
      expect(card()).toMatchObject({ asked_round: null });
      exec("UPDATE execution_attempt SET execution_state = 'finished' WHERE id = 'at-own'");
      await drive(w.ports, "c1");
      expect(starts(w)).toBe(1);
    });

    const refusedBy = (originalDetail: string) => ({ ok: false as const, error: { code: "AdapterRejected" as const, message: "нет", originalDetail } });
    it.each([
      ["машины нет", "machine_unavailable", (w: ReturnType<typeof world>) => void (w.ports.machine = async () => undefined)],
      ["ветка заявки не открылась", "branch_exists", (w: ReturnType<typeof world>) => void (w.ports.branch.open = async () => refusedBy("branch_exists"))],
      ["фиксация не выполнилась", "git_failed", (w: ReturnType<typeof world>) => void (w.ports.branch.commit = async () => refusedBy("git_failed"))],
      ["слияние не выполнилось", "merge_dirty", (w: ReturnType<typeof world>) => void (w.ports.branch.merge = async () => refusedBy("merge_dirty"))],
      ["копию треда не прочитать", "environment_missing", (w: ReturnType<typeof world>) => void (w.ports.branch.workspaceOf = async () => refusedBy("environment_missing"))],
    ])("%s — после третьего подряд причина на карточке", async (_name, code, broken) => {
      const w = world();
      broken(w);
      for (let tick = 0; tick < 12; tick += 1) {
        w.wait(60_000);
        await drive(w.ports, "c1");
        submit();
      }
      expect(card()).toMatchObject({ asked_round: 1, wait_reason: "step_refused", wait_params: { code } });
      expect(card().returns).toBe(0);
    });

    it("отказ репозитория перед пуском называет настройку и файл в вопросе карточки", async () => {
      const w = world();
      w.ports.machine = async () => ({
        refused: "repo_config_not_allowed", setting: "include.path", configFile: ".git/config",
      });
      for (let tick = 0; tick < 12; tick += 1) {
        w.wait(60_000);
        await drive(w.ports, "c1");
      }
      expect(card()).toMatchObject({
        wait_reason: "step_refused",
        wait_params: { code: "repo_config_not_allowed", setting: "include.path", configFile: ".git/config" },
      });
      expect(starts(w)).toBe(0);
    });

    it("фиксация отклоняется сверх предела возвратов — вопрос, а не новый круг", async () => {
      const w = world();
      w.ports.branch.commit = async () => ({ ok: true, value: { outcome: "conflict_markers", files: ["a.ts"], head: "b".repeat(40) } });
      for (let tick = 0; tick < 14; tick += 1) {
        await drive(w.ports, "c1");
        submit();
      }
      expect(w.names().filter((name) => name === "review.reject")).toHaveLength(3);
      expect(card()).toMatchObject({ returns: 3, asked_round: 4, wait_reason: "returns_exceeded" });
      const seq = readRun(st.port, "c1")!.seq;
      await drive(w.ports, "c1");
      expect(readRun(st.port, "c1")!.seq).toBe(seq);
    });
  });

  it("плагин выгрузили посреди прохода — доигрывающий проход команд больше не шлёт", async () => {
    const w = world();
    await drive(w.ports, "c1");
    const real = w.ports.command;
    w.ports.command = async (command) => {
      const result = await real(command);
      w.unloaded.now = true;
      return result;
    };
    await drive(w.ports, "c1");
    // Начатое действие кончается, следующих проход не берёт.
    expect(w.names()).toEqual(["task.create", "task.transition", "task.transition", "task.assign"]);
  });

  it("чужая задача шагу недоступна: действия идут только по карточкам этой заявки", async () => {
    const w = world();
    exec("INSERT INTO task (id, campaign_id, project_id, title, phase, availability, rev, created_at, updated_at, created_by) VALUES ('own', 'c1', 'p1', 'своя', 'review', 'runnable', 1, 1, 1, 'owner')");
    for (let tick = 0; tick < 6; tick += 1) {
      await drive(w.ports, "c1");
      submit();
    }
    expect(w.commands.filter((command) => command.scope.task === "own")).toEqual([]);
  });

  const pause = () => exec("UPDATE pipeline_run SET state = 'paused' WHERE campaign_id = 'c1'");

  it("пауза, пришедшая во время прохода, действий не выпускает: состояние заявки сверяется перед каждым", async () => {
    const w = world();
    w.ports.turnStates = async () => (pause(), new Map());
    await drive(w.ports, "c1");
    expect(w.commands).toEqual([]);
  });

  it("на паузе идущее сливается, а отклонённая фиксация автору не возвращается", async () => {
    const w = world();
    for (const _tick of [1, 2, 3]) await drive(w.ports, "c1");
    submit();
    pause();
    w.ports.branch.commit = async () => ({ ok: true, value: { outcome: "conflict_markers", files: ["a.ts"], head: "b".repeat(40) } });
    await drive(w.ports, "c1");
    expect(w.names()).not.toContain("review.reject");
    expect(readCards(st.port, "c1")[0]).toMatchObject({ round: 1, returns: 0 });
  });

  it("заявка в бэклоге и остановленная действий не дают", async () => {
    const w = world();
    exec("UPDATE pipeline_run SET state = 'stopped' WHERE campaign_id = 'c1'");
    await drive(w.ports, "c1");
    expect(w.commands).toEqual([]);
  });
});

function occupyOutside(task = "t1", assignment = "as1") {
  exec("INSERT INTO execution_attempt (id, task_id, assignment_id, attempt_no, node_id, host_id, fence_epoch, fence_attempt, execution_state, thread_id, created_at, updated_at, created_by) VALUES ('outside', ?, ?, 1, 'n1', 'h1', 1, 1, 'running', 'th-outside', 1, 1, 'seed')", [task, assignment]);
}

it.each(["queued", "stop_requested", "unknown"])("попытка карточки без отправленного пуска (%s) места не держит, с тредом — держит", async (state) => {
  const w = world();
  for (let i = 0; i < 3; i++) await drive(w.ports, "c1");
  exec("UPDATE execution_attempt SET execution_state = ?, thread_id = NULL", [state]);
  exec("DELETE FROM remote_dispatch");
  expect(occupiedPlaces(st.port)).toBe(0);
  exec("UPDATE execution_attempt SET thread_id = 'th-live'");
  expect(occupiedPlaces(st.port)).toBe(1);
});

it("исполнитель шага записывает очередь за местом и снимает метку после освобождения", async () => {
  const w = world();
  w.ports.caps = () => ({ authors: 1, reviewers: 1 });
  occupyOutside();
  for (let i = 0; i < 3; i++) await drive(w.ports, "c1");
  expect(w.names()).not.toContain("attempt.start");
  const queued = () => st.port.get<{ value: string }>("SELECT value FROM meta WHERE key = 'pipeline:seat-queue:c1'")?.value;
  expect(queued()).toBe('["task-1"]');

  exec("UPDATE execution_attempt SET execution_state = 'finished' WHERE id = 'outside'");
  await drive(w.ports, "c1");
  expect(w.names()).toContain("attempt.start");
  expect(queued()).toBeUndefined();
});

it("чужое место останавливает срок заявки, и после перезапуска отсчёт сохраняется", async () => {
  const w = world();
  w.ports.caps = () => ({ authors: 1, reviewers: 1 });
  occupyOutside();
  for (let i = 0; i < 3; i++) await drive(w.ports, "c1");
  const current = () => readRun(st.port, "c1")!;
  expect(current()).toMatchObject({ state: "running", paused_at: 1000, deadline_at: 43_200_001 });

  const restarted = { ...w.ports, refusals: new Map(), running: new Set<string>(), now: () => 50_001_000 };
  await drive(restarted, "c1");
  expect(current()).toMatchObject({ state: "running", paused_at: 1000, deadline_at: 43_200_001 });
  expect(w.names()).not.toContain("attempt.start");

  exec("UPDATE execution_attempt SET execution_state = 'finished' WHERE id = 'outside'");
  await drive(restarted, "c1");
  expect(current()).toMatchObject({ state: "running", paused_at: null, deadline_at: 93_200_001 });
  expect(w.names()).toContain("attempt.start");
});

describe("монитор возвращает потерянный такт после освобождения места", () => {
  function oneSeat(ports: DriverPorts) {
    ports.caps = () => ({ authors: 1, reviewers: 1 });
    exec(`INSERT INTO meta (key,value,created_at,updated_at,created_by) VALUES
      ('team.max_executors','1',1,1,'seed'), ('team.max_reviewers','1',1,1,'seed')`);
  }

  function watch(ports: DriverPorts, shared: boolean) {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval", "performance"] });
    vi.setSystemTime(1_000);
    return watchTestDispatcher(uow, async () => {
      const sweep = shared ? launchSweep(uow, () => false) : undefined;
      await drive(ports, "c1", false, false, sweep);
      await sweep?.drain();
    });
  }

  async function releaseAndRestart(monitor: ReturnType<typeof watch>) {
    await vi.advanceTimersByTimeAsync(600_000);
    expect(monitor.health()?.work).toMatchObject({ runnable: 0, seat: 1 });
    expect(monitor.kick).not.toHaveBeenCalled();
    exec("UPDATE execution_attempt SET execution_state = 'finished' WHERE id = 'outside'");
    await vi.advanceTimersByTimeAsync(330_000);
    expect(monitor.kick).toHaveBeenCalledExactlyOnceWith("pass_missing");
  }

  const started = (w: ReturnType<typeof world>) => w.commands.filter(command => command.name === "attempt.start").map(command => command.scope.task);

  it.each([false, true])("карточка во входящих, общая раздача мест: %s", async (shared) => {
    const w = world();
    oneSeat(w.ports);
    occupyOutside();
    const monitor = watch(w.ports, shared);
    try {
      await monitor.tick();
      await monitor.tick();
      expect(state().cards).toEqual(["work:a:inbox"]);
      expect(started(w)).toEqual([]);
      await releaseAndRestart(monitor);
      expect(started(w)).toEqual(["task-1"]);
    } finally {
      monitor.stop();
      vi.useRealTimers();
    }
  });

  const cases = [
    { name: "возврат", card: "work:a:work", before: ["work"], after: ["work", "work"], async prepare(w: ReturnType<typeof world>) {
      await drive(w.ports, "c1");
      await drive(w.ports, "c1");
      run(tx => recordCardReturn(tx, "task-1", { round: 1, cause: { reason: "commands" } }, { actor: "pipeline", now: 1 }));
      exec(`INSERT INTO execution_attempt (id,task_id,assignment_id,attempt_no,node_id,host_id,fence_epoch,fence_attempt,execution_state,created_at,updated_at,created_by)
        SELECT 'returned', task_id, assignment_id, 2, node_id, host_id, fence_epoch, 2, 'queued', 1, 1, 'seed'
        FROM execution_attempt WHERE task_id='task-1'`);
      exec("UPDATE execution_attempt SET execution_state='finished' WHERE task_id='task-1' AND id<>'returned'");
      exec("UPDATE task SET current_attempt_id='returned' WHERE id='task-1'");
      occupyOutside();
      return w;
    } },
    { name: "конфликт", card: "conflict:a:inbox", before: ["work"], after: ["work", "conflict"], async prepare(w: ReturnType<typeof world>) {
      w.ports.branch.merge = async () => ({ ok: true, value: { outcome: "conflict", files: ["a.ts"], head: ORIGINAL } });
      await drive(w.ports, "c1");
      await drive(w.ports, "c1");
      submit();
      await drive(w.ports, "c1");
      await drive(w.ports, "c1");
      occupyOutside();
      return w;
    } },
    { name: "служебный разбор", card: "work:a:analysis", before: [], after: ["change:ch1"], async prepare() {
      const change = changeWorld("Добавь Android", async () => ({ ok: true, proposal: emptyPreview }));
      run(tx => {
        seedAssignedTask(tx, { task: "peer", assignment: "as-peer" });
        tx.run(`INSERT INTO execution_attempt (id,task_id,assignment_id,attempt_no,node_id,host_id,fence_epoch,fence_attempt,execution_state,created_at,updated_at,created_by)
          VALUES ('previous','t1','as1',1,'n1','h1',1,1,'finished',1,1,'seed')`);
        tx.run("UPDATE task SET current_attempt_id='previous' WHERE id='t1'");
      });
      await change.tick();
      exec("UPDATE task SET phase='analysis' WHERE id='task-1'");
      occupyOutside("peer", "as-peer");
      return { ...change.w, ports: change.ports };
    } },
    { name: "проверяющий", card: "verify:a:inbox", before: ["work"], after: ["work", "verify"], async prepare(w: ReturnType<typeof world>) {
      run(tx => {
        const by = { actor: "owner", now: 1 };
        const reviewed = { ...STAGE, verify: [{ kind: "agent" as const, role: "role-rev", model: { provider_id: "claude-code", model_id: "claude-opus-5-6" } }], returns: 1 };
        expect(saveVersion(tx, { id: "rev", name: "С ревью", definition: { ...DEFINITION, stages: [reviewed, DEFINITION.stages[1]!] }, base_version: 0 }, by).ok).toBe(true);
        tx.run("UPDATE pipeline_run SET pipeline_id='rev' WHERE campaign_id='c1'");
        tx.run(`INSERT INTO campaign (id,project_id,title,state,created_at,updated_at,created_by)
          VALUES ('peer','p1','Соседняя заявка','active',1,1,'seed')`);
        tx.run("UPDATE task SET campaign_id='peer' WHERE id='t1'");
        addCard(tx, { task_id: "t1", campaign_id: "peer", stage_key: "a", kind: "verify", round: 1, subject_task_id: null,
          step: 0, role: "role-rev", plan_key: null, label: null, what: null, commands: null }, by);
      });
      await drive(w.ports, "c1");
      await drive(w.ports, "c1");
      submit();
      await drive(w.ports, "c1");
      occupyOutside();
      return w;
    } },
  ] as const;

  it.each(cases)("ждущая места карточка: $name", async ({ card, before, after, prepare }) => {
    const w = await prepare(world());
    oneSeat(w.ports);
    const monitor = watch(w.ports, true);
    const launches = () => {
      const cards = new Map(readCards(st.port, "c1").map(one => [one.task_id, one.plan_key ?? one.kind]));
      return started(w).map(id => id === undefined ? undefined : cards.get(id));
    };
    try {
      await monitor.tick();
      expect(state().cards).toContain(card);
      expect(launches()).toEqual(before);
      await releaseAndRestart(monitor);
      expect(launches()).toEqual(after);
    } finally {
      monitor.stop();
      vi.useRealTimers();
    }
  });
});

it("при ожидающем главном треде занятое место само по себе срок не останавливает", async () => {
  const w = world();
  w.ports.caps = () => ({ authors: 1, reviewers: 1 });
  occupyOutside();
  for (let i = 0; i < 3; i++) await drive(w.ports, "c1", true);
  expect(readRun(st.port, "c1")).toMatchObject({ state: "running", paused_at: null, deadline_at: 43_200_001 });
});

it.each(["busy", "unknown", "idle"] as const)("последний снимок (%s) снимает отметку ошибки из общего счётчика", async (state) => {
  const w = world();
  for (let i = 0; i < 3; i++) await drive(w.ports, "c1");
  exec("INSERT INTO meta (key, value, created_at, updated_at, created_by) SELECT 'pipeline:seat:' || id, 'failed:' || thread_id, 1, 1, 'seed' FROM execution_attempt WHERE execution_state = 'running'");
  expect(occupiedPlaces(st.port)).toBe(0);
  w.ports.turnStates = async (ids) => new Map(ids.map((id) => [id, { active: state !== "idle", seat: state }]));
  await drive(w.ports, "c1");
  expect(occupiedPlaces(st.port)).toBe(1);
});

it("тред оппонента, появившийся во время чтения ходов, не считается закончившим без мнения", async () => {
  run((tx) => {
    const opponent = { ...STAGE, key: "dispute", roles: [{ role: "imperium-opponent", model: STAGE.roles[0]!.model }] };
    const definition = { ...DEFINITION, stages: [opponent, { ...DEFINITION.stages[1]!, kind: "owner" as const, decision: "new-project" as const, produces: "docs/imperium/{run}/RESULT.md" }] };
    expect(saveVersion(tx, { id: "study", name: "Спор", definition, base_version: 0 }, { actor: "owner", now: 1 })).toMatchObject({ ok: true });
    tx.run("UPDATE pipeline_run SET pipeline_id = 'study', stage_key = 'dispute' WHERE campaign_id = 'c1'");
  });
  const w = world();
  for (let i = 0; i < 8 && !w.names().includes("attempt.start"); i++) await drive(w.ports, "c1");
  expect(w.names()).toContain("attempt.start");
  exec("UPDATE execution_attempt SET thread_id = NULL");
  // BB спрошен о прежних тредах; пока он отвечал, запуск привязал тред оппонента.
  w.ports.turnStates = async (ids) => {
    exec("UPDATE execution_attempt SET thread_id = 'th-opponent'");
    return new Map(ids.map((id) => [id, { active: false, seat: "idle" }]));
  };
  await drive(w.ports, "c1");
  expect(state().cards).toEqual(["work:dispute:work"]);
  // Следующий такт о треде уже спросил: ход кончен, мнения нет — раунд закрывается, как прежде.
  await drive(w.ports, "c1");
  expect(state().cards).toEqual(["work:dispute:cancelled"]);
});

it("непрочитанный тред принятой стадии не расходует срок следующей в очереди за местом", async () => {
  run((tx) => {
    const definition = { ...DEFINITION, stages: [STAGE, { ...STAGE, key: "b" }, DEFINITION.stages[1]!] };
    expect(saveVersion(tx, { id: "two", name: "Две стадии", definition, base_version: 0 }, { actor: "owner", now: 1 })).toMatchObject({ ok: true });
    tx.run("UPDATE pipeline_run SET pipeline_id = 'two' WHERE campaign_id = 'c1'");
  });
  const w = world();
  w.ports.caps = () => ({ authors: 1, reviewers: 1 });
  for (let tick = 0; tick < 3; tick++) await drive(w.ports, "c1");
  submit();
  await drive(w.ports, "c1");
  await drive(w.ports, "c1");
  expect(state().cards).toEqual(["work:a:accepted"]);

  occupyOutside();
  w.ports.turnStates = async (ids) => new Map(ids.map((id) => [id, { active: true, seat: "unknown" }]));
  await drive(w.ports, "c1");
  await drive(w.ports, "c1");
  expect(state().cards).toEqual(["work:a:accepted", "work:b:inbox"]);
  expect(readRun(st.port, "c1")).toMatchObject({ state: "running", paused_at: 1000, deadline_at: 43_200_001 });

  exec("UPDATE execution_attempt SET execution_state = 'finished' WHERE id = 'outside'");
  await drive({ ...w.ports, now: () => 50_001_000 }, "c1");
  expect(state().cards).toEqual(["work:a:accepted", "work:b:work"]);
  expect(readRun(st.port, "c1")).toMatchObject({ state: "running", paused_at: null, deadline_at: 93_200_001 });
});

it("удалённый тред не возвращает место после непрочитанного снимка при перезапуске", async () => {
  const w = world();
  for (let tick = 0; tick < 3; tick++) await drive(w.ports, "c1");
  w.ports.turnStates = async (ids) => new Map(ids.map((id) => [id, { active: false, seat: "gone" }]));
  await drive(w.ports, "c1");
  expect(occupiedPlaces(st.port)).toBe(0);

  const restarted: DriverPorts = {
    ...w.ports, running: new Set(), refusals: new Map(),
    turnStates: async (ids) => new Map(ids.map((id) => [id, { active: true, seat: "unknown" }])),
  };
  await drive(restarted, "c1");
  expect(occupiedPlaces(st.port)).toBe(0);
});

it.each([
  ["снята", "cancelled", "stopped"],
  ["архивирована", "archived", "stopped"],
  ["прежний круг", "work", "stopped"],
  ["снята и останавливается", "cancelled", "stop_requested"],
] as const)("старый тред не читается (%s) — срок ожидания чужого места стоит", async (_name, phase, execution) => {
  const w = world();
  w.ports.caps = () => ({ authors: 1, reviewers: 1 });
  for (let tick = 0; tick < 3; tick++) await drive(w.ports, "c1");
  const old = readCards(st.port, "c1")[0]!;
  exec("UPDATE task SET phase = ? WHERE id = ?", [phase, old.task_id]);
  exec("UPDATE execution_attempt SET execution_state = ? WHERE task_id = ?", [execution, old.task_id]);
  if (phase === "work") {
    exec("INSERT INTO task (id, campaign_id, project_id, title, phase, availability, rev, created_at, updated_at, created_by) VALUES ('next', 'c1', 'p1', 'Следующий круг', 'inbox', 'runnable', 1, 1, 1, 'seed')");
    run((tx) => addCard(tx, { ...old, task_id: "next", round: 2 }, { actor: "owner", now: 1 }));
  }

  w.ports.turnStates = async (ids) => new Map(ids.map((id) => [id, { active: true, seat: "unknown" }]));
  if (execution === "stop_requested") {
    await drive(w.ports, "c1");
    await drive(w.ports, "c1");
    expect(readRun(st.port, "c1")).toMatchObject({ paused_at: null });
  }
  occupyOutside();
  await drive(w.ports, "c1");
  await drive(w.ports, "c1");
  expect(w.names().filter((name) => name === "attempt.start")).toEqual(["attempt.start"]);
  expect(readRun(st.port, "c1")).toMatchObject({ state: "running", paused_at: 1000, deadline_at: 43_200_001 });

  const restarted = { ...w.ports, refusals: new Map(), running: new Set<string>(), now: () => 50_001_000 };
  await drive(restarted, "c1");
  expect(readRun(st.port, "c1")).toMatchObject({ state: "running", paused_at: 1000, deadline_at: 43_200_001 });

  exec("UPDATE execution_attempt SET execution_state = 'stopped' WHERE task_id = ?", [old.task_id]);
  exec("UPDATE execution_attempt SET execution_state = 'finished' WHERE id = 'outside'");
  await drive(restarted, "c1");
  expect(w.names().filter((name) => name === "attempt.start")).toEqual(["attempt.start", "attempt.start"]);
  expect(readRun(st.port, "c1")).toMatchObject({ state: "running", paused_at: null, deadline_at: 93_200_001 });
});

describe("разметка знакомства", () => {
  const sha = "1234567890123456789012345678901234567890";
  const request = { hostId: "h1", repository: "/srv/web", request: "c1" };
  const path = "docs/imperium/c1/plan.json";
  const inventory = { commit: sha, dirty: true, files: [
    { path: "a.go", lines: 6, bytes: 42, kind: "text" as const },
    { path: "dir/б\n в.ts", lines: 2, bytes: 10, kind: "text" as const },
    { path: "outside", lines: 0, bytes: 3, kind: "symlink" as const },
  ] };

  async function split(text: string) {
    run(tx => {
      const current = { actor: "owner", now: 1 };
      const built = existingProjectPipeline(model_id => ({ provider_id: "claude-code", model_id }));
      expect(saveVersion(tx, { id: built.id, name: built.name, definition: built.definition, base_version: 0 }, current)).toEqual({ ok: true, version: 1 });
      tx.run("UPDATE pipeline_run SET pipeline_id = 'existing-project', stage_key = 'ex-split' WHERE campaign_id = 'c1'");
      saveIntroduction(tx, "c1", { commit: sha, map: true, review: false, inventory }, 1, "owner");
    });
    const w = world();
    const open = vi.spyOn(w.ports.branch, "open");
    const merge = vi.spyOn(w.ports.branch, "merge");
    const readBlob = vi.fn<NonNullable<DriverPorts["readBlob"]>>(async () => ({ kind: "text", text }));
    Object.assign(w.ports, { readBlob });
    await drive(w.ports, "c1");
    await drive(w.ports, "c1");
    submit();
    const task = readCards(st.port, "c1")[0]!.task_id;
    return { w, task, open, merge, readBlob };
  }

  it("закрепляет базу и публикует опись; читает разметку из коммита сдачи и переносит только отчёт", async () => {
    const { w, task, open, merge, readBlob } = await split(JSON.stringify({
      parts: [{ key: "code", title: "Код", paths: ["a.go", "dir/б\n в.ts"] }],
      excluded: [{ path: "outside", reason: "generated" }],
    }));
    expect(open).toHaveBeenCalledWith(request, "1234567890123456789012345678901234567890");
    expect(w.puts.map(one => one.path)).toEqual(["docs/imperium/c1/inventory.json", "docs/imperium/c1/request.md"]);
    expect(JSON.parse(w.puts[0]!.text)).toEqual({
      commit: "1234567890123456789012345678901234567890", dirty: true,
      files: [
        { path: "a.go", lines: 6, bytes: 42, kind: "text" },
        { path: "dir/б\n в.ts", lines: 2, bytes: 10, kind: "text" },
        { path: "outside", lines: 0, bytes: 3, kind: "symlink" },
      ],
    });
    await drive(w.ports, "c1");
    expect(readBlob).toHaveBeenCalledWith(expect.objectContaining({ repository: "/srv/web" }), "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb", path);
    expect(merge).toHaveBeenCalledWith(request, "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb", {
      discussion: { requiredFile: "docs/imperium/c1/plan.json" },
      protection: { protectedPaths: ["docs/imperium/c1"], allowedPaths: ["docs/imperium/c1/plan.json"] },
    });
    await drive(w.ports, "c1");
    await drive({ ...w.ports, refusals: new Map() }, "c1");
    expect(readBlob).toHaveBeenCalledTimes(1);
    expect(readCards(st.port, "c1").map(row => [row.stage_key, row.plan_key])).toEqual([["ex-split", null], ["ex-read", "code"]]);
    expect(readCard(st.port, task)?.plan_round).toBe(1);
    expect(w.names()).not.toContain("check.run");
    expect(w.errors).toEqual([]);
  });

  it("дважды возвращает перечень пропусков и на третьей сдаче спрашивает владельца", async () => {
    const { w, task, readBlob } = await split(JSON.stringify({
      parts: [{ key: "code", title: "Код", paths: ["a.go"] }],
      excluded: [{ path: "outside", reason: "generated" }],
    }));
    for (let turn = 0; turn < 3; turn++) await drive(w.ports, "c1");
    const comment = 'План не разобран: shape Пропущены файлы (1): "dir/" — файлов — 1, строк — 2.';
    expect(w.commands.filter(one => one.name === "review.reject").map(one => one.payload)).toEqual([
      { comment, pipeline_return: { round: 1, cause: { reason: "plan" } } },
      { comment, pipeline_return: { round: 2, cause: { reason: "plan" } } },
    ]);
    expect(readBlob).toHaveBeenCalledTimes(3);
    expect(readCard(st.port, task)).toMatchObject({ round: 3, returns: 2, asked_round: 3 });
    expect(readRun(st.port, "c1")).toMatchObject({
      state: "waiting_owner", wait_reason: "plan_rejected", wait_params: { note: comment },
    });
    expect(w.errors).toEqual([]);
  });
});

describe("составление архитектурной схемы", () => {
  const schemeJson = '{"blocks":[{"key":"store","title":"Хранение","purpose":"Хранит записи","parts":["db"]}],"rules":[]}';
  async function submitted(text: string) {
    run(tx => {
      const by = { actor: "owner", now: 1 };
      const built = projectSchemePipeline(model_id => ({ provider_id: "claude-code", model_id }));
      expect(saveVersion(tx, { id: built.id, name: built.name, definition: built.definition, base_version: 0 }, by)).toEqual({ ok: true, version: 1 });
      tx.run("UPDATE pipeline_run SET pipeline_id = 'project-scheme', stage_key = 'scheme-compose' WHERE campaign_id = 'c1'");
      tx.run("INSERT OR IGNORE INTO project(id,name,created_at,updated_at,created_by) VALUES ('p1','Стенд',1,1,'seed')");
      saveProjectMap(tx, { projectId: "p1", runId: "c1", commit: ORIGINAL, now: 1,
        map: { overview: "О проекте", howTo: { build: null, run: null, install: null, check: null }, external: [], unread: [],
          parts: [{ key: "db", title: "База", purpose: "Хранит", paths: ["db.ts"], mainFiles: [], dependsOn: [], tests: [] }] },
      });
      saveScheme(tx, "p1", { blocks: [{ key: "old", title: "Прежняя схема", purpose: "Хранит записи", parts: ["db"] }], rules: [] }, 1);
    });
    const w = world();
    const readBlob = vi.fn<NonNullable<DriverPorts["readBlob"]>>(async () => ({ kind: "text", text }));
    Object.assign(w.ports, { readBlob });
    await drive(w.ports, "c1");
    await drive(w.ports, "c1");
    submit();
    return { w, readBlob, task: readCards(st.port, "c1")[0]!.task_id };
  }

  it("читает коммит карточки, заменяет схему и закрывает заявку без решения владельца", async () => {
    const { w, readBlob, task } = await submitted(schemeJson);
    const ctx = w.puts.find(file => file.path === "docs/imperium/c1/scheme-context.json");
    expect(JSON.parse(ctx!.text)).toEqual({
      parts: [{ key: "db", title: "База", purpose: "Хранит" }],
      accepted: { blocks: [{ key: "old", title: "Прежняя схема", purpose: "Хранит записи", parts: ["db"] }], rules: [] },
    });
    expect(readStageBrief(st.port, task)).toMatchObject({ materials: ["docs/imperium/c1/scheme-context.json"] });
    const merge = vi.spyOn(w.ports.branch, "merge");
    for (let turn = 0; turn < 4; turn++) await drive(w.ports, "c1");
    expect(readBlob).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ repository: "/srv/web" }),
      "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb", "docs/imperium/c1/scheme.json");
    expect(merge).toHaveBeenCalledWith({ hostId: "h1", repository: "/srv/web", request: "c1" }, "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb", {
      discussion: { requiredFile: "docs/imperium/c1/scheme.json" },
      protection: { protectedPaths: ["docs/imperium/c1"], allowedPaths: ["docs/imperium/c1/scheme.json"] },
    });
    expect(readRun(st.port, "c1")).toMatchObject({ state: "done", result: "branch_kept", wait_reason: null });
    expect(readScheme(st.port, "p1")).toEqual({
      blocks: [{ key: "store", title: "Хранение", purpose: "Хранит записи", parts: ["db"] }], rules: [], unassigned: [],
    });
    expect(state().cards).toEqual(["work:scheme-compose:accepted"]);
    expect(w.errors).toEqual([]);
  });

  function concurrentEdit() {
    run(tx => saveScheme(tx, "p1", { blocks: [{ key: "old", title: "Блок из влитой заявки", purpose: "Хранит записи", parts: ["db"] }], rules: [] }, 1));
  }

  it.each(["до сдачи", "после приёмки карточки"])("возвращает составление при правке принятой схемы %s", async when => {
    const { w, task } = await submitted(schemeJson);
    if (when === "после приёмки карточки") {
      for (let turn = 0; turn < 3 && !state().cards.includes("work:scheme-compose:accepted"); turn++) await drive(w.ports, "c1");
      expect(state().cards).toEqual(["work:scheme-compose:accepted"]);
    }
    concurrentEdit();
    const sameRound = run(tx => schemeContextDocument(tx, readRun(tx, "c1")!, "p1", readCard(tx, task)!, 2))!;
    expect(JSON.parse(sameRound.text).accepted.blocks[0].title).toBe("Прежняя схема");
    await drive(w.ports, "c1");
    expect(readCard(st.port, task)).toMatchObject({ round: 2, returns: 1 });
    expect(readScheme(st.port, "p1")?.blocks.map(({ title }) => title)).toEqual(["Блок из влитой заявки"]);
    expect(w.commands.find(cmd => cmd.name === "review.reject")?.payload).toMatchObject({
      comment: expect.stringContaining('Изменён блок old: «Прежняя схема» → «Блок из влитой заявки».'),
      pipeline_return: { round: 1, cause: { reason: "introduction_report", kind: "scheme_changed" } },
    });
    const reissued = run(tx => schemeContextDocument(tx, readRun(tx, "c1")!, "p1", readCard(tx, task)!, 3))!;
    expect(JSON.parse(reissued.text)).toMatchObject({
      accepted: { blocks: [{ key: "old", title: "Блок из влитой заявки" }] },
      changesSinceAssignment: { blocks: { changed: [{
        before: { key: "old", title: "Прежняя схема" }, after: { key: "old", title: "Блок из влитой заявки" },
      }] } },
    });
  });

  it("возвращает все неверные места и ждёт владельца только после двух возвратов", async () => {
    const { w, task } = await submitted('{"blocks":[{"key":"x","title":"Приём","purpose":"Читает","parts":["missing"]}],"rules":[]}');
    for (let turn = 0; turn < 4; turn++) {
      // Двойник сдаёт следующий круг сразу. Снимок выдаём тем же кодом, что при пуске.
      run(tx => schemeContextDocument(tx, readRun(tx, "c1")!, "p1", readCard(tx, task)!, 3));
      await drive(w.ports, "c1");
    }
    const note = 'Исправь файл схемы:\nblocks[0].parts[0]: неизвестная часть "missing"\nblocks: часть "db" не распределена';
    expect(w.commands.filter(cmd => cmd.name === "review.reject").map(cmd => cmd.payload)).toEqual([
      { comment: note, pipeline_return: { round: 1, cause: { reason: "introduction_report", kind: "scheme" } } },
      { comment: note, pipeline_return: { round: 2, cause: { reason: "introduction_report", kind: "scheme" } } },
    ]);
    expect(readCard(st.port, task)).toMatchObject({ round: 3, returns: 2, wait_reason: "returns_exceeded", wait_params: { note } });
    expect(readRun(st.port, "c1")).toMatchObject({ state: "waiting_owner", wait_reason: "cards_waiting" });
    expect(readScheme(st.port, "p1")?.blocks.map(({ key }) => key)).toEqual(["old"]);
    expect(w.git.filter(action => action.startsWith("merge"))).toEqual([]);
  });
});


describe("автопауза при доделывании", () => {
  it("перечитывает начавшуюся проверку перед записью обычной автопаузы", async () => {
    const w = world();
    await drive(w.ports, "c1");
    await drive(w.ports, "c1");
    run(tx => {
      const by = { actor: "owner", now: 1_000 };
      tx.run("UPDATE task SET title='Отдать версии счетов через API', phase='accepted' WHERE id='task-1'");
      tx.run("UPDATE execution_attempt SET execution_state='finished', thread_id=NULL WHERE task_id='task-1'");
      patchRun(tx, "c1", { finish_started: 1 }, by);
    });
    const write = w.ports.uow.run.bind(w.ports.uow);
    // В снимке такта работа закончена. Проверка началась перед транзакцией автопаузы.
    w.ports.uow.run = (fn, options) => write(tx => {
      w.ports.uow.run = write;
      startCheck(tx, { task_id: "task-1", round: 1, step: 0, run_id: null, commit_sha: "b".repeat(40) }, { actor: "pipeline", now: 1_000 });
      w.ports.running.add("task-1:0:1");
      return fn(tx);
    }, options);
    await drive(w.ports, "c1");
    expect(readRun(st.port, "c1")).toMatchObject({ state: "running", finish_started: 1, wait_reason: null });
    w.ports.running.clear();
    await drive(w.ports, "c1");
    expect(readRun(st.port, "c1")).toMatchObject({ state: "paused", finish_started: 0, wait_reason: "finish_started_done" });
  });

  it.each([
    ["review", "finish_started_blocked", { blockers: "№2 Сохранить версии счетов" }],
    ["accepted", "finish_started_done", {}],
    ["cancelled", "finish_started_done", {}],
  ] as const)("ставит на паузу с карточкой %s и неизвестным исходом заменённого пуска", async (phase, reason, params) => {
    const w = world();
    await drive(w.ports, "c1");
    await drive(w.ports, "c1");
    run(tx => {
      tx.run("UPDATE execution_attempt SET execution_state='unknown', thread_id=NULL WHERE task_id='task-1'");
      tx.run(`INSERT INTO remote_dispatch (dispatch_id,cluster_id,assignment_id,attempt_id,epoch,fence_epoch,fence_attempt,correlation_id,payload_hash,side,state,created_at,updated_at,created_by)
        SELECT 'invoice-api-old-dispatch','cluster-1',assignment_id,id,1,1,1,'invoice-api-old','old-hash','executor','unknown',1,1,'seed'
        FROM execution_attempt WHERE task_id='task-1'`);
      tx.run(`INSERT INTO execution_attempt (id,task_id,assignment_id,attempt_no,node_id,host_id,fence_epoch,fence_attempt,execution_state,thread_id,created_at,updated_at,created_by)
        SELECT 'invoice-api-last',task_id,assignment_id,2,node_id,host_id,fence_epoch,2,'finished','invoice-api-retry',1000,1000,'seed'
        FROM execution_attempt WHERE task_id='task-1'`);
      if (phase === "review") tx.run("UPDATE execution_attempt SET execution_state='running' WHERE id='invoice-api-last'");
      tx.run("UPDATE task SET title='Отдать версии счетов через API', phase=?, current_attempt_id='invoice-api-last' WHERE id='task-1'", [phase]);
      tx.run(`INSERT INTO task(id,campaign_id,project_id,title,phase,availability,created_at,updated_at,created_by)
        VALUES ('invoice-model','c1','p1','Сохранить версии счетов','ready','runnable',1,1,'seed')`);
      const by = { actor: "owner", now: 1_000 };
      addCard(tx, { task_id: "invoice-model", campaign_id: "c1", stage_key: "a", kind: "work", plan_key: "invoice-model",
        role: null, label: null, what: "Добавить историю версий", commands: ["go test ./internal/invoice/..."],
        subject_task_id: null, step: null, round: 1 }, by);
      if (phase === "review") tx.run(`INSERT INTO task_dependency(task_id,depends_on_task_id,kind,created_at,updated_at,created_by)
        VALUES ('task-1','invoice-model','blocks',1,1,'seed')`);
      patchRun(tx, "c1", { finish_started: 1 }, by);
    });
    await drive(w.ports, "c1");
    expect(readRun(st.port, "c1")).toMatchObject({ state: "paused", finish_started: 0, wait_reason: reason, wait_params: params });
    expect(all("SELECT state FROM remote_dispatch WHERE dispatch_id='invoice-api-old-dispatch'")).toEqual([{ state: "unknown" }]);
    expect(w.git.filter(action => action.startsWith("merge"))).toEqual([]);
  });

  it.each(["accepted", "cancelled"] as const)("ставит на паузу с карточкой %s и старой меткой слияния", async phase => {
    const w = world();
    await drive(w.ports, "c1");
    await drive(w.ports, "c1");
    submit();
    w.ports.branch.merge = async () => ({ ok: false, error: { code: "AdapterRejected", message: "нет доступа к ветке", retryable: false } });
    await drive(w.ports, "c1");
    expect(all("SELECT key FROM meta WHERE key='pipeline:change-merge:task-1'"))
      .toEqual([{ key: "pipeline:change-merge:task-1" }]);
    run(tx => {
      tx.run("UPDATE task SET title='Отдать версии счетов через API', phase=? WHERE id='task-1'", [phase]);
      tx.run("UPDATE execution_attempt SET execution_state='finished' WHERE task_id='task-1'");
      patchRun(tx, "c1", { finish_started: 1 }, { actor: "owner", now: 1_000 });
    });
    await drive(w.ports, "c1");
    expect(readRun(st.port, "c1")).toMatchObject({ state: "paused", finish_started: 0, wait_reason: "finish_started_done" });
  });

  it.each(["до такта", "при чтении копии"])("записывает название зависимости, добавленной %s, и не вливает работу", async (when) => {
    const w = world();
    await drive(w.ports, "c1");
    await drive(w.ports, "c1");
    submit();
    run(tx => {
      const by = { actor: "owner", now: 1_000 };
      tx.run("UPDATE task SET title='Отдать версии счетов через API' WHERE id='task-1'");
      tx.run(`INSERT INTO task(id,campaign_id,project_id,title,phase,availability,created_at,updated_at,created_by)
        VALUES ('invoice-model','c1','p1','Сохранить версии счетов','ready','runnable',1,1,'seed')`);
      addCard(tx, { task_id: "invoice-model", campaign_id: "c1", stage_key: "a", kind: "work", plan_key: "invoice-model",
        role: null, label: null, what: "Добавить историю версий", commands: ["go test ./internal/invoice/..."],
        subject_task_id: null, step: null, round: 1 }, by);
      patchRun(tx, "c1", { finish_started: 1 }, by);
    });
    const link = () => exec(`INSERT OR IGNORE INTO task_dependency(task_id,depends_on_task_id,kind,created_at,updated_at,created_by)
      VALUES ('task-1','invoice-model','blocks',1,1,'seed')`);
    const workspaceOf = w.ports.branch.workspaceOf;
    if (when === "до такта") link();
    else w.ports.branch.workspaceOf = async thread => {
      link();
      return workspaceOf(thread);
    };
    const before = [...w.git];
    await drive(w.ports, "c1");
    if (when === "при чтении копии") await drive(w.ports, "c1");
    else expect.soft(w.git).toEqual(before);
    expect.soft(w.git.filter(action => action.startsWith("merge"))).toEqual([]);
    expect.soft(w.names()).not.toContain("task.accept");
    expect(readRun(st.port, "c1")).toMatchObject({ state: "paused", finish_started: 0,
      wait_reason: "finish_started_blocked", wait_params: { blockers: "№2 Сохранить версии счетов" } });
    expect(run(tx => pipelineRunsPort.resume(tx, "c1", { actor: "owner", now: 2_000 }))).toBe("running");
    expect(readRun(st.port, "c1")).toMatchObject({ state: "running", finish_started: 0, wait_reason: null });
  });

  it.each([
    ["limit_time", "{}", null, "{}"],
    ["limit_cards", "{}", null, "{}"],
    ["cards_waiting", '{"cards":1}', "thread_failed", '{"limit":"claude-code","text":"Исчерпан лимит расхода"}'],
    ["profile_missing", '{"role":"role-dev"}', null, "{}"],
    ["stage_ready", '{"stageKey":"a"}', null, "{}"],
    ["result_ready", '{"checkedResultHead":"abc"}', null, "{}"],
    ["run_stalled", '{"cause":"no_action"}', null, "{}"],
  ] as const)("закрывает ожидание %s, когда закончилась последняя начатая карточка", async (reason, params, cardReason, cardParams) => {
    const w = world();
    await drive(w.ports, "c1");
    await drive(w.ports, "c1");
    exec("UPDATE task SET phase='cancelled' WHERE id='task-1'");
    exec("UPDATE execution_attempt SET execution_state='stopped' WHERE task_id='task-1'");
    if (cardReason) exec(`UPDATE pipeline_card SET asked_round=1,wait_reason=?,wait_params_json=?,wait_since=1 WHERE task_id='task-1'`, [cardReason, cardParams]);
    run(tx => {
      patchRun(tx, "c1", { finish_started: 1, wait_reason: reason, wait_params: JSON.parse(params), wait_since: 1 }, { actor: "pipeline", now: 1 });
      tx.run("UPDATE pipeline_run SET state='waiting_owner',paused_at=1000,deadline_at=500,rev=10 WHERE campaign_id='c1'");
    });
    await drive(w.ports, "c1");
    expect(readRun(st.port, "c1")).toMatchObject({ state: "paused", finish_started: 0, rev: 11,
      wait_reason: "finish_started_done", wait_params: {}, wait_since: 1_000, deadline_at: 500 });
    expect(all(`SELECT json_extract(payload_json,'$.before.reason') AS closed, json_extract(payload_json,'$.after') AS opened
      FROM event WHERE action='pipeline.wait_changed' AND json_extract(payload_json,'$.scope')='run'
      AND received_ts=1000 ORDER BY seq`)).toEqual([{ closed: reason, opened: null }]);
    if (reason === "limit_time") {
      w.wait(1_000);
      expect(run(tx => pipelineRunsPort.resume(tx, "c1", { actor: "owner", now: 2_000 }))).toBe("running");
      expect(readRun(st.port, "c1")).toMatchObject({ state: "running", deadline_at: 1_500, wait_reason: null });
      await drive(w.ports, "c1");
      expect(readRun(st.port, "c1")).toMatchObject({ state: "waiting_owner", wait_reason: "limit_time" });
    }
  });
});
