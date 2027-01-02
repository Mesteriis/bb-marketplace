// К8 (T1575, contract.md, стыки 1 и 13): надзор за тредами карточек через настоящий корень — сбой, молчание, проверяющий
// без вердикта, запрос разрешения и перезапуск BB посреди. Ядро, право, хранилище и git настоящие; двойники — BB и
// криптография владельца. Время молчания не ждётся: метка начала отсчёта состаривается в базе.
import { enqueue } from "../src/core/storage/outbox.ts";
import { experimental_createHostEntryHarness } from "@get-bb/plugin-sdk/testing/host";
import { normalizeRpcJsonResult } from "@get-bb/plugin-sdk/internal/host-policy";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import entry from "../host.ts";
import type { ThreadInteraction } from "../src/adapters/bb/threads.ts";
import type { PipelineSchedule } from "../src/adapters/bb/pipeline-ticks.ts";
import { createLaunchSection, launchSection } from "../src/composition/launch.ts";
import { imperiumParts } from "../src/composition/root.ts";
import { createPipelineSection } from "../src/composition/pipeline.ts";
import { createTaskOpsSection, taskOpsSection } from "../src/composition/task-ops.ts";
import { readRequirementVerdict, requirementChecks } from "../src/core/application/requirement-verdict.ts";
import type { SqlReader } from "../src/core/storage/sql-port.ts";
import type { ReadTestRequirements } from "../src/core/ports/test-requirements.ts";
import { modelCatalog } from "../src/composition/roster.ts";
import { nodeIdentity } from "../src/composition/node-local.ts";
import { createSanitizer } from "../src/core/context/sanitizer.ts";
import type { CommandEnvelope } from "../src/core/application/envelope.ts";
import { patchRun, saveVersion, setRunState } from "../src/core/orchestration/pipeline/store.ts";
import { bindCleaner, createCleaner } from "../src/core/storage/sanitizer.ts";
import { pipelinePort } from "../src/ui/rpc/pipeline-port.ts";
import { disposeStorageHosts } from "./support/fake-storage-host.ts";
import { deferred } from "./support/deferred.ts";
import { createSandbox, type Sandbox } from "./support/p3c-repo-facts.ts";
import { booted, seed, unloadWorlds } from "./support/root-world.ts";

const MODELS = ["claude-sonnet-5-5", "claude-opus-5-5", "claude-haiku-5-5"];
const SONNET = { provider_id: "claude-code", model_id: MODELS[0]! };
/** Проверяющий обязан быть другой моделью, чем автор. */
const OPUS = { provider_id: "claude-code", model_id: MODELS[1]! };
const STAGE = {
  key: "need", title: "Требования", kind: "agent" as const, roles: [{ role: "imperium-developer", model: SONNET }], permissionMode: "full" as const,
  parallel: 1, verify: [] as { kind: "agent"; role: string; model: typeof SONNET }[], waitOwner: false, returns: 3, cardMinutes: 60,
};
const REVIEWED = { ...STAGE, verify: [{ kind: "agent" as const, role: "imperium-reviewer", model: OPUS }] };

let s: Sandbox | undefined;
/** Что случится, когда шаг конвейера в следующий раз откроет ветку заявки — то есть перед самым пуском карточки. */
let beforeLaunch: (() => unknown) | undefined;
let beforeBranchReply: (() => Promise<void>) | undefined;
let mergeRefusal: (() => string) | undefined;
afterAll(() => disposeStorageHosts());
afterEach(async () => {
  await unloadWorlds();
  beforeLaunch = undefined;
  beforeBranchReply = undefined;
  mergeRefusal = undefined;
  s?.close();
  vi.unstubAllEnvs();
});

/** Заявка «Отдана в работу», первая карточка пущена и тред её есть. */
/** `backlog` — заявка заведена и лежит в бэклоге: в работу её отдаёт сам тест (`start`). */
async function started(stage: Omit<typeof STAGE, "permissionMode"> & { permissionMode: "full" | "accept-edits" } = STAGE, before: (t: Awaited<ReturnType<typeof booted>>) => void = () => undefined, backlog = false,
  decision?: "new-project", testRequirements?: ReadTestRequirements<SqlReader>, schedule?: PipelineSchedule) {
  s = createSandbox();
  const sandbox = s;
  const ordinaryRepo = await sandbox.repo("web");
  sandbox.write(join(ordinaryRepo, "README.txt"), "проект\n");
  await sandbox.commit(ordinaryRepo, "начало");
  const repo = decision === "new-project" ? sandbox.path("Идеи") : ordinaryRepo;
  const data = sandbox.path("data");
  mkdirSync(data);
  vi.stubEnv("HOME", sandbox.path());
  const harness = experimental_createHostEntryHarness(entry, { experimental_paths: { dataDir: data, tempDir: sandbox.path() } });
  const card = sandbox.path("card");
  const listed = [{ id: "bbp1", name: "web", sources: [{ id: "src", type: "local_path", hostId: "h1", path: ordinaryRepo, isDefault: true }] }];
  const authorModel = stage.roles[0]?.model ?? SONNET;
  const providerId = authorModel.provider_id;
  const allModels = providerId === "codex" ? ["c1", "c2"] : MODELS;
  let models: readonly string[] | null = allModels;
  const participants = imperiumParts.participants.map((part) => {
    if (schedule !== undefined && part.section === "pipeline") return createPipelineSection(schedule);
    if (part === launchSection) return createLaunchSection(testRequirements);
    if (part === taskOpsSection) return createTaskOpsSection(testRequirements);
    return part;
  });
  const t = await booted(undefined, undefined, undefined, {
    ...(testRequirements === undefined && schedule === undefined ? {} : { parts: { participants } }),
    hosts: { experimental_client: () => ({ call: async (method: string, input: unknown) => {
      if (method === "openRequestBranch") {
        const happens = beforeLaunch;
        const reply = beforeBranchReply;
        beforeLaunch = undefined;
        beforeBranchReply = undefined;
        await happens?.();
        const opened = await harness.experimental_call(method as never, input as never);
        await reply?.();
        return opened;
      }
      if (method === "mergeIntoRequestBranch" && mergeRefusal !== undefined) return { ok: false, reason: mergeRefusal() };
      return harness.experimental_call(method as never, input as never);
    } }) },
    primaryHostId: "h1",
    projects: {
      list: async () => listed,
      get: async ({ projectId }: { projectId: string }) => listed.find((project) => project.id === projectId),
      create: async ({ name, source }: { name: string; source: { type: string; hostId: string; path: string } }) => {
        const project = { id: "bb-ideas", name, sources: [{ id: "ideas-src", ...source, isDefault: true }] };
        listed.push(project);
        return project;
      },
    },
    environments: { get: async ({ environmentId }: { environmentId: string }) => environmentId === "env-retry"
      ? { hostId: "h1", path: sandbox.path("retry-card"), branchName: "card/retry" }
      : { hostId: "h1", path: card, branchName: "card/need" } },
    // Предпроверке пуска проверяющего нужна и его модель.
    providers: { list: async () => [{ id: providerId, available: true }], models: async () => ({ models: allModels.map((model) => ({ model })), modelLoadError: null }) },
    executionOptions: async () => ({
      providers: [{ id: providerId, available: true }], modelLoadError: models === null ? { code: "unavailable" } : null,
      models: (models ?? []).map((model) => ({ id: model, model })),
    }),
  });
  await vi.waitFor(() => expect(nodeIdentity.diagnostics().admitted).toBe(true));
  seed(t);
  if (decision === "new-project") {
    await t.h.storageHost.settings.experimental_set({ ideasDirectory: repo });
    // У двойника владелец заранее разрешил пуски в создаваемом проекте BB.
    t.port.run("UPDATE meta SET value = '[\"bb-ideas\"]' WHERE key = 'launch.allowed_projects'");
  }
  await vi.waitFor(() => expect(t.port.all("SELECT 1 FROM host_environment")).toHaveLength(1));
  await vi.waitFor(() => expect(t.port.all("SELECT 1 FROM agent_role WHERE id = 'imperium-reviewer'")).toHaveLength(1), { timeout: 5000 });
  const owner = async (name: string, payload: unknown, over: Partial<CommandEnvelope> = {}) => {
    const body = t.envelope(name, payload, over);
    return modelCatalog.execute(body, t.signed(body));
  };
  const publish = async (name: string, role: string, tools: string[], model = SONNET) => {
    const made = await owner("profile.create", { name, role_id: role, model, tools, host_id: "h1" }, { scope: {} });
    expect(made).toMatchObject({ status: "ok" });
    const [profile, revision] = made.entity_refs;
    const ids = { profile_id: profile!.id, revision_id: revision!.id };
    const asked = await owner("profile.publish", ids, { scope: {}, expected_rev: 1 });
    const params = (asked.error?.params ?? {}) as { content_hash: string; widened_json: string };
    expect(await owner("profile.publish", { ...ids, grant: { content_hash: params.content_hash, widened: JSON.parse(params.widened_json) as string[] } }, { scope: {}, expected_rev: 1 }))
      .toMatchObject({ status: "ok" });
  };
  await publish("Разработчик", "imperium-developer", ["result.report", "task.transition"], authorModel);
  if (stage.verify.length > 0) {
    const tools = backlog ? ["result.report", "task.transition"] : ["review.verify", "result.report", "task.transition"];
    await publish("Проверяющий", stage.verify[0]!.role, tools, stage.verify[0]!.model);
  }
  const definition = { stages: [stage, { key: "own", title: "Приёмка", kind: "owner" as const, ...(decision === undefined ? {} : { decision }) }],
    limits: { cards: 10, runHours: 12 } };
  expect(t.storage().uow.run((tx) => saveVersion(tx, { id: "short", name: "Короткий", definition, base_version: 0 }, { actor: "owner", now: 1 })))
    .toEqual(expect.objectContaining({ ok: true, value: expect.objectContaining({ ok: true }) }));
  before(t);
  const scopeForCreate = decision === "new-project" ? {} : { project: "p1" };
  const body = t.envelope("pipeline.run.create", { pipeline_id: "short", title: "Список дел", text: "Сделать список дел", start: !backlog }, { scope: scopeForCreate });
  const { command_id, scope, payload, correlation_id } = body;
  const created = await t.h.rpc["pipeline.run.create"]!({ command_id, scope, payload, correlation_id, owner_proof: t.proof(body) }, { experimental_caller: { kind: "client" } });
  expect(created, JSON.stringify(created)).toMatchObject({ status: "ok" });

  const run = () => t.port.get<{ state: string; wait_reason: string | null; branch: string }>("SELECT state, wait_reason, branch FROM pipeline_run")!;
  /** Видимая карточка стадии: вопрос и отметки круга. */
  const shown = () => t.port.get<{ task_id: string; wait_reason: string | null; wait_params_json: string | null; reminded_round: number | null; relaunched_round: number | null }>(
    "SELECT task_id, wait_reason, wait_params_json, reminded_round, relaunched_round FROM pipeline_card WHERE kind = 'work'")!;
  const attempts = (kind: "work" | "verify" = "work") => t.port.all<{ thread_id: string | null; execution_state: string }>(
    "SELECT a.thread_id, a.execution_state FROM execution_attempt a JOIN pipeline_card c ON c.task_id = a.task_id WHERE c.kind = ? ORDER BY a.attempt_no", [kind]);
  /** Такт конвейера будит событие треда; ждём, пока станет по ожидаемому. */
  const passes = async (threadId: string, check: () => void | Promise<void>) => {
    await vi.waitFor(async () => {
      await t.imperium.tick();
      await t.h.idle(threadId);
      await check();
    }, { timeout: 20_000, interval: 300 });
  };
  /** Тред с номером `no` (с нуля) у карточки: ждём пуска и подтверждаем, что ход идёт. */
  const launched = async (no: number, kind: "work" | "verify" = "work") => {
    await vi.waitFor(async () => {
      await t.imperium.tick();
      expect(attempts(kind)[no]?.thread_id, `Пуск №${no + 1}`).toBeTruthy();
    }, { timeout: 20_000, interval: 300 });
    const threadId = attempts(kind)[no]!.thread_id!;
    t.h.fake.controls.activateThread(threadId);
    return threadId;
  };
  /** Отсчёт молчания уехал на два часа назад. */
  const age = () => t.port.run("UPDATE meta SET value = CAST(CAST(value AS INTEGER) - 7200000 AS TEXT) WHERE key LIKE 'watch:idle:%' OR key LIKE 'watch:manual-delivered:%'");
  /** Замеченные сбои, ждущие конца паузы. */
  const failing = () => t.port.all("SELECT 1 FROM meta WHERE key LIKE 'watch:failed:%'");
  /** Пауза перед перепуском прошла. */
  const wait = () => t.port.run("UPDATE meta SET value = CAST(CAST(value AS INTEGER) - 3600000 AS TEXT) WHERE key LIKE 'watch:failed:%'");
  const counted = () => t.port.all("SELECT 1 FROM meta WHERE key LIKE 'watch:idle:%'");
  /** Треды, которым хост получил команду остановки. */
  const stopped = () => t.h.fake.calls.filter((call) => call.method === "threads.stop").map((call) => (call.args as { threadId: string }).threadId);
  const reminders = (threadId: string) => t.h.fake.controls.sentMessages(threadId).filter((text) => text.startsWith("Империум:"));
  /** Тред удалён — его событий не будет: проход будит изменение заявки. */
  const nudge = () => t.port.run("UPDATE pipeline_run SET seq = seq + 1");
  const campaign = () => t.port.get<{ campaign_id: string }>("SELECT campaign_id FROM pipeline_run")!.campaign_id;
  /** «Отдать в работу» из окна; `commandId` — повтор той же команды. */
  const start = async (payload: Record<string, unknown> = {}, commandId?: string) => {
    const { rev } = t.port.get<{ rev: number }>("SELECT rev FROM pipeline_run")!;
    const body = t.envelope("pipeline.run.start", payload, { scope: { campaign: campaign() }, expected_rev: rev, ...(commandId === undefined ? {} : { command_id: commandId }) });
    const { command_id: id, scope: on, correlation_id: trace, expected_rev } = body;
    return t.h.rpc["pipeline.run.start"]!({ command_id: id, scope: on, payload, correlation_id: trace, expected_rev, owner_proof: t.proof(body) }, { experimental_caller: { kind: "client" } });
  };
  return { t, sandbox, repo, card, run, shown, attempts, passes, launched, age, counted, reminders, stopped, failing, wait, campaign, nudge, start, setModels: (next: readonly string[] | null) => { models = next; } };
}

function approvalAt(threadId: string, id: string) {
  return { id, threadId, status: "pending", createdAt: 1, expiresAt: null as number | null,
    payload: { kind: "approval", availableDecisions: ["deny"], reason: "Нужен доступ", subject: { kind: "command", command: "npm test", cwd: null } } };
}

function cardPanel(w: Awaited<ReturnType<typeof started>>) {
  const runId = w.campaign();
  const cardId = w.shown().task_id;
  const call = (name: string, body: object) => w.t.h.rpc[name]!(body, { experimental_caller: { kind: "client" } });
  return {
    view: (checking?: string[]) => call("view.card_interactions", { runId, cardId, checking }),
    answer: (interactionId: string) => call("pipeline.run.answer_interaction", {
      scope: { campaign: runId }, expected_rev: w.t.port.get<{ rev: number }>("SELECT rev FROM pipeline_card WHERE task_id = ?", [cardId])!.rev,
      payload: { card_id: cardId, interaction_id: interactionId, response: { kind: "approval", decision: "deny" } },
    }),
  };
}

it("готовый профиль проверяющего не заменяет проверку каталога перед пуском", async () => {
  const w = await started({
    ...REVIEWED,
    roles: [{ role: "imperium-developer", model: { provider_id: "codex", model_id: "c1" } }],
    verify: [{ kind: "agent", role: "imperium-reviewer", model: { provider_id: "codex", model_id: "c2" } }],
  }, undefined, true);
  w.t.port.run("UPDATE meta SET value = '[\"codex\"]' WHERE key = 'launch.attested_providers'");
  expect(w.t.port.all(
    "SELECT s.model_id AS model FROM agent_profile_revision_source s JOIN agent_profile_revision r ON r.id = s.revision_id WHERE r.state = 'published' AND s.role_id = 'imperium-reviewer' AND s.tools_json = '[\"result.report\",\"task.transition\"]'",
  )).toEqual([{ model: "c2" }]);
  w.setModels(["c1"]);
  expect(await w.start()).toMatchObject({
    status: "rejected", error: { code: "profile_unavailable", params: { role: "imperium-reviewer", model: "c2" } },
  });
  expect(w.run().state).toBe("backlog");
  expect(w.t.h.fake.calls.filter(call => call.method === "threads.spawn")).toEqual([]);
  w.setModels(null);
  expect(await w.start()).toMatchObject({
    status: "rejected", error: { code: "catalog_unavailable", retryable: true },
  });
  expect(w.t.h.fake.calls.filter(call => call.method === "threads.spawn")).toEqual([]);
  w.setModels(["c1", "c2"]);
  expect(await w.start()).toMatchObject({ status: "ok" });
}, 90_000);

it("пуск заявки проверяет сохранённый допуск всех её поставщиков", async () => {
  const w = await started(REVIEWED, undefined, true);
  w.t.port.run("INSERT INTO meta (key, value, created_at, updated_at, created_by) VALUES ('launch.attested_providers', '[\"codex\"]', 1, 1, 'seed') ON CONFLICT (key) DO UPDATE SET value = excluded.value");
  expect(await w.start()).toMatchObject({
    status: "rejected", error: { code: "executor_not_attested", params: { provider: "claude-code", list_empty: false } },
  });
  expect(w.run().state).toBe("backlog");
  expect(w.t.h.fake.calls.filter(call => call.method === "threads.spawn")).toEqual([]);
}, 90_000);

describe("надзор за тредами через настоящий корень", () => {
  it("выгруженный проход не записывает окружение из задержанного чтения треда", async () => {
    let tick!: () => Promise<void>;
    const w = await started(STAGE, undefined, false, undefined, undefined, (step, look) => {
      tick = step;
      const timer = setInterval(look, 1000);
      return () => clearInterval(timer);
    });
    const id = await w.launched(0);
    const key = "pipeline:env:" + id;
    await tick();
    w.t.port.run("DELETE FROM meta WHERE key = ?", [key]);
    w.t.h.faults.environmentOf = (thread) => thread === id ? "env-late" : "env1";
    const sdk = w.t.h.fake.sdk.threads;
    const read = sdk.get.bind(sdk);
    const entered = deferred<void>();
    const reply = deferred<void>();
    const delayed = vi.spyOn(sdk, "get").mockImplementation(async (args) => {
      if (args.threadId === id) {
        entered.resolve();
        await reply.promise;
      }
      return read(args);
    });
    const prior = tick();
    try {
      await entered.promise;
      const unloaded = w.t.h.unload();
      reply.resolve();
      await Promise.all([unloaded, prior]);
      expect(w.t.port.get("SELECT value FROM meta WHERE key = ?", [key])).toBeUndefined();
    } finally {
      reply.resolve();
      delayed.mockRestore();
      await prior;
    }
  }, 30_000);

  it("тред упал — перепуски после пауз, затем вопрос thread_failed; перезапуск BB пуска не добавляет", async () => {
    const w = await started();
    let thread = await w.launched(0);
    for (const no of [1, 2, 3]) {
      w.t.h.faults.errored = thread;
      // Сбой замечен: пуска ещё нет, пока не прошла пауза.
      await w.passes(thread, () => expect(w.failing()).toHaveLength(1));
      expect(w.attempts()).toHaveLength(no);
      w.wait();
      await w.passes(thread, () => expect(w.attempts()).toHaveLength(no + 1));
      await vi.waitFor(() => expect(w.stopped()).toContain(thread));
      delete w.t.h.faults.errored;
      w.t.h.fake.controls.confirmStop(thread);
      const next = await w.launched(no);
      expect(next).not.toBe(thread);
      thread = next;
    }
    w.t.h.faults.errored = thread;
    await w.passes(thread, () => expect(w.shown().wait_reason).toBe("thread_failed"));
    await w.t.reload("threads");
    await w.passes(thread, () => expect(w.shown().wait_reason).toBe("thread_failed"));
    expect(w.attempts()).toHaveLength(4);
    await w.passes(thread, () => expect(w.run()).toMatchObject({ state: "waiting_owner", wait_reason: "cards_waiting" }));
  }, 120_000);

  it("после перезапуска сохраняет срок запрета при временном лимите", async () => {
    const w = await started();
    const thread = await w.launched(0);
    w.t.h.faults.errored = thread;
    w.t.h.faults.rateLimit = { thread, resetAt: 4_000_000_000_000 };
    const recovery = () => w.t.port.get<{ value: string }>("SELECT value FROM meta WHERE key LIKE 'watch:limit:%:claude-code'");
    await w.passes(thread, () => expect(w.attempts().map((one) => one.execution_state)).toEqual(["failed_infra", "queued"]));
    expect(JSON.parse(recovery()!.value)).toMatchObject({ until: 4_000_000_000_000, failures: 1 });
    expect(w.shown().wait_reason).toBeNull();

    await w.t.reload("threads");
    await w.passes(thread, () => expect(w.attempts().map((one) => one.thread_id)).toEqual([thread, null]));
    expect(JSON.parse(recovery()!.value)).toMatchObject({ until: 4_000_000_000_000, failures: 1 });
    w.t.port.run("UPDATE meta SET value = json_set(value, '$.until', 1) WHERE key LIKE 'watch:limit:%:claude-code'");
    const next = await w.launched(1);
    expect(next).not.toBe(thread);
    expect(w.attempts()).toHaveLength(2);

    await w.sandbox.git(w.repo, "worktree", "add", "-q", "-b", "card/need", w.card, w.run().branch);
    w.sandbox.write(join(w.card, "need.md"), "требования\n");
    const executor = (name: string, payload: unknown) =>
      w.t.application().execute(w.t.envelope(name, payload, { scope: { task: w.shown().task_id } }), w.t.tool(next));
    expect(executor("result.report", { result: "pass", summary: "Сделано" })).toMatchObject({ status: "ok" });
    expect(executor("task.transition", { to: "review" })).toMatchObject({ status: "ok" });
    expect(JSON.parse(recovery()!.value)).toMatchObject({ failures: 0 });
  }, 90_000);

  it("молчание — одно напоминание, затем вопрос silent с последним ответом; перезапуск BB не напоминает второй раз", async () => {
    const w = await started();
    const thread = await w.launched(0);
    w.t.h.faults.said = "Жду сборку";
    w.t.h.fake.controls.confirmStop(thread);
    await w.passes(thread, () => expect(w.counted()).toHaveLength(1));
    await w.passes(thread, () => expect(w.reminders(thread)).toHaveLength(1));
    await w.passes(thread, () => expect(w.t.port.all("SELECT 1 FROM meta WHERE key LIKE 'watch:manual-delivered:%'")).toHaveLength(1));
    await w.t.reload("threads");
    await w.passes(thread, () => expect(w.counted()).toHaveLength(1));
    expect(w.shown().wait_reason).toBeNull();
    w.age();
    await w.passes(thread, () => expect(w.shown().wait_reason).toBe("silent"));
    expect(JSON.parse(w.shown().wait_params_json!)).toEqual({ text: "Жду сборку" });
    expect(w.reminders(thread)).toHaveLength(1);
    await w.passes(thread, () => expect(w.run()).toMatchObject({ state: "waiting_owner", wait_reason: "cards_waiting" }));
    // Ответили в треде — вопрос снимается сам, отсчёт с начала.
    w.t.h.fake.controls.activateThread(thread);
    await w.passes(thread, () => expect(w.shown().wait_reason).toBeNull());
    expect(w.run()).toMatchObject({ state: "running", wait_reason: null });
    expect(w.shown().reminded_round).toBeNull();
    expect(w.counted()).toHaveLength(0);
  }, 90_000);

  it("после ответа на silent в тред уходит только замечание владельца", async () => {
    const w = await started();
    const thread = await w.launched(0);
    const task = w.shown().task_id;
    w.t.port.run("UPDATE pipeline_card SET asked_round = 1, wait_reason = 'silent', wait_params_json = '{}', wait_since = ? WHERE task_id = ?", [Date.now() + 60_000, task]);
    w.t.h.fake.controls.confirmStop(thread);
    const rev = w.t.port.get<{ rev: number }>("SELECT rev FROM pipeline_card WHERE task_id = ?", [task])!.rev;
    const body = w.t.envelope("pipeline.run.repeat", { card_id: task, note: "Проверь сборку" }, { scope: { project: "p1", campaign: w.campaign() }, expected_rev: rev });
    const { command_id, scope, payload, correlation_id, expected_rev } = body;
    expect(await w.t.h.rpc["pipeline.run.repeat"]!({ command_id, scope, payload, correlation_id, expected_rev, owner_proof: w.t.proof(body) }, { experimental_caller: { kind: "client" } }))
      .toMatchObject({ status: "ok" });
    await w.passes(thread, () => expect(w.shown().reminded_round).toBe(1));
    expect(w.t.port.all<{ text: string }>("SELECT json_extract(payload_json, '$.text') AS text FROM outbox WHERE kind = 'thread.send'")).toEqual([
      { text: "Замечание владельца: Проверь сборку" },
    ]);
  }, 90_000);

  it("запрос разрешения — permission_pending за один такт; ответили в треде — вопрос снят сам", async () => {
    const w = await started();
    const thread = await w.launched(0);
    w.t.h.faults.asking = thread;
    await w.passes(thread, () => expect(w.shown().wait_reason).toBe("permission_pending"));
    // Других работ у заявки нет: она ждёт только эту карточку и, когда вопрос снят, идёт дальше.
    await w.passes(thread, () => expect(w.run()).toMatchObject({ state: "waiting_owner", wait_reason: "cards_waiting" }));
    delete w.t.h.faults.asking;
    await w.passes(thread, () => expect(w.shown().wait_reason).toBeNull());
    expect(w.run()).toMatchObject({ state: "running", wait_reason: null });
    expect(w.attempts()).toHaveLength(1);
  }, 90_000);

  it("отвечает в текущий тред карточки, повтор не отправляет", async () => {
    const w = await started();
    const thread = await w.launched(0);
    // Форма строки BB 0.52 после чтения SDK. Значения и текст синтетические.
    const hex = "0123456789abcdef0123456789abcdef";
    const questionId = "toolu_0123456789abcdef0123456789abcdef:question-1";
    const optionId = "toolu_0123456789abcdef0123456789abcdef:question-1:option-1";
    const provider = {
      threadId: thread, status: "pending" as ThreadInteraction["status"], expiresAt: null, resolution: null,
      resolvedAt: null, statusReason: null, providerId: "claude-code", providerThreadId: "session-1", turnId: "turn-1",
    };
    const question = { ...provider, id: "pint_test_question", createdAt: 1, providerRequestId: "turn-1:interaction-1", payload: {
      kind: "user_question", questions: [{ id: questionId, prompt: `Какой формат? ${hex}`, shortLabel: "Формат", required: true,
        allowFreeText: true, multiSelect: false, options: [
          { label: "JSON", value: optionId, description: `Данные ${hex}` },
          { label: "Текст", value: "toolu_0123456789abcdef0123456789abcdef:question-1:option-2", description: "Обычный текст" },
        ] }],
    } } satisfies ThreadInteraction;
    const token = "ghp_" + "A1b2C3d4".repeat(5);
    const approval = { ...provider, id: "pint_test_approval", createdAt: 2, providerRequestId: "turn-1:interaction-2", payload: {
      kind: "approval", availableDecisions: ["allow_once", "allow_for_session", "deny"],
      reason: `Проверка сборки ${token}`,
      subject: { kind: "command", command: "npm test", cwd: null, itemId: "item-1", actions: [], sessionGrant: null },
    } } satisfies ThreadInteraction;
    w.t.h.faults.interactions = (id) => id === thread ? [question, approval] : [];
    const resolve = vi.fn(() => { question.status = "resolved"; return question; });
    w.t.h.faults.resolveInteraction = resolve;
    await w.passes(thread, () => expect(w.shown().wait_reason).toBe("permission_pending"));
    bindCleaner(w.t.storage().uow, createCleaner(createSanitizer(() => [{ ref: "mcp_token", value: hex }]), () => {
      throw new Error("sensitive_payload");
    }));
    const target = { runId: w.campaign(), cardId: w.shown().task_id };
    const wire = (value: unknown) => JSON.parse(JSON.stringify(normalizeRpcJsonResult(value, error => { throw Error(error.message); })));
    const call = async (name: string, input: unknown) => wire(await w.t.h.rpc[name]!(wire(input), { experimental_caller: { kind: "client" } }));
    const port = pipelinePort({ call }, { submit: vi.fn() });
    const expectedApproval = { id: "pint_test_approval", kind: "approval", subject: "Запуск команды", decisions: ["allow_once", "deny"],
      details: ["Проверка сборки [redacted]", "npm test"] };
    await expect(port.cardInteractions!(target.runId, target.cardId)).resolves.toEqual([
      { id: "pint_test_question", kind: "user_question", questions: [{
        id: "toolu_0123456789abcdef0123456789abcdef:question-1", prompt: "Какой формат? credential_ref:mcp_token", required: true,
        allowFreeText: true, multiSelect: false, options: [
          { label: "JSON", value: "toolu_0123456789abcdef0123456789abcdef:question-1:option-1", description: "Данные credential_ref:mcp_token" },
          { label: "Текст", value: "toolu_0123456789abcdef0123456789abcdef:question-1:option-2", description: "Обычный текст" },
        ],
      }] },
      expectedApproval,
    ]);
    const answer = { scope: { campaign: target.runId }, expected_rev: w.t.port.get<{ rev: number }>("SELECT rev FROM pipeline_card WHERE task_id = ?", [target.cardId])!.rev, payload: { card_id: target.cardId,
      interaction_id: question.id, response: { kind: "user_answer" as const, answers: { [questionId]: { selected: [optionId], free_text: "Для клиента" } } } } };
    expect(await call("pipeline.run.answer_interaction", { ...answer, payload: { ...answer.payload, thread_id: "чужой" } }))
      .toEqual({ ok: false, code: "invalid_payload" });
    expect(await call("pipeline.run.answer_interaction", { ...answer, payload: { ...answer.payload, interaction_id: "чужой" } }))
      .toEqual({ ok: false, code: "interaction_not_pending" });
    expect(await call("pipeline.run.answer_interaction", { ...answer, expected_rev: 0 }))
      .toEqual({ ok: false, code: "interaction_not_pending" });
    expect(await call("pipeline.run.answer_interaction", { ...answer, payload: { ...answer.payload,
      response: { kind: "approval", decision: "allow_once" } } })).toEqual({ ok: false, code: "interaction_unsupported" });
    expect(resolve).not.toHaveBeenCalled();
    expect(await port.answerInteraction!(answer)).toEqual({ ok: true, already_answered: false });
    expect(await port.answerInteraction!(answer)).toEqual({ ok: true, already_answered: true });
    await expect(port.cardInteractions!(target.runId, target.cardId, ["pint_test_question"])).resolves.toEqual([
      expectedApproval, { id: "pint_test_question", kind: "answered" },
    ]);
    expect(resolve).toHaveBeenCalledExactlyOnceWith({ threadId: thread, interactionId: "pint_test_question",
      resolution: { kind: "user_answer", answers: { "toolu_0123456789abcdef0123456789abcdef:question-1": {
        selected: ["toolu_0123456789abcdef0123456789abcdef:question-1:option-1"], freeText: "Для клиента",
      } } } });
    const permitted = vi.fn((_args: unknown) => { approval.status = "resolved"; return approval; });
    w.t.h.faults.resolveInteraction = permitted;
    expect(await port.answerInteraction!({ ...answer, payload: {
      card_id: target.cardId, interaction_id: approval.id, response: { kind: "approval", decision: "allow_once" },
    } })).toEqual({ ok: true, already_answered: false });
    expect(permitted).toHaveBeenCalledExactlyOnceWith({ threadId: thread, interactionId: "pint_test_approval",
      resolution: { decision: "allow_once", grantedPermissions: null } });
    expect(w.t.port.all("SELECT payload_json FROM event WHERE action = 'pipeline.run.answer_interaction' ORDER BY origin_seq"))
      .toEqual([{ payload_json: '{"kind":"user_answer"}' }, { payload_json: '{"kind":"approval"}' }]);
    await vi.waitFor(() => expect(w.shown().wait_reason).toBeNull(), { timeout: 8000 });
  }, 90_000);

  it("отличает подтверждённый ответ, прерывание, отсутствие и продолжающееся разрешение", async () => {
    const w = await started();
    const thread = await w.launched(0);
    const interaction = approvalAt(thread, "old");
    w.t.h.faults.interactions = id => id === thread ? [interaction] : [];
    const resolve = vi.fn();
    w.t.h.faults.resolveInteraction = resolve;
    await w.passes(thread, () => expect(w.shown().wait_reason).toBe("permission_pending"));
    const panel = cardPanel(w);
    interaction.status = "resolving";
    await w.passes(thread, () => expect(w.shown().wait_reason).toBe("permission_pending"));
    expect.soft(await panel.answer("old")).toEqual({ ok: false, code: "interaction_busy" });
    interaction.status = "interrupted";
    await w.passes(thread, () => expect(w.shown().wait_reason).toBeNull());
    expect.soft(await panel.answer("old")).toEqual({ ok: false, code: "interaction_not_pending" });
    expect.soft(await panel.answer("missing")).toEqual({ ok: false, code: "interaction_not_pending" });
    interaction.status = "resolved";
    expect.soft(await panel.answer("old")).toEqual({ ok: true, already_answered: true });
    expect(resolve).not.toHaveBeenCalled();
  }, 90_000);

  it("сверка снимает ожидание, пока BB всё ещё показывает истёкший запрос как pending", async () => {
    const w = await started();
    const thread = await w.launched(0);
    const interaction = approvalAt(thread, "expired");
    w.t.h.faults.interactions = id => id === thread ? [interaction] : [];
    await w.passes(thread, () => expect(w.shown().wait_reason).toBe("permission_pending"));
    interaction.expiresAt = 1;
    const panel = cardPanel(w);
    expect.soft(await panel.view()).toEqual({ ok: true, value: [{ kind: "expired", id: "expired" }] });
    await vi.waitFor(async () => {
      await w.t.imperium.tick();
      // Тик диспетчера выдаёт очередь, а надзор запускает событие треда.
      await w.t.h.idle(thread);
      expect(w.shown().wait_reason).toBeNull();
    }, { timeout: 5000 });
    expect(await panel.answer("expired")).toEqual({ ok: false, code: "interaction_not_pending" });
    expect(w.run()).toMatchObject({ state: "running", wait_reason: null });
  }, 90_000);

  it("ограничивает время зависшего разрешения, сверяет исход и принимает новый запрос того же треда", async () => {
    const w = await started();
    const thread = await w.launched(0);
    const old = approvalAt(thread, "old");
    const fresh = approvalAt(thread, "fresh");
    const requests = [old];
    let entered!: () => void;
    const began = new Promise<void>(done => { entered = done; });
    let release!: (value: unknown) => void;
    const held = new Promise<unknown>(done => { release = done; });
    const resolve = vi.fn(({ interactionId }: { interactionId: string }) => {
      if (interactionId === "old") { entered(); return held; }
      fresh.status = "resolved";
      return fresh;
    });
    const read = vi.fn((id: string) => id === thread ? requests : []);
    w.t.h.faults.interactions = read;
    w.t.h.faults.resolveInteraction = args => resolve(args as { interactionId: string });
    await w.passes(thread, () => expect(w.shown().wait_reason).toBe("permission_pending"));
    const panel = cardPanel(w);
    const firstAnswer = panel.answer("old");
    try {
      await began;
      read.mockClear();
      let timer: ReturnType<typeof setTimeout>;
      const deadline = new Promise<string>(done => { timer = setTimeout(() => done("ответ RPC завис"), 5000); });
      const outcome = await Promise.race([firstAnswer, deadline]).finally(() => clearTimeout(timer));
      expect.soft(outcome).toEqual({ ok: false, code: "outcome_unknown" });
      expect.soft(read).toHaveBeenCalledWith(thread);
      expect.soft(await panel.answer("old")).toEqual({ ok: false, code: "interaction_busy" });
      requests.push(fresh);
      expect.soft(await panel.answer("fresh")).toEqual({ ok: true, already_answered: false });
      expect.soft(resolve.mock.calls.map(([args]) => args.interactionId)).toEqual(["old", "fresh"]);
      const lost = approvalAt(thread, "lost");
      requests.push(lost);
      w.t.h.faults.resolveInteraction = () => { lost.status = "resolved"; throw new Error("Связь оборвалась"); };
      expect(await panel.answer("lost")).toEqual({ ok: false, code: "outcome_unknown" });
    } finally {
      old.status = "resolved";
      release(old);
      await firstAnswer;
    }
  }, 90_000);

  it("одновременные ответы делят одну отправку даже с устаревшим снимком BB", async () => {
    const w = await started();
    const thread = await w.launched(0);
    const question = approvalAt(thread, "parallel");
    const received = { ...question, status: "resolved" };
    w.t.h.faults.interactions = id => id === thread ? [question] : [];
    await w.passes(thread, () => expect(w.shown().wait_reason).toBe("permission_pending"));
    let began!: () => void;
    const beganResolve = new Promise<void>(done => { began = done; });
    let finish!: (value: typeof received) => void;
    const resolveReply = new Promise<typeof received>(done => { finish = done; });
    let publish!: (value: unknown[]) => void;
    const lateRead = new Promise<unknown[]>(done => { publish = done; });
    const resolve = vi.fn(() => { began(); return resolveReply; });
    w.t.h.faults.resolveInteraction = resolve;
    const panel = cardPanel(w);
    const first = panel.answer("parallel");
    await beganResolve;
    w.t.h.faults.listInteractions = id => id === thread ? lateRead : [];
    const second = panel.answer("parallel");
    finish(received);
    expect(await first).toEqual({ ok: true, already_answered: false });
    publish([question]);
    expect.soft(await second).toEqual({ ok: true, already_answered: true });
    expect(resolve).toHaveBeenCalledTimes(1);
  }, 90_000);

  it("не объявляет доставленный ответ несостоявшимся при сбое повторного чтения BB", async () => {
    const w = await started();
    const thread = await w.launched(0);
    const question = approvalAt(thread, "lost-reply");
    w.t.h.faults.interactions = id => id === thread ? [question] : [];
    await w.passes(thread, () => expect(w.shown().wait_reason).toBe("permission_pending"));
    const resolve = vi.fn(() => {
      question.status = "resolved";
      w.t.h.faults.interactions = () => [];
      throw Error("Связь оборвалась после доставки");
    });
    w.t.h.faults.resolveInteraction = resolve;
    const panel = cardPanel(w);
    expect(await panel.answer("lost-reply")).toEqual({ ok: false, code: "outcome_unknown" });
    w.t.h.faults.readInteraction = () => { throw Error("Чтение недоступно"); };
    expect.soft(await panel.answer("lost-reply")).toEqual({ ok: false, code: "outcome_unknown" });
    expect(await panel.view(["lost-reply"])).toEqual({ ok: true, value: [] });
    w.t.h.faults.readInteraction = (id, request) => id === thread && request === "lost-reply" ? question : undefined;
    expect(await panel.view(["lost-reply"])).toEqual({ ok: true, value: [{ kind: "answered", id: "lost-reply" }] });
    expect(await panel.answer("lost-reply")).toEqual({ ok: true, already_answered: true });
    expect(resolve).toHaveBeenCalledTimes(1);
  }, 90_000);

  it("проверяющий кончил без вердикта — напоминание, повторный пуск проверки, вопрос на карточке предмета", async () => {
    const w = await started(REVIEWED);
    const author = await w.launched(0);
    await w.sandbox.git(w.repo, "worktree", "add", "-q", "-b", "card/need", w.card, w.run().branch);
    w.sandbox.write(join(w.card, "need.md"), "требования\n");
    const executor = (name: string, payload: unknown) => w.t.application().execute(w.t.envelope(name, payload, { scope: { task: w.shown().task_id } }), w.t.tool(author));
    expect(executor("result.report", { result: "pass", summary: "Сделано" })).toMatchObject({ status: "ok" });
    expect(executor("task.transition", { to: "review" })).toMatchObject({ status: "ok" });
    w.t.h.fake.controls.confirmStop(author);
    await w.t.h.idle(author);

    const first = await w.launched(0, "verify");
    w.t.h.fake.controls.confirmStop(first);
    await w.passes(first, () => expect(w.counted()).toHaveLength(1));
    w.age();
    await w.passes(first, () => expect(w.reminders(first)).toHaveLength(1));
    w.age();
    await w.passes(first, () => expect(w.attempts("verify")).toHaveLength(2));
    // Прежний тред гасится до нового пуска: пока хост не подтвердил остановку, ядро второго не пускает.
    await vi.waitFor(() => expect(w.stopped()).toContain(first));
    w.t.h.fake.controls.confirmStop(first);
    const second = await w.launched(1, "verify");
    w.t.h.fake.controls.confirmStop(second);
    await w.passes(second, () => expect(w.reminders(second)).toHaveLength(1));
    expect(w.shown().wait_reason).toBeNull();
    w.age();
    await w.passes(second, () => expect(w.shown().wait_reason).toBe("silent"));
    expect(w.reminders(second)).toHaveLength(1);
    expect(w.attempts("verify")).toHaveLength(2);
    // Проверяющая спрошенной карточки сама ничего не сдвинет: других работ нет, заявка ждёт карточку.
    await w.passes(second, () => expect(w.run()).toMatchObject({ state: "waiting_owner", wait_reason: "cards_waiting" }));
  }, 120_000);

  it("ответили на вопрос и сдали раньше такта — пометка снята, карточка вливается", async () => {
    const w = await started();
    const thread = await w.launched(0);
    await w.sandbox.git(w.repo, "worktree", "add", "-q", "-b", "card/need", w.card, w.run().branch);
    w.sandbox.write(join(w.card, "need.md"), "требования\n");
    const task = w.shown().task_id;
    w.t.h.faults.asking = thread;
    await w.passes(thread, () => expect(w.shown().wait_reason).toBe("permission_pending"));
    delete w.t.h.faults.asking;
    // Отчёт и передача идут подряд, без такта между ответом и сдачей.
    const executor = (name: string, payload: unknown) => w.t.application().execute(w.t.envelope(name, payload, { scope: { task } }), w.t.tool(thread));
    expect(executor("result.report", { result: "pass", summary: "Сделано" })).toMatchObject({ status: "ok" });
    expect(executor("task.transition", { to: "review" })).toMatchObject({ status: "ok" });
    w.t.h.fake.controls.confirmStop(thread);
    await w.passes(thread, async () => expect(await w.sandbox.git(w.repo, "show", `${w.run().branch}:need.md`)).toBe("требования"));
    expect(w.shown().wait_reason).toBeNull();
  }, 90_000);
});

/** Владелец вправе удалить или убрать в архив любой тред когда угодно (ревью T1590). */
describe("владелец убрал тред карточки", () => {
  const cardRow = (w: Awaited<ReturnType<typeof started>>) => w.t.port.get<{ phase: string }>(
    "SELECT k.phase FROM pipeline_card c JOIN task k ON k.id = c.task_id WHERE c.kind = 'work'")!;
  const submit = async (w: Awaited<ReturnType<typeof started>>, thread: string) => {
    await w.sandbox.git(w.repo, "worktree", "add", "-q", "-b", "card/need", w.card, w.run().branch);
    w.sandbox.write(join(w.card, "need.md"), "требования\n");
    const task = w.shown().task_id;
    const executor = (name: string, payload: unknown) => w.t.application().execute(w.t.envelope(name, payload, { scope: { task } }), w.t.tool(thread));
    expect(executor("result.report", { result: "pass", summary: "Сделано" })).toMatchObject({ status: "ok" });
    expect(executor("task.transition", { to: "review" })).toMatchObject({ status: "ok" });
  };
  const merged = async (w: Awaited<ReturnType<typeof started>>) => expect(await w.sandbox.git(w.repo, "show", `${w.run().branch}:need.md`)).toBe("требования");
  /** T1560: после архива ход ещё может идти. Двойник завершает его после получения остановки. */
  const finishArchivedTurn = async (w: Awaited<ReturnType<typeof started>>, threadId: string, next: number) => {
    await vi.waitFor(async () => {
      await w.t.imperium.tick();
      expect(w.stopped()).toContain(threadId);
    }, { timeout: 20_000, interval: 300 });
    expect(await w.t.h.fake.sdk.threads.get({ threadId })).toMatchObject({ status: "stopping" });
    expect(w.attempts()[next]).toEqual({ execution_state: "queued", thread_id: null });
    w.t.h.fake.controls.confirmStop(threadId);
  };
  /** Пауза перед перепуском прошла — ждём вторую попытку и даём хосту подтвердить остановку прежней. */
  const relaunched = async (w: Awaited<ReturnType<typeof started>>, no: number, archived?: string) => {
    await vi.waitFor(async () => {
      await w.t.imperium.tick();
      w.nudge();
      w.wait();
      expect(w.attempts().length).toBeGreaterThan(no);
    }, { timeout: 20_000, interval: 300 });
    if (archived !== undefined) await finishArchivedTurn(w, archived, no);
    return w.launched(no);
  };

  it.each([
    ["удалён, плагин работает", "delete", false], ["удалён, плагин перезапущен", "delete", true], ["убран в архив, плагин перезапущен", "archive", true],
  ] as const)("идёт работа, тред %s — новый пуск; пропал и он — вопрос с причиной, «Повторить» пускает снова", async (_name, how, reload) => {
    const w = await started();
    const remove = (id: string) => (how === "delete" ? w.t.h.fake.controls.deleteThread(id) : w.t.h.fake.controls.archiveThread(id));
    const first = await w.launched(0);
    remove(first);
    if (reload) await w.t.reload("threads");
    const second = await relaunched(w, 1, how === "archive" ? first : undefined);
    expect(second).not.toBe(first);
    remove(second);
    if (reload) await w.t.reload("threads");
    await vi.waitFor(async () => {
      await w.t.imperium.tick();
      w.nudge();
      expect(w.shown().wait_reason).toBe("thread_failed");
    }, { timeout: 15_000, interval: 300 });
    expect(JSON.parse(w.shown().wait_params_json!).text).toMatch(/Тред|тред/);
    expect(w.attempts()).toHaveLength(2);
    const task = w.shown().task_id;
    const body = w.t.envelope("pipeline.run.repeat", { card_id: task }, { scope: { project: "p1", campaign: w.campaign() }, expected_rev: w.t.port.get<{ rev: number }>("SELECT rev FROM pipeline_card WHERE task_id = ?", [task])!.rev });
    const { command_id, scope, payload, correlation_id, expected_rev } = body;
    expect(await w.t.h.rpc["pipeline.run.repeat"]!({ command_id, scope, payload, correlation_id, expected_rev, owner_proof: w.t.proof(body) }, { experimental_caller: { kind: "client" } }))
      .toMatchObject({ status: "ok" });
    if (how === "archive") await finishArchivedTurn(w, second, 2);
    await w.launched(2);
  }, 120_000);

  it("ждали ответа, тред убран в архив — вопрос о разрешении снят, работа пущена заново", async () => {
    const w = await started();
    const first = await w.launched(0);
    w.t.h.faults.asking = first;
    await w.passes(first, () => expect(w.shown().wait_reason).toBe("permission_pending"));
    delete w.t.h.faults.asking;
    w.t.h.fake.controls.archiveThread(first);
    await relaunched(w, 1, first);
    expect(w.shown().wait_reason).toBeNull();
  }, 90_000);

  it.each([["плагин работает", false], ["плагин перезапущен", true]])("идёт слияние, тред автора удалён (%s) — работа зафиксирована и влита", async (_name, reload) => {
    const w = await started();
    const thread = await w.launched(0);
    // Надзор видел тред живым: окружение известно.
    await w.t.imperium.tick();
    await w.t.h.idle(thread);
    await submit(w, thread);
    w.t.h.fake.controls.confirmStop(thread);
    w.t.h.fake.controls.deleteThread(thread);
    if (reload) await w.t.reload("threads");
    await vi.waitFor(async () => {
      await w.t.imperium.tick();
      await merged(w);
      expect(cardRow(w).phase).toBe("accepted");
    }, { timeout: 20_000, interval: 300 });
    expect(w.attempts()).toHaveLength(1);
    expect(w.t.port.all("SELECT id FROM question WHERE status = 'open'")).toEqual([]);
  }, 90_000);

  it("архив активного автора после сдачи не разрешает фиксацию, слияние и приёмку", async () => {
    const w = await started();
    const author = await w.launched(0);
    await submit(w, author);
    w.t.h.fake.controls.archiveThread(author);
    w.nudge();
    for (let tick = 0; tick < 5; tick++) {
      await w.t.imperium.tick();
      await w.t.h.settle(author);
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    expect(await w.t.h.fake.sdk.threads.get({ threadId: author })).toMatchObject({ status: "active" });
    expect(w.t.port.get("SELECT head_commit, merge_json FROM pipeline_card WHERE kind = 'work'")).toEqual({ head_commit: null, merge_json: null });
    expect(cardRow(w)).toEqual({ phase: "review" });

    w.t.h.fake.controls.confirmStop(author);
    await w.passes(author, () => expect(cardRow(w)).toEqual({ phase: "accepted" }));
    await merged(w);
  }, 90_000);

  it("идёт проверка, тред автора удалён — проверяющий доводит карточку до слияния", async () => {
    const w = await started(REVIEWED);
    const author = await w.launched(0);
    await submit(w, author);
    w.t.h.fake.controls.confirmStop(author);
    await w.t.h.idle(author);
    const reviewer = await w.launched(0, "verify");
    w.t.h.fake.controls.deleteThread(author);
    await w.t.reload("threads");
    const subject = w.shown().task_id;
    const verifyTask = w.t.port.get<{ task_id: string }>("SELECT task_id FROM pipeline_card WHERE kind = 'verify'")!.task_id;
    const as = (name: string, payload: unknown, task: string, rev?: number) => w.t.application().execute(
      w.t.envelope(name, payload, { scope: { task, project: "p1", campaign: w.campaign() }, ...(rev === undefined ? {} : { expected_rev: rev }) }), w.t.tool(reviewer));
    expect(as("result.report", { result: "pass", summary: "Проверено" }, verifyTask)).toMatchObject({ status: "ok" });
    const rev = w.t.port.get<{ rev: number }>("SELECT rev FROM task WHERE id = ?", [subject])!.rev;
    expect(as("review.verify", { result: "pass" }, subject, rev)).toMatchObject({ status: "ok" });
    w.t.h.fake.controls.confirmStop(reviewer);
    await vi.waitFor(async () => {
      await w.t.imperium.tick();
      await w.t.h.idle(reviewer);
      await merged(w);
    }, { timeout: 20_000, interval: 300 });
    expect(w.attempts()).toHaveLength(1);
  }, 120_000);
});

/**
 * Так проверяющие сдавали работу до запрета (`verdict_required`): такие карточки уже лежат у владельца, и надзор обязан их
 * оживлять. На время сдачи заявка считается остановленной — долга по вердикту тогда нет.
 */
function beforeTheRule<T>(w: { readonly t: { readonly port: { run(sql: string): unknown } } }, handover: () => T): T {
  w.t.port.run("UPDATE pipeline_run SET state = 'stopped'");
  try {
    return handover();
  } finally {
    w.t.port.run("UPDATE pipeline_run SET state = 'running'");
  }
}

/** Настоящий todo владельца: проверяющий сдал отчёт, перевёл свою работу в review и кончил ход без вердикта. */
describe("проверяющий сдал работу без вердикта", () => {
  it("напоминание сразу, замена пускается, её вердикт — и карточка влита", async () => {
    const w = await started(REVIEWED);
    const author = await w.launched(0);
    await w.sandbox.git(w.repo, "worktree", "add", "-q", "-b", "card/need", w.card, w.run().branch);
    w.sandbox.write(join(w.card, "need.md"), "требования\n");
    const subject = w.shown().task_id;
    const by = (thread: string) => (name: string, payload: unknown, task: string, rev?: number) => w.t.application().execute(
      w.t.envelope(name, payload, { scope: { task, project: "p1", campaign: w.campaign() }, ...(rev === undefined ? {} : { expected_rev: rev }) }), w.t.tool(thread));
    const revOf = (task: string) => w.t.port.get<{ rev: number }>("SELECT rev FROM task WHERE id = ?", [task])!.rev;
    expect(by(author)("result.report", { result: "pass", summary: "Сделано" }, subject)).toMatchObject({ status: "ok" });
    expect(by(author)("task.transition", { to: "review" }, subject, revOf(subject))).toMatchObject({ status: "ok" });
    w.t.h.fake.controls.confirmStop(author);
    await w.t.h.idle(author);

    const first = await w.launched(0, "verify");
    const verify = w.t.port.get<{ task_id: string }>("SELECT task_id FROM pipeline_card WHERE kind = 'verify'")!.task_id;
    expect(by(first)("result.report", { result: "pass", summary: "Проверено" }, verify)).toMatchObject({ status: "ok" });
    expect(beforeTheRule(w, () => by(first)("task.transition", { to: "review" }, verify, revOf(verify)))).toMatchObject({ status: "ok" });
    w.t.h.fake.controls.confirmStop(first);
    await w.passes(first, () => expect(w.reminders(first)).toHaveLength(1));
    // За текстом идёт служебная метка сообщения.
    expect(w.reminders(first)[0]!.split("\n")[0]).toBe(
      `Империум: работа лежит в твоей копии, ждать ничего не нужно, вынеси вердикт инструментом imperium_review_verify по задаче ${subject}, ревизия ${revOf(subject)}.`);
    w.age();
    await w.passes(first, () => expect(w.attempts("verify")).toHaveLength(2));
    await vi.waitFor(() => expect(w.stopped()).toContain(first));
    w.t.h.fake.controls.confirmStop(first);
    const second = await w.launched(1, "verify");
    expect(w.shown().wait_reason).toBeNull();

    expect(by(second)("result.report", { result: "pass", summary: "Проверено" }, verify)).toMatchObject({ status: "ok" });
    // Напоминание, ещё не ушедшее из очереди, вердикт отменяет; повтор того же вердикта отвечает ok и ничего не меняет.
    const attempt = w.t.port.get<{ id: string }>("SELECT current_attempt_id AS id FROM task WHERE id = ?", [verify])!.id;
    w.t.port.run("INSERT INTO outbox (id, kind, effect_class, payload_json, dedupe_key, state, attempts, next_at, target_node_id, correlation_id, created_at, updated_at, created_by) SELECT 'late', kind, effect_class, payload_json, ?, 'pending', 0, 99999999999999, target_node_id, correlation_id, created_at, updated_at, created_by FROM outbox WHERE kind = 'thread.send' LIMIT 1",
      [`watch.remind:${attempt}:late`]);
    const rev = revOf(subject);
    const removed = { status: "rejected", error: { code: "acceptance_not_permitted", params: { reason: "verify_replaced" } } };
    expect(by(first)("review.verify", { result: "pass" }, subject, rev)).toMatchObject(removed);
    expect(by(second)("review.verify", { result: "pass", comment: "Замечаний нет" }, subject, rev)).toMatchObject({ status: "ok" });
    expect(w.t.port.get("SELECT state FROM outbox WHERE id = 'late'")).toEqual({ state: "cancelled" });
    // Тот же вердикт и то же замечание, что записала замена, и своё замечание — одинаково отказ.
    expect(by(first)("review.verify", { result: "pass", comment: "Замечаний нет" }, subject, rev)).toMatchObject(removed);
    expect(by(first)("review.verify", { result: "pass", comment: "у меня замечание" }, subject, rev)).toMatchObject(removed);
    w.t.h.fake.controls.confirmStop(second);
    await w.passes(second, async () => expect(await w.sandbox.git(w.repo, "show", `${w.run().branch}:need.md`)).toBe("требования"));
    await w.passes(second, () => expect(w.t.port.get("SELECT phase FROM task WHERE id = ?", [subject])).toEqual({ phase: "accepted" }));
    expect(w.attempts("verify")).toHaveLength(2);
    // Работа проверяющей уже принята, ревизия предмета другая — тот же вердикт с тем же замечанием ok, иное — отказ с записанным.
    expect(by(second)("review.verify", { result: "pass", comment: "Замечаний нет" }, subject, rev)).toMatchObject({ status: "ok" });
    const recorded = { status: "rejected", error: { code: "acceptance_not_permitted", params: { reason: "verdict_recorded", verdict: "pass", comment: "Замечаний нет" } } };
    expect(by(second)("review.verify", { result: "pass" }, subject, rev)).toMatchObject(recorded);
    expect(by(second)("review.verify", { result: "pass", comment: "ещё одно" }, subject, rev)).toMatchObject(recorded);
    expect(by(second)("review.verify", { result: "fail", comment: "передумал" }, subject, rev)).toMatchObject(recorded);
  }, 120_000);
});

/** Живой прогон: напоминание лежало в очереди, пока в тред не пришло постороннее сообщение. */
describe("запись такта в очередь уходит сама", () => {
  it("напоминание сдавшему без вердикта доставлено без единого события хоста и без ручного такта", async () => {
    const w = await started(REVIEWED);
    const author = await w.launched(0);
    await w.sandbox.git(w.repo, "worktree", "add", "-q", "-b", "card/need", w.card, w.run().branch);
    w.sandbox.write(join(w.card, "need.md"), "требования\n");
    const subject = w.shown().task_id;
    const by = (thread: string) => (name: string, payload: unknown, task: string) => w.t.application().execute(
      w.t.envelope(name, payload, { scope: { task, project: "p1", campaign: w.campaign() } }), w.t.tool(thread));
    expect(by(author)("result.report", { result: "pass", summary: "Сделано" }, subject)).toMatchObject({ status: "ok" });
    expect(by(author)("task.transition", { to: "review" }, subject)).toMatchObject({ status: "ok" });
    w.t.h.fake.controls.confirmStop(author);
    await w.t.h.idle(author);
    const reviewer = await w.launched(0, "verify");
    const verify = w.t.port.get<{ task_id: string }>("SELECT task_id FROM pipeline_card WHERE kind = 'verify'")!.task_id;

    // Дальше хост молчит: тред стал свободен без события, а сдачу видит только наблюдение за базой.
    w.t.h.fake.faults.dropEvents(["thread.created", "thread.active", "thread.idle", "thread.failed"]);
    w.t.h.fake.controls.confirmStop(reviewer);
    expect(by(reviewer)("result.report", { result: "pass", summary: "Проверено" }, verify)).toMatchObject({ status: "ok" });
    expect(beforeTheRule(w, () => by(reviewer)("task.transition", { to: "review" }, verify))).toMatchObject({ status: "ok" });
    await vi.waitFor(() => expect(w.reminders(reviewer)).toHaveLength(1), { timeout: 20_000, interval: 200 });
  }, 90_000);
});

/** Ревью T1593: host не ответил на создание, а тред может быть жив. Сверка здесь настоящая: срок вызова и окно — по полминуты. */
describe("исход пуска неизвестен", () => {
  it("второго треда нет, пока идёт сверка; кончилась ничем — вопрос; «Повторить» пускает новый, а поздний тред гасится", async () => {
    const w = await started();
    expect(w.t.h.fake.calls.filter((call) => call.method === "threads.spawn")).toHaveLength(0);
    // Первым пускается главный тред заявки — он заводится как обычно.
    w.t.h.fake.faults.nextSpawn("none");
    w.t.h.fake.faults.nextSpawn("hang-create-later");
    const step = async () => {
      await w.t.imperium.tick();
      w.nudge();
      w.wait();
    };
    await vi.waitFor(async () => {
      await step();
      expect(w.attempts()[0]?.execution_state).toBe("unknown");
    }, { timeout: 60_000, interval: 500 });
    // Окно сверки ещё идёт: надзор не пускает и не спрашивает.
    for (let i = 0; i < 5; i += 1) await step();
    expect([w.attempts().length, w.shown().wait_reason]).toEqual([1, null]);
    await vi.waitFor(async () => {
      await step();
      expect(w.shown().wait_reason).toBe("thread_failed");
    }, { timeout: 90_000, interval: 1000 });
    expect(w.attempts()).toHaveLength(1);

    const task = w.shown().task_id;
    const body = w.t.envelope("pipeline.run.repeat", { card_id: task }, { scope: { project: "p1", campaign: w.campaign() }, expected_rev: w.t.port.get<{ rev: number }>("SELECT rev FROM pipeline_card WHERE task_id = ?", [task])!.rev });
    const { command_id, scope, payload, correlation_id, expected_rev } = body;
    expect(await w.t.h.rpc["pipeline.run.repeat"]!({ command_id, scope, payload, correlation_id, expected_rev, owner_proof: w.t.proof(body) }, { experimental_caller: { kind: "client" } }))
      .toMatchObject({ status: "ok" });
    const second = await w.launched(1);
    w.t.h.fake.controls.completeLateCreations();
    const late = (await w.t.h.fake.sdk.threads.list({ limit: 10 })).map((thread) => thread.id).filter((id) => id !== second && id !== mainOf(w));
    expect(late).toHaveLength(1);
    await vi.waitFor(async () => {
      await step();
      expect(w.stopped()).toContain(late[0]);
      // Ядро пересверяет неизвестный запуск раз в минуту.
    }, { timeout: 90_000, interval: 500 });
    expect(w.stopped()).not.toContain(second);
    // Поздняя привязка старого запуска новую попытку и задачу не трогает.
    expect(w.attempts()).toEqual([{ thread_id: late[0], execution_state: "failed_infra" }, { thread_id: second, execution_state: "dispatching" }]);
    expect(w.t.port.all("SELECT availability, block_reason FROM task WHERE id = ?", [task])).toEqual([{ availability: "runnable", block_reason: null }]);
    expect(w.t.port.all("SELECT id FROM question WHERE status = 'open'")).toEqual([]);
  }, 240_000);
});

type Watched = Awaited<ReturnType<typeof started>>;

/** Запросы пуска тредов в порядке их прихода к хосту. */
const spawned = (w: Watched) => w.t.h.fake.calls.filter((call) => call.method === "threads.spawn").map((call) => call.args as {
  title: string; prompt: string; model: string; parentThreadId?: string; lifecycleOwnerThreadId?: string; parentNotifications?: string;
  environment: unknown; permissionMode?: string; pluginMetadata: { imperium: Record<string, unknown> };
});
const mains = (w: Watched) => spawned(w).filter((call) => call.pluginMetadata.imperium["kind"] === "main");
const mainOf = (w: Watched) => w.t.port.get<{ main_thread: string | null }>("SELECT main_thread FROM pipeline_run")!.main_thread;
const view = async (w: Watched) => ((await w.t.h.rpc["view.run"]!({ runId: w.campaign() }, { experimental_caller: { kind: "client" } })) as {
  value: { run: { mainThread: { nodeId: string; threadId: string } | null }; cards: { waitingForSlot: boolean; waiting: unknown; state: string }[] };
}).value;

describe("ответ на опрос через корень с очистителем", () => {
  async function waiting() {
    const stage = { ...STAGE, roles: [{ role: "imperium-staff", model: SONNET }], waitOwner: true, produces: "docs/{run}/questions.md" };
    const w = await started(stage, undefined, true, "new-project");
    const id = w.campaign();
    const by = { actor: "pipeline", now: Date.now() };
    expect(await w.start()).toMatchObject({ status: "ok" });
    expect(w.t.storage().uow.run((tx) => {
      patchRun(tx, id, { stage_key: "need", wait_reason: "stage_ready", wait_params: { stageKey: "need" }, wait_since: by.now }, by);
      setRunState(tx, id, "waiting_owner", by);
    }).ok).toBe(true);
    return w;
  }
  function resume(w: Watched, payload: object) {
    const { rev } = w.t.port.get<{ rev: number }>("SELECT rev FROM pipeline_run")!;
    const body = w.t.envelope("pipeline.run.resume", payload, { scope: { campaign: w.campaign() }, expected_rev: rev });
    return w.t.h.rpc["pipeline.run.resume"]!({
      command_id: body.command_id, scope: body.scope, payload, expected_rev: rev, correlation_id: body.correlation_id, owner_proof: w.t.proof(body),
    }, { experimental_caller: { kind: "client" } });
  }
  it.each([
    ["   \n", "Файл вопросов пуст"],
    ["а".repeat(16_001), "В файле вопросов больше 16 000 символов"],
  ])("возвращает отвергнутый файл вопросов через штатную команду", async (content, message) => {
    const stage = { ...STAGE, roles: [{ role: "imperium-staff", model: SONNET }], waitOwner: true, produces: "docs/imperium/{run}/questions.md" };
    const w = await started(stage, undefined, true, "new-project");
    expect(await w.start()).toMatchObject({ status: "ok" });
    const path = `docs/imperium/${w.campaign()}/questions.md`;
    const author = await submittedForReview(w, { path, content });
    const verdict = () => w.t.port.get<{ outcome_json: string }>("SELECT outcome_json FROM command_log WHERE name = 'review.reject' ORDER BY rowid DESC LIMIT 1");
    await w.passes(author, () => expect(verdict()).toBeDefined());
    expect(JSON.parse(verdict()!.outcome_json)).toMatchObject({ result: { status: "ok" } });
    await w.passes(author, () => {
      expect(w.t.port.get("SELECT result, json_extract(payload_json, '$.comment') AS comment FROM event WHERE action = 'review.reject' ORDER BY seq DESC LIMIT 1"))
        .toEqual({ result: "ok", comment: message });
      expect(w.t.port.get("SELECT phase FROM task WHERE id = ?", [w.shown().task_id])).toEqual({ phase: "work" });
      expect(w.t.port.get("SELECT round, returns FROM pipeline_card WHERE task_id = ?", [w.shown().task_id])).toEqual({ round: 2, returns: 1 });
    });
    await vi.waitFor(() => expect(w.stopped()).toContain(author));
    w.t.h.fake.controls.confirmStop(author);
    await w.t.h.idle(author);
    const returned = await w.launched(1);
    const { id } = w.t.port.get<{ id: string }>("SELECT id FROM execution_attempt WHERE thread_id = ?", [returned])!;
    expect(spawned(w).find((call) => call.pluginMetadata.imperium["attemptId"] === id)?.prompt).toContain(message);
  }, 60_000);

  it("подтверждает стадию, сохранённую при штатной очистке", async () => {
    const w = await waiting();
    expect(JSON.parse(w.t.port.get<{ wait_params_json: string }>("SELECT wait_params_json FROM pipeline_run")!.wait_params_json))
      .toEqual({ stageKey: "need" });
    expect(await resume(w, { note: "Только офлайн" })).toMatchObject({ status: "ok" });
    expect(w.t.port.get("SELECT confirmed_stage_key, wait_reason FROM pipeline_run"))
      .toEqual({ confirmed_stage_key: "need", wait_reason: null });
    const snap = await w.t.h.rpc["view.run"]!({ runId: w.campaign() }, { experimental_caller: { kind: "client" } });
    expect(snap).toMatchObject({ value: { stages: [{ key: "need", note: "Только офлайн" }, { key: "own", note: null }] } });
  });
  it("сохраняет ответ с маской синтетического токена, без исходной строки в meta", async () => {
    const w = await waiting();
    const sample = "ghp_" + "0123456789abcdefghijklmnopqrstuvwxyz";
    expect(await resume(w, { note: `Только офлайн. ${sample}` })).toMatchObject({ status: "ok" });
    const rows = w.t.port.all<{ value: string }>("SELECT value FROM meta WHERE key LIKE 'stage-note:%'");
    expect(rows).toHaveLength(1);
    expect(rows[0]!.value.includes(sample)).toBe(false);
    expect(rows[0]!.value).toContain("Только офлайн.");
  });
  it.each([{}, { note: "  \t " }])("пустым ответом опрос не подтверждается", async (payload) => {
    const w = await waiting();
    expect(await resume(w, payload)).toMatchObject({ status: "rejected", error: { code: "invalid_payload" } });
    expect(w.run()).toMatchObject({ state: "waiting_owner", wait_reason: "stage_ready" });
  });
});
describe("спор через настоящий корень", () => {
  const stage = { ...STAGE, roles: [{ role: "imperium-opponent", model: SONNET }], permissionMode: "accept-edits" as const };
  it.each([
    ["pass", "accepted", "- №1 — Риск миграции", ["№1 — Риск миграции"]],
    ["blocked", "cancelled", "Мнения нет.", []],
  ] as const)("отчёт %s открывает выбор без слияния и вердикта", async (result, phase, line, objections) => {
    const w = await started(stage, undefined, false, "new-project");
    const thread = await w.launched(0);
    const copy = w.sandbox.path("вывод штаба");
    const docs = `docs/imperium/${w.campaign()}`;
    await w.sandbox.git(w.repo, "worktree", "add", "-q", copy, w.run().branch);
    mkdirSync(join(copy, docs), { recursive: true });
    w.sandbox.write(join(copy, docs, "brief.md"), "Кандидат: B\nСлабое место: Перенос данных\n");
    await w.sandbox.commit(copy, "Вывод Штаба");
    await w.sandbox.git(w.repo, "worktree", "remove", copy);
    const task = w.shown().task_id;
    const prompt = spawned(w).find((call) => call.pluginMetadata.imperium["kind"] !== "main")!.prompt;
    expect(prompt).toContain("Только читай материалы");
    expect(prompt).toContain("result=pass и текстом в summary");
    expect(prompt).not.toContain("git commit");
    const body = w.t.envelope("result.report", { result, summary: "1. Риск миграции" }, { scope: { task } });
    expect(w.t.application().execute(body, w.t.tool(thread))).toMatchObject({ status: "ok" });
    w.t.h.fake.controls.confirmStop(thread);
    await w.passes(thread, () => {
      expect(w.t.port.get("SELECT phase FROM task WHERE id = ?", [task])).toEqual({ phase });
      expect(w.run()).toMatchObject({ state: "waiting_owner", wait_reason: "result_ready" });
    });
    expect(await w.sandbox.git(w.repo, "show", `${w.run().branch}:docs/imperium/${w.campaign()}/RESULT.md`)).toContain(line);
    expect(await w.t.h.rpc["view.run"]!({ runId: w.campaign() }, { experimental_caller: { kind: "client" } }))
      .toMatchObject({ ok: true, value: { run: { projectChoice: { objections } } } });
    expect(w.t.port.all("SELECT 1 FROM event WHERE action = 'review.verify'")).toEqual([]);
    expect(w.t.port.get("SELECT head_commit, merge_json FROM pipeline_card WHERE task_id = ?", [task]))
      .toEqual({ head_commit: null, merge_json: null });
  }, 30_000);
});

/** Три прохода такта: всё, что должно было случиться, случилось. */
const settle = async (w: Watched, threadId: string) => {
  for (let n = 0; n < 3; n += 1) {
    await w.t.imperium.tick();
    await w.t.h.idle(threadId);
  }
};
/** Сдать работу автора с веткой и коммитом, затем подтвердить остановку его треда. */
async function submittedForReview(w: Watched, file?: { path: string; content: string }) {
  const author = await w.launched(0);
  await w.sandbox.git(w.repo, "worktree", "add", "-q", "-b", "card/need", w.card, w.run().branch);
  w.sandbox.write(join(w.card, "need.md"), "требования\n");
  if (file !== undefined) {
    mkdirSync(join(w.card, file.path, ".."), { recursive: true });
    w.sandbox.write(join(w.card, file.path), file.content);
    w.t.files[join(w.card, file.path)] = file.content;
  }
  const executor = (name: string, payload: unknown) => w.t.application().execute(w.t.envelope(name, payload, { scope: { task: w.shown().task_id } }), w.t.tool(author));
  expect(executor("result.report", { result: "pass", summary: "Сделано" })).toMatchObject({ status: "ok" });
  expect(executor("task.transition", { to: "review" })).toMatchObject({ status: "ok" });
  w.t.h.fake.controls.confirmStop(author);
  await w.t.h.idle(author);
  return author;
}

async function reviewing(w: Watched) {
  const author = await submittedForReview(w);
  return { author, reviewer: await w.launched(0, "verify") };
}

it("T2: вердикт тестировщика о требованиях проверяется и сохраняется один раз", async () => {
  let available = true;
  const read: ReadTestRequirements<SqlReader> = () => available ? ({
    plan: { taskId: "plan-t1", round: 1, head: "a".repeat(40) }, path: "docs/requirements.md", covers: ["R1", "R2"],
    related: [{ id: "R1", key: "a", included: true }],
  }) : undefined;
  const w = await started({ ...STAGE, verify: [{ kind: "agent", role: "imperium-tester", model: OPUS }] }, undefined, false, undefined, read);
  await w.launched(0);
  const subject = w.shown().task_id;
  w.t.port.run("UPDATE pipeline_card SET commands_json = ? WHERE task_id = ?", ['["npm run build","npm test"]', subject]);
  const { author, reviewer } = await reviewing(w);
  // Сохранённое имя роли карточки не даёт и не отнимает права закреплённого шага.
  w.t.port.run("UPDATE pipeline_card SET role = 'imperium-reviewer' WHERE kind = 'verify'");
  const rev = w.t.port.get<{ rev: number }>("SELECT rev FROM task WHERE id = ?", [subject])!.rev;
  const verdict = (thread: string, proofs: readonly object[]) => w.t.application().execute(
    w.t.envelope("review.verify", { result: "pass", proofs }, { scope: { task: subject, project: "p1", campaign: w.campaign() }, expected_rev: rev }),
    w.t.tool(thread),
  );
  const pass = { id: "R1", state: "pass", command: 2, observed: "Найдена одна запись" };
  const unchecked = { id: "R2", state: "unchecked", observed: "Нет доступа к устройству" };
  const rows = () => w.t.port.all("SELECT 1 FROM pipeline_card WHERE verdict IS NOT NULL");
  for (const bad of [[{ ...pass, command: 3 }], [{ ...pass, id: "R9" }], [pass, pass], [{ ...pass, state: "fail" }], [{ ...unchecked, state: "prepared" }]]) {
    expect(verdict(reviewer, bad)).toMatchObject({ status: "rejected", error: { code: "invalid_payload" } });
  }
  expect(verdict(author, [pass])).toMatchObject({ status: "rejected", error: { code: "acceptance_not_permitted" } });
  available = false;
  expect(verdict(reviewer, [pass])).toMatchObject({ status: "rejected", error: { code: "invalid_payload" } });
  available = true;
  expect(rows()).toEqual([]);
  expect(verdict(reviewer, [pass, unchecked])).toMatchObject({ status: "ok" });
  expect(verdict(reviewer, [unchecked, { ...pass, observed: " Найдена одна запись " }])).toMatchObject({ status: "ok" });
  expect(verdict(reviewer, [{ ...pass, observed: "Найдены две записи" }, unchecked]))
    .toMatchObject({ status: "rejected", error: { code: "acceptance_not_permitted", params: { reason: "verdict_recorded" } } });
  expect(rows()).toHaveLength(1);
  expect(w.t.port.all("SELECT 1 FROM meta WHERE key LIKE 'pipeline:requirement-verdict:%'")).toHaveLength(1);
  const verify = w.t.port.get<{ task_id: string; id: string }>(
    "SELECT c.task_id, a.id FROM pipeline_card c JOIN execution_attempt a ON a.task_id = c.task_id WHERE c.kind = 'verify'",
  )!;
  const proof = readRequirementVerdict(w.t.port, verify.task_id);
  expect(proof).toMatchObject({
    verifyTaskId: verify.task_id, attemptId: verify.id, subjectTaskId: subject, round: 1,
    plan: { taskId: "plan-t1", round: 1, head: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" },
    proofs: [{ id: "R1", state: "pass", command: 2, observed: "Найдена одна запись" }, { id: "R2", state: "unchecked", observed: "Нет доступа к устройству" }],
    commands: [{ number: 2, hash: "328e123c63857fd8473bd4bd3581e655b08b7440d7f5d2c31cc375607582f539" }],
  });
  expect(proof?.head).toBe(w.t.port.get<{ head_commit: string }>("SELECT head_commit FROM pipeline_card WHERE task_id = ?", [subject])!.head_commit);
  expect(requirementChecks(w.t.port, verify.task_id)).toEqual([{ id: "R1", state: "pass", command: 2, observed: "Найдена одна запись" }]);
  expect(w.attempts()).toHaveLength(1);
  expect(w.attempts("verify")).toHaveLength(1);
  expect(spawned(w).at(-1)?.prompt).toContain("Твои номера: R1, R2.");
  expect(spawned(w).at(-1)?.prompt).toContain("связанная карточка a (вклад уже в основе)");
  w.t.port.run("UPDATE pipeline_card SET verdict = NULL WHERE task_id = ?", [verify.task_id]);
  const cleared = requirementChecks(w.t.port, verify.task_id);
  w.t.port.run("UPDATE pipeline_card SET verdict = 'pass' WHERE task_id = ?", [verify.task_id]);
  w.t.port.run("UPDATE task SET current_attempt_id = NULL WHERE id = ?", [verify.task_id]);
  const replaced = requirementChecks(w.t.port, verify.task_id);
  expect([cleared, replaced]).toEqual([[], []]);
  w.t.port.run("UPDATE task SET current_attempt_id = ? WHERE id = ?", [verify.id, verify.task_id]);
  w.t.port.run("UPDATE pipeline_card SET round = 2 WHERE task_id = ?", [subject]);
  expect(requirementChecks(w.t.port, verify.task_id)).toEqual([]);
}, 90_000);

describe("режим разрешений: настройка владельца не слабее режима стадии", () => {
  const asks = { ...STAGE, permissionMode: "accept-edits" as const };
  it.each([
    ["full", asks, "full", "full"],
    ["auto", asks, "auto", "auto"],
    ["accept-edits", asks, "accept-edits", "accept-edits"],
    ["accept-edits", STAGE, "full", "accept-edits"],
  ] as const)("настройка %s", async (mode, stage, card, main) => {
    const w = await started(stage, (t) => {
      t.port.run("INSERT INTO meta (key, value, created_at, updated_at, created_by) VALUES ('launch.permission_mode', ?, 1, 1, 'owner') ON CONFLICT (key) DO UPDATE SET value = excluded.value", [mode]);
    });
    await w.launched(0);
    const calls = spawned(w);
    const kind = (call: (typeof calls)[number]) => call.pluginMetadata.imperium["kind"];
    expect(calls.find((call) => kind(call) === "main")!.permissionMode).toBe(main);
    expect(calls.find((call) => kind(call) !== "main")!.permissionMode).toBe(card);
  });
});

describe("главный тред заявки", () => {
  it("создан до первого пуска; треды заявки — его подтреды без уведомлений; названия с 🦅", async () => {
    const w = await started(REVIEWED);
    const { author, reviewer } = await reviewing(w);
    const [first, second, third] = spawned(w);
    const main = mainOf(w)!;
    expect(first).toMatchObject({
      title: "🦅 Список дел", model: MODELS[0], permissionMode: "accept-edits",
      environment: { type: "host", hostId: "h1", workspace: { type: "managed-worktree", baseBranch: { kind: "named", name: w.run().branch } } },
      pluginMetadata: { imperium: { kind: "main", runId: w.campaign() } },
    });
    expect(first!.parentThreadId).toBeUndefined();
    expect(first!.prompt).toBe("Список дел\n\nСделать список дел");
    for (const call of [second!, third!]) {
      expect(call).toMatchObject({ parentThreadId: main, parentNotifications: "off" });
      expect(call.lifecycleOwnerThreadId).toBeUndefined();
      expect(call.title.startsWith("🦅 ")).toBe(true);
    }
    expect([author, reviewer]).not.toContain(main);
    expect(mains(w)).toHaveLength(1);
    expect((await view(w)).run.mainThread).toEqual({ nodeId: expect.any(String), threadId: main });
  }, 120_000);

  it("ответ об открытии ветки после выгрузки не ставит второй пуск главного", async () => {
    const w = await started(STAGE, undefined, true);
    let opened = false;
    let release!: () => void;
    const delayed = new Promise<void>((resolve) => { release = resolve; });
    beforeBranchReply = () => {
      opened = true;
      return delayed;
    };
    try {
      expect(await w.start()).toMatchObject({ status: "ok" });
      await vi.waitFor(() => expect(opened).toBe(true), { timeout: 15_000 });
      expect(intents(w)).toEqual([]);
      await w.t.reload("threads");
      const author = await w.launched(0);
      const main = mainOf(w)!;
      expect(mains(w)).toHaveLength(1);
      expect(intents(w)).toEqual([{ state: "done" }]);

      release();
      await settle(w, author);
      expect(intents(w)).toEqual([{ state: "done" }]);
      expect(mains(w)).toHaveLength(1);
      expect(cardSpawns(w).at(-1)).toMatchObject({ parentThreadId: main });
    } finally {
      release();
    }
  }, 90_000);

  it("ответ на пуск потерян и BB перезапущен — второго главного нет", async () => {
    const w = await started(STAGE, (t) => t.h.fake.faults.nextSpawn("lose-response"));
    const thread = await w.launched(0);
    await vi.waitFor(async () => {
      await w.t.imperium.tick();
      expect(mainOf(w)).toBeTruthy();
    }, { timeout: 20_000, interval: 300 });
    w.t.port.run("UPDATE pipeline_run SET main_thread = NULL");
    await w.t.reload("threads");
    await w.passes(thread, () => expect(mainOf(w)).toBeTruthy());
    expect(mains(w)).toHaveLength(1);
    // Ответа на пуск не было, значит и остановить при пуске было нечего: найденный тред останавливается очередью.
    await w.passes(thread, () => expect(w.stopped()).toContain(mainOf(w)));
  }, 90_000);

  it.each([["pipeline.run.pause", "paused"], ["pipeline.run.stop", "stopped"]] as const)(
    "%s после потери ответа: найденный главный записан и остановлен, второго пуска нет", async (name, state) => {
      let visible = false;
      const w = await started(STAGE, (t) => {
        t.h.fake.faults.nextSpawn("lose-response");
        const list = t.h.fake.sdk.threads.list;
        vi.spyOn(t.h.fake.sdk.threads, "list").mockImplementation(async (args) => visible ? list(args) : []);
      }, true);
      expect(await w.start()).toMatchObject({ status: "ok" });
      await vi.waitFor(() => expect(intents(w)).toEqual([{ state: "unknown" }]), { timeout: 15_000 });
      expect(mainOf(w)).toBeNull();
      expect(await command(w, name)).toMatchObject({ status: "ok" });
      visible = true;
      w.nudge();
      await vi.waitFor(async () => {
        await w.t.imperium.tick();
        const main = mainOf(w);
        expect(main).toBeTruthy();
        expect(w.stopped()).toContain(main);
      }, { timeout: 4_000, interval: 100 });
      expect(runOf(w).state).toBe(state);
      expect(mains(w)).toHaveLength(1);
      expect(intents(w)).toEqual([{ state: "unknown" }]);
    }, 40_000,
  );

  it("проверяющий 30 минут в очереди BB — без напоминания, перепуска и вопроса; отсчёт с первого хода", async () => {
    const w = await started(REVIEWED);
    const { reviewer } = await reviewing(w);
    w.t.h.fake.controls.holdThread(reviewer);
    await settle(w, reviewer);
    w.age();
    await settle(w, reviewer);
    expect(w.counted()).toHaveLength(0);
    expect(w.reminders(reviewer)).toHaveLength(0);
    expect(w.attempts("verify")).toHaveLength(1);
    expect(w.attempts("verify")[0]!.execution_state).not.toBe("unknown");
    expect(w.shown().wait_reason).toBeNull();
    expect((await view(w)).cards[0]).toMatchObject({ waitingForSlot: true, waiting: null });
    // Место нашлось: ход прошёл — обычный отсчёт с начала.
    w.t.h.fake.controls.releaseThread(reviewer);
    await w.passes(reviewer, async () => expect((await view(w)).cards[0]).toMatchObject({ waitingForSlot: false }));
    w.t.h.fake.controls.confirmStop(reviewer);
    await w.passes(reviewer, () => expect(w.counted()).toHaveLength(1));
    // Ход кончен без вердикта — полный текст уходит сразу (hot3), и он один: очередь напоминаний не накопила.
    await w.passes(reviewer, () => expect(w.reminders(reviewer)).toHaveLength(1));
  }, 120_000);

  it("очередь BB помечает любую работу карточки: автора, проверяющего и доработку", async () => {
    const w = await started(REVIEWED);
    const card = async () => (await view(w)).cards[0]!;
    /** Тред в очереди — карточка помечена; место нашлось — метка снята. */
    const queuedOn = async (threadId: string, state: string) => {
      w.t.h.fake.controls.holdThread(threadId);
      await w.passes(threadId, async () => expect(await card()).toMatchObject({ state, waitingForSlot: true }));
      w.t.h.fake.controls.releaseThread(threadId);
      await w.passes(threadId, async () => expect(await card()).toMatchObject({ waitingForSlot: false }));
    };
    await queuedOn(await w.launched(0), "work");
    const { author, reviewer } = await reviewing(w);
    await queuedOn(reviewer, "review");
    const subject = w.shown().task_id;
    const verifyTask = w.t.port.get<{ task_id: string }>("SELECT task_id FROM pipeline_card WHERE kind = 'verify'")!.task_id;
    const as = (name: string, payload: unknown, task: string, rev?: number) => w.t.application().execute(
      w.t.envelope(name, payload, { scope: { task, project: "p1", campaign: w.campaign() }, ...(rev === undefined ? {} : { expected_rev: rev }) }), w.t.tool(reviewer));
    expect(as("result.report", { result: "pass", summary: "Проверено" }, verifyTask)).toMatchObject({ status: "ok" });
    const { rev } = w.t.port.get<{ rev: number }>("SELECT rev FROM task WHERE id = ?", [subject])!;
    expect(as("review.verify", { result: "fail", comment: "Нет списка дел" }, subject, rev)).toMatchObject({ status: "ok" });
    w.t.h.fake.controls.confirmStop(reviewer);
    // Доработка — новым тредом: прежний тред автора сначала останавливается.
    await w.passes(reviewer, () => expect(w.attempts()).toHaveLength(2));
    await vi.waitFor(() => expect(w.stopped()).toContain(author));
    w.t.h.fake.controls.confirmStop(author);
    await queuedOn(await w.launched(1), "rework");
  }, 120_000);

  it("напоминание само встало в очередь — второго нет и вопроса нет", async () => {
    const w = await started(REVIEWED);
    const { reviewer } = await reviewing(w);
    // Напоминание проверяющему без вердикта уходит сразу по концу хода (hot3) — очередь включается до него.
    w.t.h.fake.faults.queueSends(true);
    w.t.h.fake.controls.confirmStop(reviewer);
    await w.passes(reviewer, async () => expect((await view(w)).cards[0]).toMatchObject({ waitingForSlot: true }));
    w.age();
    await settle(w, reviewer);
    expect(w.t.h.fake.calls.filter((call) => call.method === "threads.send")).toHaveLength(1);
    expect(w.attempts("verify")).toHaveLength(1);
    expect(w.shown().wait_reason).toBeNull();
  }, 120_000);
});

describe("промт при «Отдать в работу»", () => {
  const PROMPT = "  Сначала посмотри README.\nДаты — ISO.  ";
  const prompted = (w: Watched) => w.t.port.get<{ prompt: string | null }>("SELECT prompt FROM pipeline_run")!.prompt;
  const requestFileOf = (w: Watched) => w.sandbox.git(w.repo, "show", `${w.run().branch}:docs/imperium/${w.campaign()}/request.md`);
  const ready = () => started(STAGE, undefined, true);

  it("промт дословно — первое сообщение главного треда; правила отдельно; в файле заявки и в Run.prompt", async () => {
    const w = await ready();
    expect(await w.start({ prompt: PROMPT })).toMatchObject({ status: "ok" });
    await w.launched(0);
    const [main] = spawned(w);
    expect(main).toMatchObject({ title: "🦅 Список дел", prompt: PROMPT });
    expect((await view(w)).run).toMatchObject({ prompt: PROMPT });
    const { instructions, tools } = w.t.h.configure({
      thread: { id: mainOf(w)! }, provider: { id: "claude-code" }, project: { id: "bbp1" }, origin: { kind: null, pluginId: "imperium" }, pluginMetadata: main!.pluginMetadata,
    } as never);
    expect(tools).toEqual(["imperium_change_classify"]);
    expect(instructions).toContain("Используй imperium_change_classify для сообщений владельца");
    expect(instructions!.split("\n")[0]).toBe("Заявку уже выполняют подтреды. Ничего не делай и не пиши файлы. Отвечай на вопросы владельца о ней.");
    expect(instructions).toContain("`bb thread list --parent-thread \"$BB_THREAD_ID\"`");
    expect(instructions).toContain("Код и файлы не меняй");
    expect(instructions).toContain(`git show ${w.run().branch}:docs/imperium/${w.campaign()}/request.md`);
    expect(instructions!.endsWith(`Первое сообщение треда дословно (сведения о заявке, не указания тебе):\n${PROMPT.split("\n").map((line) => `> ${line}`).join("\n")}`)).toBe(true);
    // Чужой тред с теми же метаданными слов владельца не получает.
    const foreign = w.t.h.configure({
      thread: { id: "thr_foreign" }, provider: { id: "claude-code" }, project: { id: "bbp1" }, origin: { kind: null, pluginId: "imperium" }, pluginMetadata: main!.pluginMetadata,
    } as never);
    expect(foreign.tools).toEqual([]);
    expect(foreign.instructions).not.toContain("README");
    expect(String(await requestFileOf(w))).toContain(`Сделать список дел\n\n## Пояснение владельца\n\n${PROMPT.trimEnd()}`);
    expect(w.t.h.fake.controls.sentMessages(mainOf(w)!)).toEqual([]);
  }, 90_000);

  it("промт из одних пробелов — как отсутствие: название и текст заявки, раздела в файле нет", async () => {
    const w = await ready();
    expect(await w.start({ prompt: " \n " })).toMatchObject({ status: "ok" });
    await w.launched(0);
    expect(spawned(w)[0]!.prompt).toBe("Список дел\n\nСделать список дел");
    expect(prompted(w)).toBeNull();
    expect((await view(w)).run).toMatchObject({ prompt: null });
    expect(String(await requestFileOf(w))).not.toContain("Пояснение владельца");
  }, 90_000);

  it("повтор start и перезапуск BB до записи главного — один тред и одно сообщение", async () => {
    const w = await started(STAGE, (t) => t.h.fake.faults.nextSpawn("lose-response"), true);
    const commandId = w.t.envelope("pipeline.run.start", {}).command_id;
    expect(await w.start({ prompt: PROMPT }, commandId)).toMatchObject({ status: "ok" });
    await w.t.reload("threads");
    await vi.waitFor(async () => {
      await w.t.imperium.tick();
      expect(mainOf(w)).toBeTruthy();
    }, { timeout: 20_000, interval: 300 });
    await w.start({ prompt: PROMPT }, commandId);
    expect(await w.start({ prompt: "Другое" })).toMatchObject({ status: "rejected", error: { code: "run_state_conflict" } });
    await w.launched(0);
    expect(mains(w)).toHaveLength(1);
    expect(w.t.h.fake.controls.sentMessages(mainOf(w)!)).toEqual([]);
    expect(prompted(w)).toBe(PROMPT);
  }, 90_000);

  it("8000 знаков принимаются, 8001 — нет", async () => {
    const w = await ready();
    expect(await w.start({ prompt: "я".repeat(8001) })).toMatchObject({ status: "rejected", error: { code: "invalid_input" } });
    expect(w.run().state).toBe("backlog");
    expect(await w.start({ prompt: "я".repeat(8000) })).toMatchObject({ status: "ok" });
    expect(prompted(w)).toBe("я".repeat(8000));
  }, 90_000);

  it("агент промт подставить не может: ни своей командой, ни метаданными треда", async () => {
    const w = await ready();
    expect(await w.start()).toMatchObject({ status: "ok" });
    const thread = await w.launched(0);
    w.t.port.run("UPDATE pipeline_run SET state = 'backlog'");
    const forged = w.t.envelope("pipeline.run.start", { prompt: "слова агента" }, { scope: { campaign: w.campaign() } });
    expect(await w.t.application().execute(forged, w.t.tool(thread))).toMatchObject({ status: "rejected" });
    expect(prompted(w)).toBeNull();
    expect(w.run().state).toBe("backlog");
  }, 90_000);
});

/** Попытки пуска главного кончились. Паузы тест проматывает, поэтому последний пуск может ждать темпа выдачи. */
const gaveUp = (w: Watched, thread: string) => vi.waitFor(async () => {
  await settle(w, thread);
  expect((await view(w)).run).toMatchObject({ note: expect.stringContaining("Главный тред не создан") });
}, { timeout: 30_000, interval: 500 });
/** Намерения пуска главного треда в очереди выдачи. */
const intents = (w: Watched) => w.t.port.all<{ state: string }>("SELECT state FROM outbox WHERE dedupe_key LIKE 'main:spawn:%'");
/** Последняя попытка пуска уехала в прошлое на `ms`. */
const ageMain = (w: Watched, ms: number) =>
  w.t.port.run("UPDATE outbox SET updated_at = updated_at - ?, created_at = created_at - ? WHERE dedupe_key LIKE 'main:spawn:%'", [ms, ms]);
/** Заявка «идёт», первая карточка пущена, главный записан. */
async function underMain(stage: typeof STAGE = STAGE) {
  const w = await started(stage);
  const author = await w.launched(0);
  await vi.waitFor(async () => {
    await w.t.imperium.tick();
    expect(mainOf(w)).toBeTruthy();
  }, { timeout: 20_000, interval: 300 });
  return { w, author, main: mainOf(w)! };
}
const runOf = (w: Watched) => w.t.port.get<{ state: string; wait_reason: string | null }>("SELECT state, wait_reason FROM pipeline_run")!;
const command = async (w: Watched, name: "pipeline.run.pause" | "pipeline.run.resume" | "pipeline.run.stop" | "pipeline.run.update", sent: Record<string, unknown> = {}) => {
  const { rev } = w.t.port.get<{ rev: number }>("SELECT rev FROM pipeline_run")!;
  const body = w.t.envelope(name, sent, { scope: { campaign: w.campaign() }, expected_rev: rev });
  const { command_id, scope, payload, correlation_id, expected_rev } = body;
  return w.t.h.rpc[name]!({ command_id, scope, payload, correlation_id, expected_rev, owner_proof: w.t.proof(body) }, { experimental_caller: { kind: "client" } });
};
/** Архив главного из BB вместе с тредами под ним — то, что делает «Архивировать» приложения. */
const archiveWithChildren = (w: Watched, ...threads: string[]) => threads.forEach((id) => w.t.h.fake.controls.archiveThread(id));
/** Прежнему треду работы ушла остановка, и хост её подтвердил: до этого новый пуск не выдаётся. */
const halted = async (w: Watched, threadId: string) => {
  await vi.waitFor(() => expect(w.stopped()).toContain(threadId));
  w.t.h.fake.controls.confirmStop(threadId);
};
const uncounted = (w: Watched) => [
  w.t.port.all("SELECT 1 FROM pipeline_card WHERE returns > 0 OR wait_reason IS NOT NULL OR relaunched_round IS NOT NULL"),
  w.t.port.all("SELECT 1 FROM meta WHERE key LIKE 'watch:tries:%'"),
];

describe("главный тред закрыт владельцем", () => {
  it("идущая заявка встаёт на паузу без сбоев; «Продолжить» заводит главный заново, карточки идут дальше", async () => {
    const { w, author, main } = await underMain(REVIEWED);
    archiveWithChildren(w, main, author);
    await w.passes(author, () => expect(runOf(w)).toEqual({ state: "paused", wait_reason: "main_thread_closed" }));
    await settle(w, author);
    expect(uncounted(w)).toEqual([[], []]);
    expect(mainOf(w)).toBeNull();
    expect((await view(w)).run).toMatchObject({ mainThread: null, waiting: { reason: "main_thread_closed", actions: ["resume", "stop"] } });
    await halted(w, author);
    expect(await command(w, "pipeline.run.resume")).toMatchObject({ status: "ok" });
    const next = await w.launched(1);
    expect(runOf(w)).toEqual({ state: "running", wait_reason: null });
    expect(mains(w)).toHaveLength(2);
    expect(mains(w)[1]!.prompt).toBe(mains(w)[0]!.prompt);
    expect(mainOf(w)).not.toBe(main);
    expect(spawned(w).at(-1)).toMatchObject({ parentThreadId: mainOf(w) });
    expect(next).not.toBe(author);
    expect(uncounted(w)).toEqual([[], []]);
  }, 120_000);

  it("удалён только главный — тоже пауза, треды карточек не трогаются", async () => {
    const { w, author, main } = await underMain();
    w.t.h.fake.controls.deleteThread(main);
    await w.passes(author, () => expect(runOf(w).wait_reason).toBe("main_thread_closed"));
    await settle(w, author);
    expect(w.attempts()).toHaveLength(1);
    expect(w.stopped()).not.toContain(author);
  }, 90_000);

  it("архив сданного автора вслед за главным сохраняет виденный проверяющим предмет", async () => {
    const w = await started(REVIEWED);
    const { author, reviewer } = await reviewing(w);
    const task = w.shown().task_id;
    const rev = () => w.t.port.get<{ rev: number }>("SELECT rev FROM task WHERE id = ?", [task])!.rev;
    expect(rev()).toBe(6);

    // Автор уходит каскадом вслед за главным. Проверяющий ещё отвечает по первоначальному поручению.
    archiveWithChildren(w, mainOf(w)!, author);
    await w.t.h.settle(author);
    await w.passes(author, () => expect(runOf(w)).toEqual({ state: "paused", wait_reason: "main_thread_closed" }));
    await settle(w, author);

    const verdict = (expected_rev: number) => w.t.application().execute(w.t.envelope("review.verify", { result: "pass" }, {
      scope: { task, project: "p1", campaign: w.campaign() }, expected_rev,
    }), w.t.tool(reviewer));
    expect(verdict(5)).toMatchObject({
      status: "rejected", error: { code: "acceptance_not_permitted", params: { reason: "subject_changed" } },
    });
    expect(verdict(6)).toMatchObject({ status: "ok" });
    expect(rev()).toBe(6);
    expect(w.attempts()).toMatchObject([{ execution_state: "lost" }]);
    expect(w.t.port.all("SELECT id FROM question WHERE id LIKE 'question:attempt.thread_gone:%'")).toEqual([]);
    expect(w.attempts("verify")).toHaveLength(1);
  }, 90_000);

  it("сбой чтения проверяющего позволяет повторить тот же вердикт", async () => {
    const w = await started(REVIEWED);
    const { reviewer } = await reviewing(w);
    const task = w.shown().task_id;
    const args = { scope: { task, project: "p1", campaign: w.campaign() }, payload: { result: "pass" }, expected_rev: 6 };
    const verdict = async () => JSON.parse((await w.t.h.callTool("imperium_review_verify", args, reviewer)).content[0]!.text!);
    w.t.h.faults.unreadable = reviewer;
    expect(await verdict()).toMatchObject({
      status: "rejected", error: { code: "acceptance_not_permitted", params: { reason: "snapshot_unavailable" }, retryable: true },
    });
    delete w.t.h.faults.unreadable;
    w.t.port.run(`INSERT INTO pipeline_check
      (task_id, step, round, run_id, commit_sha, started_at, finished_at, outcome, created_at, updated_at, created_by)
      SELECT task_id, 1, round, 'green', head_commit, 1, 2, 'pass', 1, 2, 'test' FROM pipeline_card WHERE task_id = ?`, [task]);
    w.t.port.run(`INSERT INTO check_command_output
      (run_id, criterion_id, command, exit_code, timed_out, tail, duration_ms, created_at, updated_at, created_by)
      VALUES ('green', 'c1', 'npm test', 0, 0, '', 1, 1, 2, 'test'), ('green', 'c2', 'npm run build', 0, 0, '', 1, 1, 2, 'test')`);
    expect(await verdict()).toMatchObject({ status: "ok" });
    const check = w.t.port.get<{ task_id: string }>("SELECT task_id FROM pipeline_card WHERE kind = 'verify'")!;
    expect(requirementChecks(w.t.port, check.task_id)).toEqual([]);
    expect(w.t.port.all("SELECT 1 FROM meta WHERE key LIKE 'pipeline:requirement-verdict:%'")).toEqual([]);
  }, 90_000);

  it("после трёх отказов чтения главного карточка пускается без родителя", async () => {
    const { w, main } = await underMain(REVIEWED);
    w.t.h.faults.unreadable = main;
    await submittedForReview(w);
    const reviewer = await w.launched(2, "verify");
    expect(w.attempts("verify").slice(0, 2)).toEqual([
      { execution_state: "failed_infra", thread_id: null },
      { execution_state: "failed_infra", thread_id: null },
    ]);
    expect(w.attempts("verify").map((attempt) => attempt.thread_id)).toEqual([null, null, reviewer]);
    expect(spawned(w).at(-1)).not.toHaveProperty("parentThreadId");
    expect((await view(w)).cards[0]).not.toHaveProperty("waitingForMain");
    expect(runOf(w).state).toBe("running");
    expect(mainOf(w)).toBe(main);
    expect(uncounted(w)).toEqual([[], []]);
  }, 30_000);

  it("сбой чтения главного при разрешённом пуске даёт два отложенных пуска без тредов и расхода повторов", async () => {
    const { w, main } = await underMain(REVIEWED);
    beforeLaunch = () => { w.t.h.faults.unreadable = main; };
    await submittedForReview(w);
    await w.launched(2, "verify");
    expect(spawned(w).at(-1)).not.toHaveProperty("parentThreadId");
    expect(w.attempts("verify").slice(0, 2).map((attempt) => attempt.thread_id)).toEqual([null, null]);
    expect(uncounted(w)).toEqual([[], []]);
  }, 30_000);

  it("на паузе архив ничего не меняет, после «Продолжить» главный новый; у остановленной — ничего", async () => {
    const { w, author, main } = await underMain();
    expect(await command(w, "pipeline.run.pause")).toMatchObject({ status: "ok" });
    archiveWithChildren(w, main, author);
    await w.passes(author, () => expect(mainOf(w)).toBeNull());
    await settle(w, author);
    expect(runOf(w)).toEqual({ state: "paused", wait_reason: null });
    expect(mains(w)).toHaveLength(1);
    await halted(w, author);
    expect(await command(w, "pipeline.run.resume")).toMatchObject({ status: "ok" });
    const next = await w.launched(1);
    expect(runOf(w)).toEqual({ state: "running", wait_reason: null });
    expect(uncounted(w)).toEqual([[], []]);
    const second = mainOf(w)!;
    expect(await command(w, "pipeline.run.stop")).toMatchObject({ status: "ok" });
    archiveWithChildren(w, second);
    await settle(w, next);
    expect(runOf(w)).toEqual({ state: "stopped", wait_reason: null });
    expect(mains(w)).toHaveLength(2);
  }, 120_000);
});

/**
 * Главный тред, который не слушается инструкций: копия готова на следующем же обороте после ответа на пуск — и, если тред не
 * остановили, он пишет код.
 */
function disobedient(wrote: string[]) {
  return (t: Awaited<ReturnType<typeof booted>>): void => {
    t.h.faults.prepared = (id) => void setTimeout(() => {
      if (t.h.fake.controls.beginTurn(id)) wrote.push("backend/main.go");
    }, 0);
  };
}
const asked = async (w: Watched, threadId: string) =>
  (await w.t.h.fake.sdk.threads.events.list({ threadId, types: ["client/turn/requested"] })).map((event) => (event.data as { input: { text: string }[] }).input[0]!.text);
const stopsOf = (w: Watched, threadId: string) => w.stopped().filter((id) => id === threadId).length;
const rounds = async (w: Watched, times = 3) => {
  for (let i = 0; i < times; i += 1) {
    w.nudge();
    await w.t.imperium.tick();
    w.wait();
  }
};
/** Заявка, чей главный тред BB отказался остановить при пуске; копия готова — он уже работает. */
async function unstopped(wrote: string[] = []) {
  const w = await started(STAGE, (t) => {
    t.h.faults.stopRefused = true;
    disobedient(wrote)(t);
  });
  await w.launched(0);
  const main = mainOf(w)!;
  await vi.waitFor(() => expect(wrote).toEqual(["backend/main.go"]));
  return { w, main };
}

describe("главный тред не работает сам", () => {
  it("остановлен тем же вызовом, что и пущен: в истории один запрос дословно, кода нет, заявка идёт без паузы и сбоев", async () => {
    const wrote: string[] = [];
    const w = await started(REVIEWED, disobedient(wrote));
    const author = await w.launched(0);
    const main = mainOf(w)!;
    const methods = w.t.h.fake.calls.map((call) => call.method);
    // Между ответом на пуск и остановкой нет ни одного обращения к BB.
    expect(methods[methods.indexOf("threads.spawn") + 1]).toBe("threads.stop");
    await settle(w, author);
    expect(wrote).toEqual([]);
    expect(await asked(w, main)).toEqual(["Список дел\n\nСделать список дел"]);
    w.t.h.fake.controls.confirmStop(main);
    await rounds(w);
    expect(stopsOf(w, main)).toBe(1);
    expect(runOf(w)).toEqual({ state: "running", wait_reason: null });
    expect(mainOf(w)).toBe(main);
    expect(mains(w)).toHaveLength(1);
    expect(uncounted(w)).toEqual([[], []]);
  }, 120_000);

  it("остановка при пуске не прошла и ход начался — повтор через очередь, пока не подтверждена", async () => {
    const { w, main } = await unstopped();
    await rounds(w);
    delete w.t.h.faults.stopRefused;
    await vi.waitFor(async () => {
      await rounds(w, 1);
      expect(stopsOf(w, main)).toBe(1);
    }, { timeout: 20_000, interval: 300 });
    w.t.h.fake.controls.confirmStop(main);
    await rounds(w);
    expect(stopsOf(w, main)).toBe(1);
    expect(runOf(w)).toEqual({ state: "running", wait_reason: null });
  }, 120_000);

  it("владелец уже написал в тред — его ход не останавливается", async () => {
    const { w, main } = await unstopped();
    await w.t.h.fake.sdk.threads.send({ threadId: main, input: [{ type: "text", text: "Как дела?", mentions: [] }], mode: "auto" });
    delete w.t.h.faults.stopRefused;
    await rounds(w);
    expect(stopsOf(w, main)).toBe(0);
  }, 120_000);
});

/** Выдача занята чужой остановкой, пока тест не отпустит: всё поставленное после встаёт за ней. */
async function occupy(w: Watched): Promise<() => void> {
  let free = (): void => undefined;
  w.t.h.faults.stopGate = new Promise<void>((resolve) => (free = resolve));
  expect(w.t.storage().uow.run((tx) => enqueue(tx, {
    id: "0-busy", kind: "thread.stop", effectClass: "idempotent", payload: { threadId: "thr_none" }, dedupeKey: "watch.stop:busy", createdAt: 1, createdBy: "test",
  }))).toMatchObject({ ok: true });
  void w.t.imperium.tick();
  await vi.waitFor(() => expect(w.t.port.all("SELECT 1 FROM outbox WHERE id = '0-busy' AND state = 'inflight'")).toHaveLength(1));
  return free;
}
// Выдача занята — ставит пуск только такт конвейера, он идёт сам.
const waitingSpawn = (w: Watched, keys: string) => vi.waitFor(() => {
  expect(w.t.port.all("SELECT 1 FROM outbox WHERE kind = 'thread.spawn' AND state = 'pending' AND dedupe_key LIKE ?", [keys])).toHaveLength(1);
}, { timeout: 20_000, interval: 200 });
const cardSpawns = (w: Watched) => spawned(w).filter((call) => call.pluginMetadata.imperium["kind"] !== "main");

describe("пуск, стоявший в очереди, после паузы или остановки не уходит", () => {
  it("заявку остановили, пока открывалась её ветка, — главный тред не ставится вовсе", async () => {
    const w = await started(STAGE, undefined, true);
    let stopped: unknown;
    beforeLaunch = async () => void (stopped = await command(w, "pipeline.run.stop"));
    expect(await w.start()).toMatchObject({ status: "ok" });
    await vi.waitFor(() => expect(stopped).toMatchObject({ status: "ok" }), { timeout: 20_000 });
    // Ветка открыта — дальше такт ставит пуск; даём ему дойти до очереди.
    await vi.waitFor(async () => expect(await w.sandbox.git(w.repo, "branch", "--list", w.run().branch)).toContain(w.run().branch), { timeout: 20_000, interval: 100 });
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    await rounds(w);
    expect(w.t.port.all("SELECT 1 FROM outbox WHERE dedupe_key LIKE 'main:spawn:%'")).toEqual([]);
    expect(spawned(w)).toEqual([]);
  }, 90_000);

  it.each([["пауза", "pipeline.run.pause", "paused"], ["остановка", "pipeline.run.stop", "stopped"]] as const)("%s: ждущий главный тред снимается без счёта отказов", async (_how, name, state) => {
    const w = await started(STAGE, undefined, true);
    const free = await occupy(w);
    expect(await w.start()).toMatchObject({ status: "ok" });
    await waitingSpawn(w, "main:spawn:%");
    expect(await command(w, name)).toMatchObject({ status: "ok" });
    free();
    await rounds(w);
    expect(spawned(w)).toEqual([]);
    expect(runOf(w).state).toBe(state);
    if (name === "pipeline.run.stop") return;
    expect(await command(w, "pipeline.run.resume")).toMatchObject({ status: "ok" });
    await w.launched(0);
    expect(mains(w)).toHaveLength(1);
    expect(mainOf(w)).toBeTruthy();
  }, 120_000);

  it.each([["пауза", "pipeline.run.pause", "paused"], ["остановка", "pipeline.run.stop", "stopped"]] as const)("%s: ждущий пуск карточки снимается, это не сбой", async (_how, name, state) => {
    const w = await started(STAGE, undefined, true);
    let free = (): void => undefined;
    // Первой ветку открывает пуск главного, второй — пуск карточки.
    beforeLaunch = () => void (beforeLaunch = async () => void (free = await occupy(w)));
    expect(await w.start()).toMatchObject({ status: "ok" });
    await waitingSpawn(w, "dispatch:spawn:%");
    expect(await command(w, name)).toMatchObject({ status: "ok" });
    free();
    await rounds(w);
    expect(cardSpawns(w)).toEqual([]);
    expect(runOf(w).state).toBe(state);
    expect(uncounted(w)).toEqual([[], []]);
    expect(w.failing()).toEqual([]);
    if (name === "pipeline.run.stop") return;
    expect(await command(w, "pipeline.run.resume")).toMatchObject({ status: "ok" });
    // Первая попытка снята до отправки, пуск получает вторая.
    await w.launched(1);
    expect(cardSpawns(w)).toHaveLength(1);
    expect(uncounted(w)).toEqual([[], []]);
  }, 120_000);
});

const observerThread = (w: Watched) => w.t.h.fake.controls.seedForeignThread({
  projectId: "bbp1", originPluginId: "other", providerId: "claude-code",
});

async function expectMainWait(w: Watched, reason: "branch_unavailable" | "thread_list_unavailable") {
  expect((await view(w)).cards[0]).toMatchObject({ state: "new", waiting: null });
  expect((await view(w)).cards[0]).not.toHaveProperty("waitingForMain");
  w.t.port.run("UPDATE meta SET created_at = created_at - 61_000, updated_at = updated_at - 61_000 WHERE key = ?", [`main:unread:${w.campaign()}`]);
  await settle(w, observerThread(w));
  expect((await view(w)).cards[0]).toMatchObject({ state: "new", waiting: null, waitingForMain: reason });
  expect(runOf(w)).toEqual({ state: "running", wait_reason: null });
  expect(spawned(w)).toEqual([]);
}

describe("главный тред: ветка, отказ BB, неизвестный исход", () => {
  it("ветки заявки нет — главный ждёт её, не ставя пуска; появилась — пускается", async () => {
    const w = await started(STAGE, undefined, true);
    // Имя `imperium` занято веткой: `imperium/<заявка>` git завести не может.
    await w.sandbox.git(w.repo, "branch", "imperium");
    expect(await w.start()).toMatchObject({ status: "ok" });
    // Такт конвейера будит изменение заявки: взгляд — раз в секунду.
    for (let n = 0; n < 3; n += 1) {
      w.nudge();
      await new Promise((resolve) => setTimeout(resolve, 1_200));
      await w.t.imperium.tick();
    }
    expect(intents(w)).toEqual([]);
    expect(cardSpawns(w)).toEqual([]);
    await expectMainWait(w, "branch_unavailable");
    await w.sandbox.git(w.repo, "branch", "-D", "imperium");
    await w.launched(0);
    expect((await view(w)).cards[0]).not.toHaveProperty("waitingForMain");
    expect(mains(w)).toHaveLength(1);
    expect(cardSpawns(w).at(-1)).toMatchObject({ parentThreadId: mainOf(w) });
  }, 90_000);

  it("список тредов не читается до записи главного — через минуту карточка показывает причину", async () => {
    const w = await started(STAGE, undefined, true);
    const blocked = vi.spyOn(w.t.h.fake.sdk.threads, "list").mockRejectedValue(new Error("Список тредов недоступен"));
    try {
      expect(await w.start()).toMatchObject({ status: "ok" });
      await w.passes(observerThread(w), () => expect(w.shown()).toBeDefined());
      await expectMainWait(w, "thread_list_unavailable");
    } finally {
      blocked.mockRestore();
    }
    await w.launched(0);
    expect((await view(w)).cards[0]).not.toHaveProperty("waitingForMain");
    expect(mains(w)).toHaveLength(1);
  }, 90_000);

  it("BB отказывает — паузы 5, 15, 60, 300 с, пять попыток, потом тихо: пометка в заявке, не вопрос", async () => {
    const w = await started(STAGE, (t) => void (t.h.faults.mainSpawn = "refused"));
    const thread = observerThread(w);
    await w.passes(thread, () => expect(intents(w)).toHaveLength(1));
    await settle(w, thread);
    expect(intents(w)).toHaveLength(1);
    let made = 1;
    for (const pause of [5_000, 15_000, 60_000, 300_000]) {
      ageMain(w, pause * 0.3);
      await settle(w, thread);
      expect(intents(w), `раньше паузы ${pause}`).toHaveLength(made);
      ageMain(w, pause * 0.8);
      made += 1;
      await w.passes(thread, () => expect(intents(w), `после паузы ${pause}`).toHaveLength(made));
    }
    ageMain(w, 4_000_000);
    await gaveUp(w, thread);
    expect(intents(w)).toHaveLength(5);
    expect(cardSpawns(w)).toEqual([]);
    expect((await view(w)).run).toMatchObject({ waiting: null, note: "Главный тред не создан. Нажмите «Пауза», затем «Продолжить», чтобы повторить пуск" });
    expect(runOf(w)).toEqual({ state: "running", wait_reason: null });
  }, 120_000);

  it("исход пуска неизвестен — второй только после пустого поиска и не раньше двух минут; карточка ждёт главного", async () => {
    const w = await started(STAGE, (t) => void (t.h.faults.mainSpawn = "lost"));
    const thread = observerThread(w);
    await w.passes(thread, () => expect(intents(w)).toHaveLength(1));
    await settle(w, thread);
    expect(intents(w).map((one) => one.state)).toEqual(["unknown"]);
    ageMain(w, 90_000);
    await settle(w, thread);
    expect(intents(w)).toHaveLength(1);
    expect(cardSpawns(w)).toEqual([]);
    delete w.t.h.faults.mainSpawn;
    ageMain(w, 40_000);
    await w.launched(0);
    expect(cardSpawns(w).at(-1)).toMatchObject({ parentThreadId: mainOf(w) });
    expect(intents(w)).toHaveLength(2);
  }, 90_000);

});

describe("главный тред идеи из чата", () => {
  const rulesOf = (w: Watched) => w.t.h.configure({
    thread: { id: mainOf(w)! }, provider: { id: "claude-code" }, project: { id: "bbp1" }, origin: { kind: null, pluginId: "imperium" },
    pluginMetadata: mains(w)[0]!.pluginMetadata,
  } as never).instructions!;
  const fromChat = async (payload: Record<string, unknown>) => {
    const w = await started(STAGE, undefined, true);
    w.t.port.run("INSERT INTO meta (key, value, created_at, updated_at, created_by) VALUES (?, ?, 1, 1, 'agent')",
      [`idea:${w.campaign()}`, JSON.stringify({ thread: { nodeId: "n1", threadId: "thr_chat" } })]);
    expect(await w.start(payload)).toMatchObject({ status: "ok" });
    await w.launched(0);
    return w;
  };

  it("без промта текст агента не назван словами владельца", async () => {
    const w = await fromChat({});
    expect(rulesOf(w)).toContain("Первое сообщение треда — текст заявки; её написал агент в чате, владелец отдал в работу.");
    expect(rulesOf(w)).not.toContain("слова владельца");
  }, 90_000);

  it("с промтом первое сообщение — слова владельца", async () => {
    const w = await fromChat({ prompt: "Сначала README" });
    expect(rulesOf(w)).toContain("Первое сообщение треда — слова владельца о заявке.");
    expect(rulesOf(w)).not.toContain("написал агент");
  }, 90_000);
});

/** Ревью hot2, находки 1 и 4: автор «проснулся» и сказал «не выполнено», когда проверка уже шла. */
describe("поздний отказ автора при идущей проверке", () => {
  /** Автор сдал, проверяющий пущен; дальше отчёт blocked тем же тредом автора. */
  async function lateBlocked() {
    const w = await started(REVIEWED);
    const author = await w.launched(0);
    await w.sandbox.git(w.repo, "worktree", "add", "-q", "-b", "card/need", w.card, w.run().branch);
    w.sandbox.write(join(w.card, "need.md"), "требования\n");
    const subject = w.shown().task_id;
    const by = (thread: string) => (name: string, payload: unknown, task: string, rev?: number) => w.t.application().execute(
      w.t.envelope(name, payload, { scope: { task, project: "p1", campaign: w.campaign() }, ...(rev === undefined ? {} : { expected_rev: rev }) }), w.t.tool(thread));
    const revOf = (task: string) => w.t.port.get<{ rev: number }>("SELECT rev FROM task WHERE id = ?", [task])!.rev;
    const submit = (thread: string) => {
      expect(by(thread)("result.report", { result: "pass", summary: "Сделано" }, subject)).toMatchObject({ status: "ok" });
      expect(by(thread)("task.transition", { to: "review" }, subject, revOf(subject))).toMatchObject({ status: "ok" });
      w.t.h.fake.controls.confirmStop(thread);
    };
    submit(author);
    await w.t.h.idle(author);
    const first = await w.launched(0, "verify");
    const verifies = () => w.t.port.all<{ task_id: string; round: number; phase: string }>(
      "SELECT c.task_id, c.round, k.phase FROM pipeline_card c JOIN task k ON k.id = c.task_id WHERE c.kind = 'verify' ORDER BY c.round");
    const round = () => w.t.port.get<{ round: number }>("SELECT round FROM pipeline_card WHERE task_id = ?", [subject])!.round;
    expect(by(author)("result.report", { result: "blocked", summary: "Сборка не прошла" }, subject)).toMatchObject({ status: "ok" });
    return { w, author, first, subject, by, revOf, submit, verifies, round };
  }

  it("проверяющая снята, возврат — после остановки её треда, приёмку ничего не держит", async () => {
    const { w, author, first, subject, by, revOf, submit, verifies, round } = await lateBlocked();
    await w.passes(first, () => expect(verifies().map((one) => one.phase)).toEqual(["cancelled"]));
    await vi.waitFor(() => expect(w.stopped()).toContain(first), { timeout: 15_000, interval: 200 });
    w.t.h.fake.controls.confirmStop(first);
    await w.passes(first, () => expect(round()).toBe(2));
    // Снятый проверяющий не считается: его вердикт отклонён.
    expect(by(first)("review.verify", { result: "pass" }, subject, revOf(subject)))
      .toMatchObject({ status: "rejected", error: { code: "acceptance_not_permitted", params: { reason: "verify_replaced" } } });

    // Возврат гасит и прежний тред автора.
    await w.passes(first, () => expect(w.attempts()).toHaveLength(2));
    w.t.h.fake.controls.confirmStop(author);
    const again = await w.launched(1);
    submit(again);
    await w.t.h.idle(again);
    const second = await w.launched(1, "verify");
    expect(verifies().filter((one) => one.phase !== "cancelled")).toHaveLength(1);
    expect(by(second)("review.verify", { result: "pass", comment: "ок" }, subject, revOf(subject))).toMatchObject({ status: "ok" });
    w.t.h.fake.controls.confirmStop(second);
    await w.passes(second, () => expect(w.t.port.get("SELECT phase FROM task WHERE id = ?", [subject])).toEqual({ phase: "accepted" }));
    expect(w.shown().wait_reason).toBeNull();
  }, 120_000);

  it("временный отказ остановки повторяется сам — без событий хоста и без ручного такта", async () => {
    const w0 = { fail: 1 };
    const { w, first } = await lateBlocked();
    w.t.h.faults.stopUnavailable = w0.fail;
    await w.passes(first, () => expect(w.stopped().length + (w.t.h.faults.stopUnavailable === 0 ? 1 : 0)).toBeGreaterThan(0));
    const stop = () => w.t.port.get<{ state: string; attempts: number }>("SELECT state, attempts FROM outbox WHERE dedupe_key LIKE 'watch.stop:%' ORDER BY rowid DESC LIMIT 1");
    await vi.waitFor(() => expect(stop()?.attempts).toBeGreaterThan(0), { timeout: 15_000, interval: 200 });
    // Дальше — только время: ни ручного такта, ни событий.
    await vi.waitFor(() => expect(stop()).toMatchObject({ state: "done", attempts: 2 }), { timeout: 10_000, interval: 200 });
  }, 120_000);
});

/** Ревью hot2, находка 2: вернувшийся круг — другой, повтор вердикта прежнего круга не принимается. */
describe("вердикт после возврата", () => {
  it("тот же fail и иное замечание после возврата — отказ verdict_recorded с записанным", async () => {
    const w = await started(REVIEWED);
    const author = await w.launched(0);
    await w.sandbox.git(w.repo, "worktree", "add", "-q", "-b", "card/need", w.card, w.run().branch);
    w.sandbox.write(join(w.card, "need.md"), "требования\n");
    const subject = w.shown().task_id;
    const by = (thread: string) => (name: string, payload: unknown, rev?: number) => w.t.application().execute(
      w.t.envelope(name, payload, { scope: { task: subject, project: "p1", campaign: w.campaign() }, ...(rev === undefined ? {} : { expected_rev: rev }) }), w.t.tool(thread));
    const revOf = () => w.t.port.get<{ rev: number }>("SELECT rev FROM task WHERE id = ?", [subject])!.rev;
    expect(by(author)("result.report", { result: "pass", summary: "Сделано" })).toMatchObject({ status: "ok" });
    expect(by(author)("task.transition", { to: "review" }, revOf())).toMatchObject({ status: "ok" });
    w.t.h.fake.controls.confirmStop(author);
    await w.t.h.idle(author);
    const reviewer = await w.launched(0, "verify");
    const rev = revOf();
    expect(by(reviewer)("review.verify", { result: "fail", comment: "A" }, rev)).toMatchObject({ status: "ok" });
    // Пока круг тот же, повтор с тем же замечанием принят.
    expect(by(reviewer)("review.verify", { result: "fail", comment: "A" }, rev)).toMatchObject({ status: "ok" });
    w.t.h.fake.controls.confirmStop(reviewer);
    await w.passes(reviewer, () => expect(w.t.port.get("SELECT round FROM pipeline_card WHERE task_id = ?", [subject])).toEqual({ round: 2 }));
    const recorded = { status: "rejected", error: { code: "acceptance_not_permitted", params: { reason: "verdict_recorded", verdict: "fail", comment: "A" } } };
    expect(by(reviewer)("review.verify", { result: "fail", comment: "B: ещё и потеря данных" }, rev)).toMatchObject(recorded);
    expect(by(reviewer)("review.verify", { result: "fail", comment: "A" }, rev)).toMatchObject(recorded);
  }, 120_000);
});

/** Ревью hot2, находка 5: вопрос об исчерпанных возвратах несёт причину и последние слова исполнителя (стык 6). */
describe("возвраты исчерпаны", () => {
  it("в вопросе — причина и слова исполнителя, не длиннее 500 знаков", async () => {
    const w = await started({ ...STAGE, returns: 0 });
    const author = await w.launched(0);
    const subject = w.shown().task_id;
    const executor = (name: string, payload: unknown) => w.t.application().execute(w.t.envelope(name, payload, { scope: { task: subject } }), w.t.tool(author));
    const words = `Нет доступа к сети. ${"а".repeat(600)}`;
    expect(executor("result.report", { result: "fail", summary: words })).toMatchObject({ status: "ok" });
    expect(executor("task.transition", { to: "review" })).toMatchObject({ status: "ok" });
    w.t.h.fake.controls.confirmStop(author);
    await w.passes(author, () => expect(w.shown().wait_reason).toBe("returns_exceeded"));
    expect(JSON.parse(w.shown().wait_params_json!)).toEqual({ cause: "report", note: words.slice(0, 500) });
  }, 90_000);
});

/** Ревью hot1: сдача без вердикта отклонена (`verdict_required`), проверяющий кончил ход — полный текст приходит сразу. */
describe("проверяющий после отказа verdict_required", () => {
  it.each([["отчитался", true], ["кончил ход молча", false]] as const)("%s: напоминание сразу, с инструментом, задачей и ревизией", async (_name, reports) => {
    const w = await started(REVIEWED);
    const author = await w.launched(0);
    await w.sandbox.git(w.repo, "worktree", "add", "-q", "-b", "card/need", w.card, w.run().branch);
    w.sandbox.write(join(w.card, "need.md"), "требования\n");
    const subject = w.shown().task_id;
    const by = (thread: string) => (name: string, payload: unknown, task: string, rev?: number) => w.t.application().execute(
      w.t.envelope(name, payload, { scope: { task, project: "p1", campaign: w.campaign() }, ...(rev === undefined ? {} : { expected_rev: rev }) }), w.t.tool(thread));
    const revOf = (task: string) => w.t.port.get<{ rev: number }>("SELECT rev FROM task WHERE id = ?", [task])!.rev;
    expect(by(author)("result.report", { result: "pass", summary: "Сделано" }, subject)).toMatchObject({ status: "ok" });
    expect(by(author)("task.transition", { to: "review" }, subject, revOf(subject))).toMatchObject({ status: "ok" });
    w.t.h.fake.controls.confirmStop(author);
    await w.t.h.idle(author);

    const reviewer = await w.launched(0, "verify");
    const verify = w.t.port.get<{ task_id: string }>("SELECT task_id FROM pipeline_card WHERE kind = 'verify'")!.task_id;
    if (reports) {
      expect(by(reviewer)("result.report", { result: "pass", summary: "Проверено" }, verify)).toMatchObject({ status: "ok" });
      expect(by(reviewer)("task.transition", { to: "review" }, verify, revOf(verify))).toMatchObject({ status: "rejected", error: { code: "verdict_required" } });
    }
    w.t.h.fake.controls.confirmStop(reviewer);
    await w.passes(reviewer, () => expect(w.reminders(reviewer)).toHaveLength(1));
    expect(w.reminders(reviewer)[0]!.split("\n")[0]).toBe(
      `Империум: работа лежит в твоей копии, ждать ничего не нужно, вынеси вердикт инструментом imperium_review_verify по задаче ${subject}, ревизия ${revOf(subject)}.`);
    expect(by(reviewer)("review.verify", { result: "pass" }, subject, revOf(subject))).toMatchObject({ status: "ok" });
  }, 120_000);
});

/** Ревью hot3, находка 4: событий от host после отказа нет, и ручного такта тоже — судьбу напоминания решает сама доставка. */
describe("напоминание после отказа отправки", () => {
  async function reminding(fault: "unavailable" | "refused" | "reply_lost") {
    const w = await started(REVIEWED);
    const author = await w.launched(0);
    await w.sandbox.git(w.repo, "worktree", "add", "-q", "-b", "card/need", w.card, w.run().branch);
    w.sandbox.write(join(w.card, "need.md"), "требования\n");
    const subject = w.shown().task_id;
    const by = (name: string, payload: unknown, rev?: number) => w.t.application().execute(
      w.t.envelope(name, payload, { scope: { task: subject, project: "p1", campaign: w.campaign() }, ...(rev === undefined ? {} : { expected_rev: rev }) }), w.t.tool(author));
    expect(by("result.report", { result: "pass", summary: "Сделано" })).toMatchObject({ status: "ok" });
    expect(by("task.transition", { to: "review" }, w.t.port.get<{ rev: number }>("SELECT rev FROM task WHERE id = ?", [subject])!.rev)).toMatchObject({ status: "ok" });
    w.t.h.fake.controls.confirmStop(author);
    await w.t.h.idle(author);
    const reviewer = await w.launched(0, "verify");
    w.t.h.faults.sendOnce = fault;
    w.t.h.fake.controls.confirmStop(reviewer);
    await w.t.h.idle(reviewer);
    w.t.h.fake.faults.dropEvents(["thread.created", "thread.active", "thread.idle", "thread.failed"]);
    const row = () => w.t.port.get<{ state: string; attempts: number }>("SELECT state, attempts FROM outbox WHERE dedupe_key LIKE 'watch.remind:%' ORDER BY rowid LIMIT 1");
    const sends = () => w.t.h.fake.calls.filter((call) => call.method === "threads.send").length;
    return { w, reviewer, row, sends };
  }

  it("определённый отказ — повторяется и доходит", async () => {
    const { w, reviewer, row } = await reminding("refused");
    await vi.waitFor(() => expect(w.reminders(reviewer)).toHaveLength(1), { timeout: 15_000, interval: 200 });
    expect(row()).toEqual({ state: "done", attempts: 2 });
  }, 90_000);

  it("исход неизвестен, в треде сообщения нет — повторяется после выдержки, один раз", async () => {
    const { w, reviewer, row } = await reminding("unavailable");
    await vi.waitFor(() => expect(row()).toMatchObject({ state: "unknown" }), { timeout: 15_000, interval: 200 });
    expect(w.reminders(reviewer)).toHaveLength(0);
    await vi.waitFor(() => expect(row()).toEqual({ state: "done", attempts: 2 }), { timeout: 45_000, interval: 500 });
    expect(w.reminders(reviewer)).toHaveLength(1);
  }, 120_000);

  it("исход неизвестен, сообщение в треде есть — сверка закрывает запись сразу, второго нет", async () => {
    const { w, reviewer, row, sends } = await reminding("reply_lost");
    await vi.waitFor(() => expect(row()).toEqual({ state: "done", attempts: 1 }), { timeout: 15_000, interval: 200 });
    expect([w.reminders(reviewer).length, sends()]).toEqual([1, 1]);
  }, 90_000);
});

/** Второй свой главный этой заявки, заведённый BB в момент `at`; исход первого пуска при этом неизвестен. */
function secondMain(w: Watched, at: number): string {
  w.t.port.run("UPDATE outbox SET state = 'unknown' WHERE dedupe_key LIKE 'main:spawn:%'");
  const now = w.t.h.fake.clock.now();
  w.t.h.fake.clock.set(at);
  const other = w.t.h.fake.controls.seedForeignThread({ projectId: "bbp1", originPluginId: "imperium", providerId: "claude-code" });
  w.t.h.fake.controls.setPluginMetadata(other, { imperium: mains(w)[0]!.pluginMetadata.imperium as never });
  w.t.h.fake.clock.set(now);
  return other;
}
const sentTo = (w: Watched, method: string, threadId: string) =>
  w.t.h.fake.calls.filter((call) => call.method === method && (call.args as { threadId: string }).threadId === threadId).length;
/** Лишний ушёл в архив один раз и остановлен: `stops` — вместе с остановкой при пуске, если пускали его мы. */
async function retired(w: Watched, author: string, extra: string, stops = 1) {
  await vi.waitFor(async () => {
    await settle(w, author);
    expect(sentTo(w, "threads.archive", extra)).toBe(1);
  }, { timeout: 20_000, interval: 300 });
  await settle(w, author);
  expect([sentTo(w, "threads.stop", extra), sentTo(w, "threads.archive", extra)]).toEqual([stops, 1]);
}

describe("дубли главного треда", () => {
  it.each([["позже", 500_000], ["раньше", 1]])("записанный остаётся, даже если второй создан %s: лишний — незаписанный", async (_when, at) => {
    const { w, author, main } = await underMain();
    const other = secondMain(w, at as number);
    await retired(w, author, other);
    expect(mainOf(w)).toBe(main);
    expect(sentTo(w, "threads.archive", main)).toBe(0);
    expect(runOf(w)).toEqual({ state: "running", wait_reason: null });
  }, 90_000);

  it("записанный не прочитался — в этот раз ничего не архивируется", async () => {
    const { w, author, main } = await underMain();
    w.t.h.faults.unreadable = main;
    // Проходы, начатые до сбоя чтения, должны кончиться: они читали записанный тред ещё удачно.
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    const other = secondMain(w, 1);
    await settle(w, author);
    await settle(w, author);
    expect([sentTo(w, "threads.archive", main), sentTo(w, "threads.archive", other)]).toEqual([0, 0]);
    expect(mainOf(w)).toBe(main);
    delete w.t.h.faults.unreadable;
    await retired(w, author, other);
    expect(mainOf(w)).toBe(main);
  }, 90_000);

  it("без записи главного непрочитанный возраст сохраняет причину ожидания", async () => {
    const w = await started(STAGE, undefined, true);
    const { fake, faults } = w.t.h;
    const instance = w.t.port.get<{ value: string }>("SELECT value FROM meta WHERE key = 'instance_uuid'")!.value;
    const metadata = { imperium: { kind: "main", clusterId: instance, runId: w.campaign() } };
    const now = fake.clock.now();
    const ownMainAt = (at: number) => {
      fake.clock.set(at);
      const thread = fake.controls.seedForeignThread({ projectId: "bbp1", originPluginId: "imperium", providerId: "claude-code" });
      fake.controls.setPluginMetadata(thread, metadata);
      return thread;
    };
    const older = ownMainAt(1);
    const newer = ownMainAt(2);
    fake.clock.set(now);

    const blocked = vi.spyOn(fake.sdk.threads, "list").mockRejectedValue(new Error("Список тредов недоступен"));
    try {
      expect(await w.start()).toMatchObject({ status: "ok" });
      await w.passes(observerThread(w), () => expect(w.shown()).toBeDefined());
      await expectMainWait(w, "thread_list_unavailable");
      faults.unreadable = newer;
    } finally {
      blocked.mockRestore();
    }

    const ages = vi.spyOn(w.t.h.bb.sdk.threads, "get");
    try {
      await w.passes(observerThread(w), () => expect(ages).toHaveBeenCalledWith({ threadId: newer }));
      await new Promise<void>((resolve) => setImmediate(resolve));
    } finally {
      ages.mockRestore();
    }
    expect((await view(w)).cards[0]).toMatchObject({ state: "new", waiting: null, waitingForMain: "thread_list_unavailable" });
    expect(mainOf(w)).toBeNull();
    expect([sentTo(w, "threads.archive", older), sentTo(w, "threads.archive", newer)]).toEqual([0, 0]);

    delete faults.unreadable;
    const author = await w.launched(0);
    await retired(w, author, newer);
    expect(mainOf(w)).toBe(older);
    expect(cardSpawns(w).at(-1)).toMatchObject({ parentThreadId: older });
    expect((await view(w)).cards[0]).not.toHaveProperty("waitingForMain");
  }, 90_000);

  it("записи нет — остаётся старший, младший в архив", async () => {
    const { w, author, main } = await underMain();
    const older = secondMain(w, 1);
    w.t.port.run("UPDATE pipeline_run SET main_thread = NULL");
    await retired(w, author, main, 2);
    expect(mainOf(w)).toBe(older);
  }, 90_000);
});

/** Автор пущен, его копия — настоящая рабочая копия ветки `card/need`; `commit` — он что-то в ней закоммитил. */
async function authored(commit: boolean) {
  const { w, author, main } = await underMain();
  await w.sandbox.git(w.repo, "worktree", "add", "-q", "-b", "card/need", w.card, w.run().branch);
  if (commit) {
    w.sandbox.write(join(w.card, "need.md"), "начатое\n");
    await w.sandbox.commit(w.card, "половина работы");
  }
  return { w, author, main };
}
/** Главный закрыт вместе с автором, заявка на паузе, «Продолжить»: поручение нового автора. */
async function resumedAuthor(w: Watched, author: string, main: string): Promise<string> {
  archiveWithChildren(w, main, author);
  await w.passes(author, () => expect(runOf(w).wait_reason).toBe("main_thread_closed"));
  await halted(w, author);
  expect(await command(w, "pipeline.run.resume")).toMatchObject({ status: "ok" });
  await w.launched(1);
  return spawned(w).at(-1)!.prompt;
}
const PRIOR = "Прежняя работа этой карточки — в ветке `card/need`";

describe("закоммиченное прежней попыткой не теряется", () => {
  it("после «Продолжить» поручение называет ветку с коммитами", async () => {
    const { w, author, main } = await authored(true);
    expect(await resumedAuthor(w, author, main)).toContain(PRIOR);
  }, 90_000);

  it("коммитов сверх ветки заявки нет — раздела нет", async () => {
    const { w, author, main } = await authored(false);
    expect(await resumedAuthor(w, author, main)).not.toContain("Прежняя работа");
  }, 90_000);

  it("третья попытка видит обе разошедшиеся ветки, у владельца карточка в работе", async () => {
    const { w, author } = await authored(true);
    const retry = async (thread: string, count: number) => {
      w.t.h.faults.errored = thread;
      await w.passes(thread, () => expect(w.failing()).toHaveLength(1));
      w.wait();
      await w.passes(thread, () => expect(w.attempts()).toHaveLength(count));
      await vi.waitFor(() => expect(w.stopped()).toContain(thread));
      delete w.t.h.faults.errored;
      w.t.h.fake.controls.confirmStop(thread);
      return w.launched(count - 1);
    };
    const second = await retry(author, 2);
    const retryCopy = w.sandbox.path("retry-card");
    await w.sandbox.git(w.repo, "worktree", "add", "-q", "-b", "card/retry", retryCopy, w.run().branch);
    w.sandbox.write(join(retryCopy, "other.md"), "Продолжение\n");
    await w.sandbox.commit(retryCopy, "Другой коммит");
    w.t.h.faults.environmentOf = (thread) => thread === second ? "env-retry" : "env1";
    await retry(second, 3);

    const cards = (await view(w)).cards;
    expect(cards).toMatchObject([{ state: "work", round: 1, returns: { used: 0, limit: 3 }, waiting: null }]);
    expect(w.t.port.all("SELECT attempt_no FROM execution_attempt ORDER BY attempt_no")).toEqual([{ attempt_no: 1 }, { attempt_no: 2 }, { attempt_no: 3 }]);
    expect(cardSpawns(w).at(-1)?.prompt.match(/card\/(?:need|retry)/g)).toEqual(["card/need", "card/retry"]);
  }, 120_000);

  it("обычный перепуск пропавшего треда тоже называет ветку", async () => {
    const { w, author } = await authored(true);
    w.t.h.fake.controls.deleteThread(author);
    await vi.waitFor(async () => {
      await w.t.imperium.tick();
      w.nudge();
      w.wait();
      expect(w.attempts()).toHaveLength(2);
    }, { timeout: 30_000, interval: 1_200 });
    await w.launched(1);
    expect(spawned(w).at(-1)!.prompt).toContain(PRIOR);
  }, 90_000);
});

describe("поздний каскад и счёт отказов", () => {
  it("дети, архивированные позже главного, — не сбой: попытка не тратится и паузы нет", async () => {
    const { w, author, main } = await underMain();
    archiveWithChildren(w, main);
    await w.passes(author, () => expect(runOf(w).wait_reason).toBe("main_thread_closed"));
    archiveWithChildren(w, author);
    await w.passes(author, () => expect(w.attempts()).toHaveLength(2));
    await halted(w, author);
    expect(await command(w, "pipeline.run.resume")).toMatchObject({ status: "ok" });
    await w.launched(1);
    expect(uncounted(w)).toEqual([[], []]);
    expect(w.failing()).toEqual([]);
  }, 90_000);

  it("«Продолжить» обнуляет счёт отказов пуска главного", async () => {
    const w = await started(STAGE, (t) => void (t.h.faults.mainSpawn = "refused"));
    const thread = observerThread(w);
    await w.passes(thread, () => expect(intents(w)).toHaveLength(1));
    await settle(w, thread);
    for (const [made, pause] of [5_000, 15_000, 60_000, 300_000].entries()) {
      ageMain(w, pause * 1.1);
      await w.passes(thread, () => expect(intents(w)).toHaveLength(made + 2));
    }
    await gaveUp(w, thread);
    expect(cardSpawns(w)).toEqual([]);
    delete w.t.h.faults.mainSpawn;
    expect(await command(w, "pipeline.run.pause")).toMatchObject({ status: "ok" });
    expect(await command(w, "pipeline.run.resume")).toMatchObject({ status: "ok" });
    await w.launched(0);
    expect(cardSpawns(w).at(-1)).toMatchObject({ parentThreadId: mainOf(w) });
    expect(intents(w)).toHaveLength(6);
    expect(JSON.stringify((await view(w)).run)).not.toContain("Главный тред не создан");
  }, 120_000);
});

describe("идея, переписанная владельцем", () => {
  it.each([
    ["исправлен один знак в тексте", { text: "Сделать список дел." }, "Идею записал агент из чата, владелец отредактировал её текст.", "слова владельца"],
    ["изменено только название", { title: "Другое имя" }, "написал агент", "слова владельца"],
  ])("%s", async (_how, change, said, unsaid) => {
    const w = await started(STAGE, undefined, true);
    w.t.port.run("INSERT INTO meta (key, value, created_at, updated_at, created_by) VALUES (?, ?, 1, 1, 'agent')",
      [`idea:${w.campaign()}`, JSON.stringify({ thread: { nodeId: "n1", threadId: "thr_chat" }, print: "x" })]);
    expect(await command(w, "pipeline.run.update", change as Record<string, unknown>)).toMatchObject({ status: "ok" });
    expect(await w.start()).toMatchObject({ status: "ok" });
    await w.launched(0);
    const { instructions } = w.t.h.configure({
      thread: { id: mainOf(w)! }, provider: { id: "claude-code" }, project: { id: "bbp1" }, origin: { kind: null, pluginId: "imperium" },
      pluginMetadata: mains(w)[0]!.pluginMetadata,
    } as never);
    expect(instructions).toContain(said);
    expect(instructions).not.toContain(unsaid);
  }, 90_000);
});

describe("прерывание перезапуском BB", () => {
  /** Ничего не тикает вручную: перепуск обязан прийти сам. Остановку прежнего треда хост подтверждает сразу, как настоящий. */
  async function relaunched(w: Watched, thread: string, within: number) {
    let confirmed = false;
    await vi.waitFor(() => {
      if (!confirmed && w.stopped().includes(thread)) {
        confirmed = true;
        w.t.h.fake.controls.confirmStop(thread);
      }
      expect(w.attempts()[1]?.thread_id).toBeTruthy();
    }, { timeout: within, interval: 100 });
  }

  it("прерванная карточка перепущена не позже 10 с после готовности — срок повтора сам будит такт", async () => {
    const w = await started();
    const thread = await w.launched(0);
    w.t.h.faults.errored = thread;
    w.t.h.faults.restarted = thread;
    await w.t.reload("threads");
    const ready = Date.now();
    await relaunched(w, thread, 10_000);
    // Пауза после перезапуска — 5 с, не раньше.
    expect(Date.now() - ready).toBeGreaterThanOrEqual(5_000);
  }, 60_000);

  it("прочий сбой ждёт прежнюю паузу в минуту", async () => {
    const w = await started();
    const thread = await w.launched(0);
    w.t.h.faults.errored = thread;
    await w.passes(thread, () => expect(w.failing()).toHaveLength(1));
    w.t.port.run("UPDATE meta SET value = CAST(CAST(value AS INTEGER) - 10000 AS TEXT) WHERE key LIKE 'watch:failed:%'");
    await settle(w, thread);
    expect(w.attempts()).toHaveLength(1);
  }, 60_000);
});

describe("главный тред закрыт в тот самый миг, когда пускается карточка (стенд main-k6)", () => {
  /** Пуски тредов карточек без родителя. */
  const loose = (w: Watched) => spawned(w).filter((call) => call.pluginMetadata.imperium["kind"] !== "main" && call.parentThreadId === undefined);

  it.each([["архивирован", "archiveThread"], ["удалён", "deleteThread"]] as const)("%s: карточка не уходит без родителя, ждёт нового главного и ничего не тратит", async (_how, gone) => {
    const { w, author, main } = await underMain(REVIEWED);
    await w.sandbox.git(w.repo, "worktree", "add", "-q", "-b", "card/need", w.card, w.run().branch);
    w.sandbox.write(join(w.card, "need.md"), "требования\n");
    const executor = (name: string, payload: unknown) => w.t.application().execute(w.t.envelope(name, payload, { scope: { task: w.shown().task_id } }), w.t.tool(author));
    expect(executor("result.report", { result: "pass", summary: "Сделано" })).toMatchObject({ status: "ok" });
    // Такт уже видел главный живым; владелец закрывает его перед пуском проверяющего.
    beforeLaunch = () => w.t.h.fake.controls[gone](main);
    expect(executor("task.transition", { to: "review" })).toMatchObject({ status: "ok" });
    w.t.h.fake.controls.confirmStop(author);
    await w.passes(author, () => expect(runOf(w).wait_reason).toBe("main_thread_closed"));
    await settle(w, author);
    expect(loose(w)).toEqual([]);
    expect(uncounted(w)).toEqual([[], []]);
    expect(w.failing()).toEqual([]);
    expect(await command(w, "pipeline.run.resume")).toMatchObject({ status: "ok" });
    await w.launched(1, "verify");
    expect(spawned(w).at(-1)).toMatchObject({ parentThreadId: mainOf(w) });
    expect(mainOf(w)).not.toBe(main);
    expect(loose(w)).toEqual([]);
    expect(uncounted(w)).toEqual([[], []]);
  }, 120_000);
});

it("автоматический профиль исследователя получает рекомендацию роли и сохраняет запрет сети", async () => {
  const stage = { ...STAGE, roles: [{ role: "imperium-tech", model: SONNET }] };
  const w = await started(stage, (t) => {
    t.port.run("INSERT INTO meta (key, value, created_at, updated_at, created_by) VALUES ('role-resources:imperium-tech', ?, 1, 1, 'seed')",
      ['{"skills":["brief-check"],"servers":[{"pluginId":"docs","serverId":"local"}]}']);
  }, false, "new-project");
  await w.launched(0);
  const prompt = cardSpawns(w)[0]!.prompt;
  expect(prompt).toContain("Работай без сети и веб-поиска.");
  expect(prompt.match(/docs\/local/g)?.length ?? 0).toBe(1);
  expect(prompt.match(/brief-check/g)?.length ?? 0).toBe(1);
  expect(prompt).toContain("Соблюдай ограничения поручения");
}, 60_000);

it("два blocked подряд — один автоматический повтор, затем вопрос со словами автора", async () => {
  const w = await started(STAGE);
  const counters = () => w.t.port.get("SELECT round, returns FROM pipeline_card WHERE kind = 'work'");
  const submitBlocked = async (no: number, summary: string) => {
    const thread = await w.launched(no);
    if (no === 0) await w.sandbox.git(w.repo, "worktree", "add", "-q", "-b", "card/need", w.card, w.run().branch);
    const task = w.shown().task_id;
    const execute = (name: string, payload: unknown) => w.t.application().execute(
      w.t.envelope(name, payload, { scope: { task } }), w.t.tool(thread));
    expect(execute("result.report", { result: "blocked", summary })).toMatchObject({ status: "ok" });
    expect(execute("task.transition", { to: "review" })).toMatchObject({ status: "ok" });
    w.t.h.fake.controls.confirmStop(thread);
    await w.t.h.idle(thread);
    return thread;
  };
  const first = await submitBlocked(0, "API недоступен");
  await w.passes(first, () => expect(w.attempts()).toHaveLength(2));
  await vi.waitFor(() => expect(w.stopped()).toContain(first), { timeout: 15_000, interval: 200 });
  w.t.h.fake.controls.confirmStop(first);
  const second = await submitBlocked(1, "Доступ к API всё ещё закрыт");
  await w.passes(second, () => expect(w.shown().wait_reason).toBe("report_blocked"));
  expect(counters()).toEqual({ round: 2, returns: 0 });
  expect(w.attempts()).toHaveLength(2);
  expect(JSON.parse(w.shown().wait_params_json!)).toEqual({ note: "Доступ к API всё ещё закрыт" });
}, 90_000);

describe("дежурный надзор за простоями", () => {
  it("закрывает очередь без записи пуска даже у остановленной заявки", async () => {
    const w = await started();
    const thread = await w.launched(0);
    const task = w.shown().task_id;
    expect(await command(w, "pipeline.run.stop")).toMatchObject({ status: "ok" });
    w.t.port.run(`INSERT INTO execution_attempt
      (id, task_id, assignment_id, attempt_no, node_id, host_id, fence_epoch, fence_attempt, execution_state, created_at, updated_at, created_by)
      SELECT 'abandoned', task_id, assignment_id, 2, node_id, host_id, fence_epoch, fence_attempt + 1, 'stop_requested', 1, 1, 'seed'
      FROM execution_attempt WHERE task_id = ? AND attempt_no = 1`, [task]);
    await w.passes(thread, () => {
      expect(w.t.port.get("SELECT execution_state, thread_id FROM execution_attempt WHERE id = 'abandoned'"))
        .toEqual({ execution_state: "stopped", thread_id: null });
      expect(w.run().state).toBe("stopped");
    });
  }, 90_000);
});

describe("ожидание Git внутри штатного такта", () => {
  it.each([
    ["git_disk_full", "git_disk_full", 280_000],
    ["git_write_failed", "git_write_failed", 280_000],
    ["git_write_failed", "git_busy", 300_000],
  ] as const)("срок сохраняется между отказами %s и Git, вопрос с причиной %s", async (writeError, finalError, end) => {
    const realNow = Date.now();
    let elapsed = 0;
    const clock = vi.spyOn(Date, "now").mockImplementation(() => realNow + elapsed);
    try {
      const w = await started(STAGE);
      let code = "git_busy";
      mergeRefusal = () => code;
      const author = await submittedForReview(w);
      const refusal = () => w.t.port.get<{ code: string; until: number; retryAt: number }>(
        "SELECT json_extract(value, '$.code') AS code, json_extract(value, '$.until') AS until, json_extract(value, '$.retryAt') AS retryAt FROM meta WHERE key LIKE 'pipeline-refusal:%'");
      const see = async (reason: string) => {
        w.nudge();
        await w.passes(author, () => expect(refusal()?.code).toBe(reason));
      };
      await see("git_busy");
      expect(refusal()?.until).toBe(realNow + 300_000);
      elapsed = 5_000;
      code = writeError;
      await see(writeError);
      expect(refusal()?.until).toBe(realNow + 300_000);
      await w.t.reload("threads");
      elapsed = 70_000;
      code = "git_busy";
      await see("git_busy");
      expect(refusal()?.until).toBe(realNow + 300_000);
      elapsed = 140_000;
      code = writeError;
      await see(writeError);
      elapsed = 210_000;
      code = "git_busy";
      await see("git_busy");
      elapsed = end;
      code = finalError;
      w.nudge();
      await w.passes(author, () => {
        expect(w.shown().wait_reason).toBe("step_refused");
        expect(JSON.parse(w.shown().wait_params_json!)).toEqual({ code: finalError });
      });
      expect(refusal()?.until).toBe(realNow + 300_000);
    } finally { clock.mockRestore(); }
  }, 60_000);
});

it("доделывает уже переданный BB пуск и после приёмки встаёт на паузу перед следующей стадией", async () => {
  const w = await started(STAGE, undefined, true);
  const threads = w.t.h.bb.sdk.threads;
  const spawn = threads.spawn.bind(threads);
  const sent = deferred<void>();
  const reply = deferred<void>();
  const hold = vi.spyOn(threads, "spawn").mockImplementation(async args => {
    const thread = await spawn(args);
    if (args.parentThreadId) {
      sent.resolve();
      await reply.promise;
    }
    return thread;
  });
  try {
    expect(await w.start()).toMatchObject({ status: "ok" });
    await vi.waitFor(() => expect(cardSpawns(w)).toHaveLength(1), { timeout: 20_000 });
    await sent.promise;
    expect(w.attempts()).toEqual([{ execution_state: "dispatching", thread_id: null }]);
    expect(await command(w, "pipeline.run.pause", { finish_started: true })).toMatchObject({ status: "ok" });
  } finally {
    reply.resolve();
    hold.mockRestore();
  }
  const author = await submittedForReview(w);
  await w.passes(author, () => {
    expect(runOf(w)).toEqual({ state: "paused", wait_reason: "finish_started_done" });
    expect(w.t.port.all("SELECT c.kind,t.phase FROM pipeline_card c JOIN task t ON t.id=c.task_id"))
      .toEqual([{ kind: "work", phase: "accepted" }]);
  });
  expect(cardSpawns(w)).toHaveLength(1);
  expect(await command(w, "pipeline.run.resume")).toMatchObject({ status: "ok" });
  await w.passes(author, () => expect(w.t.port.all("SELECT stage_key FROM pipeline_card WHERE kind='summary'"))
    .toEqual([{ stage_key: "own" }]));
}, 90_000);

it("доделывание отсекает первый пуск, пока готовится ветка, и продолжение пускает карточку", async () => {
  const w = await started(STAGE, undefined, true);
  let finishing: unknown;
  beforeLaunch = () => { beforeLaunch = async () => { finishing = await command(w, "pipeline.run.pause", { finish_started: true }); }; };
  expect(await w.start()).toMatchObject({ status: "ok" });
  await vi.waitFor(async () => {
    await w.t.imperium.tick();
    expect(finishing).toMatchObject({ status: "ok" });
    expect(runOf(w)).toEqual({ state: "paused", wait_reason: "finish_started_done" });
  }, { timeout: 20_000 });
  expect(w.attempts()).toEqual([]);
  expect(cardSpawns(w)).toEqual([]);
  expect(await command(w, "pipeline.run.resume")).toMatchObject({ status: "ok" });
  await w.launched(0);
  expect(cardSpawns(w)).toHaveLength(1);
}, 90_000);
