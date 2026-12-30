// P3C-06 после слияния (D957): права открыты настоящим загрузчиком корня (P6A-12); пуск, проверка и снятие удержания
// идут через RPC, их чтения хоста — до команды.
import { createHash } from "node:crypto";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { nodeIdentity } from "../src/composition/node-local.ts";
import { imperiumParts } from "../src/composition/root.ts";
import { appendEvent } from "../src/core/storage/journal.ts";
import { createUnitOfWork, type Tx } from "../src/core/storage/unit-of-work.ts";
import { statusLabel } from "../src/ui/i18n/status-label.ts";
import { host, meta, owned, seedExecutor, settle, sql, start, unloadAll } from "./support/adapter-bb-kit.ts";
import { disposeStorageHosts } from "./support/fake-storage-host.ts";
import { journal, seedAssignedTask } from "./support/launch-world.ts";
import { requireCardRound, requireManual } from "../src/core/application/pipeline-gate.ts";
import { addCard, createRun, saveVersion, startRun } from "../src/core/orchestration/pipeline/store.ts";
import { checkPrepare } from "../src/composition/checks.ts";
import { createRustCore } from "../src/adapters/bb/rust-core.ts";
import { graphCore } from "../src/composition/graph-core.ts";
import { launchPrepare } from "../src/composition/launch.ts";
import { AGENT_PROFILE_REVISION_TRIGGERS } from "../src/core/storage/migrations/0301-agent-profile-revision.ts";
import { publishedRevision, seedProfile, seedRevision as seedPublished } from "./support/profile-kit.ts";
import type { TransportsHost, TransportsHostOptions } from "./support/transports-host.ts";
import { APPLICATION_RU } from "../src/ui/i18n/ru/application.ts";
import { shownPayload } from "./support/shown-payload.ts";

afterEach(unloadAll);
afterAll(disposeStorageHosts);

/** Слои прав и загрузчик — те, что у корня, без подмены. */
const REAL = { loadSnapshot: imperiumParts.loadSnapshot };
const REPORT = "Готово: отчёт";
const count = (h: TransportsHost, table: "task" | "execution_attempt" | "check_run" | "command_log" | "event") => sql(h).all(`SELECT 1 FROM ${table}`).length;

function seeded(h: TransportsHost, seed: (tx: Tx) => void): void {
  expect(createUnitOfWork(sql(h), () => null).run(seed)).toMatchObject({ ok: true });
}

/** Что у хоста задерживается до `release`: чтение каталога моделей (пуск) либо окружения треда (проверка). */
function gate() {
  let release = (): void => undefined;
  let wait: Promise<void> | undefined;
  const reads = { models: 0, environments: 0, files: 0 };
  /** Диск рабочей копии: путь → текст. */
  const files: Record<string, string> = { "/w/t1/REPORT.md": REPORT };
  return {
    reads,
    files,
    hold(): void {
      wait = new Promise<void>((resolve) => (release = resolve));
    },
    release: () => release(),
    pass: () => wait ?? Promise.resolve(),
  };
}

function hostOptions(g: ReturnType<typeof gate>): TransportsHostOptions {
  return {
    getThread: async (read) => ({ ...(await read()), environmentId: "env1" }),
    areas: {
      providers: {
        list: async () => [{ id: "claude-code", available: true }],
        models: async () => ((g.reads.models += 1), await g.pass(), { models: [{ model: "claude-sonnet-5-5" }], modelLoadError: null }),
      },
      skills: { list: async () => ({ skills: [] }) },
      hosts: {
        // Назначение лежит на `h1`: перечень источника репозитория называет другой host.
        list: async () => [{ id: "h1" }],
        providerCliStatus: async () => ({ "claude-code": { installed: true } }),
        get: async () => ({ id: "h1", os: { version: "15.0" } }),
        pathsExist: async ({ paths }: { paths: string[] }) => ({ existence: Object.fromEntries(paths.map((path) => [path, true])) }),
      },
      environments: { get: async () => ((g.reads.environments += 1), await g.pass(), { hostId: "h1", path: "/w/t1" }) },
      files: {
        read: async ({ path }: { path: string }) => {
          g.reads.files += 1;
          const content = g.files[path];
          if (content === undefined) throw Object.assign(new Error("not found"), { status: 404, code: "ENOENT" });
          const bytes = Buffer.from(content, "utf8");
          return { path, content, contentEncoding: "utf8", sha256: createHash("sha256").update(bytes).digest("hex"), sizeBytes: bytes.length };
        },
      },
      system: { version: async () => ({ currentVersion: "0.52.0" }) },
    },
  };
}

/** Владелец, допущенный при старте узел и задача `t1` в `ready` с назначением на опубликованную ревизию `pr1`. */
async function world(over: TransportsHostOptions = {}, parts: Parameters<typeof owned>[0] = REAL) {
  const g = gate();
  const t = await owned(parts, { ...hostOptions(g), ...over });
  await vi.waitFor(() => expect(nodeIdentity.diagnostics().admitted).toBe(true));
  await vi.waitFor(() => expect(sql(t.h).all("SELECT 1 FROM host_environment")).not.toEqual([]));
  const node = meta(t.h, "node_id");
  seedProfile(sql(t.h), "prof-live");
  seedPublished(sql(t.h), publishedRevision("pr1", "prof-live", ["result.report", "task.update", "review.request"], {
    "model.provider_id": "claude-code", "execution.hosts": ["h1"], "knowledge.limits.brief_chars": 20_000,
  }));
  sql(t.h).run("UPDATE agent_profile SET current_published_rev = 'pr1' WHERE id = 'prof-live'");
  seeded(t.h, (tx) => {
    tx.run("UPDATE campaign SET contract_rev_id = 'contract-1' WHERE id = 'c1'");
    tx.run("INSERT INTO requirement (id, campaign_id, code, text, status, contract_rev_id, created_at, updated_at, created_by) VALUES ('rq1', 'c1', 'R-1', 'Т', 'active', 'contract-1', 1, 1, 'seed')");
    tx.run("INSERT INTO project_binding (id, project_id, node_id, bb_project_id, state, created_at, updated_at, created_by) VALUES ('b1', 'p1', ?, 'bbp1', 'active', 1, 1, 'seed')", [node]);
    journal(tx, "ev-bind-b1", "project.bind", [{ type: "project_binding", id: "b1", rev: 1 }]);
    seedAssignedTask(tx, { node });
    for (const [key, value] of [["launch.allowed_projects", ["bbp1"]], ["launch.attested_providers", ["claude-code"]]] as const) {
      tx.run("INSERT INTO meta (key, value, created_at, updated_at, created_by) VALUES (?, ?, 1, 1, 'seed')", [key, JSON.stringify(value)]);
    }
  });
  return { t, g, node };
}

describe("права открыты", () => {
  it("подписанная команда владельца исполняется с загрузчиком самого корня", async () => {
    const t = await owned(REAL);
    expect(await t.signed("task.create", { scope: { campaign: "c1" }, payload: { title: "Задача" } })).toMatchObject({ status: "ok" });
    expect(count(t.h, "task")).toBe(1);
  });

  it("инструмент исполнителя работает по своей задаче и не работает по чужой", async () => {
    const t = await owned(REAL);
    const threadId = seedExecutor(t);
    const port = sql(t.h);
    seedProfile(port, "prof-1");
    seedPublished(port, publishedRevision("rev-1", "prof-1", ["result.report"]));
    port.run("INSERT INTO task (id, campaign_id, project_id, title, phase, availability, priority, created_at, updated_at, created_by) VALUES ('t2', 'c1', 'p1', 'Чужая', 'work', 'runnable', 0, 1, 1, 'seed')");
    const report = async (task: string) => JSON.parse((await t.h.callTool("imperium_result_report", { scope: { task }, payload: { result: "pass" } }, { threadId })).content[0].text);
    expect(await report("t1")).toMatchObject({ status: "ok" });
    expect(await report("t2")).toMatchObject({ status: "rejected", error: { code: "permission_denied", params: { reason: "not_granted" } } });
    expect(sql(t.h).all("SELECT 1 FROM event WHERE action = 'result.report' AND result = 'ok'")).toHaveLength(1);
  });
});

describe("пуск и снятие удержания через RPC", () => {
  it("attempt.start с сигналом RPC читает хост и заводит попытку; тред создаётся без effects.release: пустое удержание снято при старте", async () => {
    const { t, g } = await world();
    const spawned = () => t.h.fake.calls.filter((call) => call.method === "threads.spawn").length;
    expect(await t.signed("attempt.start", { scope: { task: "t1" }, payload: {}, expected_rev: 6 }, new AbortController().signal)).toMatchObject({ status: "ok", new_rev: 7 });
    expect([g.reads.models, count(t.h, "execution_attempt")]).toEqual([1, 1]);
    await vi.waitFor(() => expect(spawned()).toBe(1));
  });

  it.each([
    ["вызывающий перестал ждать", async (_t: unknown, cancel: AbortController) => cancel.abort()],
    ["плагин выгружен", async (t: { h: TransportsHost }) => t.h.unload()],
  ])("%s во время чтений хоста — attempt.start ничего не записывает", async (_label, leave) => {
    const { t, g } = await world();
    const before = [count(t.h, "execution_attempt"), count(t.h, "command_log"), count(t.h, "event")];
    const cancel = new AbortController();
    g.hold();
    const body = t.command("attempt.start", { scope: { task: "t1" }, payload: {}, expected_rev: 6 });
    const { command_id, scope, payload, expected_rev, correlation_id } = body;
    const answer = t.h.callRpc("attempt.start", { command_id, scope, payload, expected_rev, correlation_id, owner_proof: t.proofOf(body) }, { kind: "client" }, cancel.signal);
    await vi.waitFor(() => expect(g.reads.models).toBe(1));
    await leave(t, cancel);
    g.release();
    expect(await answer).toMatchObject({ status: "rejected", error: { code: "launch_not_prepared", retryable: true } });
    await settle();
    expect([count(t.h, "execution_attempt"), count(t.h, "command_log"), count(t.h, "event")]).toEqual(before);
  });
});

// T1526: у исполнителя есть только поручение и схемы своих инструментов. Значения вызова берутся из них, не из базы.
/** Запись карточки заявки: всё, чего тест не называет, пусто. */
function seedCard(h: TransportsHost, card: {
  task_id: string; kind: "work" | "verify" | "conflict"; subject_task_id?: string; commands?: string[]; what?: string; stage_key?: string; campaign_id?: string; step?: number;
}): void {
  seeded(h, (tx) => addCard(tx as unknown as Parameters<typeof addCard>[0], {
    campaign_id: "c1", stage_key: `stage-${card.task_id}`, plan_key: null, role: null, label: null, what: null, commands: null, subject_task_id: null,
    step: card.kind === "verify" ? 0 : null, round: 1, ...card,
  }, { actor: "seed", now: 1 }));
}

/** Заявка `c1` в работе. */
function seedRun(h: TransportsHost): void {
  sql(h).run("INSERT INTO pipeline_run (campaign_id, pipeline_id, version, branch, state, stage_key, limits_json, started_at, created_at, updated_at, created_by) VALUES ('c1', 'pl1', 1, 'imperium/c1', 'running', 'build', '{}', 1, 1, 1, 'seed')");
}

/** В этой фикстуре такт конвейера выключен, поэтому главный тред уже записан. */
function seedMainThread(h: TransportsHost, campaign: string): string {
  const thread = h.fake.controls.seedForeignThread({ projectId: "bbp1", originPluginId: "imperium", providerId: "claude-code" });
  sql(h).run("UPDATE pipeline_run SET main_thread = ? WHERE campaign_id = ?", [thread, campaign]);
  return thread;
}

/** Исполнитель запущен: тред создан и записан у попытки. */
async function dispatched(over: TransportsHostOptions = {}) {
  // Ревизия мира даёт все три права сдачи.
  const w = await world(over);
  expect(await w.t.signed("attempt.start", { scope: { task: "t1" }, payload: {}, expected_rev: 6 })).toMatchObject({ status: "ok" });
  const spawn = () => w.t.h.fake.calls.find((call) => call.method === "threads.spawn");
  await vi.waitFor(() => expect(spawn()).toBeDefined());
  await vi.waitFor(() => expect(sql(w.t.h).all("SELECT 1 FROM execution_attempt WHERE thread_id IS NOT NULL")).toHaveLength(1));
  const threadId = (await w.t.h.fake.sdk.threads.list({ limit: 10 }))[0]!.id;
  const prompt = (spawn()!.args as { prompt: string }).prompt;
  const call = async (name: string, args: unknown) => JSON.parse((await w.t.h.callTool(name, args, { threadId })).content[0].text) as
    { status: string; error?: { code: string; params: Record<string, unknown> } };
  return { ...w, threadId, prompt, call };
}

describe("исполнитель с одним поручением и схемами инструментов", () => {
  interface Schema { readonly properties: Record<string, Schema>; readonly required?: readonly string[]; readonly enum?: readonly string[] }

  it("отчёт и сдача на проверку приняты: номер задачи — из поручения, формы вызова — из схем", async () => {
    const { t, prompt, threadId, call } = await dispatched();
    const task = /Номер твоей задачи: `([^`]+)`/.exec(prompt)?.[1];
    const [report, handover] = [...prompt.matchAll(/инструментом `([a-z_]+)`/g)].map((match) => match[1]!);
    const target = /с целью `([a-z]+)`/.exec(prompt)?.[1];
    expect([task !== undefined, prompt.includes("scope.task"), report, handover, target])
      .toEqual([true, true, "imperium_result_report", "imperium_task_transition", "review"]);
    expect(t.h.configure(threadId, "claude-code").tools).toEqual(expect.arrayContaining([report, handover]));

    // Обязательны только `scope` и `payload`; ревизию агент не знает и не передаёт.
    const reportSchema = t.h.toolSchema(report!) as Schema;
    const handoverSchema = t.h.toolSchema(handover!) as Schema;
    expect([reportSchema.required, handoverSchema.required]).toEqual([["scope", "payload"], ["scope", "payload"]]);
    expect([reportSchema.properties["scope"]!.required, handoverSchema.properties["scope"]!.required]).toEqual([["task"], ["task"]]);
    expect(reportSchema.properties["payload"]!.required).toEqual(["result"]);
    expect(handoverSchema.properties["payload"]!.properties["to"]!.enum).toContain(target);
    const result = reportSchema.properties["payload"]!.properties["result"]!.enum![0];

    expect(await call(report!, { scope: { task }, payload: { result, summary: "Сделано" } })).toMatchObject({ status: "ok" });
    expect(await call(handover!, { scope: { task }, payload: { to: target } })).toMatchObject({ status: "ok" });
    expect(sql(t.h).all("SELECT phase FROM task WHERE id = 't1'")).toEqual([{ phase: "review" }]);
  });

  it("без номера задачи отказ называет, чего не хватает", async () => {
    const { call } = await dispatched();
    expect(await call("imperium_result_report", { scope: {}, payload: { result: "pass" } }))
      .toMatchObject({ status: "rejected", error: { code: "invalid_input", params: { field: "scope.task" } } });
    expect(await call("imperium_result_report", { payload: { result: "pass" } }))
      .toMatchObject({ status: "rejected", error: { code: "invalid_input", params: { field: "scope" } } });
  });
});

describe("вопрос исполнителя и его ход (T1574)", () => {
  /** Двойник треда: статус и неотвеченные вопросы задаёт тест. */
  async function running() {
    const host = { status: "active", asked: [] as unknown[], reads: [] as string[], fails: false };
    const list = async ({ threadId }: { threadId: string }) => {
      host.reads.push(threadId);
      if (host.fails) throw new Error("host is away");
      return host.asked;
    };
    const w = await dispatched({
      getThread: async (read) => ({ ...(await read()), environmentId: "env1", status: host.status }),
      areas: { ...hostOptions(gate()).areas, threads: { interactions: { list } } },
    });
    const board = async () => (await w.t.h.callRpc("view.board", {})).value.tasks[0].attempt;
    const task = async () => (await w.t.h.callRpc("view.task", { taskId: "t1" })).value.currentAttempt;
    return { ...w, host, board, task };
  }
  const approval = (subject: Record<string, unknown>, reason: string | null, id = "i1", status = "pending") => ({
    id, status, createdAt: 1, turnId: "u1", threadId: "th", payload: { kind: "approval", reason, subject, availableDecisions: ["allow_once", "deny"] },
  });
  const network = approval({ kind: "permission_grant", permissions: { network: { enabled: true }, fileSystem: null } }, "Allow network connection to registry.npmjs.org");

  it("пока тред идёт, попытка работает, а не «ждём первого действия»", async () => {
    const { board, task, host } = await running();
    expect(await board()).toMatchObject({ executionState: "running" });
    expect(await board()).not.toHaveProperty("awaitingAction");
    expect(await board()).not.toHaveProperty("waiting");
    expect(await task()).toMatchObject({ executionState: "running" });
    host.status = "idle";
    expect(await board()).toMatchObject({ executionState: "dispatching", awaitingAction: true });
  });

  it("вопрос в треде — попытка ждёт ответа; ответили — возвращается сама", async () => {
    const { t, board, task, host, threadId } = await running();
    const waiting = { count: 1, kind: "approval", subject: "permission", reason: "Allow network connection to registry.npmjs.org" };
    host.asked = [network];
    for (const read of [board, task]) {
      expect(await read()).toMatchObject({ executionState: "awaiting_input", waiting });
      expect(await read()).not.toHaveProperty("awaitingAction");
    }
    // Читается только тред текущей попытки.
    expect([...new Set(host.reads)]).toEqual([threadId]);
    host.asked = [approval(network.payload.subject, "x", "i1", "resolved")];
    expect(await board()).toMatchObject({ executionState: "running" });
    expect(await board()).not.toHaveProperty("waiting");
    expect(sql(t.h).all("SELECT execution_state FROM execution_attempt")).toEqual([{ execution_state: "dispatching" }]);
  });

  it("вопрос стоящего треда тоже виден; сбой чтения вопросов доску не роняет", async () => {
    const { board, host } = await running();
    host.status = "idle";
    host.asked = [network, approval({ kind: "file_change", sessionGrant: null }, null, "i2")];
    expect(await board()).toMatchObject({ executionState: "awaiting_input", waiting: { count: 2, kind: "approval", subject: "permission" } });
    host.fails = true;
    expect(await board()).toMatchObject({ executionState: "dispatching", awaitingAction: true });
  });

  it("ошибка треда видна на доске и в задаче; возврат останавливает прежнюю попытку", async () => {
    const { t, board, task, host, threadId } = await running();
    const attempt = (await task()).attemptId;
    const db = sql(t.h);
    const readRev = () => db.get<{ rev: number }>("SELECT rev FROM task WHERE id = 't1'")!.rev;
    const rework = () => t.signed("review.reject", {
      scope: { task: "t1" }, expected_rev: readRev(), payload: { attempt_id: attempt, comment: "Продолжите с отчётом" },
    });
    expect(await rework()).toMatchObject({ status: "rejected", error: { code: "transition_not_available" } });
    host.status = "error";
    await t.h.emit("thread.failed", { thread: { id: threadId, status: "error", updatedAt: 2 } });
    await vi.waitFor(async () => expect(await board()).toMatchObject({ attention: "failed" }));
    expect(await task()).toMatchObject({ attention: "failed" });
    expect(await rework()).toMatchObject({ status: "ok" });
    expect(db.all("SELECT attempt_no FROM execution_attempt ORDER BY attempt_no")).toEqual([{ attempt_no: 1 }, { attempt_no: 2 }]);
    expect(db.get("SELECT phase, execution_state FROM task t JOIN execution_attempt a ON a.id = t.current_attempt_id WHERE t.id = 't1'"))
      .toEqual({ phase: "work", execution_state: "queued" });
    expect(db.all("SELECT 1 FROM event WHERE action = 'stop.returned'")).toEqual([{ "1": 1 }]);
    expect(await t.signed("attempt.start", { scope: { task: "t1" }, expected_rev: readRev(), payload: {} }))
      .toMatchObject({ status: "rejected", error: { code: "attempt_still_open" } });
    expect(await rework()).toMatchObject({ status: "rejected", error: { code: "scope_mismatch" } });
  });

  it("событие треда будит окно, только когда изменилось, ждёт ли исполнитель; чужой тред — молчание", async () => {
    const { t, host, threadId, board } = await running();
    // Подписка — с первого чтения доски окном.
    await board();
    const event = (id: string) => t.h.emit("experimental_thread.events", { thread: { id, status: host.status, updatedAt: 1 }, sequence: 1 });
    const sent = () => t.h.signals.filter((signal) => signal.channel === "attempt-activity").map((signal) => signal.payload);
    await t.h.emit("thread.active", { thread: { id: threadId, status: "active", updatedAt: 1 } });
    expect(sent()).toEqual([{ taskId: "t1" }]);
    await event(threadId);
    await event(threadId);
    expect(sent()).toHaveLength(1);
    host.asked = [network];
    await t.h.emit("interaction.pending", { thread: { id: threadId, status: "active", updatedAt: 2 }, interaction: network });
    expect(sent()).toHaveLength(2);
    host.asked = [];
    await event(threadId);
    expect(sent()).toHaveLength(3);
    const reads = host.reads.length;
    await event("thr-чужой");
    expect([sent().length, host.reads.length]).toEqual([3, reads]);
  });
});

describe("вердикт агента по чужой карточке (К5, T1575)", () => {
  const VERIFY = "imperium_review_verify";
  const FULL = { task: "t1", project: "p1", campaign: "c1" };
  type Spawned = Parameters<NonNullable<TransportsHostOptions["spawn"]>>[0];
  /** Что отдал бы хост треду пуска, привязка которого ещё не записана, — по порядку пусков. */
  const pending: string[][] = [];

  /** Задача `t1` сдана автором и проверена командой; проверяющая задача `t2` поручена ревьюеру и пущена. */
  async function reviewed(reviewerModel = "claude-opus-5-5", subjects: readonly string[] = ["t1"], authorGranted = false) {
    pending.length = 0;
    let observed: string | null | undefined;
    let observedProvider: string | undefined;
    let host: TransportsHost | undefined;
    const w = await world({
      getThread: async (read) => ({
        ...(await read()), environmentId: "env1", ...(observedProvider === undefined ? {} : { providerId: observedProvider }),
      }),
      areas: {
        ...hostOptions(gate()).areas,
        threads: {
          defaultExecutionOptions: async (args: { threadId: string }) => {
            const current = await host!.fake.sdk.threads.defaultExecutionOptions(args);
            return observed === undefined ? current : observed === null ? null : { ...current, model: observed };
          },
        },
        providers: {
          list: async () => [{ id: "claude-code", available: true }],
          models: async () => ({ models: [{ model: "claude-sonnet-5-5" }, { model: "claude-opus-5-5" }], modelLoadError: null }),
        },
      },
      spawn: async (args: Spawned, run) => {
        const created = await run();
        pending.push([...host!.configure(created.id, "claude-code", { pluginId: "imperium", projectId: args.projectId, pluginMetadata: args.pluginMetadata as never }).tools].sort());
        return created;
      },
    });
    const { t, node } = w;
    host = t.h;
    const port = sql(t.h);
    seedRun(t.h);
    seedProfile(port, "prof-rev");
    seedPublished(port, publishedRevision("pr-rev", "prof-rev", ["result.report", "task.update", "review.request", "review.verify"], {
      "model.provider_id": "claude-code", "model.model_id": reviewerModel, "execution.hosts": ["h1"], "knowledge.limits.brief_chars": 20_000,
    }));
    port.run("UPDATE agent_profile SET current_published_rev = 'pr-rev' WHERE id = 'prof-rev'");
    seeded(t.h, (tx) => {
      tx.run("INSERT INTO task (id, campaign_id, project_id, title, phase, availability, rev, created_at, updated_at, created_by) VALUES ('t2', 'c1', 'p1', 'Ревью выгрузки', 'ready', 'runnable', 1, 1, 1, 'seed')");
      tx.run("INSERT INTO criterion (id, task_id, text, mandatory, created_at, updated_at, created_by) VALUES ('cr-t2', 't2', 'Вердикт вынесен', 1, 1, 1, 'seed')");
      tx.run("INSERT INTO meta (key, value, created_at, updated_at, created_by) VALUES ('team.max_executors', '5', 1, 1, 'seed') ON CONFLICT(key) DO UPDATE SET value = '5'");
      tx.run("INSERT INTO task (id, campaign_id, project_id, title, phase, availability, rev, created_at, updated_at, created_by) VALUES ('t3', 'c1', 'p1', 'Другая карточка', 'review', 'runnable', 1, 1, 1, 'seed')");
    });
    const rev = (task: string) => port.get<{ rev: number }>("SELECT rev FROM task WHERE id = ?", [task])!.rev;
    const threadOfTask = async (task: string) => {
      const read = () => port.get<{ thread_id: string | null }>("SELECT thread_id FROM execution_attempt WHERE task_id = ?", [task])?.thread_id ?? null;
      await vi.waitFor(() => expect(read()).not.toBeNull());
      return read()!;
    };
    const call = async (name: string, args: Record<string, unknown>, threadId: string) =>
      JSON.parse((await t.h.callTool(name, args, { threadId })).content[0].text) as { status: string; error?: { code: string } };
    const send = (name: string, task: string, payload: Record<string, unknown>) => t.signed(name, { scope: { ...FULL, task }, payload, expected_rev: rev(task) });

    expect(await send("criteria.modify", "t1", { change: "edit", criterion_id: "cr-t1", check: { path: "REPORT.md", expect: { kind: "exists" } } })).toMatchObject({ status: "ok" });
    if (authorGranted) {
      expect(await send("task.assign", "t1", { profile_revision_id: "pr-rev", assignee_node_id: node, assignee_host_id: "h1", authority: { review_tasks: ["t1"] } }))
        .toMatchObject({ status: "ok" });
    }
    expect(await send("attempt.start", "t1", {})).toMatchObject({ status: "ok" });
    const author = await threadOfTask("t1");
    expect(await call("imperium_result_report", { scope: { task: "t1" }, payload: { result: "pass" } }, author)).toMatchObject({ status: "ok" });
    expect(await call("imperium_task_transition", { scope: { task: "t1" }, payload: { to: "review" } }, author)).toMatchObject({ status: "ok" });
    expect(await send("check.run", "t1", {})).toMatchObject({ status: "ok" });
    const subjectRev = rev("t1");
    expect(await send("task.assign", "t2", { profile_revision_id: "pr-rev", assignee_node_id: node, assignee_host_id: "h1", ...(subjects.length > 0 ? { authority: { review_tasks: subjects } } : {}) }))
      .toMatchObject({ status: "ok" });
    expect(await send("attempt.start", "t2", {})).toMatchObject({ status: "ok" });
    const reviewer = await threadOfTask("t2");
    const verdict = (threadId: string) => call(VERIFY, { scope: { task: "t1" }, payload: { result: "pass" }, expected_rev: subjectRev }, threadId);
    const tools = (threadId: string) => t.h.configure(threadId, "claude-code").tools;
    const prompts = () => t.h.fake.calls.filter((one) => one.method === "threads.spawn").map((one) => (one.args as { prompt: string }).prompt);
    const verdictOn = (threadId: string, task: string) => call(VERIFY, { scope: { task }, payload: { result: "pass" }, expected_rev: rev(task) }, threadId);
    /** Карточки заявки: `kind: "verify"` — проверяющая работа о предмете `subject`. */
    const card = (task: string, kind: "work" | "verify", subject?: string) =>
      seedCard(t.h, { task_id: task, kind, ...(subject === undefined ? {} : { subject_task_id: subject }) });
    return { ...w, author, reviewer, subjectRev, verdict, verdictOn, card, send, tools, call, prompts, observe: (next: string | null | undefined, provider?: string) => { observed = next; observedProvider = provider; } };
  }

  it("ревьюер другой модели выносит вердикт по чужой карточке; поручение называет задачу, ревизию и инструмент", async () => {
    const { t, reviewer, subjectRev, verdict, tools, prompts } = await reviewed();
    expect(tools(reviewer)).toContain(VERIFY);
    expect(prompts()[1]).toContain(`- \`t1\`, ревизия ${subjectRev}: Починить выгрузку`);
    expect(prompts()[1]).toContain(VERIFY);
    expect(prompts()[0]).not.toContain(VERIFY);
    expect(await verdict(reviewer)).toMatchObject({ status: "ok" });
    expect(await t.h.callRpc("view.task", { taskId: "t1" })).toMatchObject({ ok: true, value: { reviewComplete: true } });
  });

  it("автор и тред без поручения проверки инструмента не получают и вердикт не выносят", async () => {
    const { t, author, verdict, tools } = await reviewed();
    const foreign = t.h.fake.controls.seedForeignThread({ projectId: "p1", originPluginId: "imperium", providerId: "claude-code" });
    expect(tools(author)).not.toContain(VERIFY);
    expect(tools(foreign)).not.toContain(VERIFY);
    expect(await verdict(author)).toMatchObject({ status: "rejected", error: { code: "permission_denied" } });
    expect(await verdict(foreign)).toMatchObject({ status: "rejected" });
  });

  it("профиль с правом вердикта без authority.review_tasks инструмента не видит, и операция отклонена", async () => {
    const { reviewer, verdict, tools, prompts } = await reviewed("claude-opus-5-5", []);
    expect([tools(reviewer).includes(VERIFY), prompts()[1]!.includes(VERIFY)]).toEqual([false, false]);
    expect(pending[1]).toEqual(["imperium_result_report", "imperium_task_transition"]);
    expect(await verdict(reviewer)).toMatchObject({ status: "rejected", error: { code: "permission_denied" } });
  });

  const verdictOfCard = (h: TransportsHost) => sql(h).get("SELECT verdict, verdict_text, verdict_at IS NOT NULL AS dated, rev FROM pipeline_card WHERE task_id = 't2'");
  const refusal = (reason: string) => ({ status: "rejected", error: { code: "acceptance_not_permitted", params: { reason } } });

  /** Карточка `t1` и проверяющая работа `t2` о ней; `say` — вердикт ревьюера с названной ревизией. */
  async function cards() {
    const w = await reviewed();
    w.card("t1", "work");
    w.card("t2", "verify", "t1");
    const say = (payload: Record<string, unknown> = { result: "pass" }, expected = w.subjectRev) =>
      w.call(VERIFY, { scope: { task: "t1" }, payload, expected_rev: expected }, w.reviewer);
    return { ...w, say };
  }

  it("отклоняет вердикт при смене модели или поставщика треда после запуска", async () => {
    const { t, say, observe } = await cards();
    observe("claude-sonnet-5-5");
    expect(await say({ result: "fail" })).toMatchObject({
      status: "rejected", error: { code: "acceptance_not_permitted", params: { reason: "model_mismatch" } },
    });
    observe(undefined, "codex");
    expect(await say()).toMatchObject({
      status: "rejected", error: { code: "acceptance_not_permitted", params: { reason: "model_mismatch" } },
    });
    observe(null);
    expect(await say()).toMatchObject({
      status: "rejected", error: { code: "acceptance_not_permitted", params: { reason: "snapshot_unavailable" }, retryable: true },
    });
    expect(verdictOfCard(t.h)).toEqual({ verdict: null, verdict_text: null, dated: 0, rev: 1 });
    observe(undefined);
    expect(await say()).toMatchObject({ status: "ok" });
  });

  it("вердикт пишется один раз вместе с замечанием: тот же повтор — прежний ответ, другой — отказ", async () => {
    const { t, say } = await cards();
    expect(verdictOfCard(t.h)).toEqual({ verdict: null, verdict_text: null, dated: 0, rev: 1 });
    const failed = { result: "fail", comment: "Нет теста на пустой список" };
    expect(await say(failed)).toMatchObject({ status: "ok" });
    const written = { verdict: "fail", verdict_text: "Нет теста на пустой список", dated: 1, rev: 2 };
    expect(verdictOfCard(t.h)).toEqual(written);
    expect(await say(failed)).toMatchObject({ status: "ok" });
    expect(await say({ result: "pass" })).toMatchObject(refusal("verdict_recorded"));
    expect(await say({ result: "fail", comment: "Другое замечание" })).toMatchObject(refusal("verdict_recorded"));
    expect(verdictOfCard(t.h)).toEqual(written);
  });

  it("вердикт — только пока заявка не закончена, работа не отменена и круг её равен кругу предмета; ревизию отказ не называет", async () => {
    const { t, say, subjectRev } = await cards();
    const set = (query: string) => sql(t.h).run(query);
    const closed = refusal("verify_work_closed");
    for (const state of ["stopped", "done", "backlog"]) {
      set(`UPDATE pipeline_run SET state = '${state}'`);
      expect(await say(), state).toMatchObject(closed);
    }
    set("UPDATE pipeline_run SET state = 'running'");
    set("UPDATE task SET phase = 'cancelled' WHERE id = 't2'");
    expect(await say()).toMatchObject(closed);
    set("UPDATE task SET phase = 'work' WHERE id = 't2'");
    set("UPDATE pipeline_card SET round = 2 WHERE task_id = 't1'");
    for (const expected of [subjectRev, subjectRev - 1]) {
      const old = await say({ result: "pass" }, expected);
      expect(old).toMatchObject(closed);
      expect(JSON.stringify(old)).not.toContain("actual");
    }
    set("UPDATE pipeline_card SET round = 1 WHERE task_id = 't1'");
    const stale = await say({ result: "pass" }, subjectRev - 1);
    expect(stale).toMatchObject(refusal("subject_changed"));
    expect(JSON.stringify(stale)).not.toContain("actual");
    expect(sql(t.h).all("SELECT 1 FROM event WHERE action = 'review.verify' AND result = 'ok'")).toEqual([]);
    expect(await say()).toMatchObject({ status: "ok" });
  });

  it.each(["paused", "waiting_owner"])("заявка в %s: начатая проверка доходит, вердикт принят", async (state) => {
    const { t, say } = await cards();
    sql(t.h).run(`UPDATE pipeline_run SET state = '${state}'`);
    expect(await say()).toMatchObject({ status: "ok" });
  });

  it("review.reject по карточке заявки — pipeline_managed: карточка не уходит в работу мимо счёта возвратов (стык 12)", async () => {
    const { t, card, send } = await reviewed();
    card("t1", "work");
    const before = sql(t.h).get("SELECT phase, rev FROM task WHERE id = 't1'");
    expect(await send("review.reject", "t1", { comment: "Нет" })).toMatchObject({ status: "rejected", error: { code: "pipeline_managed" } });
    expect(sql(t.h).get("SELECT phase, rev FROM task WHERE id = 't1'")).toEqual(before);
  });

  const NOT_VERIFY_WORK = { status: "rejected", error: { code: "acceptance_not_permitted", params: { reason: "verify_work_required" } } };

  it("карточка заявки принимает вердикт только из попытки своей проверяющей работы и о своём предмете (стык 9)", async () => {
    const { t, author, reviewer, verdictOn, card, send } = await reviewed("claude-opus-5-5", ["t1", "t3"]);
    card("t1", "work");
    card("t3", "work");
    card("t2", "verify", "t3");
    // Автор карточки.
    expect(await verdictOn(author, "t1")).toMatchObject(NOT_VERIFY_WORK);
    // Проверяющая работа чужой карточки: поручение называет `t1`, но проверяет она `t3`.
    expect(await verdictOn(reviewer, "t1")).toMatchObject(NOT_VERIFY_WORK);
    sql(t.h).run("UPDATE pipeline_card SET subject_task_id = 't1' WHERE task_id = 't2'");
    // Проверяющая работа о не своём предмете.
    expect(await verdictOn(reviewer, "t3")).toMatchObject(NOT_VERIFY_WORK);
    // Владелец из панели — тоже не проверяющая работа.
    expect(await send("review.verify", "t1", { result: "pass" })).toMatchObject(NOT_VERIFY_WORK);
    expect(sql(t.h).all("SELECT 1 FROM event WHERE action = 'review.verify' AND result = 'ok'")).toEqual([]);
    expect(await verdictOn(reviewer, "t1")).toMatchObject({ status: "ok" });
  });

  it("попытка предмета в роли автора — отказ и с правом в профиле, и с authority.review_tasks (стык 9)", async () => {
    const { author, verdictOn, card, tools } = await reviewed("claude-opus-5-5", ["t1"], true);
    card("t1", "work");
    card("t2", "verify", "t1");
    expect(tools(author)).toContain(VERIFY);
    expect(await verdictOn(author, "t1")).toMatchObject(NOT_VERIFY_WORK);
  });

  it("ревьюер на модели автора — separation_violation", async () => {
    const { reviewer, verdict, tools, t } = await reviewed("claude-sonnet-5-5");
    // Инструмент он видит: причину отказа называет вызов.
    expect(tools(reviewer)).toContain(VERIFY);
    expect(await verdict(reviewer)).toMatchObject({ status: "rejected", error: { code: "permission_denied", params: { reason: "separation_violation" } } });
    expect(sql(t.h).all("SELECT 1 FROM event WHERE action = 'review.verify' AND result = 'ok'")).toEqual([]);
  });

  it("команды проверки поручения — из карточки заявки, не из критериев", async () => {
    const { t } = await world();
    seedRun(t.h);
    const mainThread = seedMainThread(t.h, "c1");
    seedCard(t.h, { task_id: "t1", kind: "work", commands: ["go test ./...", "npm run build"] });
    // Карточку заявки пускает шаг конвейера, а не владелец.
    const issued = t.boundary.automation("pipeline");
    if (!issued.ok) throw new Error(issued.error.code);
    const start = { command_id: "01930000-0000-7000-9000-00000000c001", name: "attempt.start", scope: { task: "t1", campaign: "c1" }, payload: {}, expected_rev: 6, issued_at: Date.now(), correlation_id: "p" };
    expect(await launchPrepare.execute(start, issued.evidence)).toMatchObject({ status: "ok" });
    const spawn = () => t.h.fake.calls.find((call) => call.method === "threads.spawn");
    await vi.waitFor(() => expect(spawn()).toBeDefined());
    expect(spawn()!.args).toMatchObject({ parentThreadId: mainThread });
    const { prompt } = spawn()!.args as { prompt: string };
    expect(prompt).toContain("## Команды проверки\nИх запускает Империум после сдачи; прогони их сам до сдачи.\n\n    go test ./...\n");
  });

  it("до записи привязки инструмент вердикта виден только треду с поручением проверки", async () => {
    await reviewed();
    expect(pending).toEqual([
      ["imperium_result_report", "imperium_task_transition"],
      ["imperium_result_report", VERIFY, "imperium_task_transition"].sort(),
    ]);
  });
});

describe("права конвейера (К6, T1575)", () => {
  const SONNET = { provider_id: "claude-code", model_id: "claude-sonnet-5-5" };
  const OPUS = { provider_id: "claude-code", model_id: "claude-opus-5-5" };
  const stage = { permissionMode: "full", parallel: 1, waitOwner: false, returns: 3, cardMinutes: 60 } as const;
  /** Карточка `build` проверяется командами (шаг 0), затем ревьюером (шаг 1). */
  const BUILD_VERIFY = [{ kind: "commands" }, { kind: "agent", role: "imperium-reviewer", model: OPUS }];
  const DEFINITION = {
    stages: [
      { ...stage, key: "plan", title: "План", kind: "plan", roles: [{ role: "imperium-lead", model: SONNET }], produces: "docs/{run}/plan.json", verify: [{ kind: "agent", role: "imperium-reviewer", model: OPUS }] },
      { ...stage, key: "build", title: "Исполнение", kind: "fanout", roles: [{ role: "imperium-developer", model: SONNET }], verify: BUILD_VERIFY },
      { key: "done", title: "Приёмка", kind: "owner" },
    ],
    limits: { cards: 40, runHours: 12 },
  };
  const NOT_GRANTED = { status: "rejected", error: { code: "permission_denied" } };
  const MANAGED = { status: "rejected", error: { code: "pipeline_managed" } };
  const NOT_PERMITTED = { status: "rejected", error: { code: "acceptance_not_permitted" } };

  /** Заявка `c1` с карточкой `t1` и проверяющей работой `v1`; обычная задача `t5`; карточка `t9` чужой заявки `c2`. */
  async function pipeline(verify: readonly object[] = BUILD_VERIFY) {
    const definition = { ...DEFINITION, stages: DEFINITION.stages.map((one) => (one.key === "build" ? { ...one, verify } : one)) };
    const reviewStep = verify.findIndex((one) => (one as { kind: string }).kind === "agent");
    /** Задерживает чтение host перед пуском. */
    const host = gate();
    const w = await world({
      areas: {
        ...hostOptions(gate()).areas,
        providers: {
          list: async () => [{ id: "claude-code", available: true }],
          models: async () => ((host.reads.models += 1), await host.pass(), { models: [{ model: "claude-sonnet-5-5" }, { model: "claude-opus-5-5" }], modelLoadError: null }),
        },
      },
    });
    const { t } = w;
    const port = sql(t.h);
    seedProfile(port, "prof-rev");
    seedPublished(port, publishedRevision("pr-rev", "prof-rev", ["result.report", "task.update", "review.request", "review.verify"], {
      "model.provider_id": "claude-code", "model.model_id": OPUS.model_id, "execution.hosts": ["h1"], "knowledge.limits.brief_chars": 20_000,
    }));
    const by = { actor: "seed", now: 1 };
    seeded(t.h, (tx) => {
      const store = tx as unknown as Parameters<typeof createRun>[0];
      tx.run("INSERT INTO campaign (id, project_id, title, state, contract_rev_id, created_at, updated_at, created_by) VALUES ('c2', 'p1', 'Чужая заявка', 'active', 'contract-1', 1, 1, 'seed')");
      expect(saveVersion(store, { id: "pl1", name: "Разработка", definition: definition as never, base_version: 0 }, by)).toMatchObject({ ok: true });
      for (const campaign of ["c1", "c2"]) {
        createRun(store, { campaign_id: campaign, pipeline_id: "pl1", branch: `imperium/${campaign}` }, by);
        expect(startRun(store, campaign, by, null)).toBe(true);
      }
      for (const [id, campaign, phase, parent] of [["t5", "c1", "inbox", null], ["t9", "c2", "inbox", null], ["v1", "c1", "ready", "t1"]] as const) {
        tx.run("INSERT INTO task (id, campaign_id, project_id, parent_id, title, phase, availability, rev, created_at, updated_at, created_by) VALUES (?, ?, 'p1', ?, ?, ?, 'runnable', 1, 1, 1, 'seed')", [id, campaign, parent, id, phase]);
      }
      tx.run("INSERT INTO meta (key, value, created_at, updated_at, created_by) VALUES ('team.max_executors', '5', 1, 1, 'seed') ON CONFLICT(key) DO UPDATE SET value = '5'");
    });
    seedMainThread(t.h, "c1");
    seedMainThread(t.h, "c2");
    seedCard(t.h, { task_id: "t1", kind: "work", stage_key: "build" });
    seedCard(t.h, { task_id: "t9", kind: "work", stage_key: "build", campaign_id: "c2" });
    seedCard(t.h, { task_id: "v1", kind: "verify", stage_key: "build", subject_task_id: "t1", step: reviewStep });
    let commands = 0;
    const rev = (task: string) => port.get<{ rev: number }>("SELECT rev FROM task WHERE id = ?", [task])!.rev;
    const envelope = (name: string, scope: Record<string, string>, payload: Record<string, unknown>, expected?: number) => ({
      command_id: `01930000-0000-7000-9000-${String(++commands).padStart(12, "0")}`, name, scope, payload, issued_at: Date.now(), correlation_id: "p",
      ...(expected === undefined ? {} : { expected_rev: expected }),
    });
    const evidence = () => {
      const issued = w.t.boundary.automation("pipeline");
      if (!issued.ok) throw new Error(issued.error.code);
      return issued.evidence;
    };
    /** Команда политики по задаче — в области `task`, `campaign`, с нынешней ревизией задачи. */
    const policy = (name: string, task: string, payload: Record<string, unknown> = {}, campaign = "c1") =>
      t.application.execute(envelope(name, { task, campaign }, payload, rev(task)), evidence());
    const create = (payload: Record<string, unknown>) => t.application.execute(envelope("task.create", { campaign: "c1" }, payload), evidence());
    /** Пуск и запуск проверки читают host: их политика подаёт тем же путём, что и панель. */
    const start = (task: string) => launchPrepare.execute(envelope("attempt.start", { task, campaign: "c1" }, {}, rev(task)), evidence());
    const check = (task: string) => checkPrepare.execute(envelope("check.run", { task, campaign: "c1" }, {}, rev(task)), evidence());
    const owner = (name: string, task: string, payload: Record<string, unknown> = {}) =>
      t.signed(name, { scope: { task, project: "p1", campaign: "c1" }, payload, expected_rev: rev(task) });
    const phase = (task: string) => port.get<{ phase: string }>("SELECT phase FROM task WHERE id = ?", [task])!.phase;
    const threadOf = async (task: string) => {
      const read = () => port.get<{ thread_id: string | null }>("SELECT thread_id FROM execution_attempt WHERE task_id = ?", [task])?.thread_id ?? null;
      await vi.waitFor(() => expect(read()).not.toBeNull());
      return read()!;
    };
    const call = async (name: string, task: string, payload: Record<string, unknown>, threadId: string, expected?: number) =>
      JSON.parse((await t.h.callTool(name, { scope: { task }, payload, ...(expected === undefined ? {} : { expected_rev: expected }) }, { threadId })).content[0].text) as { status: string };
    /** Автор пущен политикой, отчитался и сдал свою карточку инструментами. */
    const handedOver = async () => {
      expect(await start("t1")).toMatchObject({ status: "ok" });
      const author = await threadOf("t1");
      expect(await call("imperium_result_report", "t1", { result: "pass" }, author)).toMatchObject({ status: "ok" });
      expect(await call("imperium_task_transition", "t1", { to: "review" }, author)).toMatchObject({ status: "ok" });
      return author;
    };
    const commandsRan = (outcome: "pass" | "fail", commit = "c0ffee", step = 0) => port.run(
      "INSERT OR REPLACE INTO pipeline_check (task_id, step, round, run_id, commit_sha, started_at, finished_at, outcome, rev, created_at, updated_at, created_by) VALUES ('t1', ?, 1, NULL, ?, 1, 2, ?, 1, 1, 1, 'seed')",
      [step, commit, outcome],
    );
    const head = (commit: string) => port.run("UPDATE pipeline_card SET head_commit = ?, head_branch = 'card/t1' WHERE task_id = 't1'", [commit]);
    const merge = (outcome: "merged" | "conflict" | "filter", round = 1) =>
      port.run("UPDATE pipeline_card SET merge_json = ? WHERE task_id = 't1'", [JSON.stringify({ round, outcome, files: [] })]);
    const runState = (state: string) => port.run("UPDATE pipeline_run SET state = ? WHERE campaign_id = 'c1'", [state]);
    const spawned = () => w.t.h.fake.calls.filter((one) => one.method === "threads.spawn").length;
    const grant = (task: string, subjects: string[]) => policy("task.assign", task, {
      profile_revision_id: "pr-rev", assignee_node_id: w.node, assignee_host_id: "h1", authority: { review_tasks: subjects },
    });
    /** Приёмка называет проект карточки: так её подаёт и исполнитель шага. */
    const accept = (task: string, project = "p1") =>
      t.application.execute(envelope("task.accept", { task, campaign: "c1", project }, {}, rev(task)), evidence());
    /** Карточка `t1` сдана, вердикт «pass» вынесен, проверяющая работа принята: дальше решают условия самой карточки. */
    const reviewed = async ({ checked = true } = {}) => {
      expect(await owner("criteria.modify", "t1", { change: "edit", criterion_id: "cr-t1", check: { path: "REPORT.md", expect: { kind: "exists" } } }))
        .toMatchObject({ status: "ok" });
      await handedOver();
      if (checked) expect(await check("t1")).toMatchObject({ status: "ok" });
      expect(grant("v1", ["t1"])).toMatchObject({ status: "ok" });
      expect(await start("v1")).toMatchObject({ status: "ok" });
      const reviewer = await threadOf("v1");
      expect(await call("imperium_review_verify", "t1", { result: "pass" }, reviewer, rev("t1"))).toMatchObject({ status: "ok" });
      expect(policy("task.transition", "v1", { to: "review" })).toMatchObject({ status: "ok" });
      expect(accept("v1")).toMatchObject({ status: "ok" });
    };
    return { ...w, hostGate: host, port, policy, create, start, check, owner, rev, phase, threadOf, call, handedOver, commandsRan, head, merge, reviewed, runState, spawned, grant, accept, envelope, evidence };
  }
  const refused = (reason: string) => ({ status: "rejected", error: { code: "acceptance_not_permitted", params: { reason } } });
  const COMMANDS = { kind: "commands" };
  const REVIEW = { kind: "agent", role: "imperium-reviewer", model: OPUS };

  it("политика действует только по карточкам заявки из области: обычная задача и карточка чужой заявки — отказ", async () => {
    const { policy, create, port, t, envelope, evidence } = await pipeline();
    expect(policy("task.update", "t5", { title: "Нет" })).toMatchObject(NOT_GRANTED);
    expect(policy("task.update", "t9", { title: "Нет" })).toMatchObject(NOT_GRANTED);
    expect(policy("task.update", "t9", { title: "Своя заявка" }, "c2")).toMatchObject({ status: "ok" });
    expect(policy("task.update", "t1", { title: "Карточка" })).toMatchObject({ status: "ok" });
    expect(create({ title: "Под чужой задачей", parent_id: "t5" })).toMatchObject(NOT_GRANTED);
    expect(create({ title: "Новая карточка", parent_id: "t1" })).toMatchObject({ status: "ok" });
    expect(t.application.execute(envelope("task.create", { campaign: "c9" }, { title: "Не заявка" }), evidence())).toMatchObject(NOT_GRANTED);
    expect(t.application.execute(envelope("profile.publish", { campaign: "c1" }, {}, 1), evidence())).toMatchObject({ status: "rejected" });
    expect(port.all("SELECT title FROM task WHERE id = 't5'")).toEqual([{ title: "t5" }]);
  });

  it("поручить вердикт политика вправе только проверяющей работе и только о её предмете", async () => {
    const { t, grant, port } = await pipeline();
    // Карточка конфликта тоже имеет предмет, но проверяющей работой не является.
    port.run("INSERT INTO task (id, campaign_id, project_id, title, phase, availability, rev, created_at, updated_at, created_by) VALUES ('k1', 'c1', 'p1', 'k1', 'ready', 'runnable', 1, 1, 1, 'seed')");
    seedCard(t.h, { task_id: "k1", kind: "conflict", stage_key: "build", subject_task_id: "t1" });
    expect(grant("v1", ["t5"])).toMatchObject(NOT_GRANTED);
    expect(grant("v1", ["t1", "v1"])).toMatchObject(NOT_GRANTED);
    expect(grant("t1", ["t1"])).toMatchObject(NOT_GRANTED);
    expect(grant("k1", ["t1"])).toMatchObject(NOT_GRANTED);
    expect(grant("v1", ["t1"])).toMatchObject({ status: "ok" });
    expect(port.all("SELECT 1 FROM assignment WHERE task_id = 'v1'")).toHaveLength(1);
  });

  it.each(["backlog", "paused", "waiting_owner", "stopped", "done"])("заявка %s: политика ничего не пускает, не назначает, не заводит и не возвращает", async (state) => {
    const { t, policy, create, start, check, grant, handedOver, runState, spawned, phase, port, envelope, evidence } = await pipeline();
    await handedOver();
    runState(state);
    const before = [spawned(), count("assignment"), count("task"), phase("t1")];
    function count(table: string): number {
      return port.get<{ n: number }>(`SELECT count(*) AS n FROM ${table}`)!.n;
    }
    expect(await start("v1")).toMatchObject(NOT_GRANTED);
    expect(grant("v1", ["t1"])).toMatchObject(NOT_GRANTED);
    expect(create({ title: "Ещё карточка" })).toMatchObject(NOT_GRANTED);
    expect(await check("t1")).toMatchObject({ status: "rejected" });
    expect(policy("review.reject", "t1", { comment: "Вернуть" })).toMatchObject(NOT_GRANTED);
    expect(policy("task.update", "t1", { title: "Другое" })).toMatchObject(NOT_GRANTED);
    expect(policy("task.transition", "v1", { to: "analysis" })).toMatchObject(NOT_GRANTED);
    expect(t.application.execute(envelope("view.filter", { campaign: "c1" }, {}), evidence())).toMatchObject({ status: "ok" });
    expect([spawned(), count("assignment"), count("task"), phase("t1")]).toEqual(before);
  });

  it("заявку остановили, пока пуск читал host, — отказ, треда и попытки нет", async () => {
    const { hostGate, start, runState, spawned, port } = await pipeline();
    hostGate.hold();
    const answer = start("t1");
    await vi.waitFor(() => expect(hostGate.reads.models).toBe(1));
    runState("stopped");
    hostGate.release();
    expect(await answer).toMatchObject(NOT_GRANTED);
    await settle();
    expect([spawned(), port.all("SELECT 1 FROM execution_attempt"), port.all("SELECT 1 FROM remote_dispatch")]).toEqual([0, [], []]);
  });

  it("список задач политике — только карточки заявки, без задач владельца", async () => {
    const { t, envelope, evidence } = await pipeline();
    const listed = (name: string, payload: Record<string, unknown>) =>
      t.application.execute(envelope(name, { campaign: "c1" }, payload), evidence()).entity_refs.map((ref) => ref.id).sort();
    expect(listed("view.filter", {})).toEqual(["t1", "v1"]);
    expect(listed("view.search", { query: "t" })).toEqual(["t1"]);
  });

  it("приёмка политикой: только когда вердикты и команды этого круга прошли; агент сам принять не может", async () => {
    const { t, port, policy, start, check, owner, threadOf, call, handedOver, commandsRan, head, merge, runState, grant, accept, phase, envelope, rev } = await pipeline();
    expect(await owner("criteria.modify", "t1", { change: "edit", criterion_id: "cr-t1", check: { path: "REPORT.md", expect: { kind: "exists" } } }))
      .toMatchObject({ status: "ok" });
    const author = await handedOver();
    const issued = t.boundary.evidence("tool", { threadId: author, provider: "claude-code" });
    if (!issued.ok) throw new Error(issued.error.code);
    expect(t.application.execute(envelope("task.accept", { task: "t1", project: "p1", campaign: "c1" }, {}, rev("t1")), issued.evidence))
      .toMatchObject({ status: "rejected" });
    expect(accept("t1")).toMatchObject(NOT_PERMITTED);
    commandsRan("pass");
    expect(await check("t1")).toMatchObject({ status: "ok" });
    expect(accept("t1")).toMatchObject(NOT_PERMITTED);

    // Проверяющую работу назначает и пускает политика; вердикт выносит сам ревьюер инструментом.
    expect(grant("v1", ["t1"])).toMatchObject({ status: "ok" });
    expect(await start("v1")).toMatchObject({ status: "ok" });
    const reviewer = await threadOf("v1");
    const say = (result: "pass" | "fail") => call("imperium_review_verify", "t1", { result }, reviewer, rev("t1"));
    // Без вердикта не принимается ни предмет, ни сама проверяющая работа.
    expect(accept("t1")).toMatchObject(NOT_PERMITTED);
    expect(await say("pass")).toMatchObject({ status: "ok" });
    commandsRan("fail");
    expect(accept("t1")).toMatchObject(NOT_PERMITTED);
    commandsRan("pass");
    head("c0ffee");
    merge("merged");
    // Круг прошёл, но проверяющая работа не закрыта и держит карточку.
    expect(accept("t1")).toMatchObject({ status: "rejected", error: { code: "acceptance_open_subtask" } });
    // Приёмка идущего продолжается на паузе и при вопросе владельцу; вне них — отказ.
    runState("paused");
    // Ревьюер карточку не сдавал: переводит сам шаг конвейера — только на проверку.
    expect(policy("task.transition", "v1", { to: "analysis" })).toMatchObject(NOT_GRANTED);
    expect(policy("task.transition", "v1", { to: "review" })).toMatchObject({ status: "ok" });
    for (const state of ["backlog", "stopped", "done"]) {
      runState(state);
      expect(accept("v1")).toMatchObject(NOT_GRANTED);
    }
    runState("paused");
    expect(accept("v1", "p2")).toMatchObject({ status: "rejected" });
    expect(port.get("SELECT phase FROM task WHERE id = 'v1'")).toEqual({ phase: "review" });
    expect(accept("v1")).toMatchObject({ status: "ok" });
    runState("waiting_owner");
    expect(accept("t1")).toMatchObject({ status: "ok" });
    expect([phase("t1"), phase("v1")]).toEqual(["accepted", "accepted"]);
    expect(port.all("SELECT 1 FROM acceptance")).toHaveLength(2);
  });

  /** Ещё одна карточка исполнения `t6` заявки `c1` и настоящее ядро графа. */
  async function twoCards() {
    const core = createRustCore();
    await core.start();
    graphCore.connect(undefined as never, core);
    const w = await pipeline();
    w.port.run("INSERT INTO task (id, campaign_id, project_id, title, phase, availability, rev, created_at, updated_at, created_by) VALUES ('t6', 'c1', 'p1', 't6', 'inbox', 'runnable', 1, 1, 1, 'seed')");
    seedCard(w.t.h, { task_id: "t6", kind: "work", stage_key: "plan" });
    const link = (task: string, depends_on: string, campaign = "c1") => w.policy("task.dependency_add", task, { depends_on }, campaign);
    const edges = () => w.port.all("SELECT task_id, depends_on_task_id, kind FROM task_dependency ORDER BY rowid");
    const held = (task: string) => w.port.get("SELECT availability, block_reason FROM task WHERE id = ?", [task]);
    return { ...w, link, edges, held };
  }
  const HELD = { availability: "blocked", block_reason: "dependency_open" };
  const FREE = { availability: "runnable", block_reason: null };

  it("связь карточек заявки: зависимая ждёт приёмки предшественницы; повтор второй записи не делает", async () => {
    const { link, edges, held } = await twoCards();
    expect(link("t6", "t1")).toMatchObject({ status: "ok" });
    expect(held("t6")).toEqual(HELD);
    expect(link("t6", "t1")).toMatchObject({ status: "ok" });
    expect(edges()).toEqual([{ task_id: "t6", depends_on_task_id: "t1", kind: "blocks" }]);
    expect(held("t6")).toEqual(HELD);
  });

  it("связь на себя и цикл — отказ; обычная задача, чужая заявка и не идущая заявка — отказ; записей нет", async () => {
    const { link, edges, held, runState } = await twoCards();
    expect(link("t6", "t6")).toMatchObject({ status: "rejected", error: { code: "dependency_cycle" } });
    expect(link("t6", "t5")).toMatchObject({ status: "rejected", error: { code: "dependency_target_invalid" } });
    expect(link("t6", "t9")).toMatchObject({ status: "rejected", error: { code: "dependency_target_invalid" } });
    expect(link("t5", "t1")).toMatchObject(NOT_GRANTED);
    expect(link("t9", "t1")).toMatchObject(NOT_GRANTED);
    for (const state of ["backlog", "paused", "waiting_owner", "stopped", "done"]) {
      runState(state);
      expect(link("t6", "t1")).toMatchObject(NOT_GRANTED);
    }
    expect([edges(), held("t6")]).toEqual([[], FREE]);
    runState("running");
    expect(link("t6", "t1")).toMatchObject({ status: "ok" });
    expect(link("t1", "t6")).toMatchObject({ status: "rejected", error: { code: "dependency_cycle" } });
    expect(edges()).toHaveLength(1);
  });

  it("связь даётся только политике конвейера: владелец и агент получают отказ", async () => {
    const { t, link, edges, envelope, rev, handedOver } = await twoCards();
    const author = await handedOver();
    const issued = t.boundary.evidence("tool", { threadId: author, provider: "claude-code" });
    if (!issued.ok) throw new Error(issued.error.code);
    const body = () => envelope("task.dependency_add", { task: "t6", project: "p1", campaign: "c1" }, { depends_on: "t1" }, rev("t6"));
    expect(t.application.execute(body(), issued.evidence)).toMatchObject({ status: "rejected" });
    expect(t.run(body() as never)).toMatchObject(NOT_GRANTED);
    expect(edges()).toEqual([]);
    expect(link("t6", "t1")).toMatchObject({ status: "ok" });
  });

  it("команды карточки политика заводит обязательными критериями в той же транзакции; исполнитель их не меняет", async () => {
    const { port, t, envelope, evidence, owner } = await pipeline();
    const made = t.application.execute(envelope("task.create", { campaign: "c1" }, { title: "С командами", commands: ["go test ./...", "go vet ./..."] }), evidence());
    expect(made).toMatchObject({ status: "ok" });
    const task = made.entity_refs[0]!.id;
    expect(port.all("SELECT c.mandatory, m.command FROM criterion c JOIN criterion_command m ON m.criterion_id = c.id AND m.criterion_version = c.version WHERE c.task_id = ? ORDER BY c.rowid", [task]))
      .toEqual([{ mandatory: 1, command: "go test ./..." }, { mandatory: 1, command: "go vet ./..." }]);
    expect(await owner("criteria.modify", "t1", { change: "add", text: "своё", check: { path: "A", expect: { kind: "exists" } } })).toMatchObject({ status: "ok" });
  });

  it.each([
    ["одиннадцать", Array.from({ length: 11 }, () => "true")],
    ["длиннее предела", ["x".repeat(2_001)]],
    ["с переводом строки", ["a\nb"]],
    ["пустая", ["  "]],
    ["вместе длиннее тысячи знаков", ["x".repeat(600), "y".repeat(401)]],
  ])("команды %s — отказ, задачи нет", async (_name, commands) => {
    const { port, t, envelope, evidence } = await pipeline();
    const before = port.all("SELECT id FROM task").length;
    expect(t.application.execute(envelope("task.create", { campaign: "c1" }, { title: "т", commands }), evidence()))
      .toMatchObject({ status: "rejected", error: { code: "invalid_payload" } });
    expect(port.all("SELECT id FROM task")).toHaveLength(before);
  });

  it("команды от владельца — отказ, а не пропуск поля", async () => {
    const { port, t, envelope } = await pipeline();
    const before = port.all("SELECT id FROM task").length;
    expect(t.run(envelope("task.create", { project: "p1", campaign: "c1" }, { title: "т", commands: ["true"] }) as never)).toMatchObject(NOT_GRANTED);
    expect(port.all("SELECT id FROM task")).toHaveLength(before);
  });

  it("приёмка предшественницы освобождает зависимую без команды владельца", async () => {
    const { link, held, port, policy, start, threadOf, call, handedOver, commandsRan, check, grant, accept, owner, rev, head, merge } = await twoCards();
    expect(await owner("criteria.modify", "t1", { change: "edit", criterion_id: "cr-t1", check: { path: "REPORT.md", expect: { kind: "exists" } } }))
      .toMatchObject({ status: "ok" });
    expect(link("t6", "t1")).toMatchObject({ status: "ok" });
    await handedOver();
    commandsRan("pass");
    expect(await check("t1")).toMatchObject({ status: "ok" });
    expect(grant("v1", ["t1"])).toMatchObject({ status: "ok" });
    expect(await start("v1")).toMatchObject({ status: "ok" });
    const reviewer = await threadOf("v1");
    expect(await call("imperium_review_verify", "t1", { result: "pass" }, reviewer, rev("t1"))).toMatchObject({ status: "ok" });
    commandsRan("pass");
    expect(policy("task.transition", "v1", { to: "review" })).toMatchObject({ status: "ok" });
    expect(accept("v1")).toMatchObject({ status: "ok" });
    expect(held("t6")).toEqual(HELD);
    head("c0ffee");
    commandsRan("pass");
    merge("merged");
    expect(accept("t1")).toMatchObject({ status: "ok" });
    expect(held("t6")).toEqual(FREE);
    expect(port.all("SELECT 1 FROM task_dependency")).toHaveLength(1);
  });

  it("команды круга — на вливаемой вершине: фиксация после них приёмку отменяет", async () => {
    const { reviewed, commandsRan, head, merge, accept, phase } = await pipeline();
    await reviewed();
    commandsRan("pass");
    merge("merged");
    head("beef");
    expect(accept("t1")).toMatchObject(refused("commands_stale"));
    expect(phase("t1")).toBe("review");
    commandsRan("pass", "beef");
    expect(accept("t1")).toMatchObject({ status: "ok" });
  });

  it("шаг качества круга — pass на вливаемой вершине, иначе приёмки нет", async () => {
    const { reviewed, commandsRan, head, merge, accept } = await pipeline([COMMANDS, { kind: "quality", mode: "no-regression", limits: { complexity: 10, functionLines: 80, fileLines: 600 }, byLanguage: { go: { complexity: 15 } } }, REVIEW]);
    await reviewed();
    commandsRan("pass");
    merge("merged");
    expect(accept("t1")).toMatchObject(refused("round_not_passed"));
    commandsRan("pass", "old", 1);
    head("c0ffee");
    expect(accept("t1")).toMatchObject(refused("commands_stale"));
    commandsRan("fail", "c0ffee", 1);
    expect(accept("t1")).toMatchObject(refused("round_not_passed"));
    commandsRan("pass", "c0ffee", 1);
    expect(accept("t1")).toMatchObject({ status: "ok" });
  });

  it("сверяется последний шаг команд: ранний на прежней вершине не мешает, вердикт вершиной не связан", async () => {
    const { reviewed, commandsRan, head, merge, accept } = await pipeline([COMMANDS, REVIEW, COMMANDS]);
    await reviewed();
    commandsRan("pass", "old", 0);
    head("c0ffee");
    merge("merged");
    expect(accept("t1")).toMatchObject(refused("round_not_passed"));
    commandsRan("pass", "c0ffee", 2);
    expect(accept("t1")).toMatchObject({ status: "ok" });
  });

  it("без слияния на этом круге приёмки нет; конфликт закрывает только принятая карточка конфликта", async () => {
    const { t, port, reviewed, commandsRan, head, merge, accept } = await pipeline();
    await reviewed();
    commandsRan("pass");
    head("c0ffee");
    expect(accept("t1")).toMatchObject(refused("not_merged"));
    for (const [outcome, round] of [["merged", 0], ["filter", 1], ["conflict", 1]] as const) {
      merge(outcome, round);
      expect(accept("t1"), `${outcome} ${round}`).toMatchObject(refused("not_merged"));
    }
    port.run("INSERT INTO task (id, campaign_id, project_id, title, phase, availability, rev, created_at, updated_at, created_by) VALUES ('k1', 'c1', 'p1', 'k1', 'review', 'runnable', 1, 1, 1, 'seed')");
    seedCard(t.h, { task_id: "k1", kind: "conflict", stage_key: "build", subject_task_id: "t1" });
    expect(accept("t1")).toMatchObject(refused("not_merged"));
    port.run("UPDATE task SET phase = 'accepted' WHERE id = 'k1'");
    expect(accept("t1")).toMatchObject({ status: "ok" });
  });

  it("у карточки без ветки вливать нечего; стадия без шага команд вершину не сверяет", async () => {
    const { reviewed, accept } = await pipeline([REVIEW]);
    await reviewed();
    expect(accept("t1")).toMatchObject({ status: "ok" });
  });

  it("карточку, о которой на этом круге спрашивали владельца, политика не принимает", async () => {
    const { port, reviewed, commandsRan, head, merge, accept } = await pipeline();
    await reviewed();
    commandsRan("pass");
    head("c0ffee");
    merge("merged");
    port.run("UPDATE pipeline_card SET asked_round = 1 WHERE task_id = 't1'");
    expect(accept("t1")).toMatchObject(refused("owner_asked"));
    port.run("UPDATE pipeline_card SET asked_round = 0 WHERE task_id = 't1'");
    expect(accept("t1")).toMatchObject({ status: "ok" });
  });

  it("владелец карточку заявки руками не принимает — pipeline_managed", async () => {
    const { reviewed, commandsRan, head, merge, owner, phase } = await pipeline();
    await reviewed();
    commandsRan("pass");
    head("c0ffee");
    merge("merged");
    expect(await owner("task.accept", "t1")).toMatchObject(MANAGED);
    expect(phase("t1")).toBe("review");
  });

  it("вердикт fail, прошлый круг ревью и команд, итог и проверяющая без вердикта — не принимаются", async () => {
    const { port, reviewed, commandsRan, head, merge, accept } = await pipeline();
    await reviewed();
    commandsRan("pass");
    head("c0ffee");
    merge("merged");
    const card = (task: string, column: string, value: string | number | null) => port.run(`UPDATE pipeline_card SET ${column} = ? WHERE task_id = ?`, [value, task]);
    card("v1", "verdict", "fail");
    expect(accept("t1")).toMatchObject(refused("round_not_passed"));
    card("v1", "verdict", "pass");
    // Новый круг карточки: вердикт прошлого круга не в счёт, даже когда команды уже прошли.
    card("t1", "round", 2);
    merge("merged", 2);
    port.run("UPDATE pipeline_check SET round = 2 WHERE task_id = 't1'");
    expect(accept("t1")).toMatchObject(refused("round_not_passed"));
    // И наоборот: вердикт нового круга при командах прошлого.
    card("v1", "round", 2);
    port.run("UPDATE pipeline_check SET round = 1 WHERE task_id = 't1'");
    expect(accept("t1")).toMatchObject(refused("round_not_passed"));
    port.run("UPDATE pipeline_check SET round = 2 WHERE task_id = 't1'");
    card("t1", "kind", "summary");
    expect(accept("t1")).toMatchObject(refused("round_not_passed"));
    card("t1", "kind", "work");
    expect(accept("t1")).toMatchObject({ status: "ok" });
  });

  it("проверяющая работа без вердикта не принимается; агент карточку заявки не принимает и с готовым кругом", async () => {
    const { t, port, handedOver, grant, start, threadOf, accept } = await pipeline();
    await handedOver();
    expect(grant("v1", ["t1"])).toMatchObject({ status: "ok" });
    expect(await start("v1")).toMatchObject({ status: "ok" });
    // Без вердикта проверяющая работа не сдаётся, и отказ говорит, что сделать в этом же ходе.
    const reviewer = await threadOf("v1");
    for (const name of ["imperium_task_transition"]) {
      const answer = await t.h.callTool(name, { scope: { task: "v1" }, payload: { to: "review" } }, { threadId: reviewer }) as { content: { text: string }[] };
      expect(JSON.parse(answer.content[0]!.text)).toMatchObject({ status: "rejected", error: { code: "verdict_required", params: { task: "t1" } } });
      expect(answer.content[1]!.text).toBe("Сначала вынеси вердикт инструментом imperium_review_verify по задаче t1, потом сдавайся.");
    }
    // И принять её без вердикта шагу нечем.
    expect(accept("v1")).toMatchObject({ status: "rejected" });
    expect(() => requireCardRound(port as never, { kind: "automation", id: "pipeline" }, "v1"))
      .toThrowError(expect.objectContaining({ body: expect.objectContaining({ params: { reason: "round_not_passed" } }) }));
    // Агента с правом приёмки останавливает ещё разделение обязанностей, поэтому само правило — прямым вызовом.
    expect(() => requireCardRound(port as never, { kind: "agent", id: "thread:x" }, "t1"))
      .toThrowError(expect.objectContaining({ body: expect.objectContaining({ code: "acceptance_not_permitted", params: { reason: "pipeline_only" } }) }));
    expect(() => requireCardRound(port as never, { kind: "agent", id: "thread:x" }, "t5")).not.toThrow();
  });

  it("обязательный критерий без доказательства держит приёмку и при прошедшем круге", async () => {
    const { reviewed, commandsRan, head, merge, accept } = await pipeline();
    await reviewed({ checked: false });
    commandsRan("pass");
    head("c0ffee");
    merge("merged");
    expect(accept("t1")).toMatchObject({ status: "rejected", error: { code: "acceptance_requires_evidence" } });
  });

  it("проверяющую работу с вердиктом политика сдаёт и операцией review.request: авторство читается, карточка не заперта", async () => {
    const { policy, grant, start, threadOf, call, handedOver, commandsRan, head, merge, accept, rev } = await pipeline();
    await handedOver();
    commandsRan("pass");
    head("c0ffee");
    merge("merged");
    expect(grant("v1", ["t1"])).toMatchObject({ status: "ok" });
    expect(await start("v1")).toMatchObject({ status: "ok" });
    const reviewer = await threadOf("v1");
    expect(await call("imperium_review_verify", "t1", { result: "pass" }, reviewer, rev("t1"))).toMatchObject({ status: "ok" });
    expect(policy("review.request", "v1")).toMatchObject({ status: "ok" });
    expect(accept("v1")).toMatchObject({ status: "ok" });
  });

  it("ручные перевод, назначение и пуск по карточке — pipeline_managed; обычная задача и сдача исполнителя как прежде", async () => {
    const { t, owner, node, start, threadOf, call, port, phase, envelope, rev } = await pipeline();
    const state = () => port.all("SELECT t.id, t.phase, (SELECT count(*) FROM assignment a WHERE a.task_id = t.id) AS assigned, (SELECT count(*) FROM execution_attempt e WHERE e.task_id = t.id) AS attempts FROM task t WHERE t.id IN ('t1', 'v1') ORDER BY t.id");
    const before = state();
    expect(await owner("task.transition", "t1", { to: "analysis" })).toMatchObject(MANAGED);
    expect(await owner("task.assign", "t1", { profile_revision_id: "pr1", assignee_node_id: node })).toMatchObject(MANAGED);
    expect(await owner("attempt.start", "t1")).toMatchObject(MANAGED);
    expect(state()).toEqual(before);
    expect(await owner("task.transition", "t5", { to: "analysis" })).toMatchObject({ status: "ok" });

    // Пускает политика; свою карточку исполнитель переводит только на проверку.
    expect(await start("t1")).toMatchObject({ status: "ok" });
    const author = await threadOf("t1");
    // Инструмент знает только сдачу; та же попытка командой ядра в иную фазу — ручной перевод.
    const issued = t.boundary.evidence("tool", { threadId: author, provider: "claude-code" });
    if (!issued.ok) throw new Error(issued.error.code);
    expect(t.application.execute(envelope("task.transition", { task: "t1" }, { to: "analysis" }, rev("t1")), issued.evidence)).toMatchObject(MANAGED);
    expect(await call("imperium_result_report", "t1", { result: "pass" }, author)).toMatchObject({ status: "ok" });
    expect(await call("imperium_task_transition", "t1", { to: "review" }, author)).toMatchObject({ status: "ok" });
    expect(phase("t1")).toBe("review");
    expect(await owner("task.transition", "t1", { to: "work" })).toMatchObject(MANAGED);
  });

  it("карточку незаконченной заявки в архив не убирают; после done и stopped — можно", async () => {
    const { owner, port, runState, phase } = await pipeline();
    port.run("UPDATE task SET phase = 'accepted' WHERE id IN ('t1', 'v1', 't5')");
    for (const state of ["running", "paused", "waiting_owner"]) {
      runState(state);
      expect(await owner("task.archive", "t1"), state).toMatchObject(MANAGED);
      expect(await owner("task.archive", "v1"), state).toMatchObject(MANAGED);
    }
    expect([phase("t1"), phase("v1")]).toEqual(["accepted", "accepted"]);
    // Обычная задача той же кампании заявкой не держится.
    expect(await owner("task.archive", "t5")).toMatchObject({ status: "ok" });
    runState("done");
    expect(await owner("task.archive", "t1")).toMatchObject({ status: "ok" });
    runState("stopped");
    expect(await owner("task.archive", "v1")).toMatchObject({ status: "ok" });
  });

  it("сдача чужой попыткой не проходит: на проверку исполнитель передаёт только свою карточку", async () => {
    const { handedOver, port } = await pipeline();
    await handedOver();
    const attempt = port.get<{ id: string }>("SELECT id FROM execution_attempt WHERE task_id = 't1'")!.id;
    // Чужую задачу раньше отклоняет право, поэтому само правило — прямым вызовом.
    const hand = (task: string) => () => requireManual({ tx: port as never, actor: { kind: "agent", id: "a" }, attemptId: attempt }, task, true);
    expect(hand("v1")).toThrowError(expect.objectContaining({ body: expect.objectContaining({ code: "pipeline_managed" }) }));
    expect(hand("t1")).not.toThrow();
  });

  it("на проверку политика переводит только «Итог» и проверяющую работу с вердиктом", async () => {
    const { policy, port, phase } = await pipeline();
    expect(policy("task.transition", "v1", { to: "review" })).toMatchObject(NOT_GRANTED);
    port.run("UPDATE task SET phase = 'work' WHERE id = 't1'");
    expect(policy("task.transition", "t1", { to: "review" })).toMatchObject(NOT_GRANTED);
    expect(policy("review.request", "t1")).toMatchObject(NOT_GRANTED);
    expect([phase("t1"), phase("v1")]).toEqual(["work", "ready"]);
  });
});

// T1526: хост зовёт configure при старте сессии, а запущенной инструменты не добавляются — привязка пуска к этому моменту
// может быть не записана. Надёжный признак треда один: его создал плагин.
describe("инструменты треда до записи привязки", () => {
  const BOTH = ["imperium_result_report", "imperium_task_transition"];
  type Spawned = Parameters<NonNullable<TransportsHostOptions["spawn"]>>[0];
  const seenOf = (args: Spawned) => ({ pluginId: "imperium", projectId: args.projectId, pluginMetadata: args.pluginMetadata as never });
  const given = (h: TransportsHost, threadId: string, args: Spawned, over: Partial<ReturnType<typeof seenOf>> | { pluginId: string | null } = {}) =>
    [...h.configure(threadId, "claude-code", { ...seenOf(args), ...over }).tools].sort();
  const dispatchState = (h: TransportsHost) => sql(h).all("SELECT state, thread_id FROM remote_dispatch");

  async function launch(w: Awaited<ReturnType<typeof world>>) {
    expect(await w.t.signed("attempt.start", { scope: { task: "t1" }, payload: {}, expected_rev: 6 })).toMatchObject({ status: "ok" });
  }

  it("ответ spawn ещё не пришёл — тред уже получает оба инструмента", async () => {
    let during: unknown;
    let h: TransportsHost | undefined;
    const w = await world({
      spawn: async (args, run) => {
        const reply = await run();
        during = [dispatchState(h!), given(h!, reply.id, args)];
        return reply;
      },
    });
    h = w.t.h;
    await launch(w);
    await vi.waitFor(() => expect(during).toBeDefined());
    expect(during).toEqual([[{ state: "spawning", thread_id: null }], BOTH]);
  });

  /** Ответ `spawn` потерян, событий нет: тред у хоста есть, привязки нет. */
  async function lost() {
    let args: Spawned | undefined;
    const w = await world({ spawn: async (seen, run) => ((args = seen), run()) });
    w.t.h.fake.faults.dropEvents(["thread.created", "thread.active"]);
    w.t.h.fake.faults.nextSpawn("lose-response");
    await launch(w);
    await vi.waitFor(() => expect(dispatchState(w.t.h)).toEqual([{ state: "unknown", thread_id: null }]));
    const threadId = (await w.t.h.fake.sdk.threads.list({ limit: 10 }))[0]!.id;
    return { ...w, args: args!, threadId };
  }

  it("ответ spawn потерян — инструменты выданы", async () => {
    const { t, args, threadId } = await lost();
    expect(given(t.h, threadId, args)).toEqual(BOTH);
  });

  it("после перезапуска с потерянным ответом — инструменты выданы", async () => {
    const { t, args, threadId } = await lost();
    await t.h.unload();
    const again = await start(host(t.h.storageHost), REAL);
    expect(dispatchState(again.h)).toEqual([{ state: "unknown", thread_id: null }]);
    expect(given(again.h, threadId, args)).toEqual(BOTH);
  });

  it("чужому треду — ничего: ни без нашего происхождения, ни с чужими или неполными метаданными", async () => {
    const { t, args } = await lost();
    const own = (args.pluginMetadata as { imperium: Record<string, unknown> }).imperium;
    const none = [
      given(t.h, "th-copy", args, { pluginId: null }),
      given(t.h, "th-copy", args, { pluginId: "side-chat" }),
      given(t.h, "th-copy", args, { projectId: "bbp2" }),
      given(t.h, "th-copy", args, { pluginMetadata: {} as never }),
      given(t.h, "th-copy", args, { pluginMetadata: { imperium: { ...own, payloadHash: "other" } } as never }),
      given(t.h, "th-copy", args, { pluginMetadata: { imperium: { ...own, dispatchId: "other" } } as never }),
      // Провайдер треда не тот, что у намерения запуска.
      [...t.h.configure("th-copy", "codex", seenOf(args)).tools],
    ];
    expect(none).toEqual([[], [], [], [], [], [], []]);
  });

  const toolCall = async (h: TransportsHost, threadId: string) =>
    (await h.callTool("imperium_result_report", { scope: { task: "t1" }, payload: { result: "pass" } }, { threadId })) as
      { content: { text: string }[]; isError: boolean };

  it("вызов до записи привязки — временный отказ словами: повторить, а не бросить сдачу", async () => {
    const { t, threadId } = await lost();
    const reply = await toolCall(t.h, threadId);
    expect(JSON.parse(reply.content[0]!.text)).toMatchObject({ status: "rejected", error: { code: "not_ready", params: { reason: "launch_pending" }, retryable: true } });
    expect([reply.content[1]?.text, reply.isError]).toEqual(["Запуск ещё оформляется: повтори этот вызов через минуту.", true]);
    expect(dispatchState(t.h)).toEqual([{ state: "unknown", thread_id: null }]);
  });

  it("треду не из этого запуска отказ прежний — постоянный", async () => {
    const { t } = await lost();
    const other = t.h.fake.controls.seedForeignThread({ projectId: "bbp1", originPluginId: null, providerId: "claude-code" });
    const reply = await toolCall(t.h, other);
    expect(JSON.parse(reply.content[0]!.text)).toMatchObject({ status: "rejected", error: { code: "permission_denied", retryable: false } });
    expect(reply.content).toHaveLength(1);
  });

  it("тред, у которого уже была наша попытка, чужие метаданные запуска не открывают: ни списка, ни временного отказа", async () => {
    const { t, args, node } = await lost();
    const old = t.h.fake.controls.seedForeignThread({ projectId: "bbp1", originPluginId: "imperium", providerId: "claude-code" });
    t.h.fake.controls.setPluginMetadata(old, args.pluginMetadata as never);
    // Пока у треда нет попытки, он неотличим от треда запуска.
    expect(given(t.h, old, args)).toEqual(BOTH);
    sql(t.h).run("INSERT INTO execution_attempt (id, task_id, assignment_id, attempt_no, node_id, thread_node_id, thread_id, fence_epoch, fence_attempt, execution_state, late, rev, created_at, updated_at, created_by) VALUES ('old', 't1', 'as1', 9, ?, ?, ?, 1, 9, 'stopped', 0, 1, 1, 1, 'seed')", [node, node, old]);
    const states = ["stopped", "stop_requested", "finished", "failed_agent", "superseded"];
    expect(states.map((state) => (sql(t.h).run("UPDATE execution_attempt SET execution_state = ? WHERE id = 'old'", [state]), given(t.h, old, args))))
      .toEqual([[], [], [], [], []]);
    expect(JSON.parse((await toolCall(t.h, old)).content[0]!.text)).toMatchObject({ error: { code: "permission_denied", retryable: false } });
  });

  it("субъект не установлен (два действующих основания треда) — инструментов нет", async () => {
    let args: Spawned | undefined;
    const w = await world({ spawn: async (seen, run) => ((args = seen), run()) });
    await launch(w);
    await vi.waitFor(() => expect(dispatchState(w.t.h)).toMatchObject([{ state: "bound" }]));
    const threadId = (await w.t.h.fake.sdk.threads.list({ limit: 10 }))[0]!.id;
    expect(given(w.t.h, threadId, args!)).toEqual(BOTH);
    seeded(w.t.h, (tx) => {
      seedAssignedTask(tx, { task: "t9", assignment: "as9", node: w.node });
      tx.run("UPDATE assignment SET state = 'active' WHERE id = 'as9'");
      tx.run("INSERT INTO execution_attempt (id, task_id, assignment_id, attempt_no, node_id, thread_node_id, thread_id, fence_epoch, fence_attempt, execution_state, late, rev, created_at, updated_at, created_by) VALUES ('a9', 't9', 'as9', 1, ?, ?, ?, 1, 1, 'running', 0, 1, 1, 1, 'seed')", [w.node, w.node, threadId]);
      tx.run("UPDATE task SET current_attempt_id = 'a9' WHERE id = 't9'");
    });
    expect(given(w.t.h, threadId, args!)).toEqual([]);
  });

  it("запуск уже привязан — другой тред с теми же метаданными ничего не получает", async () => {
    let args: Spawned | undefined;
    const w = await world({ spawn: async (seen, run) => ((args = seen), run()) });
    await launch(w);
    await vi.waitFor(() => expect(dispatchState(w.t.h)).toMatchObject([{ state: "bound" }]));
    expect(given(w.t.h, "th-copy", args!)).toEqual([]);
  });
});

describe("view.launch_gate: допуск пуска без записей (T1529)", () => {
  const read = (t: { h: TransportsHost }, taskId = "t1") => t.h.callRpc("view.launch_gate", { taskId });
  const rows = (h: TransportsHost) => Object.fromEntries(sql(h).all<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table'")
    .map(({ name }) => [name, sql(h).all(`SELECT 1 FROM "${name}"`).length]));
  const allowed = { ok: true, value: { allowed: true, reason: null } };
  const refused = (reason: string) => ({ ok: true, value: { allowed: false, reason } });

  it("D132: пуск с порченым телом ревизии возвращает предметный отказ", async () => {
    const { t, g } = await world();
    for (const trigger of AGENT_PROFILE_REVISION_TRIGGERS) sql(t.h).run(`DROP TRIGGER ${trigger}`);
    sql(t.h).run("UPDATE agent_profile_revision SET body_json = '{' WHERE id = 'pr1'");
    expect(await t.signed("attempt.start", { scope: { task: "t1" }, payload: {}, expected_rev: 6 }))
      .toMatchObject({ status: "rejected", error: { code: "profile_not_published" } });
    expect(g.reads.models).toBe(0);
  });

  it("допуск есть без чтений host и без записей; при действующей попытке — attempt_exists", async () => {
    const { t, g } = await world();
    const before = rows(t.h);
    expect(await read(t)).toEqual(allowed);
    expect([g.reads.models, g.reads.environments, g.reads.files]).toEqual([0, 0, 0]);
    expect(rows(t.h)).toEqual(before);
    expect(await t.signed("attempt.start", { scope: { task: "t1" }, payload: {}, expected_rev: 6 })).toMatchObject({ status: "ok" });
    expect(await read(t)).toEqual(refused("attempt_exists"));
  });

  it.each([
    ["project_not_allowed", "UPDATE meta SET value = '[]' WHERE key = 'launch.allowed_projects'"],
    ["team_limits_invalid", "INSERT INTO meta (key, value, created_at, updated_at, created_by) VALUES ('team.max_executors', 'x', 1, 1, 'seed')"],
  ])("%s: чтение называет тот же отказ, что и команда, и ничего не пишет", async (code, spoil) => {
    const { t } = await world();
    sql(t.h).run(spoil);
    const before = rows(t.h);
    expect(await read(t)).toEqual(refused(code));
    expect(rows(t.h)).toEqual(before);
    expect(await t.signed("attempt.start", { scope: { task: "t1" }, payload: {}, expected_rev: 6 }))
      .toMatchObject({ status: "rejected", error: { code } });
  });

  it("executor_not_attested называет провайдера и профиль назначенной ревизии, а не нынешней опубликованной (T1569)", async () => {
    const { t } = await world();
    // Профиль переиздали на другом провайдере; назначение задачи держит прежнюю ревизию.
    seedPublished(sql(t.h), publishedRevision("pr2", "prof-live", ["result.report"], { "model.provider_id": "anthropic", "execution.hosts": ["h1"] }));
    sql(t.h).run("UPDATE agent_profile SET current_published_rev = 'pr2' WHERE id = 'prof-live'");
    sql(t.h).run("UPDATE meta SET value = '[]' WHERE key = 'launch.attested_providers'");
    expect(await read(t)).toEqual({ ok: true, value: { allowed: false, reason: "executor_not_attested", provider: "claude-code", profileId: "prof-live" } });
    // Прочие отказы этих полей не несут.
    sql(t.h).run("UPDATE meta SET value = '[]' WHERE key = 'launch.allowed_projects'");
    sql(t.h).run("UPDATE meta SET value = '[\"claude-code\"]' WHERE key = 'launch.attested_providers'");
    expect(await read(t)).toEqual(refused("project_not_allowed"));
  });

  /** Назначение держит ревизию `pr-old` с неподтверждаемым провайдером; опубликована `pr1` того же профиля. */
  async function pinnedToOld() {
    const w = await world();
    seedPublished(sql(w.t.h), publishedRevision("pr-old", "prof-live", ["result.report", "task.update", "review.request"], { "model.provider_id": "anthropic", "execution.hosts": ["h1"] }));
    sql(w.t.h).run("UPDATE assignment SET profile_revision_id = 'pr-old' WHERE id = 'as1'");
    return w;
  }
  const notAttested = (newer?: Record<string, unknown>) => ({
    ok: true, value: { allowed: false, reason: "executor_not_attested", provider: "anthropic", profileId: "prof-live", ...(newer ? { newer } : {}) },
  });

  it("задача на прежней ревизии: называет опубликованную, после переназначения пуск проходит (T1572)", async () => {
    const { t, node } = await pinnedToOld();
    const newer = { revisionId: "pr1", nodeId: node, hostId: "h1", canReassign: true };
    expect(await read(t)).toEqual(notAttested(newer));
    expect(await t.signed("task.assign", {
      scope: { task: "t1" }, payload: { profile_revision_id: "pr1", assignee_node_id: node, assignee_host_id: "h1" }, expected_rev: 6,
    })).toMatchObject({ status: "ok" });
    expect(await read(t)).toEqual(allowed);
    expect(await t.signed("attempt.start", { scope: { task: "t1" }, payload: {}, expected_rev: 7 })).toMatchObject({ status: "ok" });
  });

  it("попытка уже была — ревизию называет, но переназначить нельзя (T1572)", async () => {
    const { t, node } = await pinnedToOld();
    sql(t.h).run("INSERT INTO execution_attempt (id, task_id, assignment_id, attempt_no, node_id, host_id, fence_epoch, fence_attempt, execution_state, created_at, updated_at, created_by) VALUES ('att-q', 't1', 'as1', 1, ?, 'h1', 3, 1, 'queued', 1, 1, 'seed')", [node]);
    sql(t.h).run("UPDATE task SET phase = 'work', current_attempt_id = 'att-q' WHERE id = 't1'");
    sql(t.h).run("UPDATE assignment SET state = 'accepted' WHERE id = 'as1'");
    expect(await read(t)).toEqual(notAttested({ revisionId: "pr1", nodeId: node, hostId: "h1", canReassign: false }));
  });

  it.each([
    ["модель опубликованной тоже не подтверждается", "UPDATE meta SET value = '[]' WHERE key = 'launch.attested_providers'"],
    ["опубликованная не пускается на этом host", "UPDATE assignment SET assignee_host_id = 'h2' WHERE id = 'as1'"],
    ["профиль в архиве", "UPDATE agent_profile SET archived = 1 WHERE id = 'prof-live'"],
  ])("брать нечего — без newer: %s (T1572)", async (_why, spoil) => {
    const { t } = await pinnedToOld();
    sql(t.h).run(spoil);
    expect(await read(t)).toEqual(notAttested());
  });

  it("задачи нет — not_found, лишнее поле — invalid_input", async () => {
    const { t } = await world();
    expect(await read(t, "нет")).toEqual({ ok: false, code: "not_found" });
    expect(await t.h.callRpc("view.launch_gate", { taskId: "t1", extra: 1 })).toEqual({ ok: false, code: "invalid_input" });
  });
});

describe("критерии и проверка через RPC", () => {
  async function reviewable() {
    const w = await world();
    // У задачи мира уже есть обязательный критерий: ему задаётся ожидание.
    const edit = { change: "edit", criterion_id: "cr-t1", check: { path: "REPORT.md", expect: { kind: "exists" } } };
    expect(await w.t.signed("criteria.modify", { scope: { task: "t1" }, payload: edit, expected_rev: 6 })).toMatchObject({ status: "ok" });
    const threadId = w.t.h.fake.controls.seedForeignThread({ projectId: "bbp1", originPluginId: "imperium", providerId: "claude-code" });
    const port = sql(w.t.h);
    port.run("INSERT INTO execution_attempt (id, task_id, assignment_id, attempt_no, node_id, host_id, fence_epoch, fence_attempt, execution_state, thread_node_id, thread_id, created_at, updated_at, created_by) VALUES ('a1', 't1', 'as1', 1, ?, 'h1', 3, 1, 'running', ?, ?, 1, 1, 'seed')", [w.node, w.node, threadId]);
    port.run("UPDATE task SET phase = 'review', current_attempt_id = 'a1' WHERE id = 't1'");
    const rev = port.get<{ rev: number }>("SELECT rev FROM task WHERE id = 't1'")!.rev;
    return { ...w, rev };
  }

  it("check.run с сигналом RPC читает файл рабочей копии и записывает прогон", async () => {
    const { t, g, rev } = await reviewable();
    expect(await t.signed("check.run", { scope: { task: "t1" }, payload: {}, expected_rev: rev }, new AbortController().signal)).toMatchObject({ status: "ok" });
    expect([g.reads.environments, g.reads.files, count(t.h, "check_run")]).toEqual([1, 1, 1]);
  });

  it("вызывающий перестал ждать во время чтений — прогона нет", async () => {
    const { t, g, rev } = await reviewable();
    const before = [count(t.h, "check_run"), count(t.h, "command_log"), count(t.h, "event")];
    const cancel = new AbortController();
    g.hold();
    const body = t.command("check.run", { scope: { task: "t1" }, payload: {}, expected_rev: rev });
    const { command_id, scope, payload, expected_rev, correlation_id } = body;
    const answer = t.h.callRpc("check.run", { command_id, scope, payload, expected_rev, correlation_id, owner_proof: t.proofOf(body) }, { kind: "client" }, cancel.signal);
    await vi.waitFor(() => expect(g.reads.environments).toBe(1));
    cancel.abort();
    g.release();
    expect(await answer).toMatchObject({ status: "rejected", error: { code: "check_not_prepared", retryable: true } });
    expect([count(t.h, "check_run"), count(t.h, "command_log"), count(t.h, "event")]).toEqual(before);
  });
});

describe("приёмка через RPC", () => {
  const FULL = { task: "t1", project: "p1", campaign: "c1" };

  /** Задача пущена, тред создан, исполнитель сам отчитался и сдал на проверку; критерию задано ожидание — файл. */
  async function launched() {
    const w = await world();
    const { t, node } = w;
    const task = () => sql(t.h).get<{ phase: string; rev: number }>("SELECT phase, rev FROM task WHERE id = 't1'")!;
    /** Подписанная команда панели по задаче с её текущей ревизией. */
    const send = (name: string, payload: Record<string, unknown> = {}, over: { expected_rev?: number } = {}) =>
      t.signed(name, { scope: FULL, payload: name === "task.accept" ? { ...shownPayload(sql(t.h)), ...payload } : payload, expected_rev: task().rev, ...over });
    expect(await send("criteria.modify", { change: "edit", criterion_id: "cr-t1", check: { path: "REPORT.md", expect: { kind: "exists" } } }))
      .toMatchObject({ status: "ok" });
    expect(await send("attempt.start")).toMatchObject({ status: "ok" });
    const thread = () => sql(t.h).get<{ thread_id: string | null }>("SELECT thread_id FROM execution_attempt")!.thread_id;
    await vi.waitFor(() => expect(thread()).not.toBeNull());
    const tool = async (name: string, payload: Record<string, unknown>) =>
      JSON.parse((await t.h.callTool(name, { scope: { task: "t1" }, payload }, { threadId: thread()! })).content[0].text);
    return { ...w, task, send, tool };
  }

  /** Отчёт и передача на проверку — инструментами самого исполнителя. */
  async function submitted() {
    const w = await launched();
    expect(await w.tool("imperium_result_report", { result: "pass" })).toMatchObject({ status: "ok" });
    expect(await w.tool("imperium_task_transition", { to: "review" })).toMatchObject({ status: "ok" });
    expect(w.task().phase).toBe("review");
    return w;
  }

  async function verified() {
    const w = await submitted();
    expect(await w.send("check.run")).toMatchObject({ status: "ok" });
    expect(await w.send("review.verify", { result: "pass" })).toMatchObject({ status: "ok" });
    return w;
  }

  const acceptances = (h: TransportsHost) => sql(h).all("SELECT 1 FROM acceptance").length;

  it("check.run → review.verify → task.accept с подписью → accepted", async () => {
    const { t, task, send } = await verified();
    expect(await send("task.accept")).toMatchObject({ status: "ok" });
    expect([task().phase, acceptances(t.h)]).toEqual(["accepted", 1]);
  });

  it("task.accept с сигналом RPC перечитывает доказательство перед приёмкой", async () => {
    const { t, g, task } = await verified();
    g.reads.environments = 0;
    g.reads.files = 0;
    expect(await t.signed("task.accept", { scope: FULL, payload: shownPayload(sql(t.h)), expected_rev: task().rev },
      new AbortController().signal)).toMatchObject({ status: "ok" });
    expect([g.reads.environments, g.reads.files, task().phase, acceptances(t.h)]).toEqual([1, 1, "accepted", 1]);
  });

  it("доска и её диалоги читают настоящую базу; признак доказательств — после полной проверки", async () => {
    const { t, node, send } = await submitted();
    const board = async () => (await t.h.callRpc("view.board", {})).value;
    expect(await board()).toMatchObject({
      tasks: [{ taskId: "t1", phase: "review", evidenceComplete: false }], projects: [{ projectId: "p1" }], localNode: { nodeId: node },
    });
    expect(await send("check.run")).toMatchObject({ status: "ok" });
    expect((await board()).tasks[0].evidenceComplete).toBe(true);
    expect(await t.h.callRpc("view.create_targets", {})).toMatchObject({ ok: true, value: { targets: [{ projectId: "p1", campaignId: "c1" }] } });
    expect(await t.h.callRpc("view.assign_options", { taskId: "t1" }))
      .toMatchObject({ ok: true, value: { options: [{ profileRevisionId: "pr1", nodeId: node, hostId: "h1" }] } });
  });

  /** Подпись карточки доски из того, что отдал настоящий корень. */
  async function cardLabel(t: Awaited<ReturnType<typeof world>>["t"]): Promise<string> {
    const { attempt, phase, availability, blockReason, reviewComplete, evidenceComplete } = (await t.h.callRpc("view.board", {})).value.tasks[0];
    return statusLabel({ phase, availability, blockReason, reviewComplete, evidenceComplete, executionState: attempt?.executionState ?? "none" });
  }

  it("доска: проверка подтверждена — «Готов к приёмке»; новый запуск проверки после этого — снова нет (D1099)", async () => {
    const { t, send } = await submitted();
    expect(await send("check.run")).toMatchObject({ status: "ok" });
    expect(await cardLabel(t)).toBe("Проверка не выполнена");
    expect(await send("review.verify", { result: "pass" })).toMatchObject({ status: "ok" });
    expect(await cardLabel(t)).toBe("Готов к приёмке");
    expect(await send("check.run")).toMatchObject({ status: "ok" });
    expect(await cardLabel(t)).toBe("Проверка не выполнена");
  });

  it("карточка по настоящим состояниям: отчёт, сдача, проверка, подтверждение, приёмка — этап важнее идущей попытки (D1104)", async () => {
    const { t, task, send, tool } = await launched();
    const attempt = () => sql(t.h).get<{ execution_state: string }>("SELECT execution_state FROM execution_attempt")!.execution_state;
    const card = async () => [task().phase, attempt(), await cardLabel(t)];
    // До первой принятой команды исполнителя попытка отправлена, дальше работает и держит это до приёмки (T1530).
    expect(await card()).toEqual(["work", "dispatching", "Работа"]);
    expect(await tool("imperium_result_report", { result: "pass" })).toMatchObject({ status: "ok" });
    expect(await card()).toEqual(["work", "running", "В работе"]);
    expect(await tool("imperium_task_transition", { to: "review" })).toMatchObject({ status: "ok" });
    expect(await card()).toEqual(["review", "running", "Проверка не выполнена"]);
    expect(await send("check.run")).toMatchObject({ status: "ok" });
    expect(await card()).toEqual(["review", "running", "Проверка не выполнена"]);
    expect(await send("review.verify", { result: "pass" })).toMatchObject({ status: "ok" });
    expect(await card()).toEqual(["review", "running", "Готов к приёмке"]);
    expect(await send("task.accept")).toMatchObject({ status: "ok" });
    expect(await card()).toEqual(["accepted", "finished", "Принято"]);
  });

  it("старая чужая порченая запись review.verify: view.task и приёмка своей задачи работают, доска говорит «неизвестно» (D1108)", async () => {
    const { t, task, send } = await submitted();
    // Запись старше подтверждения своей задачи: одиночное чтение идёт с конца журнала и до неё не доходит.
    sql(t.h).run("INSERT INTO event (id, origin_node_id, origin_seq, source_ts, received_ts, confidence, action, result, payload_json, created_at, updated_at, created_by) VALUES ('ev-broken', 'other', 1, 1, 1, 'observed', 'review.verify', 'ok', '{', 1, 1, 'seed')");
    expect(await send("check.run")).toMatchObject({ status: "ok" });
    expect(await send("review.verify", { result: "pass" })).toMatchObject({ status: "ok" });
    expect(await t.h.callRpc("view.task", { taskId: "t1" })).toMatchObject({ ok: true, value: { reviewComplete: true } });
    expect(await cardLabel(t)).toBe("Состояние неизвестно");
    expect(await send("task.accept")).toMatchObject({ status: "ok" });
    expect(task().phase).toBe("accepted");
  });

  it("доска: подтверждение прочитать не удалось — «Состояние неизвестно», а не «готов» (D1099)", async () => {
    const { t } = await verified();
    sql(t.h).run("INSERT INTO event (id, origin_node_id, origin_seq, source_ts, received_ts, confidence, action, result, payload_json, created_at, updated_at, created_by) VALUES ('ev-broken', 'other', 1, 1, 1, 'observed', 'review.verify', 'ok', '{', 1, 1, 'seed')");
    expect(await cardLabel(t)).toBe("Состояние неизвестно");
  });

  it("файл изменён после проверки — acceptance_candidate_changed", async () => {
    const { t, g, task, send } = await verified();
    g.files["/w/t1/REPORT.md"] = "Подменено";
    expect(await send("task.accept")).toMatchObject({ status: "rejected", error: { code: "acceptance_candidate_changed" } });
    expect([task().phase, acceptances(t.h)]).toEqual(["review", 0]);
  });

  it("старая ревизия — конфликт, хост не читается", async () => {
    const { t, g, task, send } = await verified();
    const reads = { ...g.reads };
    expect(await send("task.accept", {}, { expected_rev: task().rev - 1 })).toMatchObject({ status: "conflict", error: { code: "rev_conflict" } });
    expect([task().phase, acceptances(t.h), g.reads]).toEqual(["review", 0, reads]);
  });

  it("вызывающий перестал ждать во время чтений приёмки — записи нет", async () => {
    const { t, g, task } = await verified();
    const before = [count(t.h, "command_log"), count(t.h, "event")];
    const cancel = new AbortController();
    const asked = g.reads.environments;
    g.hold();
    const body = t.command("task.accept", { scope: FULL, payload: shownPayload(sql(t.h)), expected_rev: task().rev });
    const { command_id, scope, payload, expected_rev, correlation_id } = body;
    const answer = t.h.callRpc("task.accept", { command_id, scope, payload, expected_rev, correlation_id, owner_proof: t.proofOf(body) }, { kind: "client" }, cancel.signal);
    await vi.waitFor(() => expect(g.reads.environments).toBe(asked + 1));
    cancel.abort();
    g.release();
    expect(await answer).toMatchObject({ status: "rejected", error: { code: "check_not_prepared", retryable: true } });
    expect([task().phase, count(t.h, "command_log"), count(t.h, "event")]).toEqual(["review", ...before]);
  });
});

describe("роли и профили через RPC", () => {
  const MODEL = { providerId: "claude-code", modelId: "claude-sonnet-5-6" };

  /** Каталог моделей хоста: один провайдер с одной моделью; `models.fail` — перечень не отдаётся, `models.gate` — задержка. */
  async function roster() {
    const models = { fail: false, asked: 0, gate: undefined as Promise<void> | undefined };
    const t = await owned(REAL, {
      areas: {
        hosts: { list: async () => [{ id: "h1" }] },
        system: {
          executionOptions: async ({ providerId }: { providerId?: string }) => {
            models.asked += 1;
            await models.gate;
            if (models.fail) throw new Error("HOST-SECRET");
            return providerId === undefined
              ? { providers: [{ id: "claude-code", available: true }], models: [], modelLoadError: null }
              : { providers: [], models: [{ id: MODEL.modelId, model: MODEL.modelId }], modelLoadError: null };
          },
        },
      },
    });
    await vi.waitFor(() => expect(sql(t.h).all("SELECT 1 FROM host_environment")).not.toEqual([]));
    const permissions = ["result.report", "review.request", "task.update"];
    const role = await t.signed("role.create", { payload: { name: "Инженер", department: "mechanicus", permissions } });
    expect(role).toMatchObject({ status: "ok" });
    const profile = await t.signed("profile.create", { payload: {
      name: "Магос", role_id: role.entity_refs[0].id, model: { provider_id: MODEL.providerId, model_id: MODEL.modelId },
      tools: ["result.report", "task.transition"],
    } });
    expect(profile).toMatchObject({ status: "ok" });
    const publication = { profile_id: profile.entity_refs[0].id as string, revision_id: profile.entity_refs[1].id as string };
    return { t, models, roleId: role.entity_refs[0].id as string, permissions, publication };
  }
  const published = (h: TransportsHost) => sql(h).all("SELECT 1 FROM agent_profile_revision WHERE state = 'published'").length;

  it("роль → профиль → публикация с подтверждённым расширением прав; чтения отдают роль и каталог", async () => {
    const { t, models, roleId, permissions, publication } = await roster();
    const asked = await t.signed("profile.publish", { payload: publication, expected_rev: 1 });
    expect(asked).toMatchObject({ status: "rejected", error: { code: "grant_expand_required" } });
    const { content_hash, widened_json } = asked.error.params;
    const grant = { content_hash, widened: JSON.parse(widened_json) as string[] };
    expect(await t.signed("profile.publish", { payload: { ...publication, grant }, expected_rev: 1 })).toMatchObject({ status: "ok" });
    expect(published(t.h)).toBe(1);
    expect(await t.h.callRpc("view.roles", {})).toMatchObject({ ok: true, value: expect.arrayContaining([
      { roleId, name: "Инженер", department: "mechanicus", permissions, rev: 1 },
      expect.objectContaining({ roleId: "imperium-analyst", name: "Аналитик" }),
    ]) });
    expect(await t.h.callRpc("view.models", {})).toEqual({ ok: true, value: [MODEL] });
    expect(await t.h.callRpc("view.agents", {})).toMatchObject({ ok: true, value: [{
      profileId: publication.profile_id, name: "Магос", publishedRevId: publication.revision_id,
      current: { roleId, model: MODEL, tools: ["result.report", "task.transition"] },
    }] });
    expect(await t.h.callRpc("view.roster_options", {})).toMatchObject({
      ok: true, value: { tools: [{ id: "result.report" }, { id: "task.transition" }], departments: expect.arrayContaining([expect.objectContaining({ department: "mechanicus" })]) },
    });
    models.fail = true;
    expect(await t.h.callRpc("view.models", {})).toEqual({ ok: false, code: "catalog_unavailable" });
    expect(await t.signed("profile.archive", { payload: { profile_id: publication.profile_id, archived: true }, expected_rev: 2 }))
      .toMatchObject({ status: "ok", new_rev: 3 });
    expect(await t.h.callRpc("view.agents", {})).toMatchObject({ ok: true, value: [{
      profileId: publication.profile_id, archived: true, profileRev: 3, publishedRevId: publication.revision_id,
    }] });
    expect(await t.signed("profile.archive", { payload: { profile_id: publication.profile_id, archived: false }, expected_rev: 3 }))
      .toMatchObject({ status: "ok", new_rev: 4 });
    expect(await t.h.callRpc("view.agents", {})).toMatchObject({ ok: true, value: [{
      profileId: publication.profile_id, archived: false, profileRev: 4, publishedRevId: publication.revision_id,
    }] });
  });

  it("вызывающий перестал ждать во время чтения каталога — публикация не выполняется", async () => {
    const { t, models, publication } = await roster();
    const before = [count(t.h, "command_log"), count(t.h, "event")];
    let release = (): void => undefined;
    models.gate = new Promise<void>((resolve) => (release = resolve));
    const cancel = new AbortController();
    const body = t.command("profile.publish", { payload: publication, expected_rev: 1 });
    const { command_id, scope, payload, expected_rev, correlation_id } = body;
    const asked = models.asked;
    const answer = t.h.callRpc("profile.publish", { command_id, scope, payload, expected_rev, correlation_id, owner_proof: t.proofOf(body) }, { kind: "client" }, cancel.signal);
    await vi.waitFor(() => expect(models.asked).toBe(asked + 1));
    cancel.abort();
    release();
    expect(await answer).toMatchObject({ status: "rejected", error: { code: "catalog_unavailable", retryable: true } });
    expect([published(t.h), count(t.h, "command_log"), count(t.h, "event")]).toEqual([0, ...before]);
  });
});

describe("состав и внимание через RPC", () => {
  it("view.team: занятые места исполнителей — по правилу пуска; у приёмщиков счёта нет", async () => {
    const { t } = await world();
    const team = async () => (await t.h.callRpc("view.team", {})).value;
    expect(await team()).toMatchObject({
      executors: { live: 0 }, reviewers: { live: null },
      launch: { allowedProjects: ["bbp1"], attestedProviders: ["claude-code"] }, invalid: [],
      providers: [{ providerId: "claude-code", allowed: true }, { providerId: "codex", allowed: false }],
    });
    expect(await t.signed("attempt.start", { scope: { task: "t1" }, payload: {}, expected_rev: 6 })).toMatchObject({ status: "ok" });
    expect((await team()).executors.live).toBe(1);
  });

  it("view.attention: открытый раунд сверки своего проекта", async () => {
    const { t, node } = await world();
    const read = () => t.h.callRpc("view.attention", { projectId: "p1" });
    expect(await read()).toEqual({ ok: true, value: { items: [], total: 0, truncated: false } });
    seeded(t.h, (tx) => void appendEvent(tx, {
      id: "ev-round-1", originNodeId: node, sourceTs: 1, receivedTs: 1, confidence: "reconciled", actor: { kind: "system", id: "orchestration" },
      action: "reconcile.opened", correlationId: "cr", entityRefs: [], result: "ok",
      payload: { intent_id: "i1", kind: "spawn", attempt_id: null, dispatch_id: "d1", dispatch_rev: 1, question_id: null, scope: { project_id: "p1" }, candidates: [] },
    }));
    expect(await read()).toMatchObject({ ok: true, value: { total: 1, truncated: false, items: [{ id: "i1", kind: "reconcile", source: "reconcile" }] } });
    expect(await t.h.callRpc("view.attention", { projectId: "p-нет" })).toEqual({ ok: false, code: "not_found" });
  });
});

// T1530 (D1047): принятая задача освобождает место. Путь — продуктовый корень: пуск через RPC, отчёт и передача —
// инструментами исполнителя из его треда, приёмка — подписанной командой владельца.
describe("приёмка освобождает место", () => {
  const FULL = { task: "t1", project: "p1", campaign: "c1" };
  type World = Awaited<ReturnType<typeof world>>;
  type Host = TransportsHost;

  const one = <T extends object>(h: Host, query: string) => sql(h).get<T>(query)!;
  const attempt = (h: Host) => one<{ execution_state: string }>(h, "SELECT execution_state FROM execution_attempt WHERE task_id = 't1'").execution_state;
  const assignment = (h: Host) => one<{ state: string }>(h, "SELECT state FROM assignment WHERE id = 'as1'").state;
  const task = (h: Host) => one<{ phase: string; rev: number }>(h, "SELECT phase, rev FROM task WHERE id = 't1'");
  const setAttempt = (h: Host, state: string) => void sql(h).run("UPDATE execution_attempt SET execution_state = ? WHERE task_id = 't1'", [state]);
  const spawned = (h: Host) => h.fake.calls.filter((call) => call.method === "threads.spawn").length;
  const stops = (h: Host) => h.fake.calls.filter((call) => call.method === "threads.stop").length;

  /** Подписанная команда панели через RPC названного экземпляра плагина: после перезагрузки он другой, база та же. */
  const signedOn = (w: World, h: Host) => (name: string, over: { scope?: Record<string, string>; payload?: Record<string, unknown>; expected_rev?: number; command_id?: string } = {}) => {
    const payload = name === "task.accept" ? shownPayload(sql(h)) : {};
    const made = w.t.command(name, { scope: FULL, payload, expected_rev: task(h).rev, ...over });
    const body = over.command_id === undefined ? made : { ...made, command_id: over.command_id };
    const { command_id, scope, expected_rev, correlation_id } = body;
    return h.callRpc(name, { command_id, scope, payload: body.payload, correlation_id, ...(expected_rev === undefined ? {} : { expected_rev }), owner_proof: w.t.proofOf(body) });
  };

  const toolOn = (h: Host, threadId: string) => async (name: string, payload: Record<string, unknown>) =>
    JSON.parse((await h.callTool(name, { scope: { task: "t1" }, payload }, { threadId })).content[0].text);

  /** Задача пущена, тред создан; исполнитель ещё ничего не сделал. */
  async function launched(parts: Parameters<typeof owned>[0] = REAL) {
    const w = await world({}, parts);
    // Место здесь одно: по нему видно, что приёмка его освобождает.
    sql(w.t.h).run("INSERT INTO meta (key, value, created_at, updated_at, created_by) VALUES ('team.max_executors', '1', 1, 1, 'seed')");
    const send = signedOn(w, w.t.h);
    expect(await send("criteria.modify", { payload: { change: "edit", criterion_id: "cr-t1", check: { path: "REPORT.md", expect: { kind: "exists" } } } }))
      .toMatchObject({ status: "ok" });
    expect(await send("attempt.start", { scope: { task: "t1" } })).toMatchObject({ status: "ok" });
    const threadOf = () => one<{ thread_id: string | null }>(w.t.h, "SELECT thread_id FROM execution_attempt WHERE task_id = 't1'").thread_id;
    await vi.waitFor(() => expect(threadOf()).not.toBeNull());
    return { ...w, send, tool: toolOn(w.t.h, threadOf()!), threadId: threadOf()! };
  }

  async function verified(parts: Parameters<typeof owned>[0] = REAL) {
    const w = await launched(parts);
    expect(await w.tool("imperium_result_report", { result: "pass" })).toMatchObject({ status: "ok" });
    expect(await w.tool("imperium_task_transition", { to: "review" })).toMatchObject({ status: "ok" });
    expect(await w.send("check.run")).toMatchObject({ status: "ok" });
    expect(await w.send("review.verify", { payload: { result: "pass" } })).toMatchObject({ status: "ok" });
    return w;
  }

  /** Вторая задача с назначением на ту же ревизию. */
  const secondTask = (w: World) => seeded(w.t.h, (tx) => seedAssignedTask(tx, { task: "t2", assignment: "as2", node: w.node }));
  const startSecond = (send: ReturnType<typeof signedOn>) => send("attempt.start", { scope: { task: "t2" }, expected_rev: 6 });

  it("пуск → отчёт исполнителя → running: команда владельца попытку не двигает", async () => {
    const w = await launched();
    expect(attempt(w.t.h)).toBe("dispatching");
    expect(await w.send("task.transition", { payload: { to: "review" } })).toMatchObject({ status: "ok" });
    expect(attempt(w.t.h)).toBe("dispatching");
    expect(await w.tool("imperium_result_report", { result: "pass" })).toMatchObject({ status: "ok" });
    expect(attempt(w.t.h)).toBe("running");
  });

  it("передача на проверку без отчёта тоже доказывает работу исполнителя", async () => {
    const w = await launched();
    expect(await w.tool("imperium_task_transition", { to: "review" })).toMatchObject({ status: "ok" });
    expect([task(w.t.h).phase, attempt(w.t.h)]).toEqual(["review", "running"]);
  });

  it("отклонённая команда исполнителя попытку не двигает", async () => {
    const w = await launched();
    expect(await w.tool("imperium_task_transition", { to: "analysis" })).toMatchObject({ status: "rejected" });
    expect(attempt(w.t.h)).toBe("dispatching");
  });

  it("из awaiting_input принятый отчёт попытку не двигает: в running переходит только dispatching", async () => {
    const w = await launched();
    setAttempt(w.t.h, "awaiting_input");
    expect(await w.tool("imperium_result_report", { result: "pass" })).toMatchObject({ status: "ok" });
    expect(attempt(w.t.h)).toBe("awaiting_input");
  });

  it.each(["unknown", "stop_requested", "lost"])("попытка %s отчётом не трогается", async (state) => {
    const w = await launched();
    setAttempt(w.t.h, state);
    await w.tool("imperium_result_report", { result: "pass" });
    expect(attempt(w.t.h)).toBe(state);
  });

  it("приёмка закрывает попытку и назначение; вторая задача запускается при пределе 1", async () => {
    const w = await verified();
    secondTask(w);
    expect(await startSecond(w.send)).toMatchObject({ status: "rejected", error: { code: "launch_limit_reached" } });
    expect(await w.send("task.accept")).toMatchObject({ status: "ok" });
    expect([task(w.t.h).phase, attempt(w.t.h), assignment(w.t.h)]).toEqual(["accepted", "finished", "completed"]);
    expect((await w.t.h.callRpc("view.team", {})).value.executors.live).toBe(0);
    expect(await startSecond(w.send)).toMatchObject({ status: "ok" });
  });

  it.each([
    ["dispatching", "finished"], ["awaiting_input", "finished"], ["running", "finished"], ["lost", "finished"], ["queued", "superseded"],
    ["stopped", "stopped"], ["failed_infra", "failed_infra"],
  ])("попытка %s после приёмки — %s, назначение завершено", async (before, after) => {
    const w = await verified();
    setAttempt(w.t.h, before);
    expect(await w.send("task.accept")).toMatchObject({ status: "ok" });
    expect([task(w.t.h).phase, attempt(w.t.h), assignment(w.t.h)]).toEqual(["accepted", after, "completed"]);
  });

  it("задача на паузе принимается и тоже освобождает место", async () => {
    const w = await verified();
    sql(w.t.h).run("UPDATE task SET availability = 'paused', block_reason = 'paused_by_owner' WHERE id = 't1'");
    expect(await w.send("task.accept")).toMatchObject({ status: "ok" });
    expect([attempt(w.t.h), assignment(w.t.h)]).toEqual(["finished", "completed"]);
  });

  it.each(["unknown", "stop_requested"])("попытку %s приёмка молча не закрывает — отказ, ничего не записано", async (state) => {
    const w = await verified();
    setAttempt(w.t.h, state);
    expect(await w.send("task.accept")).toMatchObject({ status: "rejected", error: { code: "attempt_still_open", params: { state } } });
    expect([task(w.t.h).phase, attempt(w.t.h), assignment(w.t.h), sql(w.t.h).all("SELECT 1 FROM acceptance").length]).toEqual(["review", state, "active", 0]);
  });

  it("повтор приёмки с тем же command_id — тот же ответ, событий и записей не прибавляется", async () => {
    const w = await verified();
    const command_id = "01930000-0000-7000-8000-00000000aaaa";
    const rev = task(w.t.h).rev;
    const first = await w.send("task.accept", { command_id, expected_rev: rev });
    expect(first).toMatchObject({ status: "ok" });
    const counts = () => [count(w.t.h, "event"), count(w.t.h, "command_log"), sql(w.t.h).all("SELECT 1 FROM acceptance").length];
    const before = counts();
    expect(await w.send("task.accept", { command_id, expected_rev: rev })).toEqual(first);
    expect(counts()).toEqual(before);
  });

  it("поздние отчёт и передача после приёмки отклонены, задача не меняется", async () => {
    const w = await verified();
    expect(await w.send("task.accept")).toMatchObject({ status: "ok" });
    const reports = () => sql(w.t.h).all("SELECT 1 FROM evidence WHERE level = 'claimed'").length;
    const before = [reports(), task(w.t.h).rev];
    expect(await w.tool("imperium_result_report", { result: "fail" })).toMatchObject({ status: "rejected" });
    expect(await w.tool("imperium_task_transition", { to: "review" })).toMatchObject({ status: "rejected" });
    expect([reports(), task(w.t.h).rev, attempt(w.t.h)]).toEqual([...before, "finished"]);
    // Свой тред приёмка не останавливает и не архивирует.
    expect([stops(w.t.h), w.t.h.fake.calls.filter((call) => call.method === "threads.archive").length]).toEqual([0, 0]);
  });

  it("пуск ещё без треда приёмка не закрывает: иначе тред появился бы у принятой задачи", async () => {
    const w = await verified();
    sql(w.t.h).run("UPDATE execution_attempt SET execution_state = 'dispatching', thread_id = NULL, thread_node_id = NULL WHERE task_id = 't1'");
    expect(await w.send("task.accept")).toMatchObject({ status: "rejected", error: { code: "attempt_still_open", params: { state: "dispatching" } } });
    expect([task(w.t.h).phase, attempt(w.t.h), assignment(w.t.h)]).toEqual(["review", "dispatching", "active"]);
  });

  it("сдано, тред убран в архив: потерянная попытка освобождает место и допускает приёмку; поздний вызов отклонён (D1090)", async () => {
    // Настоящая сверка: тестовый корень по умолчанию подменяет её пустой, и события тред не перечитывают.
    const w = await verified({ ...REAL, reconcile: imperiumParts.reconcile });
    secondTask(w);
    expect(await startSecond(w.send)).toMatchObject({ status: "rejected", error: { code: "launch_limit_reached" } });
    w.t.h.fake.controls.archiveThread(w.threadId);
    await w.t.h.threadSettled(w.threadId);
    await vi.waitFor(() => expect(attempt(w.t.h)).toBe("lost"));
    expect(await startSecond(w.send)).toMatchObject({ status: "ok" });
    expect(await w.send("task.accept")).toMatchObject({ status: "ok" });
    expect([task(w.t.h).phase, attempt(w.t.h), assignment(w.t.h)]).toEqual(["accepted", "finished", "completed"]);
    w.t.h.fake.controls.unarchiveThread(w.threadId);
    await settle();
    const rev = task(w.t.h).rev;
    expect(await w.tool("imperium_result_report", { result: "fail" })).toMatchObject({ status: "rejected" });
    expect(await w.tool("imperium_task_transition", { to: "review" })).toMatchObject({ status: "rejected" });
    expect([attempt(w.t.h), task(w.t.h).phase, task(w.t.h).rev]).toEqual(["finished", "accepted", rev]);
  });

  it("отказы говорят, что случилось и что сделать", () => {
    expect(APPLICATION_RU["error.attempt_still_open"])
      .toBe("Попытка ещё не завершена либо её пуск или остановка не подтверждены: дождитесь сверки или остановите попытку");
    expect(APPLICATION_RU["error.nothing_to_stop"]).toBe("Останавливать нечего: попытка уже закрыта");
  });

  it("остановка после приёмки: останавливать нечего", async () => {
    const w = await verified();
    expect(await w.send("task.accept")).toMatchObject({ status: "ok" });
    const attemptId = one<{ id: string }>(w.t.h, "SELECT id FROM execution_attempt").id;
    expect(await w.send("request_stop", { scope: { task: "t1" }, payload: { attempt_id: attemptId } }))
      .toMatchObject({ status: "rejected", error: { code: "nothing_to_stop", params: { state: "finished" } } });
    await settle();
    expect([attempt(w.t.h), stops(w.t.h)]).toEqual(["finished", 0]);
  });

  const stopAsked = async () => {
    const w = await verified();
    const attemptId = one<{ id: string }>(w.t.h, "SELECT id FROM execution_attempt").id;
    const ask = () => w.send("request_stop", { scope: { task: "t1" }, payload: { attempt_id: attemptId } });
    return { ...w, ask };
  };

  it("остановка до приёмки без подтверждения хоста: приёмка ждёт, место занято", async () => {
    const w = await stopAsked();
    expect(await w.ask()).toMatchObject({ status: "ok" });
    await vi.waitFor(() => expect(stops(w.t.h)).toBe(1));
    expect(await w.send("task.accept")).toMatchObject({ status: "rejected", error: { code: "attempt_still_open", params: { state: "stop_requested" } } });
    expect([task(w.t.h).phase, attempt(w.t.h), assignment(w.t.h)]).toEqual(["review", "stop_requested", "active"]);
  });

  it("остановка до приёмки с подтверждением: попытка остаётся stopped, приёмка проходит", async () => {
    const w = await stopAsked();
    // Хост, который остановил тред сразу: двойник по умолчанию отвечает `stopping`.
    const threads = w.t.h.bb.sdk.threads as unknown as { stop: (args: object) => Promise<object> };
    const stop = threads.stop;
    threads.stop = async (args) => ({ ...(await stop(args)), status: "idle" });
    expect(await w.ask()).toMatchObject({ status: "ok" });
    await vi.waitFor(() => expect(attempt(w.t.h)).toBe("stopped"));
    expect(await w.send("task.accept")).toMatchObject({ status: "ok" });
    expect([attempt(w.t.h), assignment(w.t.h)]).toEqual(["stopped", "completed"]);
  });

  it("перезагрузка между отчётом и приёмкой: попытка закрывается новым экземпляром, поздний отчёт отклонён, место свободно", async () => {
    const w = await verified();
    expect(attempt(w.t.h)).toBe("running");
    // Двойник хоста после перезагрузки тредов не помнит; настоящий хост помнит — отдаём тот же тред.
    const thread = await w.t.h.fake.sdk.threads.get({ threadId: w.threadId });
    await w.t.h.unload();
    const again = await start(w.t.h.reload({ ...hostOptions(w.g), getThread: async () => ({ ...thread, environmentId: "env1" }) }), REAL);
    const send = signedOn(w, again.h);
    expect(await send("task.accept")).toMatchObject({ status: "ok" });
    expect([attempt(again.h), assignment(again.h)]).toEqual(["finished", "completed"]);
    expect(await toolOn(again.h, w.threadId)("imperium_result_report", { result: "fail" })).toMatchObject({ status: "rejected" });
    secondTask(w);
    expect(await startSecond(send)).toMatchObject({ status: "ok" });
  });
});
