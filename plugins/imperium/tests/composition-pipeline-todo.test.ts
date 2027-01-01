import { createPipelineSection } from "../src/composition/pipeline.ts";
import { createIntroductionStart } from "../src/composition/pipeline-introduction.ts";
import { imperiumParts } from "../src/composition/root.ts";
import { runInContext } from "../src/core/application/handler-context.ts";
import { readPipelineProfile } from "../src/core/application/ops/pipeline-profiles.ts";
import type { OperationContext } from "../src/core/application/registry.ts";
import type { ReviewVerifyPayload } from "../src/core/application/review-verify-payload.ts";
import { journal } from "./support/launch-world.ts";
// К6 (T1575): полный todo — «Разработка» целиком через настоящий корень. Ядро, право, хранилище, host-вход, git и команды
// проверки настоящие; исполнители — подставные треды: тест играет за каждого в его рабочей копии и зовёт его инструменты.
import { experimental_createHostEntryHarness } from "@get-bb/plugin-sdk/testing/host";
import { mkdirSync, renameSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import entry from "../host.ts";
import { nodeIdentity } from "../src/composition/node-local.ts";
import { graphCore } from "../src/composition/graph-core.ts";
import { createRustCore } from "../src/adapters/bb/rust-core.ts";
import type { PipelineForecastsView } from "../src/core/application/forecast/pipeline-view.ts";
import { disposeStorageHosts } from "./support/fake-storage-host.ts";
import { createSandbox, type Sandbox } from "./support/p3c-repo-facts.ts";
import { booted, seed, unloadWorlds } from "./support/root-world.ts";
import { buildCoreWasm } from "./support/rust-artifact.ts";

const forecastArtifact = vi.hoisted(() => ({ path: undefined as string | undefined }));
vi.mock("../src/composition/pipeline-forecast-core.ts", async importOriginal => {
  const { createPipelineForecastCore } = await importOriginal<typeof import("../src/composition/pipeline-forecast-core.ts")>();
  return {
    createPipelineForecastCore: (bb: Parameters<typeof createPipelineForecastCore>[0]) =>
      createPipelineForecastCore(bb, () => createRustCore({ artifactPath: forecastArtifact.path })),
  };
});

const MODELS = ["claude-sonnet-5-5", "claude-opus-5-5", "claude-haiku-5-5"];
const AUTHORS = 5;
const REVIEWERS = 3;
/** Заявка на верхнем пределе команды: она должна дойти до пуска каждой стадии. */
const TEXT = "Сделать список дел. ".repeat(800).trimEnd();

/** Двенадцать карточек плана: шесть без зависимостей, дальше по связям. */
const PLAN: readonly (readonly [string, readonly string[]])[] = [
  ["a", []], ["b", []], ["r", []], ["x", []], ["y", []], ["z", []],
  ["d", ["a"]], ["e", ["a", "b"]], ["f", ["r"]], ["g", ["x", "y"]], ["h", ["d", "e"]], ["i", ["f", "g", "h"]],
];
const KEYS = PLAN.map(([key]) => key);
const REQUIREMENTS = "## Требования\n### R1 Файлы карточек\nПроверка — проверить состав файлов\nОжидается — все файлы созданы\n";
const planFile = JSON.stringify({
  cards: PLAN.map(([key, after]) => ({
    key, title: `Карточка ${key}`, what: `Сделать файл cards/${key}.txt`, after, covers: ["R1"], commands: [key === "b" ? "test -f cards/b.ok" : `test -f cards/${key}.txt`],
  })),
});

let s: Sandbox | undefined;
afterAll(() => disposeStorageHosts());
afterEach(async () => {
  await unloadWorlds();
  s?.close();
  vi.unstubAllEnvs();
  forecastArtifact.path = undefined;
});

async function world(beforeHost?: (method: string) => Promise<void>, pipeline?: ReturnType<typeof createPipelineSection>) {
  s = createSandbox();
  const sandbox = s;
  const repo = await sandbox.repo("web");
  sandbox.write(join(repo, "README.txt"), "проект\n");
  const base = await sandbox.commit(repo, "начало");
  const data = sandbox.path("data");
  mkdirSync(data);
  vi.stubEnv("HOME", sandbox.path());
  const harness = experimental_createHostEntryHarness(entry, { experimental_paths: { dataDir: data, tempDir: sandbox.path() } });
  /** Рабочие копии тредов по имени окружения: их, как BB, заводит тест. */
  const copies = new Map<string, { path: string; branch: string }>();
  const listed = [{ id: "bbp1", name: "web", sources: [{ id: "src", type: "local_path", hostId: "h1", path: repo, isDefault: true }] }];
  const t = await booted(undefined, undefined, undefined, {
    parts: { ...(pipeline ? { participants: imperiumParts.participants.map(part => part.section === "pipeline" ? pipeline : part) } : {}), presence: { available: async () => ({ available: true }), confirm: async () => "confirmed" } },
    hosts: { experimental_client: () => ({ call: async (method: string, input: unknown) => {
      if (beforeHost) await beforeHost(method);
      return harness.experimental_call(method as never, input as never);
    } }) },
    projects: { list: async () => listed, get: async () => listed[0], branches: async () => ({ defaultBranch: "main" }) },
    environments: {
      get: async ({ environmentId }: { environmentId: string }) => {
        const copy = copies.get(environmentId);
        return { hostId: "h1", path: copy?.path ?? sandbox.path("нет"), branchName: copy?.branch ?? null };
      },
    },
    // Пускаемые модели узла: авторы, ревьюер и тестировщик — разные.
    providers: { list: async () => [{ id: "claude-code", available: true }], models: async () => ({ models: MODELS.map((model) => ({ model })), modelLoadError: null }) },
    executionOptions: async () => ({
      providers: [{ id: "claude-code", available: true }], modelLoadError: null, models: MODELS.map((model) => ({ id: model, model })),
    }),
  });
  t.h.faults.environmentOf = (threadId) => `env:${threadId}`;
  // Ядро графа подключает `server.ts`; мир корня поднят без него.
  const core = createRustCore();
  await core.start();
  graphCore.connect(undefined, core);
  return { t, repo, base, sandbox, copies, core };
}

type World = Awaited<ReturnType<typeof world>>;

interface Job {
  readonly thread: string;
  readonly task: string;
  readonly kind: "work" | "conflict" | "verify" | "summary";
  readonly stage: string;
  readonly key: string | null;
  readonly round: number;
  readonly subject: string | null;
  readonly role: string | null;
}

interface Card {
  readonly task_id: string;
  readonly kind: string;
  readonly stage_key: string;
  readonly plan_key: string | null;
  readonly round: number;
  readonly returns: number;
  readonly asked_round: number | null;
  readonly wait_reason: string | null;
  readonly head_branch: string | null;
  readonly head_commit: string | null;
  readonly phase: string;
}

/** Всё, что тест знает о заявке и тредах. */
function stage(w: World, scenario?: { readonly plan: string; readonly requirements?: string; readonly active?: (job: Job) => Promise<void>;
  readonly live?: (job: Job) => Promise<void> }) {
  const { t, sandbox, repo, copies } = w;
  const run = () => t.port.get<{ campaign_id: string; state: string; wait_reason: string | null; branch: string }>("SELECT campaign_id, state, wait_reason, branch FROM pipeline_run")!;
  const cards = () => t.port.all<Card>(
    "SELECT c.task_id, c.kind, c.stage_key, c.plan_key, c.round, c.returns, c.asked_round, c.wait_reason, c.head_branch, c.head_commit, k.phase FROM pipeline_card c JOIN task k ON k.id = c.task_id ORDER BY c.rowid",
  );
  const card = (task: string) => cards().find((one) => one.task_id === task)!;
  const planned = (key: string) => cards().filter((one) => one.kind === "work" && one.plan_key === key).at(-1);
  /** Отыгранные треды в порядке появления. */
  const played: Job[] = [];
  const seen = new Set<string>();
  /**
   * Первая волна исполнения каждого вида мест: тест не даёт тредам кончить ход, пока новые не перестанут появляться, —
   * столько их и шло разом. Дальше треды кончают ход сразу.
   */
  const waves = { authors: { peak: 0, held: [] as [Job, string][] }, reviewers: { peak: 0, held: [] as [Job, string][] } };
  const places = (job: Job) => (job.kind === "verify" ? waves.reviewers : waves.authors);
  const QUIET_MS = 1_200;
  const SHORT_MS = 8_000;
  let lastThreadAt = 0;
  /** Пуски, чьи зависимости к этому мигу не были приняты. */
  const early: string[] = [];
  let copiesMade = 0;

  const threads = () => t.port.all<Job>(
    "SELECT a.thread_id AS thread, c.task_id AS task, c.kind, c.stage_key AS stage, c.plan_key AS key, c.round, c.subject_task_id AS subject, c.role FROM execution_attempt a JOIN pipeline_card c ON c.task_id = a.task_id WHERE a.thread_id IS NOT NULL ORDER BY a.rowid",
  );

  /** Ветка, от которой BB завёл бы копию: из поручения последнего пуска этой задачи. */
  function baseOf(task: string): string {
    const spawn = t.h.fake.calls.filter((call) => call.method === "threads.spawn")
      .map((call) => call.args as { prompt: string; environment: { workspace: { baseBranch: { name?: string } } } })
      .filter((args) => args.prompt.includes(`Номер твоей задачи: \`${task}\``)).at(-1);
    return spawn!.environment.workspace.baseBranch.name ?? "main";
  }

  async function copyFor(job: Job): Promise<string> {
    const branch = `card/${++copiesMade}`;
    const path = sandbox.path(`copy-${copiesMade}`);
    await sandbox.git(repo, "worktree", "add", "-q", "-b", branch, path, baseOf(job.task));
    copies.set(`env:${job.thread}`, { path, branch });
    return path;
  }

  /** Инструмент исполнителя: та же команда ядра со свидетельством его треда. */
  const tool = (job: Job, name: string, task: string, payload: unknown, expected?: number) => {
    const scope = name === "review.verify" ? { task, project: "p1", campaign: run().campaign_id } : { task };
    const result = t.application().execute(t.envelope(name, payload, { scope, ...(expected === undefined ? {} : { expected_rev: expected }) }), t.tool(job.thread));
    if (result.status !== "ok") throw new Error(`${name} ${job.kind}:${job.key ?? job.stage} круг ${job.round}: ${JSON.stringify(result.error)}`);
  };

  function write(path: string, file: string, content: string): void {
    mkdirSync(dirname(join(path, file)), { recursive: true });
    sandbox.write(join(path, file), content);
  }

  /** Работа автора: стадии — файл стадии, карточки плана — свой файл, конфликта — разрешение. */
  async function author(job: Job, path: string): Promise<void> {
    const own = card(job.task);
    // Возвращённый начинает со слияния прежней ветки — так велит поручение.
    if (own.head_branch !== null) await sandbox.git(path, "merge", "-q", "--no-edit", own.head_branch);
    if (job.kind === "conflict") {
      // Копия конфликта заведена от ветки той карточки, чьё слияние не прошло: поручение велит влить в неё ветку заявки.
      await sandbox.run(path, ["merge", "--no-edit", run().branch]);
      write(path, "shared.txt", "из x\nиз y\n");
      await sandbox.git(path, "add", "-A");
      await sandbox.git(path, "commit", "-q", "-m", "Разрешить конфликт");
    } else if (job.key === null) {
      const name = { "dev-requirements": "requirements.md", "dev-architecture": "design.md", "dev-plan": "plan.json" }[job.stage]!;
      const file = `docs/imperium/${run().campaign_id}/${name}`;
      const content = name === "plan.json" ? scenario?.plan ?? planFile : name === "requirements.md" ? scenario?.requirements ?? REQUIREMENTS : `${job.stage}\n`;
      write(path, file, content);
      t.files[`${path}/${file}`] = content;
    } else {
      write(path, `cards/${job.key}.txt`, `${job.key}, круг ${job.round}\n`);
      // Редактор на машине оставил в копии свою папку.
      if (job.key === "d") write(path, ".zed/settings.json", "{}\n");
      // Команда карточки `b` падает, пока автор не добавит отметку.
      if (job.key === "b" && job.round > 1) write(path, "cards/b.ok", "ok\n");
      if (job.key === "x" || job.key === "y") write(path, "shared.txt", `из ${job.key}\n`);
    }
    tool(job, "result.report", job.task, { result: "pass", summary: "Сделано" });
    tool(job, "task.transition", job.task, { to: "review" });
  }

  /** Замечания проверяющих: `r` возвращают один раз, `z` — пока владелец не вмешался. */
  const verdictOn = (subject: Card, owner: boolean): "pass" | "fail" =>
    (subject.plan_key === "r" && subject.round === 1) || (subject.plan_key === "z" && !owner) ? "fail" : "pass";

  let ownerAnswered = false;
  /** Что ответил сервер тестировщику, дописавшему продуктовый файл и давшему `pass`. */
  const refusals: string[] = [];
  /** Дописано в копию тестировщика уже после принятого вердикта — один раз. */
  let late = false;

  /** Вердикт — настоящим инструментом треда. */
  async function verdict(job: Job, subject: string, payload: ReviewVerifyPayload) {
    const rev = t.port.get<{ rev: number }>("SELECT rev FROM task WHERE id = ?", [subject])!.rev;
    const reply = await t.h.callTool("imperium_review_verify", { scope: { task: subject }, payload, expected_rev: rev }, job.thread);
    return JSON.parse(reply.content[0]!.text) as { status: string; error?: { code: string; params: Record<string, unknown> } };
  }

  function resolvedNumbers(subject: Card, tester: boolean): readonly number[] {
    if (subject.round === 1) return [];
    if (tester) return subject.plan_key === "f" ? [1] : [];
    if (subject.plan_key === "r") return [1];
    if (subject.plan_key === "z") return [1, 2, 3, 4];
    return [];
  }

  async function verifyPass(job: Job, subject: Card, tester: boolean) {
    if (!tester && subject.plan_key === "r" && subject.round === 2) {
      expect(await verdict(job, subject.task_id, { result: "pass" })).toMatchObject({
        status: "rejected", error: { code: "acceptance_not_permitted", params: { reason: "review_answers", missing: "1" } },
      });
    }
    const numbers = resolvedNumbers(subject, tester);
    const answers = numbers.map(no => ({ no, state: "fixed" as const, note: `cards/${subject.plan_key}.txt:1` }));
    return verdict(job, subject.task_id, { result: "pass", ...(answers.length ? { answers } : {}) });
  }

  /** Проверяющий коммитит то, чего ему нельзя: ревьюер — файл ревью, тестировщик — продуктовый файл. */
  async function commit(path: string, file: string): Promise<void> {
    write(path, file, "лишнее\n");
    await sandbox.git(path, "add", file);
    await sandbox.git(path, "commit", "-q", "-m", `Лишнее: ${file}`);
  }

  async function verifier(job: Job, path: string): Promise<void> {
    const subject = card(job.subject!);
    const tester = job.role === "imperium-tester";
    // Тестировщик дописывает тест карточки `d`: вершиной становится его копия.
    if (tester && subject.plan_key === "d") write(path, "tests/d_test.txt", "тест d\n");
    if (!tester && subject.plan_key === "e") await commit(path, "e-merge-review.md");
    let result = verdictOn(subject, ownerAnswered);
    // Тестировщик карточки `f` в первом круге пишет приложение: `pass` ему не дают, и он выносит `fail`.
    if (tester && subject.plan_key === "f" && subject.round === 1) {
      // Копию не прочитать — «лишнего нет» из этого не следует.
      renameSync(path, `${path}.away`);
      const blind = await verdict(job, subject.task_id, { result: "pass" });
      renameSync(`${path}.away`, path);
      refusals.push(`${blind.error?.code}: ${String(blind.error?.params["reason"])}`);
      await commit(path, "server.txt");
      const answer = await verdict(job, subject.task_id, { result: "pass" });
      refusals.push(`${answer.error?.code}: ${String(answer.error?.params["files"])}`);
      result = "fail";
    }
    const answer = result === "pass"
      ? await verifyPass(job, subject, tester)
      : await verdict(job, subject.task_id, { result: "fail", comment: "Доделай" });
    if (answer.status !== "ok") throw new Error(`review.verify ${subject.plan_key ?? job.stage}: ${JSON.stringify(answer.error)}`);
    if (tester && subject.plan_key === "f" && result === "pass" && !late) {
      late = true;
      await commit(path, "late.txt");
    }
  }

  /** Остановку, о которой попросил сервер (возврат автору), настоящий BB подтверждает сам. */
  async function confirmStops(): Promise<void> {
    for (const { thread } of t.port.all<{ thread: string }>("SELECT thread_id AS thread FROM execution_attempt WHERE execution_state = 'stop_requested'")) {
      t.h.fake.clock.advance(1_000);
      t.h.fake.controls.confirmStop(thread);
      await t.h.settle(thread);
    }
  }

  async function act(job: Job, path: string): Promise<void> {
    if (job.stage === "dev-acceptance" && job.kind === "verify" && scenario?.live) await scenario.live(job);
    else await (job.kind === "verify" ? verifier(job, path) : author(job, path));
    t.h.fake.controls.confirmStop(job.thread);
    await t.h.idle(job.thread);
  }

  /** Новый тред получает копию сразу, как у BB; работает и кончает ход — тут же либо вместе со своей первой волной. */
  async function play(): Promise<void> {
    await confirmStops();
    for (const job of threads().filter((one) => !seen.has(one.thread))) {
      seen.add(job.thread);
      played.push(job);
      lastThreadAt = Date.now();
      const after = PLAN.find(([key]) => key === job.key)?.[1] ?? [];
      if (job.kind === "work" && after.some((key) => planned(key)?.phase !== "accepted")) early.push(job.key!);
      const path = await copyFor(job);
      await scenario?.active?.(job);
      if (!scenario && job.stage === "dev-build" && places(job).peak === 0) places(job).held.push([job, path]);
      else await act(job, path);
    }
    for (const [wave, cap] of [[waves.authors, AUTHORS], [waves.reviewers, REVIEWERS]] as const) {
      // Полная волна ждёт ещё немного: лишний тред сверх предела успел бы появиться. Неполная — дольше, и это уже отказ.
      if (wave.held.length === 0 || Date.now() - lastThreadAt < (wave.held.length >= cap ? QUIET_MS : SHORT_MS)) continue;
      wave.peak = wave.held.length;
      for (const [job, path] of wave.held.splice(0)) await act(job, path);
    }
  }

  const dump = () => JSON.stringify({
    run: run(), played: played.length,
    cards: cards().filter((one) => one.phase !== "accepted").map((one) => [one.kind, one.plan_key ?? one.stage_key, one.phase, one.round, one.wait_reason]),
    refusals: t.port.all("SELECT name, outcome_json FROM command_log WHERE outcome_json LIKE '%\"error\"%' ORDER BY rowid DESC LIMIT 3"),
    stuck: cards().filter((one) => one.kind === "work" && one.phase !== "accepted" && one.plan_key !== "z").map((one) => ({
      card: t.port.all("SELECT plan_key, round, merge_json, asked_round, head_commit, head_branch FROM pipeline_card WHERE task_id = ?", [one.task_id]),
      checks: t.port.all("SELECT step, round, outcome, substr(commit_sha, 1, 7) AS sha FROM pipeline_check WHERE task_id = ?", [one.task_id]),
      verify: t.port.all("SELECT c.round, c.step, c.verdict, c.wait_reason, c.asked_round, k.phase, a.execution_state, a.thread_id IS NOT NULL AS thread FROM pipeline_card c JOIN task k ON k.id = c.task_id LEFT JOIN execution_attempt a ON a.id = k.current_attempt_id WHERE c.subject_task_id = ?", [one.task_id]),
      attempt: t.port.all("SELECT a.execution_state FROM task k JOIN execution_attempt a ON a.id = k.current_attempt_id WHERE k.id = ?", [one.task_id]),
    })),
  });

  /** Такт и игра за треды, пока не выполнится условие. */
  async function until(label: string, done: () => boolean): Promise<void> {
    // Срок — от зависания, а не мера скорости: в полном наборе машина занята.
    const deadline = Date.now() + 200_000;
    while (!done()) {
      if (Date.now() > deadline) {
        const history = await sandbox.git(repo, "log", "--graph", "--all", "--format=%h %s %d", "--", "shared.txt");
        const bases = cards().filter((one) => one.kind === "conflict").map((one) => [baseOf(one.task_id), one.head_branch, card(t.port.get<{ id: string }>("SELECT subject_task_id AS id FROM pipeline_card WHERE task_id = ?", [one.task_id])!.id).head_branch]);
        throw new Error(`не дождались: ${label}\n${dump()}\n${JSON.stringify(bases)}\n${history}`);
      }
      await t.imperium.tick();
      await play();
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }

  /** Перезагрузка плагина: BB и его треды живы. */
  async function reload(): Promise<void> {
    await t.reload("threads");
    graphCore.connect(undefined, w.core);
    await vi.waitFor(() => expect(nodeIdentity.diagnostics().admitted).toBe(true), { timeout: 10_000 });
  }

  return { refusals, run, cards, card, planned, played, waves, early, threads, play, until, reload, dump, answer: () => void (ownerAnswered = true) };
}

/** «Отдать в работу» тем же вызовом, что делает окно; пределы мест — пять авторов и три проверяющих. */
async function handToWork(w: World, authors = AUTHORS) {
  const { t } = w;
  await vi.waitFor(() => expect(nodeIdentity.diagnostics().admitted).toBe(true));
  seed(t);
  await vi.waitFor(() => expect(t.port.all("SELECT 1 FROM host_environment")).toHaveLength(1));
  await vi.waitFor(() => expect(t.port.all("SELECT 1 FROM pipeline WHERE id = 'development'")).toHaveLength(1), { timeout: 10_000 });
  expect(t.storage().uow.run((tx) => {
    for (const [key, value] of [["team.max_executors", authors], ["team.max_reviewers", REVIEWERS]] as const) {
      tx.run("INSERT INTO meta (key, value, created_at, updated_at, created_by) VALUES (?, ?, 1, 1, 'seed') ON CONFLICT(key) DO UPDATE SET value = excluded.value", [key, String(value)]);
    }
  })).toMatchObject({ ok: true });
  const body = t.envelope("pipeline.run.create", { pipeline_id: "development", title: "Список дел", text: TEXT, start: true }, { scope: { project: "p1" } });
  const { command_id, scope, payload, correlation_id } = body;
  expect(await t.h.rpc["pipeline.run.create"]!({ command_id, scope, payload, correlation_id, owner_proof: t.proof(body) }, { experimental_caller: { kind: "client" } }))
    .toMatchObject({ status: "ok" });
}

/** Команда владельца из окна по заявке. */
async function owner(w: World, name: string, payload: unknown, campaign: string, expected: number) {
  const body = w.t.envelope(name, payload, { scope: { campaign }, expected_rev: expected });
  const { command_id, scope, correlation_id, expected_rev } = body;
  return w.t.h.rpc[name]!({ command_id, scope, payload, correlation_id, expected_rev, owner_proof: w.t.proof(body) }, { experimental_caller: { kind: "client" } });
}

it("три карточки через драйвер сохраняют срок на активных шагах", async () => {
  forecastArtifact.path = buildCoreWasm().path;
  const seen = new Set<string>();
  const missing: string[] = [];
  let duringCheck: ((method: string) => Promise<void>) | undefined;
  const w = await world(async method => { await duringCheck?.(method); });
  const { t } = w;
  const plan = JSON.stringify({ cards: ["a", "b", "r"].map(key => ({
    key, title: `Карточка ${key}`, what: `Сделать файл cards/${key}.txt`, after: [], covers: ["R1"],
    commands: [key === "b" ? "test -f cards/b.ok" : `test -f cards/${key}.txt`],
    estimate: { author: [600, 600, 600], verify: Array.from({ length: 5 }, () => [600, 600, 600]), finish: [600, 600, 600] },
  })) });

  const read = async (label: string, task?: string) => {
    const { campaign_id: runId } = t.port.get<{ campaign_id: string }>("SELECT campaign_id FROM pipeline_run")!;
    const fetch = async () => await t.h.rpc["view.forecasts"]!({ runIds: [runId], detailRunId: runId }, { experimental_caller: { kind: "client" } }) as
      { ok: boolean; code?: string; value?: PipelineForecastsView };
    let result = await fetch();
    for (let retry = 0; result.code === "forecast_stale" && retry < 2; retry++) result = await fetch();
    const row = result.value?.forecasts[0];
    if (label === "план") {
      if (row?.ready.gaps.some(reason => reason.code === "no_plan")) seen.add(label);
      else missing.push(label);
      return;
    }
    const card = row?.cards.find(entry => entry.cardId === task)?.forecast;
    const failures = [row?.ready, card].flatMap(forecast => {
      if (forecast?.p50.status === "value" || forecast?.blockers.some(reason => ["waiting_owner", "provider_limit"].includes(reason.code))) return [];
      return [forecast ? { p50: forecast.p50.status, blockers: forecast.blockers, gaps: forecast.gaps } : result.code ?? "ответа нет"];
    });
    if (failures.length > 0) {
      const position = t.port.get("SELECT plan_key,round FROM pipeline_card WHERE task_id=?", [task ?? ""]);
      missing.push(JSON.stringify({ label, position, failures }));
    }
    seen.add(label);
  };
  duringCheck = async method => {
    const step = method === "qualitySnapshot" ? 1 : method === "runCheckCommand" ? -1 : null;
    if (step === null) return;
    const check = t.port.get<{ task: string; step: number }>(`SELECT k.task_id AS task,k.step
      FROM pipeline_check k JOIN pipeline_card c ON c.task_id=k.task_id AND c.round=k.round
      WHERE c.stage_key='dev-build' AND k.outcome IS NULL AND (k.step=? OR (?=-1 AND k.step IN (0,4)))
      ORDER BY k.started_at DESC LIMIT 1`, [step, step]);
    if (check) await read(check.step === 1 ? "качество" : check.step === 0 ? "команды" : "повторные команды", check.task);
  };
  const todo = stage(w, { plan, active: async job => {
    if (job.stage === "dev-plan" && job.kind === "verify") await read("план");
    if (job.stage !== "dev-build") return;
    const label = job.kind === "verify" ? job.role === "imperium-tester" ? "тест" : "ревью" : job.round > 1 ? "доработка" : "автор";
    await read(label, job.subject ?? job.task);
  } });
  await handToWork(w, 1);
  await todo.until("три карточки приняты", () => todo.run().wait_reason === "result_ready");
  expect(todo.cards().filter(card => card.stage_key === "dev-build" && card.kind === "work").map(card => card.plan_key).sort())
    .toEqual(["a", "b", "r"]);
  expect(missing).toEqual([]);
  expect([...seen].sort()).toEqual(["автор", "доработка", "качество", "команды", "план", "повторные команды", "ревью", "тест"]);
}, 210_000);

describe("полный todo через настоящий корень", () => {
  it("назначает одного приёмщика, возобновляет его тред и предъявляет отчёт приложения", async () => {
    const w = await world();
    const { t, repo, sandbox } = w;
    await handToWork(w, 1);
    const todo = stage(w, {
      plan: JSON.stringify({ cards: [{ key: "a", title: "Список дел", what: "Создать файл", after: [], covers: ["R1"], commands: ["test -f cards/a.txt"] }] }),
      requirements: "## Требования\n### R1 Список открывается\nПроверка — открыть окно\nОжидается — виден список\nДоказательство — окно\n",
      live: async job => {
        const bound = t.port.get<{ head: string }>("SELECT head FROM live_run");
        expect(bound).toEqual({ head: await sandbox.git(repo, "rev-parse", todo.run().branch) });
        const started = t.h.fake.calls.filter(call => call.method === "threads.spawn").at(-1)?.args as { prompt: string };
        expect(started.prompt).toContain("затем wait");
        expect(started.prompt).toContain("Список открывается");
        expect(started.prompt).not.toContain("Сделано");
        await todo.reload();
        const tool = await t.h.callTool("imperium_live", { action: "wait", head: bound!.head }, job.thread, "bbp1");
        expect(JSON.parse(tool.content[0]!.text)).toEqual({ ok: false, reason: "not_started" });
        const reported = await t.h.callTool("imperium_result_report", { scope: { task: job.task }, payload: { result: "inconclusive",
          live: [{ id: "R1", state: "unchecked", reason: "Браузер недоступен" }] } }, job.thread, "bbp1");
        expect(JSON.parse(reported.content[0]!.text)).toMatchObject({ status: "ok" });
      },
    });
    await todo.until("итог с живой приёмкой", () => todo.run().wait_reason === "result_ready");
    expect(t.port.all("SELECT c.step,c.role,count(a.id) AS attempts FROM pipeline_card c JOIN execution_attempt a ON a.task_id=c.task_id WHERE c.step=-2 GROUP BY c.task_id"))
      .toEqual([{ step: -2, role: "imperium-acceptor", attempts: 1 }]);
    expect(await sandbox.git(repo, "show", `${todo.run().branch}:docs/imperium/${todo.run().campaign_id}/RESULT.md`)).toContain("Браузер недоступен");
  }, 210_000);

  it("«Разработка»: от заявки до итога с возвратами, конфликтом, ожиданием владельца и тремя перезагрузками", async () => {
    const w = await world();
    const { t, repo, base, sandbox } = w;
    await handToWork(w);
    const todo = stage(w);
    const accepted = (key: string) => todo.planned(key)?.phase === "accepted";

    expect((await t.h.rpc["export.make"]!({ scope: "request", id: todo.run().campaign_id }, { experimental_caller: { kind: "client" } }) as { ok: boolean; value: { content: string } })).toMatchObject({ ok: true, value: { skipped: [] } });
    // Перезагрузка 1: план принят, исполнение ещё не пущено.
    await todo.until("план принят", () => todo.cards().some((one) => one.stage_key === "dev-plan" && one.kind === "work" && one.phase === "accepted"));
    await todo.reload();
    // Перезагрузка 2: треды первой волны идут.
    await vi.waitFor(async () => {
      await t.imperium.tick();
      expect(todo.threads().filter((job) => job.stage === "dev-build").length).toBeGreaterThan(0);
    }, { timeout: 15_000, interval: 100 });
    await todo.reload();
    // Перезагрузка 3: часть влита, конфликт ещё разбирается.
    await todo.until("конфликт слияния", () => todo.cards().some((one) => one.kind === "conflict"));
    await todo.reload();

    // Всё, кроме исчерпавшей возвраты, принято; ждёт только она.
    await todo.until("ждёт только z", () => todo.run().wait_reason === "cards_waiting");
    expect(KEYS.filter((key) => !accepted(key)), todo.dump()).toEqual(["z"]);
    expect(todo.planned("z")).toMatchObject({ returns: 3, wait_reason: "returns_exceeded" });

    const waitingFile = (await t.h.rpc["export.make"]!({ scope: "request", id: todo.run().campaign_id }, { experimental_caller: { kind: "client" } }) as { ok: boolean; value: { content: string } });
    expect(waitingFile).toMatchObject({ ok: true });
    expect(JSON.parse(waitingFile.value.content).requests[0].cards).toEqual(expect.arrayContaining([
      expect.objectContaining({ wait: "returns_exceeded", returns: 3 }),
    ]));
    // Владелец отвечает на вопрос карточки замечанием (`pipeline.run.repeat`, contract.md «Ответ на вопрос карточки»).
    const waiting = todo.planned("z")!;
    todo.answer();
    // `expectedRev` ответа по карточке — `Card.rev` из `view.run`: ревизия записи карточки, растущая и со сменой вопроса.
    const rev = t.port.get<{ rev: number }>("SELECT rev FROM pipeline_card WHERE task_id = ?", [waiting.task_id])!.rev;
    expect(await owner(w, "pipeline.run.repeat", { card_id: waiting.task_id, note: "Принимай как есть" }, todo.run().campaign_id, rev)).toMatchObject({ status: "ok" });
    await todo.until("итог у владельца", () => todo.run().wait_reason === "result_ready");

    // Порядок по зависимостям и пределы мест.
    expect(todo.early).toEqual([]);
    expect([todo.waves.authors.peak, todo.waves.reviewers.peak]).toEqual([AUTHORS, REVIEWERS]);
    // Дублей нет: по одной карточке на ключ, у каждого треда своя попытка, проверяющая работа пускалась один раз.
    expect(todo.cards().filter((one) => one.kind === "work" && one.plan_key !== null).map((one) => one.plan_key).sort()).toEqual([...KEYS].sort());
    expect(todo.cards().filter((one) => one.kind === "conflict")).toHaveLength(1);
    // Сверх тредов карточек — только главный тред заявки, один на все перезагрузки.
    expect(t.h.fake.calls.filter((call) => call.method === "threads.spawn")).toHaveLength(todo.played.length + 1);
    // Дважды пускалась ровно одна: та, что вернули за дописанное после вердикта.
    expect(t.port.all("SELECT a.task_id FROM execution_attempt a JOIN pipeline_card c ON c.task_id = a.task_id AND c.kind = 'verify' GROUP BY a.task_id HAVING count(*) > 1"))
      .toEqual(t.port.all("SELECT task_id FROM pipeline_card WHERE kind = 'verify' AND return_cause_json LIKE '%tester_scope%'"));
    expect(t.port.all("SELECT task_id FROM pipeline_card WHERE kind = 'verify' AND return_cause_json LIKE '%tester_scope%'")).toHaveLength(1);
    // Вливается проверенная вершина: последние команды карточки шли на ней.
    expect(t.port.all(`SELECT c.plan_key FROM pipeline_card c WHERE c.kind = 'work' AND c.plan_key IS NOT NULL AND c.head_commit IS NOT
      (SELECT commit_sha FROM pipeline_check k WHERE k.task_id = c.task_id AND k.round = c.round ORDER BY k.step DESC LIMIT 1)`)).toEqual([]);
    // Вершина `y` сама не влилась — она вошла вместе с карточкой конфликта, заведённой от неё.
    for (const one of todo.cards().filter((card) => (card.kind === "work" && card.plan_key !== null) || card.kind === "conflict")) {
      await sandbox.git(repo, "merge-base", "--is-ancestor", one.head_commit!, todo.run().branch);
    }

    // Итог: ветка заявки содержит всё; владелец вливает её в `main`.
    const view = await t.h.rpc["view.run"]!({ runId: todo.run().campaign_id }, { experimental_caller: { kind: "client" } }) as { value: { run: { resultHead: string } } };
    const done = await owner(w, "pipeline.run.accept", { merge: true, shown_head: view.value.run.resultHead }, todo.run().campaign_id, t.port.get<{ rev: number }>("SELECT rev FROM pipeline_run")!.rev);
    expect(done).toMatchObject({ status: "ok", result: { result: "merged" } });
    expect((await t.h.rpc["export.make"]!({ scope: "request", id: todo.run().campaign_id }, { experimental_caller: { kind: "client" } }) as { ok: boolean; value: { content: string } })).toMatchObject({ ok: true, value: { skipped: [] } });
    expect(todo.run().state).toBe("done");
    for (const key of KEYS) expect(await sandbox.git(repo, "show", `main:cards/${key}.txt`), key).toContain(`${key}, круг`);
    expect(await sandbox.git(repo, "show", "main:shared.txt")).toBe("из x\nиз y");
    expect(await sandbox.git(repo, "show", "main:tests/d_test.txt")).toBe("тест d");
    expect(await sandbox.git(repo, "merge-base", base, "main")).toBe(base);
    // Изменения ревьюера и продуктовый файл тестировщика в работу не вошли.
    expect(todo.refusals).toEqual(["not_ready: copy_unread", "tester_scope: server.txt"]);
    const files = (await sandbox.git(repo, "ls-tree", "-r", "--name-only", "main")).split("\n");
    // Папки редактора в проекте не было: в работу она не вошла, а итог её называет.
    expect(files.filter((file) => file.startsWith(".zed/"))).toEqual([]);
    expect(await sandbox.git(repo, "show", `main:docs/imperium/${todo.run().campaign_id}/RESULT.md`)).toMatch(/## Служебное машины, не взятое в ветку\n\n- .+ \(№\d+\): \.zed\//);
    expect(files.filter((file) => file === "server.txt" || file === "e-merge-review.md" || file === "late.txt")).toEqual([]);
    // Дописанное после вердикта не пропало молча: проверка вернулась тестировщику с причиной и прошла заново.
    const redone = t.port.all<{ comment: string }>("SELECT json_extract(payload_json, '$.comment') AS comment FROM event WHERE action = 'review.reject' AND result = 'ok' AND payload_json LIKE '%late.txt%'");
    expect(redone).toHaveLength(1);
    expect(redone[0]!.comment).toContain("Вердикт не засчитан");
    const prompts = t.h.fake.calls.filter((call) => call.method === "threads.spawn").map((call) => JSON.stringify(call.args));
    expect(prompts.filter((args) => args.includes("## Почему вернули — проверка изменила не только тесты"))).toHaveLength(1);
  }, 540_000);
});

it("знакомство публикует настоящие профили и запускает первый тред разметки", async () => {
  let tick: (() => Promise<void>) | undefined;
  const pipeline = createPipelineSection(step => { tick = step; return () => { tick = undefined; }; });
  const { t, base } = await world(undefined, pipeline);
  await vi.waitFor(() => expect(nodeIdentity.diagnostics().admitted).toBe(true));
  await vi.waitFor(() => expect(t.port.all("SELECT 1 FROM host_environment")).toHaveLength(1));
  await vi.waitFor(() => expect(t.port.all("SELECT 1 FROM pipeline WHERE id = 'existing-project'")).toHaveLength(1));
  const owner = { kind: "user", id: "owner", via: "ui", assurance: "A2" } as const;
  const catalog = { models: MODELS.map(modelId => ({ providerId: "claude-code", modelId })), unreadable: [] };
  const entry = createIntroductionStart(t.imperium.status().boot_id, () => catalog);
  const scope = { project: "p1" };
  const created = t.storage().uow.run(tx => {
    tx.run("INSERT INTO project (id, name, created_at, updated_at, created_by) VALUES ('p1', 'web', 1, 1, 'seed')");
    tx.run("INSERT INTO project_binding (id, project_id, node_id, bb_project_id, state, created_at, updated_at, created_by) VALUES ('b1', 'p1', ?, 'bbp1', 'active', 1, 1, 'seed')", [t.nodeId]);
    journal(tx, "ev-bind-b1", "project.bind", [{ type: "project_binding", id: "b1", rev: 1 }]);
    for (const [key, value] of [["launch.allowed_projects", ["bbp1"]], ["launch.attested_providers", ["claude-code"]]] as const) {
      tx.run("INSERT INTO meta (key, value, created_at, updated_at, created_by) VALUES (?, ?, 1, 1, 'seed')", [key, JSON.stringify(value)]);
    }
    const now = Date.now();
    const context: OperationContext = {
      tx, actor: owner, now, newId: imperiumParts.newId!, attemptId: undefined, checkRev: () => undefined,
      envelope: { ...t.envelope("project.introduce", {}, { scope }), actor: owner },
    };
    return runInContext(context, () => entry.start(tx, { projectId: "p1", bindingId: "b1", now, owner: "owner", map: true, review: true,
      inventory: { commit: base, dirty: false, files: [{ path: "README.txt", bytes: 13, lines: 1, kind: "text" }] },
    }));
  });
  expect(created.ok).toBe(true);
  const pair = { role: "imperium-introduction", model: { provider_id: "claude-code", model_id: "claude-sonnet-5-5" } };
  const sonnet = readPipelineProfile(t.port, pair, "h1");
  expect(sonnet).toBeDefined();
  expect(readPipelineProfile(t.port, { ...pair, model: { provider_id: "claude-code", model_id: "claude-opus-5-5" } }, "h1")).toBeDefined();
  await vi.waitFor(async () => {
    await tick?.();
    await t.imperium.tick();
    expect(t.port.get(`SELECT a.profile_revision_id AS profile, e.thread_id AS thread FROM pipeline_card c
      JOIN task t ON t.id = c.task_id JOIN assignment a ON a.id = t.current_assignment_id
      JOIN execution_attempt e ON e.id = t.current_attempt_id WHERE c.stage_key = 'ex-split'`), JSON.stringify({
        run: t.port.all("SELECT state,wait_reason,wait_params_json,main_thread FROM pipeline_run"),
        outbox: t.port.all("SELECT kind,state,last_error FROM outbox"),
        cards: t.port.all("SELECT stage_key,wait_reason,wait_params_json FROM pipeline_card"),
        commands: t.port.all("SELECT name, json_extract(outcome_json, '$.result.error') AS error FROM command_log ORDER BY rowid DESC LIMIT 8"),
        tasks: t.port.all("SELECT phase,availability,current_assignment_id,current_attempt_id FROM task"),
      })).toEqual({ profile: sonnet, thread: expect.any(String) });
  }, { timeout: 10_000 });
  const launched = t.h.fake.calls.find(call => call.method === "threads.spawn" && (call.args as { prompt: string }).prompt.startsWith("# Поручение: Разметка"));
  expect(launched?.args).toMatchObject({ model: "claude-sonnet-5-5", projectId: "bbp1" });
}, 20_000);
