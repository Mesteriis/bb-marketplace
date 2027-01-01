import { vitestFailures } from "./support/check-digest.ts";
// К6 (T1575): первая веха — заявка из стадии agent и итога владельцу проходит через настоящий корень от «Отдать в работу»
// до ожидания владельца. Команды ядра, право, хранилище и git настоящие; двойники — BB и криптография владельца.
import { createRustCore } from "../src/adapters/bb/rust-core.ts";
import { graphCore } from "../src/composition/graph-core.ts";
import { putMetaValue } from "../src/core/application/assurance/setup.ts";
import { experimental_createHostEntryHarness } from "@get-bb/plugin-sdk/testing/host";
import { existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import entry from "../host.ts";
import { modelCatalog } from "../src/composition/roster.ts";
import { imperiumParts } from "../src/composition/root.ts";
import { nodeIdentity } from "../src/composition/node-local.ts";
import type { CommandEnvelope } from "../src/core/application/envelope.ts";
import type { Step } from "../src/core/application/view/pipeline-cards.ts";
import type { RunRequirements } from "../src/core/domain/requirement-proof.ts";
import type { QualityStep } from "../src/core/domain/pipeline-checks.ts";
import { readRun, readVersion, saveVersion } from "../src/core/orchestration/pipeline/store.ts";
import { resultFile } from "../src/core/orchestration/pipeline/result-file.ts";
import { acceptedCommandFailureReviews } from "../src/core/storage/pipeline-command-check.ts";
import { requirementsVersion } from "../src/core/storage/pipeline-requirements.ts";
import { readAcceptedPlanCoverage, readAcceptedRequirements } from "../src/core/orchestration/pipeline/requirements-flow.ts";
import { wholeCheckOf } from "../src/core/storage/pipeline-whole-check.ts";
import { readStageBrief } from "../src/core/orchestration/pipeline/brief.ts";
import { readPipelineForecastFacts } from "../src/core/application/forecast/pipeline-facts.ts";
import { pipelineInputs } from "../src/core/application/forecast/pipeline-inputs.ts";
import type { PipelineDefinition } from "../src/core/orchestration/pipeline/types.ts";
import { disposeStorageHosts } from "./support/fake-storage-host.ts";
import { createSandbox, type Sandbox } from "./support/p3c-repo-facts.ts";
import { booted, seed, unloadWorlds } from "./support/root-world.ts";
import * as timers from "../src/adapters/bb/clock.ts";

const MODELS = ["claude-sonnet-5-5", "claude-opus-5-5", "claude-haiku-5-5"];
const SONNET = { provider_id: "claude-code", model_id: MODELS[0]! };
const parseRow = (branches: number) => [
  "export function parseRow(n: number) {",
  ...Array.from({ length: branches }, (_, i) => `  if (n === ${i}) return ${i};`),
  "  return -1;", "}", "",
].join("\n");
const lines = (count: number) => "// строка\n".repeat(count);
const AGENT = {
  key: "need", title: "Требования", kind: "agent" as const, roles: [{ role: "imperium-developer", model: SONNET }], permissionMode: "full" as const,
  parallel: 1, verify: [], waitOwner: false, returns: 3, cardMinutes: 60,
};
const DEFINITION = { stages: [AGENT, { key: "own", title: "Приёмка", kind: "owner" as const }], limits: { cards: 10, runHours: 12 } };
const QUALITY: QualityStep = { kind: "quality", mode: "no-regression", limits: { complexity: 10, functionLines: 80, fileLines: 600 }, byLanguage: {} };
const WITH_QUALITY = { ...DEFINITION, stages: [{ ...AGENT, verify: [QUALITY] }, DEFINITION.stages[1]!] };
/** Проверяющий обязан быть другой моделью, чем автор. */
const OPUS = { provider_id: "claude-code", model_id: MODELS[1]! };
const REVIEWED_QUALITY: PipelineDefinition = {
  ...DEFINITION, stages: [{ ...AGENT, verify: [QUALITY, { kind: "agent", role: "imperium-reviewer", model: OPUS }] }, DEFINITION.stages[1]!],
};
const REVIEWED_PLAN = {
  stages: [
    { ...AGENT, key: "plan", title: "План", kind: "plan" as const, produces: "docs/{run}/plan.json" },
    { ...AGENT, key: "build", title: "Исполнение", kind: "fanout" as const, verify: [{ kind: "agent" as const, role: "imperium-reviewer", model: OPUS }] },
    { key: "own", title: "Приёмка", kind: "owner" as const },
  ],
  limits: { cards: 10, runHours: 12 },
};
const PLANNED = {
  stages: [
    { ...AGENT, key: "plan", title: "План", kind: "plan" as const, produces: "docs/{run}/plan.json" },
    { ...AGENT, key: "build", title: "Исполнение", kind: "fanout" as const, verify: [{ kind: "commands" as const }] },
    { key: "own", title: "Приёмка", kind: "owner" as const },
  ],
  limits: { cards: 10, runHours: 12 },
};
const REQUIREMENTS_PLAN: PipelineDefinition = {
  ...PLANNED,
  stages: [
    { ...AGENT, key: "analyst", title: "Требования", roles: [{ role: "imperium-analyst", model: SONNET }],
      produces: "docs/{run}/requirements.md", verify: [{ kind: "agent", role: "imperium-reviewer", model: OPUS }] },
    { ...AGENT, key: "plan", title: "План", kind: "plan", produces: "docs/{run}/plan.json",
      verify: [{ kind: "agent", role: "imperium-reviewer", model: OPUS }] },
    PLANNED.stages[1]!, PLANNED.stages[2]!,
  ],
};

const REQUIREMENTS_TESTED: PipelineDefinition = {
  ...REQUIREMENTS_PLAN,
  stages: REQUIREMENTS_PLAN.stages.map((stage) => stage.kind === "fanout"
    ? { ...stage, returns: 0, verify: [{ kind: "agent", role: "imperium-tester", model: OPUS }, ...stage.verify] }
    : stage),
};

let s: Sandbox | undefined;
afterAll(() => disposeStorageHosts());
afterEach(async () => {
  await unloadWorlds();
  s?.close();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

/** В боевом корне ядро подключает server.ts; тест поднимает только секции плагина. */
async function connectCore() {
  const core = createRustCore();
  await core.start();
  graphCore.connect(undefined, core);
}

interface CrashCuts {
  loseExecutorSpawn?: boolean;
  retryApiLaunch?: boolean;
  write?(sql: string, args: readonly unknown[]): void;
  hostReply?(method: string, input: unknown): void;
  command?(name: string, execute: () => { status: string }, t: Awaited<ReturnType<typeof booted>>): Promise<void>;
}

async function world(cuts?: CrashCuts) {
  s = createSandbox();
  const repo = await s.repo("web");
  s.write(join(repo, "README.txt"), "проект\n");
  const base = await s.commit(repo, "начало");
  const data = s.path("data");
  mkdirSync(data);
  vi.stubEnv("HOME", s.path());
  const harness = experimental_createHostEntryHarness(entry, { experimental_paths: { dataDir: data, tempDir: s.path() } });
  const card = s.path("card");
  /** Двойник BB отдаёт одну рабочую копию на все треды: тест меняет её по стадиям. */
  const copy = { path: card, branch: "card/need" };
  const listed = [{ id: "bbp1", name: "web", sources: [{ id: "src", type: "local_path", hostId: "h1", path: repo, isDefault: true }] }];
  const host = { loseMergeAnswer: false, mergeCalls: 0, wholeExitCode: 0 };
  const t = await booted(undefined, undefined, undefined, {
    parts: {
      presence: { available: async () => ({ available: true }), confirm: async () => "confirmed" },
      ...(cuts?.retryApiLaunch ? { compose: (deps: Parameters<typeof imperiumParts.compose>[0]) => {
        const composed = imperiumParts.compose(deps);
        const application = composed.application;
        return { ...composed, application: { execute(raw, evidence) {
          const command = raw as CommandEnvelope;
          if (command.name === "task.assign" && command.scope.task !== undefined
            && deps.uow.read(rd => rd.get<{ title: string }>("SELECT title FROM task WHERE id = ?", [command.scope.task!]))?.title === "API 503") {
            return application.execute({ ...command, payload: { ...(command.payload as object), retry_on_absence: true, side_effecting: false } }, evidence);
          }
          return application.execute(raw, evidence);
        } } };
      } } : {}),
    },
    hosts: { experimental_client: () => ({ call: async (method: string, input: unknown) => {
      if (method === "mergeRequestResult") host.mergeCalls++;
      const result: unknown = await harness.experimental_call(method as never, input as never);
      cuts?.hostReply?.(method, input);
      if (host.loseMergeAnswer && method === "mergeRequestResult") throw new Error("Ответ хоста потерян");
      if (host.wholeExitCode && method === "checkRequestResult" && (input as { phase?: string }).phase === "run"
        && result !== null && typeof result === "object" && "exitCode" in result) {
        return { ...result, exitCode: host.wholeExitCode, tail: "Сбой общей проверки" };
      }
      return result;
    } }) },
    ...(cuts?.write === undefined ? {} : { storage: { beforeWrite: cuts.write } }),
    projects: { list: async () => listed, get: async () => listed[0], branches: async () => ({ defaultBranch: "main" }) },
    environments: { get: async () => ({ hostId: "h1", path: copy.path, branchName: copy.branch }) },
    providers: { list: async () => [{ id: "claude-code", available: true }], models: async () => ({ models: MODELS.map((model) => ({ model })), modelLoadError: null }) },
    executionOptions: async () => ({
      providers: [{ id: "claude-code", available: true }], modelLoadError: null, models: MODELS.map((model) => ({ id: model, model })),
    }),
  });
  return { t, repo, base, card, copy, host, sandbox: s };
}

/** Узел допущен, роли посеяны, профиль пары опубликован владельцем, заявка отдана в работу вызовом окна. */
async function handToWork(t: Awaited<ReturnType<typeof world>>["t"], definition: PipelineDefinition, text = "Сделать список дел", frozen = false) {
  await vi.waitFor(() => expect(nodeIdentity.diagnostics().admitted).toBe(true));
  seed(t);
  await vi.waitFor(() => expect(t.port.all("SELECT 1 FROM host_environment")).toHaveLength(1));
  await vi.waitFor(() => expect(t.port.all("SELECT 1 FROM agent_role WHERE id = 'imperium-developer'")).toHaveLength(1), { timeout: 5000 });
  const signed = (name: string, payload: unknown, over: Partial<CommandEnvelope> = {}) => {
    const body = t.envelope(name, payload, over);
    return { body, evidence: t.signed(body) };
  };
  // Профиль пары владелец публикует своими командами.
  const owner = async (name: string, payload: unknown, over: Partial<CommandEnvelope> = {}) => {
    const { body, evidence } = signed(name, payload, over);
    return modelCatalog.execute(body, evidence);
  };
  const publish = async (name: string, role: string, tools: string[], model: typeof SONNET) => {
    const made = await owner("profile.create", { name, role_id: role, model, tools, host_id: "h1" }, { scope: {} });
    expect(made).toMatchObject({ status: "ok" });
    const [profile, revision] = made.entity_refs;
    const ids = { profile_id: profile!.id, revision_id: revision!.id };
    const asked = await owner("profile.publish", ids, { scope: {}, expected_rev: 1 });
    const params = (asked.error?.params ?? {}) as { content_hash: string; widened_json: string };
    expect(await owner("profile.publish", { ...ids, grant: { content_hash: params.content_hash, widened: JSON.parse(params.widened_json) as string[] } }, { scope: {}, expected_rev: 1 }))
      .toMatchObject({ status: "ok" });
  };
  await publish("Разработчик", "imperium-developer", ["result.report", "task.transition"], SONNET);
  const stages = definition.stages.filter(stage => stage.kind !== "owner");
  const checks = stages.flatMap(stage => stage.verify);
  if (checks.some(check => check.kind === "agent" && check.role === "imperium-tester")) {
    await publish("Тестировщик", "imperium-tester", ["review.verify"], OPUS);
  }
  if (stages.some(stage => stage.roles.some(role => role.role === "imperium-analyst"))) {
    await publish("Аналитик", "imperium-analyst", ["result.report", "task.transition"], SONNET);
  }
  if (checks.some(check => check.kind === "agent" && check.role === "imperium-reviewer")) {
    await publish("Проверяющий", "imperium-reviewer", ["review.verify"], OPUS);
  }

  expect(t.storage().uow.run((tx) => saveVersion(tx, { id: "short", name: "Короткий", definition, base_version: 0 }, { actor: "owner", now: 1 })))
    .toMatchObject({ ok: true, value: { ok: true } });
  if (frozen) await freezeProject(t, "freeze_new");
  // «Отдать в работу» — тем же вызовом, что делает окно: перед командой читается автор из git проекта.
  const body = t.envelope("pipeline.run.create", { pipeline_id: "short", title: "Список дел", text, start: true }, { scope: { project: "p1" } });
  const { command_id, scope, payload, correlation_id } = body;
  const started = await t.h.rpc["pipeline.run.create"]!({ command_id, scope, payload, correlation_id, owner_proof: t.proof(body) }, { experimental_caller: { kind: "client" } });
  expect(started).toMatchObject({ status: "ok" });
  const run = () => t.port.get<{ campaign_id: string; state: string; wait_reason: string | null; branch: string; rev: number }>("SELECT campaign_id, state, wait_reason, branch, rev FROM pipeline_run")!;

  return { run };
}

async function freezeProject(t: Awaited<ReturnType<typeof world>>["t"], name: "freeze_new" | "launch.unfreeze") {
  const body = t.envelope(name, {}, { scope: { project: "p1" } });
  const { command_id, scope, payload, correlation_id } = body;
  expect(await t.h.rpc[name]!({ command_id, scope, payload, correlation_id, owner_proof: t.proof(body) },
    { experimental_caller: { kind: "client" } })).toMatchObject({ status: "ok" });
}

describe("требования отмеченной заявки", () => {
  async function markedWorld(definition = REQUIREMENTS_PLAN, cuts?: CrashCuts) {
    const w = await world(cuts);
    const { t, repo, copy, sandbox } = w;
    await connectCore();
    if (cuts?.loseExecutorSpawn) t.h.faults.loseExecutorSpawn = true;
    const { run } = await handToWork(t, definition);
    const runId = run().campaign_id;
    expect(t.storage().uow.read((reader) => requirementsVersion(reader, runId))).toBe(1);
    const tickUntil = (assert: () => void) => vi.waitFor(async () => { await t.imperium.tick(); assert(); }, { timeout: 50_000, interval: 200 });
    const find = (stage: string, kind: string, key: string | null = null, step: number | null = null) => t.port.get<{ task: string; thread: string }>(
      `SELECT c.task_id AS task, a.thread_id AS thread FROM pipeline_card c JOIN task k ON k.id = c.task_id
        JOIN execution_attempt a ON a.id = k.current_attempt_id LEFT JOIN pipeline_card p ON p.task_id = c.subject_task_id
        WHERE c.stage_key = ? AND c.kind = ? AND a.thread_id IS NOT NULL
          AND (c.kind <> 'verify' OR c.round = p.round)
          AND (? IS NULL OR coalesce(c.plan_key, p.plan_key) = ?) AND (? IS NULL OR c.step = ?)`, [stage, kind, key, key, step, step],
    );
    const ended = async (thread: string) => {
      t.h.fake.controls.confirmStop(thread);
      await t.h.idle(thread);
    };
    async function deliver(stage: string, name: string, content: string, key?: string, outside?: readonly object[], afterThread?: string, files: Readonly<Record<string, string>> = {}) {
      await tickUntil(() => {
        const work = find(stage, "work", key);
        expect(work, `Рабочая карточка ${stage}/${key ?? ""}`).toBeDefined();
        if (afterThread !== undefined) expect(work!.thread).not.toBe(afterThread);
      });
      const { task, thread } = find(stage, "work", key)!;
      const label = [stage, key, afterThread === undefined ? undefined : "retry"].filter(Boolean).join("-");
      copy.path = sandbox.path(label);
      copy.branch = `card/${label}`;
      if (!existsSync(copy.path)) await sandbox.git(repo, "worktree", "add", "-q", "-b", copy.branch, copy.path, run().branch);
      const file = join(copy.path, "docs", runId, name);
      mkdirSync(dirname(file), { recursive: true });
      sandbox.write(file, content);
      for (const [path, text] of Object.entries(files)) sandbox.write(join(copy.path, path), text);
      // Двойник чтения рабочей копии отдаёт другой текст. Приёмка зависит от Git blob.
      t.files[file] = "Файл рабочей копии подменён";
      const submit = (op: string, payload: unknown) =>
        t.application().execute(t.envelope(op, payload, { scope: { task } }), t.tool(thread));
      const report = () => submit("result.report", { result: "pass", summary: "Сделано", ...(outside === undefined ? {} : { outside }) });
      if (cuts?.command) await cuts.command("result.report", report, t);
      else expect(report()).toMatchObject({ status: "ok" });
      expect(submit("task.transition", { to: "review" })).toMatchObject({ status: "ok" });
      await ended(thread);
    }
    function submitVerdict(stage: string, thread: string, payload: object, key?: string) {
      const task = find(stage, "work", key)!.task;
      const { rev } = t.port.get<{ rev: number }>("SELECT rev FROM task WHERE id = ?", [task])!;
      const body = t.envelope("review.verify", payload, { scope: { task, campaign: runId, project: "p1" }, expected_rev: rev });
      return t.application().execute(body, t.tool(thread));
    }
    async function verify(stage: string, payload: object = { result: "pass" }, key?: string, missingExpected = true, step?: number) {
      await tickUntil(() => expect(find(stage, "verify", key, step), `Проверка карточки ${stage}/${key ?? ""}`).toBeDefined());
      const reviewer = find(stage, "verify", key, step)!;
      if (stage === "analyst") {
        expect(t.storage().uow.read((reader) => readAcceptedRequirements(reader, runId))).toBeUndefined();
        if (missingExpected) expect(t.storage().uow.read((reader) => readStageBrief(reader, reviewer.task)?.review?.notes))
          .toContain("R1 — нет «Ожидается»");
      }
      const verdict = () => submitVerdict(stage, reviewer.thread, payload, key);
      if (cuts?.command) await cuts.command("review.verify", verdict, t);
      else {
        const result = verdict();
        expect(result, JSON.stringify(result)).toMatchObject({ status: "ok" });
      }
      await ended(reviewer.thread);
    }
    const returned = (stage: string) => t.port.get<{ returns: number; return_cause_json: string | null }>(
      "SELECT returns, return_cause_json FROM pipeline_card WHERE stage_key = ? AND kind = 'work'", [stage],
    )!;
    return { t, runId, tickUntil, deliver, verify, submitVerdict, find, returned, repo, sandbox, run, host: w.host };
  }

  const markdown = "## Требования\n### R1 Поиск\nПроверка — найти запись\nПримечание\n### R2 Фильтр\nПроверка — перезапустить\nОжидается — фильтр сохранён\n";

  it.each(["прежний тест", "новый тест", "нет ревью", "только тестировщик"] as const)("настоящая приёмка карточки: %s", async scenario => {
    const definition: PipelineDefinition = {
      ...REQUIREMENTS_PLAN,
      stages: REQUIREMENTS_PLAN.stages.map(stage => stage.kind === "fanout" && scenario !== "нет ревью" ? { ...stage, verify: [
        { kind: "commands" }, ...(scenario === "только тестировщик" ? [] : [{ kind: "agent" as const, role: "imperium-reviewer", model: OPUS }]),
        { kind: "agent", role: "imperium-tester", model: OPUS }, { kind: "commands" },
      ] } : stage),
    };
    const w = await markedWorld(definition);
    await w.deliver("analyst", "requirements.md", markdown);
    await w.verify("analyst");
    const command = "sh -c 'cat api.check; exit 1'";
    await w.deliver("plan", "plan.json", JSON.stringify({ cards: [
      { key: "api", title: "Клиент API", what: "Добавить повтор запроса", after: [], commands: [command], covers: ["R1"],
        estimate: { author: [600, 900, 1200], finish: [10, 20, 40] } },
      { key: "ui", title: "Панель состояния", what: "Показать состояние запроса", after: ["api"], commands: ["true"], covers: ["R2"],
        estimate: { author: [360, 600, 900], finish: [10, 20, 30] } },
    ] }), undefined, undefined, undefined, { "api.check": vitestFailures("reads response") });
    await w.verify("plan");
    await w.deliver("build", "report.md", "Реализован повтор запроса", "api", undefined, undefined,
      scenario === "новый тест" ? { "api.check": vitestFailures("reads response", "retries after 503") } : {});
    const task = w.find("build", "work", "api")!.task;
    if (scenario !== "прежний тест") {
      await w.tickUntil(() => expect(w.returned("build").returns === 1 || w.find("build", "verify", "api") !== undefined).toBe(true));
      expect(w.returned("build")).toMatchObject({ returns: 1 });
      expect(w.find("build", "verify", "api")).toBeUndefined();
      expect(w.t.port.get("SELECT result FROM acceptance WHERE task_id=?", [task])).toBeUndefined();
      return;
    }
    await w.tickUntil(() => expect(w.find("build", "verify", "api", 1)).toBeDefined());
    const reviewer = w.find("build", "verify", "api", 1)!;
    expect(w.t.storage().uow.read(rd => readStageBrief(rd, reviewer.task)?.review?.notes?.join("\n"))).toContain("api.test.ts > reads response");
    await w.verify("build", { result: "pass" }, "api", true, 1);
    await w.tickUntil(() => expect(w.find("build", "verify", "api", 2)).toBeDefined());
    const tester = w.find("build", "verify", "api", 2)!;
    expect(readStageBrief(w.t.port, tester.task)?.review?.notes?.join("\n")).toContain("api.test.ts > reads response");
    await w.verify("build", { result: "pass" }, "api", true, 2);
    await w.tickUntil(() => expect(w.t.port.get("SELECT phase FROM task WHERE id=?", [task])).toEqual({ phase: "accepted" }));
    expect(w.t.port.get("SELECT result FROM acceptance WHERE task_id=?", [task])).toEqual({ result: "pass" });
    const recorded = w.t.port.get<{ payload_json: string }>(
      "SELECT payload_json FROM event WHERE action='task.accept' AND json_extract(payload_json,'$.previous_failures_reviewed') IS NOT NULL",
    );
    expect(JSON.parse(recorded!.payload_json)).toMatchObject({
      previous_failures_reviewed: [{ reviewTaskId: reviewer.task, command, names: ["api.test.ts > reads response"] }],
    });
    expect(acceptedCommandFailureReviews(w.t.port, task)).toMatchObject([
      { reviewTaskId: reviewer.task, command, names: ["api.test.ts > reads response"] },
    ]);
    const run = readRun(w.t.port, w.runId)!;
    const version = readVersion(w.t.port, run.pipeline_id, run.version!)!;
    expect(resultFile(w.t.port, run, version).text).toContain(
      "Ревью на проверенном коммите подтвердило список прежних падений.\n    - sh -c 'cat api.check; exit 1': api.test.ts \\> reads response",
    );
    expect(w.t.port.all("SELECT result FROM check_result WHERE run_id IN (SELECT run_id FROM check_run WHERE task_id=?)", [task]))
      .toEqual([{ result: "fail" }, { result: "fail" }]);
  }, 100_000);

  it.each(["вопрос", "повтор", "BB недоступен", "остановка", "сбой перед повтором", "старая кнопка", "ручной повтор"] as const)("fetch failed при пуске API 503: %s без перезапуска", async (scenario) => {
    let elapsed = 0;
    const now = Date.now;
    vi.spyOn(Date, "now").mockImplementation(() => now() + elapsed);
    vi.spyOn(timers, "timerClock").mockImplementation((clock) => ({
      now: clock.now,
      schedule(delay, run) {
        const due = clock.now() + delay;
        const timer = setInterval(() => {
          if (clock.now() < due) return;
          clearInterval(timer);
          run();
        }, 20);
        return () => clearInterval(timer);
      },
    }));
    const retry = scenario === "повтор" || scenario === "остановка" || scenario === "сбой перед повтором";
    const manual = scenario === "ручной повтор";
    const failOnce = scenario === "сбой перед повтором" || manual;
    const w = await markedWorld({ ...REQUIREMENTS_PLAN, stages: REQUIREMENTS_PLAN.stages.map(stage =>
      stage.kind === "fanout" ? { ...stage, parallel: 3 } : stage) }, { retryApiLaunch: retry || scenario === "BB недоступен" });
    await w.deliver("analyst", "requirements.md", markdown);
    await w.verify("analyst");
    const plan = [
      { key: "api", title: "API 503", what: "Обработать временную недоступность API", after: [], commands: ["npm test -- api"], covers: ["R1"], paths: ["src/api"], estimate: { author: [30, 45, 70] } },
      { key: "ui", title: "Фильтр", what: "Восстановить состояние фильтра", after: [], commands: ["npm test -- filter"], covers: ["R2"], paths: ["src/ui"], estimate: { author: [25, 40, 60] } },
      { key: "docs", title: "Справка API", what: "Описать поведение при 503", after: ["api"], commands: ["npm run lint:docs"], covers: ["R1"], paths: ["docs"], estimate: { author: [15, 25, 35] } },
    ];
    await w.deliver("plan", "plan.json", JSON.stringify({ cards: plan }));
    const sdk = w.t.h.bb.sdk.threads;
    const spawn = sdk.spawn.bind(sdk);
    const list = sdk.list.bind(sdk);
    let unreadable = scenario === "BB недоступен";
    let projectReads = 0;
    let retryReads = 0;
    let failAtRetry = failOnce;
    const retryPrepared = () => w.t.port.get(`SELECT 1 FROM outbox o JOIN remote_dispatch d ON o.dedupe_key = 'dispatch:spawn:' || d.dispatch_id
      JOIN execution_attempt a ON a.id = d.attempt_id JOIN pipeline_card c ON c.task_id = a.task_id
      WHERE c.plan_key = 'api' AND a.attempt_no = 2 AND o.state = 'pending'`) !== undefined;
    vi.spyOn(sdk, "list").mockImplementation(async (args) => {
      if (unreadable && args?.projectId === "bbp1") throw new TypeError("fetch failed");
      if (args?.projectId === "bbp1" && args.originPluginId === undefined && args.offset === 0) {
        projectReads++;
        if (retryPrepared()) {
          retryReads++;
          if (failAtRetry) throw new TypeError("fetch failed");
        }
      }
      return list(args);
    });
    const calls: Parameters<typeof sdk.spawn>[0][] = [];
    vi.spyOn(sdk, "spawn").mockImplementation(async (args) => {
      if (args.title?.includes("API 503")) {
        calls.push(args);
        if (failOnce && calls.length === 2) {
          expect(retryReads).toBeGreaterThan(0);
          expect(failAtRetry).toBe(false);
        }
        if (calls.length === 1) throw new TypeError("fetch failed");
      }
      return spawn(args);
    });
    await w.verify("plan");
    const card = () => w.t.port.get<{ state: string; thread: string | null; wait: string | null; issue: string | null }>(
      `SELECT a.execution_state AS state, a.thread_id AS thread, c.wait_reason AS wait,
        json_extract(c.wait_params_json, '$.launch_issue') AS issue FROM pipeline_card c
        JOIN task t ON t.id = c.task_id JOIN execution_attempt a ON a.id = t.current_attempt_id WHERE c.plan_key = 'api'`,
    );
    await w.tickUntil(() => {
      expect(card()).toEqual({ state: "unknown", thread: null, wait: null, issue: null });
      expect(w.find("build", "work", "ui")).toBeDefined();
    });
    expect(w.find("build", "work", "docs")).toBeUndefined();
    // После потери ответа тест не вызывает ни такт, ни события, ни перезапуск.
    const dispatches = () => w.t.port.all<{ state: string; thread: string | null; calls: number }>(
      `SELECT a.execution_state AS state, a.thread_id AS thread, o.attempts AS calls
      FROM pipeline_card c JOIN execution_attempt a ON a.task_id = c.task_id JOIN remote_dispatch d ON d.attempt_id = a.id
      JOIN outbox o ON o.dedupe_key = 'dispatch:spawn:' || d.dispatch_id WHERE c.plan_key = 'api' ORDER BY a.attempt_no`);
    if (scenario === "BB недоступен") {
      await vi.waitFor(() => expect(w.t.port.all("SELECT 1 FROM meta WHERE key LIKE 'dispatch_read_fail:%'")).toHaveLength(1));
      elapsed = 590_000;
      const failures = () => w.t.port.get<{ n: number }>("SELECT COUNT(*) AS n FROM event WHERE action = 'dispatch.reconcile_failed'")!.n;
      await vi.waitFor(() => expect(failures()).toBeGreaterThanOrEqual(2));
      expect(card()?.wait).toBeNull();
      elapsed = 601_000;
      await vi.waitFor(() => expect(card()).toEqual({ state: "unknown", thread: null, wait: "thread_failed", issue: "unreadable" }), { timeout: 4_000 });
      expect(w.t.port.all("SELECT 1 FROM event WHERE action = 'dispatch.absent_confirmed'")).toEqual([]);
      const late = await spawn(calls[0]!);
      unreadable = false;
      elapsed = 663_000;
      await vi.waitFor(() => expect(card()).toEqual({ state: "dispatching", thread: late.id, wait: null, issue: null }), { timeout: 4_000 });
      expect(dispatches()).toEqual([{ state: "dispatching", thread: late.id, calls: 1 }]);
      return;
    }
    await vi.waitFor(() => expect(w.t.port.all("SELECT 1 FROM meta WHERE key LIKE 'dispatch_first_miss:%'")).toHaveLength(1),
      { timeout: 2_500, interval: 50 });
    elapsed = 31_000;
    if (!retry) {
      await vi.waitFor(() => expect(card()).toEqual({ state: "unknown", thread: null, wait: "thread_failed", issue: "uncertain" }),
        { timeout: 4_000, interval: 50 });
      expect(calls).toHaveLength(1);
      if (scenario === "старая кнопка" || manual) {
        const shown = () => w.t.port.get<{ task_id: string; rev: number; wait_reason: string; wait_params_json: string }>(
          "SELECT task_id, rev, wait_reason, wait_params_json FROM pipeline_card WHERE plan_key = 'api'")!;
        const prompt = shown();
        const late = manual ? undefined : await spawn(calls[0]!);
        if (late !== undefined) {
          w.t.h.fake.controls.activateThread(late.id);
          // Привязка записалась, а такт карточки ещё не снял прежний вопрос.
          w.t.port.run("UPDATE execution_attempt SET thread_id = ?, thread_node_id = node_id, execution_state = 'running' WHERE task_id = ?", [late.id, prompt.task_id]);
        }
        const body = w.t.envelope("pipeline.run.repeat", { card_id: prompt.task_id }, { scope: { campaign: w.runId }, expected_rev: prompt.rev });
        const { command_id, scope, payload, correlation_id, expected_rev } = body;
        const answer = await w.t.h.rpc["pipeline.run.repeat"]!({ command_id, scope, payload, correlation_id, expected_rev, owner_proof: w.t.proof(body) },
          { experimental_caller: { kind: "client" } });
        if (late !== undefined) {
          expect(answer).toMatchObject({ status: "rejected", error: { code: "attempt_still_open" } });
          expect(shown()).toEqual(prompt);
          expect(dispatches()).toEqual([{ state: "running", thread: late.id, calls: 1 }]);
        } else {
          expect(answer).toMatchObject({ status: "ok" });
        }
      }
      if (!manual) return;
    }
    if (failOnce) {
      await vi.waitFor(() => expect(retryReads).toBeGreaterThan(0), { timeout: 5_000 });
      expect(calls).toHaveLength(1);
      failAtRetry = false;
      elapsed = 47_000;
    }
    await vi.waitFor(() => expect(w.find("build", "work", "api")).toBeDefined(), { timeout: 7_000 });
    const current = w.find("build", "work", "api")!;
    w.t.h.fake.controls.activateThread(current.thread);
    if (scenario === "остановка") {
      const body = w.t.envelope("pipeline.run.stop", {}, { scope: { campaign: w.runId }, expected_rev: w.run().rev });
      const { command_id, scope, payload, correlation_id, expected_rev } = body;
      const stopped = await w.t.h.rpc["pipeline.run.stop"]!({ command_id, scope, payload, correlation_id, expected_rev, owner_proof: w.t.proof(body) },
        { experimental_caller: { kind: "client" } });
      expect(stopped, JSON.stringify(stopped)).toMatchObject({ status: "ok" });
      expect(w.run().state).toBe("stopped");
      const before = projectReads;
      elapsed = 650_000;
      await vi.waitFor(() => expect(projectReads).toBeGreaterThan(before));
    }
    const late = await spawn(calls[0]!);
    w.t.h.fake.controls.activateThread(late.id);
    if (manual) await w.t.h.created(late.id);
    elapsed = scenario === "остановка" ? 676_000 : failOnce ? 65_000 : 51_000;
    await vi.waitFor(() => {
      const stopped = w.t.h.fake.calls.filter(call => call.method === "threads.stop").map(call => (call.args as { threadId: string }).threadId);
      const state = w.t.port.all("SELECT dedupe_key,state,last_error FROM outbox WHERE kind = 'thread.stop' AND payload_json LIKE ?", [`%${late.id}%`]);
      expect(stopped, JSON.stringify({ dispatches: dispatches(), state })).toContain(late.id);
    }, { timeout: 4_000 });
    expect(dispatches().map(({ thread, calls: taken }) => ({ thread, taken })))
      .toEqual([{ thread: late.id, taken: 1 }, { thread: current.thread, taken: 1 }]);
    expect(calls).toHaveLength(2);
    if (scenario === "повтор") {
      const report = () => w.t.envelope("result.report", { result: "pass", summary: "Проверка API" }, { scope: { task: current.task } });
      expect(w.t.application().execute(report(), w.t.tool(late.id)).status).not.toBe("ok");
      expect(w.t.application().execute(report(), w.t.tool(current.thread))).toMatchObject({ status: "ok" });
    }
  }, 65_000);

  it("аварийный проход до приёмки сохраняет треды, сдачи, вердикты и доказательства", async () => {
    type HostCut = (method: string, input: { phase?: string; path?: string }) => boolean;
    let writing = "INSERT INTO remote_dispatch";
    let operation = "";
    let host: HostCut | undefined;
    const writes: string[] = [];
    const calls: string[] = [];
    const cuts: CrashCuts = {
      loseExecutorSpawn: true,
      write(sql, args) {
        const values = args.flat();
        const command = operation !== "" && sql.startsWith("INSERT INTO event") && values.includes(operation);
        const whole = writing === "whole proof" && sql.startsWith("INSERT INTO meta")
          && values.some(value => typeof value === "string" && /^pipeline:whole-check:[^:]+$/.test(value));
        const offer = writing === "offer result" && sql.startsWith("UPDATE pipeline_run") && values.includes("result_ready");
        if (!(command || whole || offer || (writing !== "" && sql.includes(writing)))) return;
        writes.push(command ? operation : writing);
        if (command) operation = "";
        else writing = "";
        throw new Error("Сбой внутри транзакции");
      },
      hostReply(method, raw) {
        if (!host?.(method, raw as { phase?: string; path?: string })) return;
        host = undefined;
        calls.push(method);
        throw new Error("Ответ хоста потерян после выполнения");
      },
      async command(name, execute, t) {
        if (writes.includes(name)) {
          expect(execute().status).toBe("ok");
          return;
        }
        operation = name;
        expect(execute().status).not.toBe("ok");
        expect(writes.at(-1)).toBe(name);
        await t.reload("threads");
        expect(execute().status).toBe("ok");
      },
    };
    const w = await markedWorld(REQUIREMENTS_TESTED, cuts);
    await w.tickUntil(() => expect(writes).toEqual(["INSERT INTO remote_dispatch"]));
    await w.t.reload("threads");
    const sdk = w.t.h.bb.sdk.threads;
    const list = sdk.list.bind(sdk);
    // В этой аварийной пробе фиксируем неопределённый исход до следующего старта.
    const unavailable = vi.spyOn(sdk, "list").mockImplementation(async args => {
      if (args?.projectId === "bbp1" && args.originPluginId === undefined) throw new TypeError("fetch failed");
      return list(args);
    });
    try {
      await w.tickUntil(() => expect(w.t.port.get(
        "SELECT execution_state, thread_id FROM execution_attempt WHERE execution_state = 'unknown'",
      )).toEqual({ execution_state: "unknown", thread_id: null }));
    } finally { unavailable.mockRestore(); }
    await w.t.reload("threads");
    const cutHost = (reached: readonly string[], match: HostCut) => {
      host = match;
      return async () => {
        await w.tickUntil(() => expect(calls).toEqual(reached));
        await w.t.reload("threads");
      };
    };
    const committed = cutHost(["commitCardWork"], method => method === "commitCardWork");
    await w.deliver("analyst", "requirements.md", markdown);
    await committed();
    expect(w.t.h.faults.loseExecutorSpawn).toBe(false);
    await w.verify("analyst");
    await w.deliver("plan", "plan.json", JSON.stringify({ cards: [
      { key: "work", title: "Поиск", what: "Сделать поиск", after: [], commands: ["printf проверено"], covers: ["R1", "R2"] },
    ] }));
    await w.verify("plan");
    await w.deliver("build", "report.md", "Результат поиска", "work");
    const commands = cutHost(["commitCardWork", "runCheckCommand"], method => method === "runCheckCommand");
    await w.verify("build", { result: "pass", proofs: [{ id: "R1", state: "prepared", command: 1, observed: "Тест подготовлен" }] }, "work");
    writing = "UPDATE pipeline_check SET outcome";
    await commands();
    await w.tickUntil(() => expect(writes.at(-1)).toBe("UPDATE pipeline_check SET outcome"));
    await w.t.reload("threads");
    const merged = cutHost(["commitCardWork", "runCheckCommand", "mergeIntoRequestBranch"], method => method === "mergeIntoRequestBranch");
    await merged();
    const checked = cutHost(["commitCardWork", "runCheckCommand", "mergeIntoRequestBranch", "checkRequestResult"],
      (method, input) => method === "checkRequestResult" && input.phase === "run");
    writing = "whole proof";
    await checked();
    await w.tickUntil(() => expect(writes.at(-1)).toBe("whole proof"));
    await w.t.reload("threads");
    const printed = cutHost(["commitCardWork", "runCheckCommand", "mergeIntoRequestBranch", "checkRequestResult", "putRequestFile"],
      (method, input) => method === "putRequestFile" && input.path?.endsWith("/RESULT.md") === true);
    writing = "offer result";
    await printed();
    await w.tickUntil(() => expect(writes.at(-1)).toBe("offer result"));
    await w.t.reload("threads");
    await w.tickUntil(() => expect(w.run()).toMatchObject({ state: "waiting_owner", wait_reason: "result_ready" }));
    const before = w.t.port.get<{ head: string }>("SELECT result_head AS head FROM pipeline_run WHERE campaign_id = ?", [w.runId])!.head;
    w.t.port.run("DELETE FROM meta WHERE key LIKE 'pipeline:requirement-snapshot:%'");
    await w.t.reload("threads");
    await w.tickUntil(() => {
      expect(w.run()).toMatchObject({ state: "waiting_owner", wait_reason: "result_ready" });
      expect(w.t.port.all("SELECT 1 FROM meta WHERE key LIKE 'pipeline:requirement-snapshot:%'")).toHaveLength(1);
    });
    const waiting = w.t.port.get<{ rev: number; head: string }>("SELECT rev, result_head AS head FROM pipeline_run WHERE campaign_id = ?", [w.runId])!;
    expect(waiting.head).toBe(before);
    expect(w.t.port.all("SELECT 1 FROM meta WHERE key LIKE 'pipeline:requirement-snapshot:%'")).toHaveLength(1);
    const result = await w.sandbox.git(w.repo, "show", `${waiting.head}:docs/imperium/${w.runId}/RESULT.md`);
    expect(result).toContain("| R1 | Выполнено |");
    const body = w.t.envelope("pipeline.run.accept", { merge: true, shown_head: waiting.head }, {
      scope: { campaign: w.runId }, expected_rev: waiting.rev,
    });
    const { command_id, scope, payload, correlation_id, expected_rev } = body;
    const accept = () => w.t.h.rpc["pipeline.run.accept"]!({ command_id, scope, payload, correlation_id, expected_rev },
      { experimental_caller: { kind: "client" } });
    w.host.loseMergeAnswer = true;
    expect(await accept()).toMatchObject({ status: "unknown" });
    w.host.loseMergeAnswer = false;
    await w.t.reload("threads");
    expect(await accept()).toMatchObject({ status: "ok", result: { result: "merged" } });
    expect(w.run()).toMatchObject({ state: "done", wait_reason: null });
    expect(w.t.port.get("SELECT count(*) AS n FROM execution_attempt a JOIN pipeline_card c ON c.task_id = a.task_id"))
      .toEqual({ n: 6 });
    expect(w.t.port.all("SELECT action, count(*) AS n FROM event WHERE action IN ('result.report','review.verify') AND result = 'ok' GROUP BY action ORDER BY action"))
      .toEqual([{ action: "result.report", n: 3 }, { action: "review.verify", n: 3 }]);
    expect(w.t.port.get(`SELECT count(*) AS n FROM check_run r JOIN pipeline_card c ON c.task_id = r.task_id
      WHERE c.stage_key = 'build' AND r.complete = 1`)).toEqual({ n: 1 });
    expect(w.t.port.get("SELECT sum(returns) AS spent FROM pipeline_card WHERE campaign_id = ?", [w.runId])).toEqual({ spent: 0 });
    expect(await w.sandbox.git(w.repo, "rev-list", "--first-parent", "--count", "--merges", w.run().branch)).toBe("3");
    expect(await w.sandbox.git(w.repo, "rev-list", "--first-parent", "--count", "--merges", "main")).toBe("1");
    expect(writes).toEqual(["INSERT INTO remote_dispatch", "result.report", "review.verify", "UPDATE pipeline_check SET outcome",
      "whole proof", "offer result"]);
  }, 155_000);

  it("возвращает номера и принимает корректный ответ по ним с первого раза", async () => {
    const w = await markedWorld();
    await w.deliver("analyst", "requirements.md", markdown);
    const { task, thread } = w.find("analyst", "work")!;
    const finding = { place: "requirements.md:3", problem: "Не назван результат " + "а".repeat(900),
      need: "Укажи результат поиска " + "б".repeat(1400) };
    await w.verify("analyst", { result: "fail", findings: [finding] });
    await w.tickUntil(() => expect(w.returned("analyst").returns).toBe(1));
    await w.tickUntil(() => expect(w.t.h.fake.calls.some(call =>
      call.method === "threads.stop" && (call.args as { threadId: string }).threadId === thread)).toBe(true));
    w.t.h.fake.controls.confirmStop(thread);
    await w.t.h.idle(thread);
    expect(w.t.port.all("SELECT no, round, step, place, problem, need, state, note FROM review_finding WHERE task_id=?", [task]))
      .toEqual([{ no: 1, round: 1, step: 0, ...finding, state: "open", note: null }]);
    const author = readStageBrief(w.t.port, task)?.instructions;
    expect(author).toContain("№1 requirements.md:3 — Укажи результат поиска");
    expect(author).not.toContain("б".repeat(160));
    w.t.port.run(`INSERT INTO review_finding(task_id,no,round,step,place,problem,need,state) VALUES
      (?,2,1,1,'requirements.md:8','Замечание второго шага','Проверь фильтр','open'),
      (?,3,1,1,'requirements.md:9','Закрытое замечание','Старые подробности','fixed')`, [task, task]);
    await w.deliver("analyst", "requirements.md", markdown.replace("Примечание", "Ожидается — одна запись"), undefined, undefined, thread);
    await w.tickUntil(() => expect(w.find("analyst", "verify")?.thread).toBeTruthy());
    const reviewer = w.find("analyst", "verify")!;
    const brief = readStageBrief(w.t.port, reviewer.task)?.review?.notes?.join("\n");
    expect(brief).toContain("№1 requirements.md:3");
    expect(brief).toContain("Автор утверждает: Сделано");
    expect(brief).toContain("Открытые замечания других шагов (справочно):\n№2 requirements.md:8");
    expect(brief).toContain("Закрытых замечаний: 1.");
    expect(brief).not.toContain("Старые подробности");
    expect(readStageBrief(w.t.port, reviewer.task)?.rules).toEqual(expect.arrayContaining([
      expect.stringMatching(/^Коммит прежней проверки: [a-f0-9]{40}\. Сверь изменения: git diff [a-f0-9]{40}\.\.HEAD$/),
    ]));
    const verdict = (payload: object) => w.submitVerdict("analyst", reviewer.thread, payload);
    const { rev } = w.t.port.get<{ rev: number }>("SELECT rev FROM task WHERE id=?", [task])!;
    const rejected = await w.t.h.callTool("imperium_review_verify", {
      scope: { task, project: "p1", campaign: w.runId }, expected_rev: rev, payload: { result: "pass" },
    }, reviewer.thread);
    expect(JSON.parse(rejected.content[0]!.text)).toMatchObject({ status: "rejected" });
    expect(rejected.content[1]?.text).toContain("Нужен ответ fixed или withdrawn по номерам: 1.");
    expect(rejected.content[1]?.text).toContain('{"answers":[{"no":1,"state":"fixed","note":"Где исправлено"}]}');
    expect(verdict({ result: "pass" })).toMatchObject({ status: "rejected", error: { params: { missing: "1", example: '{"answers":[{"no":1,"state":"fixed","note":"Где исправлено"}]}' } } });
    expect(verdict({ result: "pass", answers: [{ no: 2, state: "fixed", note: "requirements.md:8" }] }))
      .toMatchObject({ status: "rejected", error: { params: { missing: "1", foreign: "2" } } });
    expect(verdict({ result: "pass", answers: [{ no: 1, state: "fixed", note: "requirements.md:4" }, { no: 1, state: "open", note: "" }] }))
      .toMatchObject({ status: "rejected", error: { params: { repeated: "1" } } });
    expect(verdict({ result: "pass", answers: [{ no: 1, state: "withdrawn", note: "" }] }))
      .toMatchObject({ status: "rejected", error: { params: { withoutReason: "1" } } });
    expect(verdict({ result: "pass", answers: [{ no: 1, state: "fixed", note: "  " }] }))
      .toMatchObject({ status: "rejected", error: { params: { withoutReason: "1" } } });
    const fixed = { result: "pass", answers: [{ no: 1, state: "fixed", note: "Строка 4", rule: { ref: 9999, text: "Чужая ссылка" } }] };
    expect(verdict(fixed)).toMatchObject({ status: "ok" });
    expect(verdict(fixed)).toMatchObject({ status: "ok" });
    expect(w.t.port.all("SELECT no, state, note FROM review_finding WHERE task_id=? ORDER BY no", [task]))
      .toEqual([{ no: 1, state: "fixed", note: "Строка 4" }, { no: 2, state: "open", note: null }, { no: 3, state: "fixed", note: null }]);
  }, 70_000);

  it("одна находка от трёх карточек уходит в бэклог один раз и не возвращает работу", async () => {
    const w = await markedWorld();
    const outside = [{ title: "Устаревший пример", place: "docs/old.md:4", why: "Пример не входит в заявку" }];
    await w.deliver("analyst", "requirements.md", markdown.replace("Примечание", "Ожидается — одна запись"), undefined, outside);
    await w.verify("analyst", { result: "pass", outside }, undefined, false);
    await w.deliver("plan", "plan.json", JSON.stringify({ cards: [
      { key: "a", title: "Данные", what: "Подготовить данные", after: [], commands: ["true"], covers: ["R1", "R2"] },
    ] }), undefined, outside);
    const ideas = w.t.port.all("SELECT c.id, r.state, c.goal FROM campaign c JOIN pipeline_run r ON r.campaign_id=c.id WHERE c.title='Устаревший пример'");
    expect(ideas).toHaveLength(1);
    expect(ideas[0]).toMatchObject({ state: "backlog", goal: expect.stringContaining("Место: docs/old.md:4") });
    expect(w.t.port.get("SELECT outside_count, outside_omitted FROM pipeline_run WHERE campaign_id=?", [w.runId]))
      .toEqual({ outside_count: 1, outside_omitted: 0 });
    expect(w.returned("analyst").returns).toBe(0);

    w.t.port.run("UPDATE pipeline_run SET outside_count=19 WHERE campaign_id=?", [w.runId]);
    await w.verify("plan", { result: "pass", outside: [
      ...outside,
      { title: "Неверная подпись", place: "docs/a.md:3", why: "Другая задача" },
      { title: "Необновлённая ссылка", place: "docs/b.md:2", why: "Другая задача" },
    ] });
    expect(w.t.port.get("SELECT outside_count, outside_omitted FROM pipeline_run WHERE campaign_id=?", [w.runId]))
      .toEqual({ outside_count: 20, outside_omitted: 1 });
    expect(w.t.port.all("SELECT title FROM campaign WHERE title IN ('Неверная подпись','Необновлённая ссылка')"))
      .toEqual([{ title: "Неверная подпись" }]);
    const run = readRun(w.t.port, w.runId)!;
    const version = readVersion(w.t.port, run.pipeline_id, run.version!)!;
    expect(resultFile(w.t.port, run, version).text).toContain("Находки вне заявки: в бэклоге 20, сверх предела 1.");
  }, 50_000);

  it("авария при записи возврата: круг и бюджет продвигаются один раз", async () => {
    let interrupted = false;
    const w = await markedWorld(REQUIREMENTS_PLAN, { write(sql, args) {
      if (interrupted || !sql.startsWith("INSERT INTO event") || !args.flat().includes("review.reject")) return;
      interrupted = true;
      throw new Error("Сбой при записи возврата");
    } });
    await w.deliver("analyst", "requirements.md", markdown + "### R1 Повтор\n");
    const counter = () => w.t.port.get("SELECT round, returns FROM pipeline_card WHERE stage_key = 'analyst' AND kind = 'work'");
    await w.tickUntil(() => expect(interrupted).toBe(true));
    expect(counter()).toEqual({ round: 1, returns: 0 });
    await w.t.reload("threads");
    await w.tickUntil(() => expect(counter()).toEqual({ round: 2, returns: 1 }));
    await w.t.reload("threads");
    await w.t.imperium.tick();
    expect(counter()).toEqual({ round: 2, returns: 1 });
    expect(w.t.port.all("SELECT 1 FROM event WHERE action = 'review.reject' AND result = 'ok'")).toHaveLength(1);
    expect(w.run()).toMatchObject({ state: "running", wait_reason: null });
  }, 50_000);

  it.each([["оставить ветку", false], ["потерянный ответ слияния", true]] as const)(
    "принятые Git-файлы доходят до снимка приёмки: %s", async (_label, loseMerge) => {
    const w = await markedWorld(REQUIREMENTS_TESTED);
    await w.deliver("analyst", "requirements.md", markdown + "\n## Что решил сам\nФильтр хранится локально\n");
    await w.verify("analyst");
    await w.deliver("plan", "plan.json", JSON.stringify({ cards: [
      { key: "a", title: "Данные", what: "Подготовить данные", after: [], commands: ["true"], covers: ["R1"] },
      { key: "b", title: "Поиск", what: "Сделать поиск", after: ["a"], commands: ["true"], covers: ["R1", "R2"] },
    ] }));
    await w.verify("plan");
    await w.deliver("build", "data.md", "Данные для поиска", "a");
    await w.verify("build", { result: "pass" }, "a");
    await w.deliver("build", "report.md", "Результат поиска", "b");
    await w.verify("build", { result: "pass", proofs: [{ id: "R1", state: "pass", command: 1, observed: "Найдена одна запись" }] }, "b");
    const saved = w.t.port.all<{ value: string }>("SELECT value FROM meta WHERE key LIKE 'pipeline:requirement-verdict:%'");
    expect(saved).toHaveLength(1);
    expect(JSON.parse(saved[0]!.value)).toMatchObject({
      round: 1, plan: { round: 1 }, proofs: [{ id: "R1", state: "pass", command: 1, observed: "Найдена одна запись" }],
    });
    const calls = w.t.h.fake.calls.filter((call) => call.method === "threads.spawn");
    const prompt = calls.map(({ args }) => (args as { prompt: string }).prompt).find((text) => text.includes("Твои номера: R1, R2."));
    expect(prompt).toContain("связанная карточка a (вклад уже в основе)");
    await w.tickUntil(() => expect(w.run()).toMatchObject({ state: "waiting_owner", wait_reason: "result_ready" }));
    const callView = async () => w.t.h.rpc["view.run"]!({ runId: w.runId }, { experimental_caller: { kind: "client" } }) as Promise<{
      ok: boolean; value: { run: { resultHead: string; rev: number }; requirements: RunRequirements };
    }>;
    const { value } = await callView();
    expect(value).toMatchObject({ requirementAssumptions: ["Фильтр хранится локально"] });
    expect(value.requirements).toMatchObject({ status: "available", mode: "snapshot", counts: { fulfilled: 1, unchecked: 1, failed: 0 },
      rows: [{ id: "R1", state: "fulfilled", reason: "command_passed", evidence: expect.arrayContaining([
        expect.objectContaining({ kind: "whole_check", command: "true", exitCode: 0, timedOut: false }),
      ]) }, { id: "R2", state: "unchecked", reason: "proof_missing" }] });
    if (value.requirements.status !== "available") throw new Error("Снимок не прочитан");
    const { checkedHead, resultHead } = value.requirements;
    expect(resultHead).toBe(value.run.resultHead);
    expect(await w.sandbox.git(w.repo, "rev-parse", `${resultHead}^`)).toBe(checkedHead);
    expect(await w.sandbox.git(w.repo, "diff", "--name-only", checkedHead!, resultHead!)).toBe(`docs/imperium/${w.runId}/RESULT.md`);
    const file = await w.sandbox.git(w.repo, "show", `${resultHead}:docs/imperium/${w.runId}/RESULT.md`);
    expect(file).toContain("| R1 | Выполнено | №3, №4 | Команда прошла |");
    expect(file).toContain("| R2 | Не проверено | №4 | Нет доказательства |");
    const preparePress = (merge: boolean, head: string | null, rev: number) => {
      const command = w.t.envelope("pipeline.run.accept", { merge, shown_head: head }, {
        scope: { campaign: w.runId }, expected_rev: rev,
      });
      const { command_id, scope, payload, correlation_id, expected_rev } = command;
      return () => w.t.h.rpc["pipeline.run.accept"]!({
        command_id, scope, payload, correlation_id, expected_rev, owner_proof: w.t.proof(command),
      }, { experimental_caller: { kind: "client" } });
    };
    const main = await w.sandbox.git(w.repo, "rev-parse", "main");
    const tree = await w.sandbox.git(w.repo, "rev-parse", `${resultHead}^{tree}`);
    const changed = await w.sandbox.git(w.repo, "commit-tree", tree, "-p", resultHead!, "-m", "Новый кандидат");
    await w.sandbox.git(w.repo, "update-ref", `refs/heads/${w.run().branch}`, changed, resultHead!);
    expect(await preparePress(true, resultHead, value.run.rev)()).toMatchObject({ status: "rejected", error: { code: "result_shown_changed" } });
    expect(await w.sandbox.git(w.repo, "rev-parse", "main")).toBe(main);
    expect(w.run()).toMatchObject({ state: "running", wait_reason: null });
    expect((await callView()).value.requirements).toMatchObject({ status: "available", mode: "live", checkedHead: null,
      counts: { fulfilled: 0, unchecked: 2, failed: 0 } });

    await w.tickUntil(() => expect(w.run()).toMatchObject({ state: "waiting_owner", wait_reason: "result_ready" }));
    const current = (await callView()).value;
    expect(current.requirements).toMatchObject({ mode: "snapshot", checkedHead: changed, counts: { fulfilled: 1, unchecked: 1, failed: 0 } });
    expect(current.run.resultHead).not.toBe(resultHead);
    const press = preparePress(loseMerge, current.run.resultHead, current.run.rev);
    if (loseMerge) {
      w.host.loseMergeAnswer = true;
      expect(await press()).toMatchObject({ status: "unknown", error: { code: "outcome_unknown" } });
      w.host.loseMergeAnswer = false;
      const beforeReplay = w.host.mergeCalls;
      await w.t.reload();
      expect(await press()).toMatchObject({ status: "ok", result: { result: "merged" } });
      expect(w.host.mergeCalls).toBe(beforeReplay);
      expect(await w.sandbox.git(w.repo, "rev-list", "--first-parent", "--count", "--merges", "main")).toBe("1");
    } else {
      expect(await press()).toMatchObject({ status: "ok", result: { result: "branch_kept" } });
    }
    expect((await callView()).value.requirements).toEqual(current.requirements);
    expect(w.t.port.all("SELECT 1 FROM meta WHERE key LIKE 'pipeline:requirement-snapshot:%'")).toHaveLength(2);

  }, 150_000);

  it("красная общая проверка: итог как есть сохраняет снимок без подтверждённых проверкой требований", async () => {
    const w = await markedWorld(REQUIREMENTS_TESTED);
    await w.deliver("analyst", "requirements.md", markdown);
    await w.verify("analyst");
    await w.deliver("plan", "plan.json", JSON.stringify({ cards: [
      { key: "work", title: "Поиск", what: "Сделать поиск", after: [], commands: ["true"], covers: ["R1", "R2"] },
    ] }));
    await w.verify("plan");
    await w.deliver("build", "report.md", "Результат поиска", "work");
    w.host.wholeExitCode = 7;
    await w.verify("build", { result: "pass", proofs: [{ id: "R1", state: "prepared", command: 1, observed: "Тест подготовлен" }] }, "work");

    const panel = { experimental_caller: { kind: "client" as const } };
    const view = async () => (await w.t.h.rpc["view.run"]!({ runId: w.runId }, panel)) as {
      value: { run: { resultHead: string | null; rev: number; waiting: unknown }; requirements: RunRequirements;
        cards: { cardId: string; rev: number; waiting: { actions: string[] } | null }[] };
    };
    const command = (name: string, payload: object, rev: number) => {
      const body = w.t.envelope(name, payload, { scope: { campaign: w.runId }, expected_rev: rev });
      const { command_id, scope, correlation_id, expected_rev } = body;
      return w.t.h.rpc[name]!({ command_id, scope, payload, correlation_id, expected_rev, owner_proof: w.t.proof(body) }, panel);
    };

    let waiting: Awaited<ReturnType<typeof view>>["value"]["cards"][number] | undefined;
    await vi.waitFor(async () => {
      await w.t.imperium.tick();
      waiting = (await view()).value.cards.find((card) => card.waiting?.actions.includes("show_as_is"));
      expect(waiting).toBeDefined();
    }, { timeout: 35_000, interval: 200 });
    const check = wholeCheckOf(w.t.port, w.runId);
    expect(check).toMatchObject({ outcome: "fail", checks: [{ command: "true", exitCode: 7 }] });
    expect((await view()).value.run.resultHead).toBeNull();
    expect(await command("pipeline.run.repeat", { card_id: waiting!.cardId, show_as_is: true }, waiting!.rev)).toMatchObject({ status: "ok" });
    await w.tickUntil(() => expect(w.run()).toMatchObject({ state: "waiting_owner", wait_reason: "result_ready" }));
    const shown = (await view()).value;
    expect(shown.run.waiting).toMatchObject({ params: { wholeCheckWarning: "Общая проверка не пройдена: true, код 7" } });
    expect(shown.requirements).toMatchObject({ status: "available", mode: "snapshot", checkedHead: null, counts: { fulfilled: 0, unchecked: 2, failed: 0 },
      rows: [{ id: "R1", state: "unchecked" }, { id: "R2", state: "unchecked" }] });
    const file = await w.sandbox.git(w.repo, "show", `${shown.run.resultHead}:docs/imperium/${w.runId}/RESULT.md`);
    expect(file).toContain("Общая проверка не пройдена: true, код 7");
    expect(file).toContain("| R1 | Не проверено |");
    expect(await w.sandbox.git(w.repo, "rev-parse", `${shown.run.resultHead}^`)).toBe(check?.candidateHead);
    expect(wholeCheckOf(w.t.port, w.runId)).toEqual(check);
    expect(await command("pipeline.run.accept", { merge: false, shown_head: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" }, shown.run.rev))
      .toMatchObject({ status: "rejected", error: { code: "result_shown_changed" } });
    expect(await command("pipeline.run.accept", { merge: false, shown_head: shown.run.resultHead }, shown.run.rev))
      .toMatchObject({ status: "ok", result: { result: "branch_kept" } });
    expect((await view()).value.requirements).toEqual(shown.requirements);
  }, 150_000);

  const groups = [{
      reasonKind: "access", affectedR: ["R1"], recommendation: "mine", why: "не раскрываем старые документы",
      alternatives: [
        { id: "mine", label: "Вижу только я", consequence: "Старые документы остаются личными",
          patch: [{ id: "R1", title: "Вижу только я", check: "Войти как участник команды", expected: "Архив не виден" }] },
        { id: "team", label: "Видит вся команда", consequence: "Команда видит старые документы",
          patch: [{ id: "R1", title: "Видит вся команда", check: "Войти как участник команды", expected: "Архив виден" }] },
      ],
  }];
  const choiceSource = "## Требования\n### R1 Общий архив\nПроверка — открыть архив\nОжидается — архив открывается\n"
    + "\n## Что решил сам\nСохранил порядок полей\n\n## Существенный выбор\n```json\n" + JSON.stringify(groups) + "\n```\n";
  const panel = { experimental_caller: { kind: "client" } };

  it("одна существенная развилка держит ревью до ответа и возвращает выбор тому же аналитику", async () => {
    const wall = Date.now.bind(Date);
    let offset = 0;
    vi.spyOn(Date, "now").mockImplementation(() => wall() + offset);
    const w = await markedWorld();
    await w.deliver("analyst", "requirements.md", choiceSource);
    const previous = w.t.port.get<{ thread: string }>(`SELECT a.thread_id AS thread FROM execution_attempt a
      JOIN pipeline_card c ON c.task_id=a.task_id WHERE c.stage_key='analyst'`)!.thread;
    const questions = () => w.t.port.all<{ id: string; rev: number; status: string }>("SELECT id,rev,status FROM question");
    await w.tickUntil(() => expect(questions()).toMatchObject([{ rev: 1, status: "open" }]));
    for (let i = 0; i < 3; i++) await w.t.imperium.tick();
    await w.t.reload("threads");
    await connectCore();
    await w.t.imperium.tick();
    expect(questions()).toHaveLength(1);
    expect(w.t.port.all("SELECT 1 FROM pipeline_card WHERE kind = 'verify' OR stage_key = 'plan'")).toEqual([]);
    const seen = await w.t.h.rpc["view.run"]!({ runId: w.runId }, panel) as {
      ok: boolean; value: { productQuestion: { id: string; rev: number; head: string } };
    };
    expect(seen).toMatchObject({ ok: true, value: { productQuestion: { groups } } });
    expect.soft(seen).toMatchObject({ value: { productQuestion: { assumptions: ["Сохранил порядок полей"] } } });
    expect.soft(await w.t.h.rpc["view.cards"]!({}, panel)).toMatchObject({ value: { questions: [
      { waiting: { reason: "reconcile_question", params: { productChoice: 1 } } },
    ] } });
    expect.soft(await w.t.h.rpc["view.runs"]!({}, panel)).toMatchObject({ value: { runs: [
      { now: { kind: "waiting_owner" }, productChoice: true },
    ] } });
    const asOfMs = Date.now();
    const forecast = readPipelineForecastFacts(w.t.port, { runIds: [w.runId], asOfMs, allowed: () => true }).runs[0]!;
    const predicted = pipelineInputs(forecast, asOfMs, true);
    expect.soft(predicted).toMatchObject({ blockers: [{ code: "waiting_owner", stageKey: "analyst", step: "author" }] });
    expect.soft(predicted.input.cards.find(card => card.stage_key === "analyst")?.steps.map(({ key, gate }) => [key, gate?.code ?? null]))
      .toEqual([["author", "waiting_owner"], ["verify:1", null], ["finish", null]]);
    const question = seen.value.productQuestion;
    const respond = (shown_head: string) => {
      const body = w.t.envelope("question.answer", { question_id: question.id, shown_head, selections: ["team"] },
        { scope: { campaign: w.runId }, expected_rev: question.rev });
      const { command_id, scope, payload, correlation_id, expected_rev } = body;
      return w.t.h.rpc["question.answer"]!({ command_id, scope, payload, correlation_id, expected_rev, owner_proof: w.t.proof(body) }, panel);
    };
    expect(await respond("aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa")).toMatchObject({ status: "rejected" });
    expect(questions()).toMatchObject([{ rev: 1, status: "open" }]);
    const deadline = () => w.t.port.get<{ deadline_at: number }>("SELECT deadline_at FROM pipeline_run WHERE campaign_id=?", [w.runId])!.deadline_at;
    const before = deadline();
    offset = 60_000;
    await w.t.imperium.tick();
    const answered = await respond(question.head);
    expect(answered, JSON.stringify(answered)).toMatchObject({ status: "ok" });
    await w.tickUntil(() => expect(questions()).toMatchObject([{ rev: 2, status: "answered" }]));
    await w.tickUntil(() => expect(w.returned("analyst")).toEqual({
      returns: 0, return_cause_json: '{"reason":"product_choice"}',
    }));
    expect.soft(deadline() - before).toBeGreaterThanOrEqual(60_000);
    expect(w.t.port.all("SELECT kind FROM decision WHERE kind = 'question.answer'")).toEqual([{ kind: "question.answer" }]);
    const current = () => w.t.port.get<{ task: string; thread: string | null }>(`SELECT c.task_id AS task, a.thread_id AS thread
      FROM pipeline_card c JOIN task t ON c.task_id=t.id JOIN execution_attempt a ON a.id=t.current_attempt_id
      WHERE c.stage_key='analyst'`)!;
    w.t.h.fake.controls.confirmStop(previous);
    await w.t.h.idle(previous);
    await w.tickUntil(() => expect(current().thread).toBeTruthy());
    expect(w.t.storage().uow.read((reader) => JSON.stringify(readStageBrief(reader, current().task)))).toContain("Видит вся команда");
    const stageBrief = w.t.h.fake.calls.filter(call => call.method === "threads.spawn")
      .map(({ args }) => (args as { prompt: string }).prompt).reverse().find(prompt => prompt.includes("### R1 Видит вся команда"));
    expect.soft(stageBrief?.match(/### R1 Видит вся команда/g)).toEqual(["### R1 Видит вся команда"]);
    const final = "## Требования\n### R1 Видит вся команда\nПроверка — Войти как участник команды\nОжидается — Архив виден\n"
      + "\n## Что решил сам\nСохранил порядок полей\n";
    await w.deliver("analyst", "requirements.md", final);
    await w.verify("analyst", { result: "pass" }, undefined, false);
    await w.tickUntil(() => expect(readAcceptedRequirements(w.t.port, w.runId)?.items).toMatchObject([
      { id: "R1", title: "Видит вся команда", expected: "Архив виден" },
    ]));
    expect(questions().map(({ status }) => status)).toEqual(["answered"]);
    expect.soft(await w.t.h.rpc["view.run"]!({ runId: w.runId }, panel))
      .toMatchObject({ value: { requirementAssumptions: ["Сохранил порядок полей"] } });
  }, 90_000);

  it("отказывает на прежней голове, если основание вопроса изменилось", async () => {
    const w = await markedWorld();
    await w.deliver("analyst", "requirements.md", choiceSource);
    await w.tickUntil(() => expect(w.t.port.all("SELECT status FROM question")).toEqual([{ status: "open" }]));
    const seen = await w.t.h.rpc["view.run"]!({ runId: w.runId }, panel) as {
      value: { productQuestion: { id: string; rev: number; head: string } };
    };
    const q = seen.value.productQuestion;
    w.t.port.run("UPDATE campaign SET goal='Архив только для владельца' WHERE id=?", [w.runId]);
    const body = w.t.envelope("question.answer", { question_id: q.id, shown_head: q.head, selections: ["team"] },
      { scope: { campaign: w.runId }, expected_rev: q.rev });
    const { command_id, scope, payload, correlation_id, expected_rev } = body;
    expect(await w.t.h.rpc[body.name]!({ command_id, scope, payload, correlation_id, expected_rev, owner_proof: w.t.proof(body) }, panel))
      .toMatchObject({ status: "rejected", error: { code: "result_shown_changed" } });
    expect(await w.t.h.rpc["view.run"]!({ runId: w.runId }, panel)).toMatchObject({ value: { productQuestion: null } });
    await w.tickUntil(() => expect(w.t.port.all("SELECT status FROM question")).toEqual([{ status: "superseded" }]));
    expect(w.returned("analyst")).toEqual({ returns: 0, return_cause_json: '{"reason":"product_choice"}' });
    expect.soft(await w.t.h.rpc["view.cards"]!({}, panel)).toMatchObject({ value: { questions: [] } });
    expect.soft(w.t.port.get("SELECT paused_at FROM pipeline_run WHERE campaign_id=?", [w.runId])).toEqual({ paused_at: null });
    const later = w.t.envelope("question.answer", payload, { scope, expected_rev });
    expect(await w.t.h.rpc[later.name]!({ command_id: later.command_id, scope, payload, correlation_id, expected_rev,
      owner_proof: w.t.proof(later) }, panel)).toMatchObject({ status: "rejected",
      error: { code: "result_shown_changed", params: { productChoice: 1 } } });
  }, 100_000);

  it("неделя без ответа после паузы, перезапуска и продолжения не исчерпывает срок заявки", async () => {
    const wall = Date.now.bind(Date);
    let offset = 0;
    vi.spyOn(Date, "now").mockImplementation(() => wall() + offset);
    const w = await markedWorld();
    await w.deliver("analyst", "requirements.md", choiceSource);
    await w.tickUntil(() => expect(w.t.port.all("SELECT status FROM question")).toEqual([{ status: "open" }]));
    const clock = () => w.t.port.get<{ state: string; paused_at: number; deadline_at: number; rev: number; wait_reason: string | null }>(
      "SELECT state,paused_at,deadline_at,rev,wait_reason FROM pipeline_run WHERE campaign_id=?", [w.runId])!;
    const opened = clock();
    const command = async (action: "pause" | "resume") => {
      const body = w.t.envelope(`pipeline.run.${action}`, {}, { scope: { campaign: w.runId }, expected_rev: clock().rev });
      const { command_id, scope, payload, correlation_id, expected_rev } = body;
      return w.t.h.rpc[body.name]!({ command_id, scope, payload, correlation_id, expected_rev, owner_proof: w.t.proof(body) }, panel);
    };
    offset = 1_000;
    expect(await command("pause")).toMatchObject({ status: "ok" });
    await w.t.reload("threads");
    await connectCore();
    offset = 2_000;
    expect(await command("resume")).toMatchObject({ status: "ok" });
    offset = 604_802_000;
    await w.t.imperium.tick();
    const after = clock();
    expect(after).toMatchObject({ state: "running", wait_reason: null });
    expect([after.paused_at - opened.paused_at, after.deadline_at - opened.deadline_at]).toEqual([0, 0]);
  }, 100_000);

  it.each(["stop", "delete"] as const)("закрывает вопрос после %s и восстановления", async (action) => {
    const w = await markedWorld();
    await w.deliver("analyst", "requirements.md", choiceSource);
    await w.tickUntil(() => expect(w.t.port.all("SELECT status FROM question")).toEqual([{ status: "open" }]));
    const command = async (op: string) => {
      const { rev } = w.t.port.get<{ rev: number }>("SELECT rev FROM pipeline_run WHERE campaign_id=?", [w.runId])!;
      const body = w.t.envelope(`pipeline.run.${op}`, {}, { scope: { campaign: w.runId }, expected_rev: rev });
      const { command_id, scope, payload, correlation_id, expected_rev } = body;
      return w.t.h.rpc[body.name]!({ command_id, scope, payload, correlation_id, expected_rev, owner_proof: w.t.proof(body) }, panel);
    };
    if (action === "delete") {
      // Удалить через окно можно только черновик. Проверяем восстановленный черновик с оставшимся вопросом.
      w.t.port.run("UPDATE pipeline_run SET state='backlog' WHERE campaign_id=?", [w.runId]);
    }
    expect(await command(action)).toMatchObject({ status: "ok" });
    await w.t.reload("threads");
    await connectCore();
    expect(w.t.port.all("SELECT status FROM question WHERE status='open'")).toEqual([]);
    expect(await w.t.h.rpc["view.attention"]!({ projectId: "p1" }, panel)).toMatchObject({ value: { items: [] } });
  }, 100_000);

  it("дублированный номер возвращается аналитику до ревью", async () => {
    const w = await markedWorld();
    await w.deliver("analyst", "requirements.md", markdown + "### R1 Повтор\n");
    await w.tickUntil(() => expect(w.returned("analyst").returns).toBe(1));
    expect(JSON.parse(w.returned("analyst").return_cause_json!)).toEqual({ reason: "plan", kind: "duplicate_requirement" });
    const stored = w.t.port.get<{ value: string }>("SELECT value FROM meta WHERE key LIKE 'pipeline:requirements:[%'")!;
    expect(JSON.parse(stored.value).result).toEqual({ ok: false, code: "duplicate_requirement", ids: ["R1"] });
    expect(w.t.port.all("SELECT 1 FROM pipeline_card WHERE kind = 'verify' OR stage_key = 'plan'")).toHaveLength(0);
  }, 50_000);

  it("ревью плана с уровнями требует по одному ответу на флаг и принимает точный повтор", async () => {
    const w = await markedWorld();
    await w.deliver("analyst", "requirements.md", markdown.replace("Проверка — найти запись", "Доказательство — окно\nПроверка — найти запись"));
    await w.verify("analyst");
    const cards = [
      { key: "a", title: "Сервер", what: "Сделать сервер", after: [], commands: ["make a"], covers: ["R1"], paths: ["src"] },
      { key: "b", title: "Страница", what: "Сделать страницу", after: [], commands: ["make b"], covers: ["R2"], paths: ["src/x"] },
      { key: "docs", title: "Справка", what: "Описать", after: [], commands: ["make docs"], paths: ["src2"] },
      { key: "later", title: "Сверка", what: "Сверить", after: ["b"], commands: ["make later"], covers: ["R2"], paths: ["src/x"] },
    ];
    await w.deliver("plan", "plan.json", JSON.stringify({ cards }));
    await w.tickUntil(() => expect(w.find("plan", "verify")?.thread).toBeTruthy());
    const reviewer = w.find("plan", "verify")!;
    expect(readStageBrief(w.t.port, reviewer.task)?.review?.planCheck?.flagLines).toEqual([
      "empty:docs", "overlap:a:b — src ↔ src/x", "overlap:a:later — src ↔ src/x",
    ]);
    const verdict = (payload: object) => w.submitVerdict("plan", reviewer.thread, payload);
    expect(verdict({ result: "pass" })).toMatchObject({
      status: "rejected", error: { params: { reason: "plan_answers", missing: "empty:docs, overlap:a:b, overlap:a:later" } },
    });
    const answer = { flag: "empty:docs", note: "Справка нужна пользователю." };
    expect(verdict({ result: "pass", planAnswers: [answer, answer, { flag: "overlap:b:later", note: "Уже последовательно." }] }))
      .toMatchObject({ status: "rejected", error: { params: { repeated: "empty:docs", foreign: "overlap:b:later" } } });
    const payload = { result: "pass", planAnswers: [answer,
      { flag: "overlap:a:b", note: "Файлы внутри разных подпапок." },
      { flag: "overlap:a:later", note: "Проверка только читает." },
    ] };
    expect(verdict(payload)).toMatchObject({ status: "ok" });
    expect(verdict({ ...payload, planAnswers: [...payload.planAnswers].reverse() })).toMatchObject({ status: "ok" });
    expect(verdict({ ...payload, planAnswers: payload.planAnswers.slice(1) })).toMatchObject({ status: "rejected", error: { params: { reason: "verdict_recorded" } } });
  }, 75_000);

  it("длинная таблица ревью доступна справкой в ветке заявки", async () => {
    const w = await markedWorld();
    await w.deliver("analyst", "requirements.md", markdown.replace("Проверка — найти запись", "Доказательство — окно\nПроверка — найти запись"));
    await w.verify("analyst");
    const cards = [
      { key: "a", title: "Сервер", what: "Сделать сервер", after: [], commands: ["check " + "x".repeat(900)], covers: ["R1"] },
      { key: "b", title: "Страница", what: "Сделать страницу", after: ["a"], commands: ["check " + "y".repeat(900)], covers: ["R2"] },
    ];
    await w.deliver("plan", "plan.json", JSON.stringify({ cards }));
    await w.tickUntil(() => expect(w.find("plan", "verify")?.thread).toBeTruthy());
    const brief = readStageBrief(w.t.port, w.find("plan", "verify")!.task);
    const files = brief?.review?.planCheck?.reference ?? [];
    expect(files).toHaveLength(1);
    expect(brief?.review?.planCheck?.table.length).toBeLessThanOrEqual(1500);
    const reference = await w.sandbox.git(w.repo, "show", `${w.run().branch}:${files[0]}`);
    expect(reference).toContain("R1 | окно | a");
    expect(reference).toContain("check " + "x".repeat(900));
    expect(reference).toContain("check " + "y".repeat(900));
  }, 75_000);

  it.each([
    ["дыра", ["R1"], "uncovered_requirements"],
    ["чужой номер", ["R9"], "unknown_requirement"],
    ["покрытие", ["R1", "R2"], null],
  ] as const)("%s в плане проверяется до ревью техлида и выдачи работ", async (_label, covers, code) => {
    const w = await markedWorld();
    await w.deliver("analyst", "requirements.md", markdown);
    await w.verify("analyst");
    await w.tickUntil(() => expect(w.t.storage().uow.read((reader) => readAcceptedRequirements(reader, w.runId)?.items.map((item) => item.id)))
      .toEqual(["R1", "R2"]));
    const cards = [
      { key: "a", title: "Сервер", what: "Сделать сервер", after: [], commands: ["true"], covers: ["R1"] },
      { key: "b", title: "Страница", what: "Сделать страницу", after: ["a"], commands: ["true"], covers, estimate: { author: [120, 60, 300] } },
    ];
    await w.deliver("plan", "plan.json", JSON.stringify({ cards }));
    if (code) {
      await w.tickUntil(() => expect(w.returned("plan").returns).toBe(1));
      expect(JSON.parse(w.returned("plan").return_cause_json!)).toEqual({ reason: "plan", kind: code });
      const pinned = w.t.port.get<{ plan_json: string }>("SELECT plan_json FROM pipeline_card WHERE stage_key = 'plan' AND kind = 'work'")!;
      expect(JSON.parse(pinned.plan_json)).toEqual(code === "unknown_requirement"
        ? { ok: false, code: "unknown_requirement", key: "b", ids: ["R9"] }
        : { ok: false, code: "uncovered_requirements", ids: ["R2"] });
      expect(w.t.port.all("SELECT 1 FROM pipeline_card WHERE stage_key = 'build' OR (stage_key = 'plan' AND kind = 'verify')")).toHaveLength(0);
      return;
    }
    await w.verify("plan");
    const rows = () => w.t.port.all<{ task_id: string; plan_key: string }>("SELECT task_id, plan_key FROM pipeline_card WHERE stage_key = 'build' ORDER BY no");
    const edges = () => w.t.port.all(`SELECT c.plan_key AS work, p.plan_key AS predecessor FROM task_dependency d
      JOIN pipeline_card c ON c.task_id = d.task_id JOIN pipeline_card p ON p.task_id = d.depends_on_task_id WHERE c.stage_key = 'build'`);
    await w.tickUntil(() => expect(edges()).toEqual([{ work: "b", predecessor: "a" }]));
    await w.t.reload("threads");
    expect(rows().map((row) => row.plan_key)).toEqual(["a", "b"]);
    expect(edges()).toEqual([{ work: "b", predecessor: "a" }]);
    expect(w.t.storage().uow.read((reader) => readAcceptedPlanCoverage(reader, w.runId, rows()[1]!.task_id)))
      .toMatchObject({ covers: ["R1", "R2"], planRound: 1, requirements: { round: 1, path: `docs/${w.runId}/requirements.md` } });
    const plan = w.t.port.get<{ plan_json: string }>("SELECT plan_json FROM pipeline_card WHERE stage_key = 'plan' AND kind = 'work'")!;
    expect(JSON.parse(plan.plan_json)).toMatchObject({ ok: true, cards: [{ key: "a" }, { key: "b", estimateGaps: ["invalid_estimate"] }] });
    expect(w.t.port.get("SELECT count(*) AS n FROM meta WHERE key LIKE 'pipeline:requirements:[%'")).toEqual({ n: 1 });
  }, 75_000);
});

describe("веха через настоящий корень", () => {
  it.each([
    { limit: 0, round: 2, priorAttempts: 1, allAttempts: 2, success: false },
    { limit: 1, round: 3, priorAttempts: 2, allAttempts: 3, success: true },
  ])("исчерпанный возврат даёт той же карточке один заход специалиста при лимите $limit", async ({ limit, round, priorAttempts, allAttempts, success }) => {
    const { t, repo, copy, sandbox } = await world();
    await connectCore();
    const definition = { ...REVIEWED_PLAN, stages: REVIEWED_PLAN.stages.map((stage) => stage.kind === "fanout"
      ? { ...stage, returns: limit, verify: success ? [{ kind: "commands" as const }, ...stage.verify, { kind: "commands" as const }] : stage.verify } : stage) };
    const { run } = await handToWork(t, definition);
    const current = (stage: string, kind = "work") => t.port.get<{ task: string; thread: string | null; rev: number }>(
      `SELECT c.task_id AS task, a.thread_id AS thread, t.rev FROM pipeline_card c JOIN task t ON t.id = c.task_id
       JOIN execution_attempt a ON a.id = t.current_attempt_id WHERE c.stage_key = ? AND c.kind = ?
       AND (c.kind <> 'verify' OR c.round = (SELECT round FROM pipeline_card WHERE task_id = c.subject_task_id)) ORDER BY c.round DESC`, [stage, kind]);
    const tickUntil = (check: () => void) => vi.waitFor(async () => {
      await t.imperium.tick();
      check();
    }, { timeout: 15_000, interval: 200 });
    async function deliver(stage: string, file: string, content: string, suffix = "") {
      await tickUntil(() => expect(current(stage)?.thread).toBeTruthy());
      const { task, thread } = current(stage)!;
      copy.path = sandbox.path(stage + suffix);
      copy.branch = `card/${stage}${suffix}`;
      await sandbox.git(repo, "worktree", "add", "-q", "-b", copy.branch, copy.path, run().branch);
      mkdirSync(dirname(join(copy.path, file)), { recursive: true });
      sandbox.write(join(copy.path, file), content);
      t.files[`${copy.path}/${file}`] = content;
      const by = (name: string, payload: unknown) =>
        t.application().execute(t.envelope(name, payload, { scope: { task } }), t.tool(thread!));
      expect(by("result.report", { result: "pass", summary: "Сделано" })).toMatchObject({ status: "ok" });
      expect(by("task.transition", { to: "review" })).toMatchObject({ status: "ok" });
      t.h.fake.controls.confirmStop(thread!);
      await t.h.idle(thread!);
    }
    const plan = { cards: [{ key: "api", title: "Список", what: "Обработать пустой список", after: [], commands: ["true"] }] };
    await deliver("plan", `docs/${run().campaign_id}/plan.json`, JSON.stringify(plan));
    await deliver("build", "index.js", "export function count() { return 1 }\n");
    const subject = current("build")!;
    async function verdict(result: "pass" | "fail") {
      await tickUntil(() => expect(current("build", "verify")?.thread).toBeTruthy());
      const reviewer = current("build", "verify")!.thread!;
      const body = t.envelope("review.verify", { result, ...(result === "fail" ? { comment: "Для пустого списка ожидается 0" } : { answers: [
        { no: 1, state: "fixed", note: "index.js:1 — счётчик начинается с нуля" },
        { no: 2, state: "fixed", note: "index.js:1 — пустой список возвращает ноль" },
      ] }) }, {
        scope: { task: subject.task, project: "p1", campaign: run().campaign_id }, expected_rev: current("build")!.rev,
      });
      const recorded = t.application().execute(body, t.tool(reviewer));
      expect(recorded, JSON.stringify(recorded.error)).toMatchObject({ status: "ok" });
      t.h.fake.controls.confirmStop(reviewer);
      await t.h.idle(reviewer);
    }
    await verdict("fail");
    const state = () => t.port.get(
      `SELECT c.round, c.returns, c.wait_reason, p.kind, s.provider_id, s.model_id
       FROM pipeline_card c JOIN task t ON t.id = c.task_id JOIN assignment a ON a.id = t.current_assignment_id
       JOIN agent_profile_revision_source s ON s.revision_id = a.profile_revision_id
       JOIN agent_profile_revision r ON r.id = s.revision_id JOIN agent_profile p ON p.id = r.profile_id WHERE c.task_id = ?`, [subject.task]);
    const specialistRows = () => t.port.get("SELECT count(*) AS n FROM meta WHERE key LIKE 'specialist:%'");
    const oldStopped = (thread: string) => t.h.fake.calls.some((call) =>
      call.method === "threads.stop" && (call.args as { threadId: string }).threadId === thread);
    if (limit === 1) {
      await tickUntil(() => expect(state()).toMatchObject({ round: 2, returns: 1, wait_reason: null, kind: "specialist" }));
      expect(specialistRows()).toEqual({ n: 0 });
      await tickUntil(() => expect(oldStopped(subject.thread!)).toBe(true));
      t.h.fake.controls.confirmStop(subject.thread!);
      await t.h.idle(subject.thread!);
      await deliver("build", "index.js", "export function count() { return 2 }\n", "-retry");
      await verdict("fail");
    }
    await tickUntil(() => expect(state()).toMatchObject({ round, returns: limit, wait_reason: null, kind: "assassin_specialist", provider_id: "claude-code", model_id: "claude-sonnet-5-5" }));
    expect(t.port.get("SELECT count(*) AS n FROM assignment WHERE task_id = ?", [subject.task])).toEqual({ n: 2 });
    const old = t.port.get<{ thread: string }>("SELECT thread_id AS thread FROM execution_attempt WHERE task_id = ? AND attempt_no = ?", [subject.task, priorAttempts])!.thread;
    await tickUntil(() => expect(oldStopped(old)).toBe(true));
    expect(current("build")?.thread).toBeNull();
    const changeRun = (name: "pipeline.run.pause" | "pipeline.run.resume") => {
      const expected_rev = t.port.get<{ rev: number }>("SELECT rev FROM pipeline_run WHERE campaign_id = ?", [run().campaign_id])!.rev;
      const body = t.envelope(name, {}, { scope: { campaign: run().campaign_id }, expected_rev });
      return modelCatalog.execute(body, t.signed(body));
    };
    if (!success) expect(await changeRun("pipeline.run.pause")).toMatchObject({ status: "ok" });
    await t.reload("threads");
    await connectCore();
    t.h.fake.controls.confirmStop(old);
    await t.h.idle(old);
    if (!success) {
      await Promise.all([t.imperium.tick(), t.imperium.tick()]);
      expect(run().state).toBe("paused");
      expect(current("build")?.thread).toBeNull();
      expect(await changeRun("pipeline.run.resume")).toMatchObject({ status: "ok" });
    }
    await tickUntil(() => expect(current("build")?.thread, JSON.stringify({
      task: t.port.get("SELECT phase, availability, block_reason FROM task WHERE id = ?", [subject.task]),
      wait: t.port.get("SELECT wait_reason, wait_params_json FROM pipeline_card WHERE task_id = ?", [subject.task]),
      attempts: t.port.all("SELECT execution_state, attempt_no, thread_id FROM execution_attempt WHERE task_id = ?", [subject.task]),
      run: run(),
      launches: t.port.all("SELECT outcome_json FROM command_log WHERE name = 'attempt.start' ORDER BY rowid DESC LIMIT 3"),
      refusals: t.port.all("SELECT dedupe_key, state, last_error FROM outbox WHERE kind IN ('thread.spawn', 'thread.stop')"),
    })).toBeTruthy());
    const specialist = current("build")!.thread!;
    expect(specialist).not.toBe(old);
    expect(["stopped", "finished"]).toContain(t.port.get<{ execution_state: string }>(
      "SELECT execution_state FROM execution_attempt WHERE thread_id = ?", [old])?.execution_state);
    const specialistFile = (await t.h.rpc["export.make"]!({ scope: "request", id: run().campaign_id }, { experimental_caller: { kind: "client" } }) as { ok: boolean; value: { content: string } });
    expect(specialistFile).toMatchObject({ ok: true });
    expect(JSON.parse(specialistFile.value.content).requests[0].specialists).toHaveLength(1);
    expect(specialistRows()).toEqual({ n: 1 });
    const spawn = t.h.fake.calls.filter((call) => call.method === "threads.spawn" && (call.args as { prompt: string }).prompt.includes("Официо Ассасинорум · 1 из 1"));
    expect(spawn).toHaveLength(1);
    expect(spawn[0]!.args).toMatchObject({ model: "claude-sonnet-5-5", environment: { workspace: { type: "managed-worktree", baseBranch: { kind: "named" } } } });
    expect((spawn[0]!.args as { prompt: string }).prompt).toContain("Для пустого списка ожидается 0");
    const reportAs = (thread: string, name: string, payload: unknown) =>
      t.application().execute(t.envelope(name, payload, { scope: { task: subject.task } }), t.tool(thread));
    expect(reportAs(old, "task.transition", { to: "review" })).toMatchObject({ status: "rejected" });
    if (success) {
      copy.path = sandbox.path("build-specialist");
      copy.branch = "card/resolved";
      await sandbox.git(repo, "worktree", "add", "-q", "-b", copy.branch, copy.path, `imperium/specialist-${subject.task}`);
      sandbox.write(join(copy.path, "index.js"), "export function count() { return 0 }\n");
    }
    const diagnosis = success ? {
      reproduced: true, cause: "Счётчик начинался с единицы", fix: "Начать с нуля", regression: "Пустой список возвращает ноль",
      performance: { conditions: "1000 строк, одна машина", before: 120, after: 70, unit: "мс" },
    } : { reproduced: false };
    const report = await t.h.callTool("imperium_result_report", {
      scope: { task: subject.task }, payload: { result: "pass", summary: success ? "Исправлено" : "Не воспроизвёл", diagnosis },
    }, specialist);
    expect(JSON.parse(report.content[0]!.text), report.content[0]!.text).toMatchObject({ status: "ok" });
    expect(reportAs(specialist, "task.transition", { to: "review" })).toMatchObject({ status: "ok" });
    t.h.fake.controls.confirmStop(specialist);
    await t.h.idle(specialist);
    if (success) {
      await verdict("pass");
      await tickUntil(() => expect(t.port.get("SELECT phase FROM task WHERE id = ?", [subject.task]), JSON.stringify({
        state: state(),
        checks: t.port.all("SELECT step, round, outcome FROM pipeline_check WHERE task_id = ? ORDER BY round, step", [subject.task]),
        latest: t.port.all("SELECT name, outcome_json FROM command_log WHERE name IN ('task.accept', 'check.run') ORDER BY rowid DESC LIMIT 3"),
      })).toEqual({ phase: "accepted" }));
      expect(t.port.all("SELECT step, outcome FROM pipeline_check WHERE task_id = ? AND round = 3 ORDER BY step", [subject.task]))
        .toEqual([{ step: 0, outcome: "pass" }, { step: 2, outcome: "pass" }]);
      expect(state()).toMatchObject({ round: 3, returns: 1, wait_reason: null });
    } else {
      await tickUntil(() => expect(state()).toMatchObject({ round: 2, returns: 0, wait_reason: "returns_exceeded", kind: "assassin_specialist" }));
      expect(t.port.get("SELECT count(*) AS n FROM pipeline_card WHERE subject_task_id = ? AND kind = 'verify'", [subject.task])).toEqual({ n: 1 });
    }
    expect(t.port.get("SELECT count(*) AS n FROM execution_attempt WHERE task_id = ?", [subject.task])).toEqual({ n: allAttempts });
    if (!success) {
      const expected_rev = t.port.get<{ rev: number }>("SELECT rev FROM pipeline_card WHERE task_id = ?", [subject.task])!.rev;
      const body = t.envelope("pipeline.run.repeat", { card_id: subject.task, note: "Продолжи с новым журналом" }, {
        scope: { campaign: run().campaign_id }, expected_rev,
      });
      expect(t.application().execute(body, t.signed(body))).toMatchObject({ status: "ok" });
      await tickUntil(() => expect(state()).toMatchObject({ round: 3, kind: "specialist", wait_reason: null }));
      expect(specialistRows()).toEqual({ n: 1 });
    }
  }, 85_000);

  it.each([
    ["пропущенная", undefined, "missing_estimate"],
    ["некорректная", { author: [120, 60, 300] }, "invalid_estimate"],
  ] as const)("%s оценка оставляет две работы и одну связь без возврата", async (_label, estimate, gap) => {
    const { t, repo, copy, sandbox } = await world();
    await connectCore();
    const { run } = await handToWork(t, PLANNED);
    const planTask = () => t.port.get<{ task_id: string; thread: string; attempt: string }>(
      "SELECT c.task_id, a.thread_id AS thread, a.id AS attempt FROM pipeline_card c JOIN task k ON k.id = c.task_id JOIN execution_attempt a ON a.id = k.current_attempt_id WHERE c.stage_key = 'plan' AND a.thread_id IS NOT NULL",
    );
    await vi.waitFor(async () => {
      await t.imperium.tick();
      expect(planTask()).toBeDefined();
    }, { timeout: 15_000 });
    const { task_id: task, thread, attempt } = planTask()!;
    const runId = run().campaign_id;
    const file = `docs/${runId}/plan.json`;
    copy.path = sandbox.path("estimate");
    copy.branch = "card/estimate";
    await sandbox.git(repo, "worktree", "add", "-q", "-b", copy.branch, copy.path, run().branch);
    const content = JSON.stringify({ cards: [
      { key: "api", title: "Сервер", what: "Сделать сервер", after: [], commands: ["true"], estimate },
      { key: "ui", title: "Страница", what: "Сделать страницу", after: ["api"], commands: ["true"],
        estimate: estimate === undefined ? undefined : { author: [60, 120, 300], verify: [[10, 20, 40]], finish: [1, 2, 5] } },
    ] });
    mkdirSync(dirname(join(copy.path, file)), { recursive: true });
    sandbox.write(join(copy.path, file), content);
    t.files[`${copy.path}/${file}`] = content;
    const executor = (name: string, payload: unknown) => t.application().execute(t.envelope(name, payload, { scope: { task } }), t.tool(thread));
    expect(executor("result.report", { result: "pass", summary: "Сделано" })).toMatchObject({ status: "ok" });
    expect(executor("task.transition", { to: "review" })).toMatchObject({ status: "ok" });
    t.h.fake.controls.confirmStop(thread);
    await t.h.idle(thread);
    await vi.waitFor(async () => {
      await t.imperium.tick();
      expect(t.port.all("SELECT plan_key FROM pipeline_card WHERE stage_key = 'build' ORDER BY no"))
        .toEqual([{ plan_key: "api" }, { plan_key: "ui" }]);
      expect(t.port.all(`SELECT c.plan_key AS work, p.plan_key AS predecessor FROM task_dependency d
        JOIN pipeline_card c ON c.task_id = d.task_id JOIN pipeline_card p ON p.task_id = d.depends_on_task_id WHERE c.stage_key = 'build'`))
        .toEqual([{ work: "ui", predecessor: "api" }]);
    }, { timeout: 15_000 });
    expect(t.port.get("SELECT returns FROM pipeline_card WHERE stage_key = 'plan'")).toEqual({ returns: 0 });
    await t.reload("threads");
    const pinned = t.port.get<{ plan_json: string }>("SELECT plan_json FROM pipeline_card WHERE stage_key = 'plan'")!;
    expect(JSON.parse(pinned.plan_json)).toMatchObject({ ok: true, cards: [
      { key: "api", after: [] },
      { key: "ui", after: ["api"] },
    ] });
    if (estimate === undefined) expect(JSON.parse(pinned.plan_json).cards[1]).not.toHaveProperty("estimate");
    else expect(JSON.parse(pinned.plan_json).cards[1].estimate).toEqual({ author: [60, 120, 300], verify: [[10, 20, 40]], finish: [1, 2, 5] });
    const rows = t.port.all<{ payload_json: string }>("SELECT payload_json FROM event WHERE action = 'pipeline.plan_estimated'");
    expect(rows.map(row => JSON.parse(row.payload_json))).toEqual([{
      runId, pipelineVersion: 1, stage_key: "plan", fanoutStage: "build", planTaskId: task, planRound: 1,
      attempt_id: attempt, role: "imperium-developer", author: "Разработчик",
      cards: [
        { planPosition: "api", estimate: null, gaps: [gap] },
        estimate === undefined ? { planPosition: "ui", estimate: null, gaps: ["missing_estimate"] }
          : { planPosition: "ui", estimate: { author: [60, 120, 300], verify: [[10, 20, 40]], finish: [1, 2, 5] }, gaps: [] },
      ],
    }]);
  }, 45_000);
  it("сложность 14 на новой вершине возвращает дважды, затем идёт ревьюеру", async () => {
    const { t, repo, card, sandbox } = await world();
    await connectCore();
    sandbox.write(join(repo, "cross.ts"), lines(590));
    sandbox.write(join(repo, "grown.ts"), parseRow(11));
    await sandbox.commit(repo, "До изменений");
    const { run } = await handToWork(t, REVIEWED_QUALITY);
    const launched = (round: number, kind: "work" | "verify") => vi.waitFor(async () => {
      await t.imperium.tick();
      const current = t.port.get<{ task: string; thread: string }>(
        `SELECT c.task_id AS task, a.thread_id AS thread FROM pipeline_card c JOIN task k ON k.id = c.task_id
         JOIN execution_attempt a ON a.id = k.current_attempt_id WHERE c.kind = ? AND c.round = ?`, [kind, round],
      );
      const state = t.port.all(`SELECT c.kind, c.round, c.wait_reason, c.wait_params_json, k.phase, a.execution_state
        FROM pipeline_card c JOIN task k ON k.id = c.task_id LEFT JOIN execution_attempt a ON a.id = k.current_attempt_id
        ORDER BY c.no`);
      expect(current?.thread, `Пуск ${kind}, круг ${round}: ${JSON.stringify(state)}`).toBeTruthy();
      t.h.fake.controls.activateThread(current!.thread);
      return current!;
    }, { timeout: 15_000, interval: 200 });
    const { task, thread } = await launched(1, "work");
    await sandbox.git(repo, "worktree", "add", "-q", "-b", "card/need", card, run().branch);
    sandbox.write(join(card, "cross.ts"), lines(610));
    sandbox.write(join(card, "grown.ts"), parseRow(13));
    sandbox.write(join(card, "new-file.ts"), lines(700));
    sandbox.write(join(card, "parse.ts"), "\n".repeat(40) + parseRow(13));
    const submit = async (id: string) => {
      const say = (name: string, payload: unknown) => t.application().execute(t.envelope(name, payload, { scope: { task } }), t.tool(id));
      expect(say("result.report", { result: "pass", summary: "Сделано" })).toMatchObject({ status: "ok" });
      expect(say("task.transition", { to: "review" })).toMatchObject({ status: "ok" });
      t.h.fake.controls.confirmStop(id);
      await t.h.idle(id);
    };
    const waitRound = (round: number, returns: number) => vi.waitFor(async () => {
      await t.imperium.tick();
      expect(t.port.get("SELECT round, returns FROM pipeline_card WHERE task_id = ?", [task])).toEqual({ round, returns });
    }, { timeout: 15_000, interval: 200 });
    const stopped = async (id: string) => {
      await vi.waitFor(() => expect(t.h.fake.calls.some((call) =>
        call.method === "threads.stop" && (call.args as { threadId: string }).threadId === id)).toBe(true), { timeout: 10_000 });
      t.h.fake.controls.confirmStop(id);
      await t.h.idle(id);
    };
    await submit(thread);
    await waitRound(2, 1);
    const outcome = t.port.get<{ outcome: string; report_json: string }>("SELECT outcome, report_json FROM pipeline_check WHERE task_id = ? AND round = 1", [task])!;
    expect(outcome.outcome).toBe("fail");
    expect(JSON.parse(outcome.report_json)).toMatchObject({ returned: true, findings: [
      { path: "cross.ts", metric: "file_lines", value: 610, limit: 600, base: 590, kind: "grown" },
      { path: "grown.ts", metric: "complexity", value: 14, limit: 10, base: 12, kind: "grown" },
      { path: "new-file.ts", metric: "file_lines", value: 700, limit: 600, base: null, kind: "new" },
      { path: "parse.ts", line: 41, symbol: "parseRow", metric: "complexity", value: 14, limit: 10, base: null, kind: "new" },
    ] });
    expect(t.port.get("SELECT json_extract(payload_json, '$.comment') AS text FROM event WHERE action = 'review.reject' AND result = 'ok' ORDER BY seq DESC LIMIT 1"))
      .toEqual({ text: "Проверка качества не пройдена: cross.ts:1 — строк в файле 610, предел 600 (было 590)\ngrown.ts:1 — parseRow: сложность 14, предел 10 (было 12)\nnew-file.ts:1 — строк в файле 700, предел 600\nparse.ts:41 — parseRow: сложность 14, предел 10" });
    await stopped(thread);
    const second = await launched(2, "work");
    await submit(second.thread);
    await waitRound(3, 2);
    await stopped(second.thread);
    await submit((await launched(3, "work")).thread);
    await launched(3, "verify");
    const quality = t.port.all<{ report: string; round: number; outcome: string }>(
      "SELECT report_json AS report, round, outcome FROM pipeline_check WHERE task_id = ? ORDER BY round", [task],
    );
    const kinds = (report: string) => (JSON.parse(report).findings as { kind: string }[]).map((item) => item.kind);
    expect(quality.map((row) => [row.round, row.outcome, kinds(row.report)]))
      .toEqual([[1, "fail", ["grown", "grown", "new", "new"]], [2, "fail", ["grown", "grown", "new", "new"]], [3, "pass", ["waived", "waived", "waived", "waived"]]]);
    expect(t.port.get("SELECT round, returns FROM pipeline_card WHERE task_id = ?", [task])).toEqual({ round: 3, returns: 2 });
    const prompts = t.h.fake.calls.filter((call) => call.method === "threads.spawn").map((call) => (call.args as { prompt: string }).prompt);
    expect(prompts.at(-1)).toContain("Замечания качества");
    expect(prompts.at(-1)).toContain("- parse.ts:41 — parseRow: сложность 14, предел 10 — автор дважды не устранил");
  }, 75_000);

  it("«Отдать в работу» под заморозкой → снятие → карточка, пуск в копии от ветки заявки, сдача → фиксация, слияние, приёмка → ждёт владельца", async () => {
    const { t, repo, card, sandbox } = await world();
    await connectCore();
    sandbox.write(join(repo, "excess.ts"), lines(2_000));
    sandbox.write(join(repo, "known.ts"), parseRow(13));
    const base = await sandbox.commit(repo, "До изменений");
    // Заявка на верхнем пределе команды: поручение несёт начало, весь текст лежит файлом в ветке заявки.
    const long = "Сделать список дел. ".repeat(800).trimEnd();
    const { run } = await handToWork(t, WITH_QUALITY, long, true);
    await vi.waitFor(async () => {
      await t.imperium.tick();
      expect(t.port.all("SELECT state FROM outbox WHERE dedupe_key LIKE 'main:spawn:%'")).toEqual([{ state: "pending" }]);
    }, { timeout: 10_000, interval: 200 });
    expect(t.port.all("SELECT 1 FROM assignment a JOIN pipeline_card c ON c.task_id = a.task_id")).toEqual([]);
    expect(t.h.fake.calls.filter((call) => call.method === "threads.spawn")).toEqual([]);
    await freezeProject(t, "launch.unfreeze");

    // Пуск: такт ведёт сам, отправку — обычный проход оркестрации.
    const thread = () => t.port.get<{ thread_id: string | null }>("SELECT a.thread_id FROM pipeline_card c JOIN task k ON k.id = c.task_id JOIN execution_attempt a ON a.id = k.current_attempt_id")?.thread_id;
    await vi.waitFor(async () => {
      await t.imperium.tick();
      expect(thread()).toBeTruthy();
    }, { timeout: 10_000, interval: 200 });
    const threadId = thread()!;
    const request = `docs/imperium/${run().campaign_id}/request.md`;
    expect(await sandbox.git(repo, "rev-parse", `${run().branch}~1`)).toBe(base);
    expect(await sandbox.git(repo, "show", `${run().branch}:${request}`)).toBe(long);
    await vi.waitFor(() => expect(t.h.fake.calls.some((call) => call.method === "threads.spawn")).toBe(true));
    // Первым пущен главный тред заявки; поручение карточки — пуск с записью запуска.
    const { prompt } = t.h.fake.calls.filter((call) => call.method === "threads.spawn").map((call) => call.args as { prompt: string; pluginMetadata: { imperium: { dispatchId?: string } } })
      .find((call) => call.pluginMetadata.imperium.dispatchId !== undefined)!;
    expect([prompt.includes(`Весь текст — в файле \`${request}\``), prompt.includes(long)]).toEqual([true, false]);

    // Двойник BB рабочую копию не создаёт: её делает тест от ветки заявки, как BB по поручению.
    await sandbox.git(repo, "worktree", "add", "-q", "-b", "card/need", card, run().branch);
    sandbox.write(join(card, "need.md"), "требования\n");
    sandbox.write(join(card, "parse.ts"), "export function parseRow(n: number) { return n + 1; }\n");
    sandbox.write(join(card, "item.rb"), "puts 'список'\n");
    sandbox.write(join(card, "excess.ts"), lines(2_010));
    sandbox.write(join(card, "known.ts"), parseRow(13) + "// пояснение\n");
    sandbox.write(join(card, "list.test.ts"), lines(900));
    const task = t.port.get<{ task_id: string }>("SELECT task_id FROM pipeline_card WHERE kind = 'work'")!.task_id;
    const executor = (name: string, payload: unknown) => t.application().execute(t.envelope(name, payload, { scope: { task } }), t.tool(threadId));
    expect(executor("result.report", { result: "pass", summary: "Сделано" })).toMatchObject({ status: "ok" });
    expect(executor("task.transition", { to: "review" })).toMatchObject({ status: "ok" });
    t.h.fake.controls.confirmStop(threadId);
    await t.h.idle(threadId);

    // Сданная карточка зафиксирована своим git и влита в ветку заявки — до приёмки.
    await vi.waitFor(async () => {
      await t.imperium.tick();
      expect(run()).toMatchObject({ state: "waiting_owner", wait_reason: "result_ready" });
    }, { timeout: 20_000, interval: 300 });
    expect(await sandbox.git(repo, "show", `${run().branch}:need.md`)).toBe("требования");
    expect(t.port.all("SELECT 1 FROM execution_attempt a JOIN pipeline_card c ON c.task_id = a.task_id")).toHaveLength(1);
    expect(t.port.all("SELECT c.kind, k.phase FROM pipeline_card c JOIN task k ON k.id = c.task_id ORDER BY c.no")).toEqual([
      { kind: "work", phase: "accepted" }, { kind: "summary", phase: "inbox" },
    ]);
    expect(t.port.all("SELECT 1 FROM execution_attempt")).toHaveLength(1);
    const check = t.port.get<{ outcome: string; report_json: string }>("SELECT outcome, report_json FROM pipeline_check WHERE task_id = ?", [task])!;
    // Неполный замер хранится как fail, а отчёт отличает его от возврата автору.
    expect(check.outcome, check.report_json).toBe("fail");
    expect(JSON.parse(check.report_json)).toMatchObject({
      mode: "no-regression", policy: "pipeline", status: "unmeasured", unmeasuredFiles: 1, blocked: [], findings: [
        { path: "excess.ts", metric: "file_lines", value: 2_010, limit: 600, base: 2_000, kind: "remark" },
        { path: "known.ts", metric: "complexity", value: 14, limit: 10, base: 14, kind: "debt" },
      ], measured: expect.arrayContaining([
        { language: "typescript", metric: "file_lines", tool: "git", files: 3 },
        { language: "typescript", metric: "complexity", tool: "oxc", files: 4 },
        { language: "typescript", metric: "function_lines", tool: "oxc", files: 4 },
      ]),
      unmeasured: [
        { language: "ruby", metric: "complexity", reason: "unsupported_language", files: 1 },
        { language: "ruby", metric: "function_lines", reason: "unsupported_language", files: 1 },
      ],
    });
    const result = await sandbox.git(repo, "show", `${run().branch}:docs/imperium/${run().campaign_id}/RESULT.md`);
    expect(result).toContain("## Качество");
    expect(result).toContain("Качество не измерено: 1 файл");
    expect(result).toContain("Не измерено: ruby, сложность, 1 файл(ов) — нет измерителя");
    expect(result).toContain("Замечание: excess.ts:1 — строк в файле 2010, предел 600 (было 2000)");
    expect(result).toContain("Долг: 1");
    // Обычная задача владельца конвейером не тронута; рабочая копия проекта прежняя.
    expect(t.phase()).toBe("ready");
    expect(await sandbox.git(repo, "rev-parse", "main")).toBe(base);

    // Решение владельца по итогу: ветка заявки в копии проекта, заявка и карточка «Итог» закрыты.
    // Вершину итога записал шаг конвейера; окно называет её в решении.
    const view = await t.h.rpc["view.run"]!({ runId: run().campaign_id }, { experimental_caller: { kind: "client" } }) as {
      value: { run: { resultHead: string }; cards: { cardId: string; steps: Step[] }[] };
    };
    expect(view.value.run.resultHead).toBe(await sandbox.git(repo, "rev-parse", run().branch));
    const quality = view.value.cards.find((item) => item.cardId === task)?.steps.find((item) => item.kind === "quality");
    expect(quality).toMatchObject({ state: "unmeasured", quality: { mode: "no-regression", policy: "pipeline", status: "unmeasured", unmeasuredFiles: 1, findings: [
      { path: "excess.ts", kind: "remark" }, { path: "known.ts", kind: "debt" },
    ] } });
    expect(Object.keys(quality!.quality!).sort()).toEqual(["findings", "findingsTotal", "measured", "mode", "policy", "status", "unmeasured", "unmeasuredFiles"]);
    const done = t.envelope("pipeline.run.accept", { merge: true, shown_head: view.value.run.resultHead }, {
      scope: { campaign: run().campaign_id }, expected_rev: t.port.get<{ rev: number }>("SELECT rev FROM pipeline_run")!.rev,
    });
    const accepted = await t.h.rpc["pipeline.run.accept"]!({
      command_id: done.command_id, scope: done.scope, payload: done.payload, correlation_id: done.correlation_id, expected_rev: done.expected_rev,
    }, { experimental_caller: { kind: "client" } });
    expect(accepted).toMatchObject({ status: "ok", result: { result: "merged" } });
    expect(run().state).toBe("done");
    expect(t.port.all("SELECT c.kind, k.phase FROM pipeline_card c JOIN task k ON k.id = c.task_id ORDER BY c.no")).toEqual([
      { kind: "work", phase: "accepted" }, { kind: "summary", phase: "accepted" },
    ]);
    expect(await sandbox.git(repo, "show", "main:need.md")).toBe("требования");
  }, 60_000);

  it("доверенная политика observe действует при разрешённой владельцем правке её файла", async () => {
    const { t, repo, card, sandbox } = await world();
    await connectCore();
    const policy = ".bb/quality-guard.json";
    mkdirSync(join(repo, ".bb"));
    sandbox.write(join(repo, policy), '{"revision":1,"mode":"observe"}\n');
    await sandbox.commit(repo, "Доверенная политика");
    const definition = { ...WITH_QUALITY, stages: WITH_QUALITY.stages.map((stage) => stage.kind === "owner" ? stage : {
      ...stage, changeBudget: { maxFiles: 16, maxLines: 900, protectedPaths: [] },
    }) };
    const { run } = await handToWork(t, definition);
    const author = await vi.waitFor(async () => {
      await t.imperium.tick();
      const current = t.port.get<{ task: string; thread: string }>(
        `SELECT c.task_id AS task, a.thread_id AS thread FROM pipeline_card c JOIN task k ON k.id = c.task_id
         JOIN execution_attempt a ON a.id = k.current_attempt_id WHERE c.kind = 'work'`,
      );
      expect(current?.thread).toBeTruthy();
      return current!;
    }, { timeout: 15_000, interval: 200 });
    await sandbox.git(repo, "worktree", "add", "-q", "-b", "card/need", card, run().branch);
    sandbox.write(join(card, "parse.ts"), parseRow(13));
    sandbox.write(join(card, policy), '{"revision":2,"mode":"strict"}\n');
    const say = (name: string, payload: unknown) =>
      t.application().execute(t.envelope(name, payload, { scope: { task: author.task } }), t.tool(author.thread));
    expect(say("result.report", { result: "pass", summary: "Сделано" })).toMatchObject({ status: "ok" });
    expect(say("task.transition", { to: "review" })).toMatchObject({ status: "ok" });
    t.h.fake.controls.confirmStop(author.thread);
    await t.h.idle(author.thread);

    await vi.waitFor(async () => {
      await t.imperium.tick();
      expect(run()).toMatchObject({ state: "waiting_owner", wait_reason: "result_ready" });
    }, { timeout: 20_000, interval: 300 });
    expect(t.port.get("SELECT round, returns FROM pipeline_card WHERE task_id = ?", [author.task])).toEqual({ round: 1, returns: 0 });
    const check = t.port.get<{ outcome: string; report_json: string }>("SELECT outcome, report_json FROM pipeline_check WHERE task_id = ?", [author.task])!;
    expect(check.outcome).toBe("pass");
    expect(JSON.parse(check.report_json)).toMatchObject({ mode: "observe", policy: "repository", findings: [
      { path: ".bb/quality-guard.json", metric: "policy_changed", kind: "remark" },
      { path: "parse.ts", metric: "complexity", value: 14, limit: 10, base: null, kind: "remark" },
    ] });
    const result = await sandbox.git(repo, "show", `${run().branch}:docs/imperium/${run().campaign_id}/RESULT.md`);
    expect(result).toContain("## Качество\n\n- Изменена политика качества репозитория");
    expect(result).toContain("Замечание: parse.ts:1 — parseRow: сложность 14, предел 10");
  }, 50_000);

  it("план → разворот карточки → команды настоящим host на зафиксированной копии → слияние → приёмка → итог", async () => {
    const { t, repo, copy, sandbox } = await world();
    await connectCore();
    const owned = await handToWork(t, PLANNED);
    const run = owned.run;
    const cardOf = (stage: string) => t.port.get<{ task_id: string }>("SELECT task_id FROM pipeline_card WHERE stage_key = ? AND kind = 'work'", [stage])?.task_id;
    const threadOf = (task: string) => t.port.get<{ thread_id: string | null }>("SELECT a.thread_id FROM task k JOIN execution_attempt a ON a.id = k.current_attempt_id WHERE k.id = ?", [task])?.thread_id ?? undefined;
    /** Исполнитель карточки стадии: копия от ветки заявки, файл, отчёт и сдача. */
    async function deliver(stage: string, file: string, content: string) {
      await vi.waitFor(async () => {
        await t.imperium.tick();
        expect(threadOf(cardOf(stage)!)).toBeTruthy();
      }, { timeout: 15_000, interval: 200 });
      const task = cardOf(stage)!;
      const threadId = threadOf(task)!;
      copy.path = sandbox.path(stage);
      copy.branch = `card/${stage}`;
      await sandbox.git(repo, "worktree", "add", "-q", "-b", copy.branch, copy.path, run().branch);
      mkdirSync(dirname(join(copy.path, file)), { recursive: true });
      sandbox.write(join(copy.path, file), content);
      t.files[`${copy.path}/${file}`] = content;
      const executor = (name: string, payload: unknown) => t.application().execute(t.envelope(name, payload, { scope: { task } }), t.tool(threadId));
      expect(executor("result.report", { result: "pass", summary: "Сделано" })).toMatchObject({ status: "ok" });
      expect(executor("task.transition", { to: "review" })).toMatchObject({ status: "ok" });
      t.h.fake.controls.confirmStop(threadId);
      await t.h.idle(threadId);
      return task;
    }
    const plan = { cards: [{ key: "model", title: "Модель", what: "Сделать модель", after: [], commands: ["test -f model.txt"] }] };
    await deliver("plan", `docs/${run().campaign_id}/plan.json`, JSON.stringify(plan));
    await deliver("build", "model.txt", "модель\n");

    await vi.waitFor(async () => {
      await t.imperium.tick();
      expect(run()).toMatchObject({ state: "waiting_owner", wait_reason: "result_ready" });
    }, { timeout: 30_000, interval: 300 });
    expect(await sandbox.git(repo, "show", `${run().branch}:model.txt`)).toBe("модель");
    const head = t.port.get<{ head_commit: string }>("SELECT head_commit FROM pipeline_card WHERE stage_key = 'build'")!.head_commit;
    expect(t.port.all("SELECT step, outcome, commit_sha FROM pipeline_check")).toEqual([{ step: 0, outcome: "pass", commit_sha: head }]);
    expect(t.port.all("SELECT command, exit_code FROM check_command_output")).toEqual([{ command: "test -f model.txt", exit_code: 0 }]);
  }, 90_000);

  it("одно место на две заявки: вторая ждёт, не отправляя команд и не меняя ничего", async () => {
    const { t } = await world();
    const done = t.storage().uow.run((tx) => tx.run(
      "INSERT INTO meta (key, value, created_at, updated_at, created_by) VALUES ('team.max_executors', '1', 1, 1, 'seed') ON CONFLICT(key) DO UPDATE SET value = '1'",
    ));
    expect(done.ok).toBe(true);
    const { run } = await handToWork(t, DEFINITION);
    const firstRun = run().campaign_id;
    await vi.waitFor(async () => {
      await t.imperium.tick();
      expect(t.port.all("SELECT 1 FROM execution_attempt WHERE thread_id IS NOT NULL")).toHaveLength(1);
    }, { timeout: 15_000, interval: 200 });
    const body = t.envelope("pipeline.run.create", { pipeline_id: "short", title: "Вторая", text: "Вторая заявка", start: true }, { scope: { project: "p1" } });
    const { command_id, scope, payload, correlation_id } = body;
    expect(await t.h.rpc["pipeline.run.create"]!({ command_id, scope, payload, correlation_id, owner_proof: t.proof(body) }, { experimental_caller: { kind: "client" } }))
      .toMatchObject({ status: "ok" });
    const waitingRun = t.port.get<{ campaign_id: string }>("SELECT campaign_id FROM pipeline_run WHERE campaign_id <> ?", [firstRun])!.campaign_id;
    const launched = () => t.port.all("SELECT 1 FROM execution_attempt");
    await vi.waitFor(async () => {
      await t.imperium.tick();
      expect(launched()).toHaveLength(1);
      expect(t.port.all("SELECT 1 FROM assignment a JOIN pipeline_card c ON c.task_id = a.task_id")).toHaveLength(1);
      const read = await t.h.rpc["view.run"]!({ runId: waitingRun }, { experimental_caller: { kind: "client" } });
      expect(read).toMatchObject({ ok: true, value: { run: { now: { kind: "waiting_slot" } }, cards: [{ waitingForSlot: true }] } });
    }, { timeout: 15_000, interval: 200 });
    const written = () => [
      t.port.get<{ n: number }>("SELECT count(*) AS n FROM command_log")!.n,
      t.port.all<{ seq: number }>("SELECT seq FROM pipeline_run ORDER BY campaign_id").map((row) => row.seq),
    ];
    // Последние записи первого пуска улеглись — дальше наблюдение раз в секунду не должно писать ничего.
    await new Promise((resolve) => setTimeout(resolve, 2_500));
    const thread = t.port.get<{ thread_id: string }>("SELECT thread_id FROM execution_attempt WHERE thread_id IS NOT NULL")!.thread_id;
    const before = written();
    // Проходы идут и по событиям тредов: каждый из них спрашивает о пуске второй заявки.
    for (let turn = 0; turn < 8; turn += 1) {
      await t.h.settle(thread);
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
    expect(written()).toEqual(before);
    expect(launched()).toHaveLength(1);
  }, 60_000);

  it("соседняя ждёт ответа: вердикт при идущем ходе проверяющей — не тупик; ждущая только карточек идёт дальше, когда есть что двигать", async () => {
    const { t, repo, copy, sandbox } = await world();
    const core = createRustCore();
    await core.start();
    graphCore.connect(undefined, core);
    const { run } = await handToWork(t, REVIEWED_PLAN);
    t.storage().uow.run((tx) => putMetaValue(tx, "role-resources:imperium-reviewer", '{"skills":["lint"],"servers":[]}', 1, "seed"));
    const cardOf = (stage: string, key: string | null = null) => t.port.get<{ task_id: string }>(
      "SELECT task_id FROM pipeline_card WHERE stage_key = ? AND kind = 'work' AND (? IS NULL OR plan_key = ?)", [stage, key, key])?.task_id;
    const threadOf = (task: string | undefined) => t.port.get<{ thread_id: string | null }>(
      "SELECT a.thread_id FROM task k JOIN execution_attempt a ON a.id = k.current_attempt_id WHERE k.id = ?", [task ?? ""])?.thread_id ?? undefined;
    const launched = async (task: () => string | undefined) => {
      await vi.waitFor(async () => {
        await t.imperium.tick();
        expect(threadOf(task())).toBeTruthy();
      }, { timeout: 15_000, interval: 200 });
      return threadOf(task())!;
    };
    /** Проходы идут по событиям треда и наблюдению раз в секунду. */
    const passes = async (threadId: string) => {
      for (let turn = 0; turn < 5; turn += 1) {
        await t.h.settle(threadId);
        await new Promise((resolve) => setTimeout(resolve, 500));
      }
    };
    async function deliver(stage: string, key: string | null, file: string, content: string, task = () => cardOf(stage, key)) {
      const threadId = await launched(task);
      copy.path = sandbox.path(stage);
      copy.branch = `card/${stage}`;
      await sandbox.git(repo, "worktree", "add", "-q", "-b", copy.branch, copy.path, run().branch);
      mkdirSync(dirname(join(copy.path, file)), { recursive: true });
      sandbox.write(join(copy.path, file), content);
      t.files[`${copy.path}/${file}`] = content;
      const executor = (name: string, payload: unknown) => t.application().execute(t.envelope(name, payload, { scope: { task: task()! } }), t.tool(threadId));
      expect(executor("result.report", { result: "pass", summary: "Сделано" })).toMatchObject({ status: "ok" });
      expect(executor("task.transition", { to: "review" })).toMatchObject({ status: "ok" });
      return threadId;
    }
    const stop = async (threadId: string) => {
      t.h.fake.controls.confirmStop(threadId);
      await t.h.idle(threadId);
    };
    const plan = { cards: ["model", "ui"].map((key) => ({ key, title: key, what: `Сделать ${key}`, after: [], commands: ["true"] })) };
    await stop(await deliver("plan", null, `docs/${run().campaign_id}/plan.json`, JSON.stringify(plan)));

    // Место исполнителя одно: пока идёт model, карточка ui ждёт — ей и достаётся вопрос.
    await launched(() => cardOf("build", "model"));
    t.port.run("UPDATE pipeline_card SET asked_round = 1, wait_reason = 'merge_filter', wait_params_json = '{}', wait_since = 1 WHERE plan_key = 'ui'");
    const author = await deliver("build", "model", "model.txt", "модель\n");
    // Автор сдал, а ход ещё идёт.
    await passes(author);
    expect(run()).toMatchObject({ state: "running", wait_reason: null });
    await stop(author);

    const review = () => t.port.get<{ task_id: string }>("SELECT task_id FROM pipeline_card WHERE kind = 'verify' AND subject_task_id = ?", [cardOf("build", "model")!])?.task_id;
    const reviewer = await launched(review);
    const subject = cardOf("build", "model")!;
    const rev = t.port.get<{ rev: number }>("SELECT rev FROM task WHERE id = ?", [subject])!.rev;
    const verify = (status: "seen" | "used") => t.application().execute(
      t.envelope("review.verify", { result: "pass", resources: [{ index: 1, status }] },
        { scope: { task: subject, project: "p1", campaign: run().campaign_id }, expected_rev: rev }), t.tool(reviewer));
    expect(verify("seen")).toMatchObject({ status: "ok" });
    expect(verify("used")).toMatchObject({ status: "ok" });
    const reports = t.port.all("SELECT a.task_id, json_extract(m.value, '$.resources') AS resources FROM execution_attempt a JOIN meta m ON m.key = 'attempt-role-report:' || a.id");
    expect(reports).toEqual([{ task_id: review(), resources: '[{"index":1,"status":"seen"}]' }]);
    // Вердикт есть, ход проверяющей ещё идёт: прежде здесь заявка уходила ждать карточек.
    await passes(reviewer);
    expect(run()).toMatchObject({ state: "running", wait_reason: null });
    await stop(reviewer);

    // model принята и влита, двигать больше нечего, кроме спрошенной ui.
    await vi.waitFor(async () => {
      await t.h.settle(reviewer);
      expect(run()).toMatchObject({ state: "waiting_owner", wait_reason: "cards_waiting" });
    }, { timeout: 30_000, interval: 300 });
    expect(await sandbox.git(repo, "show", `${run().branch}:model.txt`)).toBe("модель");
    // Владелец снял пометку, а заявку не трогал: проход сам возвращает её в работу и пускает карточку.
    t.port.run("UPDATE pipeline_card SET asked_round = NULL, wait_reason = NULL, wait_params_json = NULL, wait_since = NULL WHERE plan_key = 'ui'");
    await launched(() => cardOf("build", "ui"));
    expect(run()).toMatchObject({ state: "running", wait_reason: null });
  }, 120_000);
});
