import { createPipelineAccept } from "../src/adapters/bb/pipeline-accept.ts";
import { createResultFileVerifier } from "../src/adapters/bb/pipeline-artifacts.ts";
import type { TransportsContext } from "../src/adapters/bb/imperium-start.ts";
import { deferred } from "./support/deferred.ts";
// Принятие итога заявки (T1575, contract.md «Команды», стык 7) через настоящий корень: команды ядра, право, хранилище и git
// настоящие, «влить» идёт в настоящую копию владельца; двойники — BB, криптография владельца и проверка присутствия.
import { experimental_createHostEntryHarness } from "@get-bb/plugin-sdk/testing/host";
import { chmodSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import entry from "../host.ts";
import type { PipelineSchedule } from "../src/adapters/bb/pipeline-ticks.ts";
import { createPipelineSection } from "../src/composition/pipeline.ts";
import { pipelineAccept } from "../src/composition/pipeline-accept.ts";
import { imperiumParts } from "../src/composition/root.ts";
import type { PresenceAnswer } from "../src/adapters/bb/owner-presence.ts";
import { pipelineRunsPort } from "../src/core/orchestration/pipeline/run-port.ts";
import { addCard, patchCard, patchRun, readRun, saveVersion, setRunState } from "../src/core/orchestration/pipeline/store.ts";
import { saveCheckedResult, wholeCheckOf } from "../src/core/orchestration/pipeline/whole-check.ts";
import { acceptProposedScheme, beginSchemeProposal, proposeScheme, readScheme, saveScheme } from "../src/core/storage/project-scheme.ts";
import { disposeStorageHosts } from "./support/fake-storage-host.ts";
import { createSandbox, type Sandbox } from "./support/p3c-repo-facts.ts";
import { booted, seed, unloadWorlds, type World } from "./support/root-world.ts";

const ANNA = { name: "Анна Тестовая", email: "owner@example.invalid" };
const AGENT = {
  key: "need", title: "Требования", kind: "agent" as const, roles: [{ role: "imperium-developer", model: { provider_id: "claude-code", model_id: "claude-sonnet-5-5" } }],
  permissionMode: "full" as const, parallel: 1, verify: [], waitOwner: false, returns: 3, cardMinutes: 60,
};
const DEFINITION = { stages: [AGENT, { key: "own", title: "Приёмка", kind: "owner" as const }], limits: { cards: 10, runHours: 12 } };
const PANEL = { experimental_caller: { kind: "client" as const } };

let s: Sandbox;
afterAll(() => disposeStorageHosts());
afterEach(async () => {
  await unloadWorlds();
  s?.close();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

/** Два поколения даже в одном процессе тестов, как при новой загрузке кода плагина. */
function separateMergeFlows(): void {
  const boots = new Map<string, ReturnType<typeof createPipelineAccept>>();
  function flow(context: TransportsContext) {
    let active = boots.get(context.bootId);
    if (active === undefined) {
      active = createPipelineAccept();
      boots.set(context.bootId, active);
    }
    return active;
  }
  vi.spyOn(pipelineAccept, "prepare").mockImplementation((context) => flow(context).prepare(context));
  vi.spyOn(pipelineAccept, "sweep").mockImplementation((context) => flow(context).sweep(context));
  vi.spyOn(pipelineAccept, "settling").mockImplementation((context, next) => flow(context).settling(context, next));
  vi.spyOn(pipelineAccept, "observed").mockImplementation((id) => {
    for (const active of boots.values()) {
      const observed = active.observed(id);
      if (observed !== undefined) return observed;
    }
  });
}
function movableClock() {
  let at = Date.now();
  vi.spyOn(Date, "now").mockImplementation(() => at);
  return (ms: number) => { at += ms; };
}

/** Что тест делает вокруг слияния: чужое действие до и после него, потерянный запрос или ответ, недоступная машина. */
interface Around {
  before?: (() => Promise<unknown>) | undefined;
  after?: ((answer: unknown) => Promise<unknown>) | undefined;
  /** `answer` — слияние прошло, ответ не дошёл; `request` — не дошёл сам запрос. */
  lose?: "answer" | "request" | undefined;
  offline?: boolean;
  mergeRead?: () => void | Promise<void>;
  mergeReply?: (answer: unknown) => void | Promise<void>;
  artifact?: (method: string, hostId: string, input: unknown) => Promise<void>;
  artifactReply?: (hostId: string) => unknown;
  artifactSettled?: () => void;
  projectHosts?: Record<string, string>;
  projectRepository?: string;
}

async function world(schedule?: PipelineSchedule) {
  s = createSandbox();
  const repo = await s.repo("web");
  s.write(join(repo, "README.txt"), "проект\n");
  const base = await s.commit(repo, "начало");
  const data = s.path("data");
  mkdirSync(data);
  vi.stubEnv("HOME", s.path());
  const harness = experimental_createHostEntryHarness(entry, { experimental_paths: { dataDir: data, tempDir: s.path() } });
  const around: Around = {};
  const touch = { answer: "confirmed" as PresenceAnswer, asked: [] as string[] };
  const listed = [{ id: "bbp1", name: "web", sources: [{ id: "src", type: "local_path", hostId: "h1", path: repo, isDefault: true }] }];
  const t = await booted(undefined, undefined, undefined, {
    hosts: {
      experimental_client: () => ({
        call: async (method: string, input: unknown, options?: { hostId: string; signal?: AbortSignal }) => {
          if (method === "requestResultMerged") await around.mergeRead?.();
          const artifact = method === "qualityRead" || method === "verifyResultFiles";
          const hostId = options?.hostId ?? "h1";
          if (artifact) await around.artifact?.(method, hostId, input);
          if (around.offline === true) throw new Error("машина не отвечает");
          const merging = method === "mergeRequestResult";
          if (merging) await around.before?.();
          if (merging && around.lose === "request") throw new Error("соединение оборвано");
          const answer = (artifact && around.artifactReply?.(hostId)) || await harness.experimental_call(method as never, input as never, { signal: options?.signal });
          if (method === "requestResultMerged") await around.mergeReply?.(answer);
          if (artifact) around.artifactSettled?.();
          if (merging) await around.after?.(answer);
          if (merging && around.lose === "answer") throw new Error("соединение оборвано");
          return answer;
        },
      }),
    },
    projects: { list: async () => listed, get: async ({ projectId }: { projectId: string }) => {
      const hostId = around.projectHosts?.[projectId];
      return { ...listed[0], id: projectId, sources: [{ ...listed[0]!.sources[0],
        hostId: hostId ?? "h1", path: around.projectRepository ?? repo }] };
    }, branches: async () => ({ defaultBranch: "main" }) },
    parts: {
      ...(schedule === undefined ? {} : {
        participants: imperiumParts.participants.map((part) => part.section === "pipeline" ? createPipelineSection(schedule) : part),
      }),
      presence: {
        available: async () => ({ available: true }),
        confirm: async (reason: string) => (touch.asked.push(reason), touch.answer),
      },
    },
  });
  seed(t);
  expect(t.storage().uow.run((tx) => saveVersion(tx, { id: "short", name: "Короткий", definition: DEFINITION, base_version: 0 }, { actor: "owner", now: 1 })))
    .toMatchObject({ ok: true, value: { ok: true } });
  const call = (name: string, body: ReturnType<World["envelope"]>, proof?: object) => {
    const { command_id, scope, payload, correlation_id, expected_rev } = body;
    return t.h.rpc[name]!({
      command_id, scope, payload, correlation_id, ...(expected_rev === undefined ? {} : { expected_rev }), ...(proof ? { owner_proof: proof } : {}),
    }, PANEL) as Promise<{ status: string; result?: unknown; error?: { code: string; params: Record<string, unknown>; retryable: boolean } }>;
  };
  const made = await call("pipeline.run.create", t.envelope("pipeline.run.create", { pipeline_id: "short", title: "Список дел", text: "Сделать список дел", start: false }, { scope: { project: "p1" } })) as
    Awaited<ReturnType<typeof call>> & { entity_refs: { id: string }[] };
  expect(made).toMatchObject({ status: "ok" });
  const id = made.entity_refs[0]!.id;
  const branch = `imperium/${id}`;
  const copy = s.path("work");
  await s.git(repo, "worktree", "add", "-q", "-b", branch, copy, base);
  s.write(join(copy, "result.md"), "итог заявки\n");
  await s.git(copy, "add", "-A");
  await s.git(copy, "commit", "-q", "-m", "работа");
  const work = await s.git(copy, "rev-parse", "HEAD");
  await s.git(repo, "worktree", "remove", copy);
  // Заявка дошла до итога: в ветке заявки есть работа, конвейер записал её вершину и ждёт решения владельца.
  expect(t.storage().uow.run((tx) => {
    const by = { actor: "k6", now: 2 };
    pipelineRunsPort.start(tx, id, by, ANNA);
    patchRun(tx, id, { wait_reason: "result_ready", wait_params: {}, wait_since: 2, result_head: work }, by);
    setRunState(tx, id, "waiting_owner", by);
    // Карточка «Итог», как её заводит шаг конвейера.
    tx.run("INSERT INTO task (id, campaign_id, project_id, title, phase, availability, created_at, updated_at, created_by) VALUES ('summary', ?, 'p1', 'Приёмка', 'inbox', 'runnable', 2, 2, 'seed')", [id]);
    addCard(tx, { task_id: "summary", campaign_id: id, stage_key: "own", kind: "summary", plan_key: null, role: null, label: null, what: null, commands: null, subject_task_id: null, step: null, round: 1 }, by);
  })).toMatchObject({ ok: true });
  const run = () => t.storage().uow.read((reader) => readRun(reader, id))!;
  const resultHead = async () => ((await t.h.rpc["view.run"]!({ runId: id }, PANEL)) as { value: { run: { resultHead: string | null } } }).value.run.resultHead;
  /** Тело «принять» так, как его строит окно: с ревизией и вершиной итога, которые видит владелец. */
  const body = async (merge: boolean) => t.envelope("pipeline.run.accept", merge ? { merge, shown_head: await resultHead() } : { merge }, { scope: { campaign: id }, expected_rev: run().rev });
  const press = async (merge: boolean) => call("pipeline.run.accept", await body(merge));
  /** Ещё один коммит в ветке заявки — после того, что видел владелец. */
  const advance = async (file: string) => {
    const dir = s.path(`later-${file}`);
    await s.git(repo, "worktree", "add", "-q", dir, branch);
    s.write(join(dir, file), "дописано\n");
    await s.git(dir, "add", "-A");
    await s.git(dir, "commit", "-q", "-m", file);
    const next = await s.git(dir, "rev-parse", "HEAD");
    await s.git(repo, "worktree", "remove", dir);
    return next;
  };
  /** Что записано о команде в журнале команд. */
  const logged = (commandId: string) => {
    const row = t.port.get<{ outcome_json: string }>("SELECT outcome_json FROM command_log WHERE command_id = ?", [commandId]);
    return row === undefined ? undefined : (JSON.parse(row.outcome_json) as { result: { status: string; error?: { code: string } } }).result;
  };
  const control = (name: "pause" | "stop" | "resume") => call(`pipeline.run.${name}`, t.envelope(`pipeline.run.${name}`, {}, { scope: { campaign: id }, expected_rev: run().rev }));
  const head = () => s.git(repo, "rev-parse", "main");
  const summary = () => t.port.get<{ phase: string }>("SELECT phase FROM task WHERE id = 'summary'")!.phase;
  const merges = async () => Number(await s.git(repo, "rev-list", "--count", "--merges", "main"));
  const mode = (value: "phrase" | "touchid") =>
    t.port.run("INSERT INTO meta (key, value, created_at, updated_at, created_by) VALUES ('owner.confirm_mode', ?, 1, 1, 'seed')", [value]);
  return { t, repo, base, work, id, branch, around, touch, call, body, press, control, run, head, summary, merges, mode, resultHead, advance, logged, sandbox: s };
}

const MERGED = { status: "ok", result: { result: "merged", hooks_skipped: false, author: ANNA.name } };
const DONE = { state: "done", result: "merged", wait_reason: null };
const OK_HASH = "a12b7cb43c9d9134b5bb1b35e9096b66775d9e92e7611d1cc92b02edd6782a87";

describe("принять итог", () => {
  it.each([false, true])("вторая заявка с конфликтом схемы закрывается и оставляет одну идею из ревью, потеря ответа %s", async lose => {
    const w = await world();
    expect(w.t.storage().uow.run(tx => {
      const block = { key: "api", title: "Вход", purpose: "Принимает", parts: [] };
      saveScheme(tx, "p1", { blocks: [block], rules: [] }, 1);
      tx.run("INSERT INTO campaign (id,project_id,title,state,created_at,updated_at,created_by) VALUES ('first-design','p1','Первая схема','active',1,1,'seed')");
      tx.run("INSERT INTO pipeline_run (campaign_id,pipeline_id,version,branch,state,created_at,updated_at,created_by) VALUES ('first-design','short',1,'imperium/first-design','running',1,1,'seed')");
      beginSchemeProposal(tx, "first-design", "p1", 2);
      beginSchemeProposal(tx, w.id, "p1", 2);
      expect(proposeScheme(tx, "first-design", [{ op: "put_block", block: { ...block, title: "Публичный API" }, why: "Уточнить имя" }], 3).ok).toBe(true);
      expect(proposeScheme(tx, w.id, [{ op: "put_block", block: { ...block, title: "Порт API" }, why: "Разделить входы" }], 3).ok).toBe(true);
      expect(acceptProposedScheme(tx, "first-design", 4)).toEqual([]);
    })).toMatchObject({ ok: true });
    const body = await w.body(true);
    if (lose) {
      w.around.lose = "answer";
      expect(await w.call("pipeline.run.accept", body)).toMatchObject({ status: "unknown", error: { code: "outcome_unknown" } });
      w.around.lose = undefined;
      await w.t.reload();
    }
    expect(await w.call("pipeline.run.accept", body)).toMatchObject(MERGED);
    expect(await w.call("pipeline.run.accept", body)).toMatchObject(MERGED);
    expect(w.run()).toMatchObject(DONE);
    expect(readScheme(w.t.port, "p1")?.blocks).toEqual([{ key: "api", title: "Публичный API", purpose: "Принимает", parts: [] }]);
    expect(w.t.port.all(`SELECT c.title, c.goal, r.state, c.project_id AS project, json_extract(o.value,'$.runId') AS origin
      FROM campaign c JOIN pipeline_run r ON r.campaign_id=c.id JOIN meta m ON m.key='review-idea:'||c.id
      JOIN meta o ON o.key='review-origin:'||c.id`)).toEqual([{
      title: "Конфликт схемы: Порт API", project: "p1", origin: w.id, state: "backlog",
      goal: "Заявка «Список дел».\nБлок: api.\nПредложение: Порт API.\nНазначение: Принимает.\nОбоснование: Разделить входы.\nПричина: блок уже изменён в принятой схеме.",
    }]);
  }, 30_000);

  it("сверяет 250 файлов Git порциями и после предела продолжает меньшей порцией", async () => {
    const w = await world(() => () => undefined);
    const ids = Array.from({ length: 250 }, (_, i) => `batch-${String(i + 1).padStart(3, "0")}`);
    for (const id of ids) {
      const dir = join(w.repo, "docs/imperium", id);
      mkdirSync(dir, { recursive: true });
      w.sandbox.write(join(dir, "RESULT.md"), "OK\n");
    }
    const head = await w.sandbox.commit(w.repo, "250 итогов");
    const saved = w.t.storage().uow.run(tx => {
      tx.run("UPDATE pipeline_run SET state='done' WHERE campaign_id=?", [w.id]);
      for (const id of ids) {
        tx.run("INSERT INTO campaign (id,project_id,title,state,created_at,updated_at,created_by) VALUES (?,'p1','Итог','active',1,1,'seed')", [id]);
        tx.run(`INSERT INTO pipeline_run (campaign_id,pipeline_id,version,branch,state,stage_key,wait_reason,wait_params_json,wait_since,result_head,created_at,updated_at,created_by)
          VALUES (?,'short',1,?,'waiting_owner','own','result_ready',?,2,?,1,1,'seed')`,
        [id, `imperium/${id}`, JSON.stringify({ resultFileHash: OK_HASH }), head]);
      }
    });
    expect(saved.ok).toBe(true);
    const lengths: number[] = [];
    w.around.artifact = async (method, _host, input) => {
      if (method !== "verifyResultFiles") return;
      const size = (input as { files: unknown[] }).files.length;
      lengths.push(size);
      if (size > 12) throw Object.assign(new Error("предел чтения пакета"), { status: 408 });
    };
    const counts = () => w.t.port.get(`SELECT count(*) AS total,
      sum(json_extract(wait_params_json,'$.resultVerification') IS NULL AND wait_reason='result_ready') AS verified
      FROM pipeline_run WHERE campaign_id LIKE 'batch-%'`);
    await w.t.reload("threads");
    const verify = createResultFileVerifier({
      bb: w.t.h.bb, storage: w.t.storage(), nodeId: w.t.nodeId, clock: { now: Date.now }, stopping: () => false,
    }, new AbortController().signal);
    await verify(0);
    expect(lengths).toEqual([25]);
    expect(counts()).toEqual({ total: 250, verified: 0 });
    await verify(1);
    expect(counts()).toEqual({ total: 250, verified: 12 });
    expect(lengths).toEqual([25, 12]);
    for (let turn = 2; turn < 22; turn += 1) await verify(turn);
    expect(lengths).toEqual([25, 12, 12, 12, 12, 12, 12, 12, 12, 12, 12, 12, 12, 12, 12, 12, 12, 12, 12, 12, 12, 10]);
    expect(counts()).toEqual({ total: 250, verified: 250 });
  }, 65_000);

  it("уменьшает пакет до одного и не держит следующий итог за зависшим", async () => {
    let tick!: () => Promise<void>;
    const w = await world(step => { tick = step; return () => undefined; });
    w.t.port.run("INSERT INTO campaign (id,project_id,title,state,created_at,updated_at,created_by) VALUES ('peer','p1','Соседняя','active',1,1,'seed')");
    w.t.port.run(`INSERT INTO pipeline_run (campaign_id,pipeline_id,version,branch,state,stage_key,wait_reason,wait_params_json,wait_since,result_head,created_at,updated_at,created_by)
      VALUES ('peer','short',1,'imperium/peer','waiting_owner','own','result_ready','{}',2,?,1,1,'seed')`, [w.work]);
    const lengths: number[] = [];
    let hangingPath: string | undefined;
    w.around.artifact = async (_method, _host, input) => {
      const { files } = input as { files: { path: string }[] };
      lengths.push(files.length);
      if (files.length === 1) hangingPath ??= files[0]!.path;
      if (files.length > 1 || files[0]?.path === hangingPath) {
        throw Object.assign(new Error("предел чтения пакета"), { status: 408 });
      }
    };
    w.around.artifactReply = () => ({ ok: true, files: [{ sha256: OK_HASH }] });
    await w.t.reload("threads");
    await vi.waitFor(async () => {
      if (lengths.length < 2) await tick();
      expect(lengths.length).toBe(2);
    }, { timeout: 50_000, interval: 20 });
    expect(lengths).toEqual([2, 1]);
    await vi.waitFor(async () => {
      if (lengths.length < 3) await tick();
      expect(w.t.port.all(`SELECT json_extract(wait_params_json,'$.resultVerification') AS status
        FROM pipeline_run WHERE state='waiting_owner' ORDER BY status`)).toEqual([{ status: null }, { status: "pending" }]);
    }, { timeout: 50_000, interval: 20 });
    expect(lengths).toEqual([2, 1, 1]);
  }, 65_000);

  it("отсутствующий в клоне коммит удерживает приёмку до возврата ветки", async () => {
    let tick!: () => Promise<void>;
    const w = await world(step => { tick = step; return () => undefined; });
    const dir = w.sandbox.path("offer");
    await w.sandbox.git(w.repo, "worktree", "add", "-q", dir, w.branch);
    const path = join(dir, "docs/imperium", w.id);
    mkdirSync(path, { recursive: true });
    w.sandbox.write(join(path, "RESULT.md"), "OK\n");
    const head = await w.sandbox.commit(dir, "Итог");
    await w.sandbox.git(w.repo, "worktree", "remove", dir);
    const clone = w.sandbox.path("clone");
    await w.sandbox.git(w.sandbox.root, "clone", "-q", "--no-local", "--single-branch", w.repo, clone);
    w.around.projectRepository = clone;
    w.t.port.run("UPDATE pipeline_run SET result_head=? WHERE campaign_id=?", [head, w.id]);
    const command = await w.body(true);
    const replies: number[] = [];
    w.around.artifactSettled = () => { replies.push(1); };
    w.around.artifactReply = () => ({ ok: false, reason: "git_failed" });
    await w.t.reload("threads");
    await vi.waitFor(async () => {
      await tick();
      expect(replies).toEqual([1]);
    }, { timeout: 50_000 });
    expect(w.run()).toMatchObject({ wait_params: { resultVerification: "pending" }, rev: command.expected_rev });
    expect(w.run().wait_params?.resultVerificationIssue).toBeUndefined();
    delete w.around.artifactReply;
    await vi.waitFor(async () => {
      await tick();
      expect(replies).toEqual([1, 1]);
    }, { timeout: 50_000 });
    expect(w.run()).toMatchObject({
      wait_params: { resultVerification: "pending", resultVerificationIssue: "commit_missing" }, rev: command.expected_rev,
    });
    expect(await w.call("pipeline.run.accept", command)).toMatchObject({ status: "rejected", error: { code: "result_unverified" } });
    await w.sandbox.git(clone, "fetch", "-q", "origin", `${w.branch}:${w.branch}`);
    await vi.waitFor(async () => {
      await tick();
      expect(w.run()).toMatchObject({ wait_params: {}, rev: command.expected_rev });
      expect(w.run().wait_params?.resultVerification).toBeUndefined();
      expect(w.run().wait_params?.resultVerificationIssue).toBeUndefined();
    }, { timeout: 50_000 });
    expect(await w.press(false)).toMatchObject({ status: "ok", result: { result: "branch_kept" } });
  }, 65_000);

  it.each(["host_unavailable", "project_unbound"] as const)("несверенный итог называет причину %s и перепроверяется после восстановления", async issue => {
    let tick!: () => Promise<void>;
    const w = await world(step => { tick = step; return () => undefined; });
    const path = `docs/imperium/${w.id}/RESULT.md`;
    const dir = w.sandbox.path("offer");
    await w.sandbox.git(w.repo, "worktree", "add", "-q", dir, w.branch);
    mkdirSync(join(dir, `docs/imperium/${w.id}`), { recursive: true });
    w.sandbox.write(join(dir, path), "Готово\n");
    const head = await w.sandbox.commit(dir, "Итог");
    await w.sandbox.git(w.repo, "worktree", "remove", dir);
    w.t.port.run("UPDATE pipeline_run SET result_head=? WHERE campaign_id=?", [head, w.id]);
    const command = await w.body(true);
    if (issue === "host_unavailable") w.around.offline = true;
    else w.t.port.run("UPDATE project_binding SET state='unbound' WHERE id='b1'");
    await w.t.reload("threads");
    expect(w.t.imperium.status().outcome).toBe("ready");
    await vi.waitFor(async () => {
      await tick();
      expect(w.run()).toMatchObject({ wait_params: { resultVerification: "pending", resultVerificationIssue: issue }, rev: command.expected_rev });
    }, { timeout: 50_000, interval: 100 });
    expect(await w.call("pipeline.run.accept", command)).toMatchObject({ status: "rejected", error: { code: "result_unverified" } });
    expect(await w.merges()).toBe(0);
    w.around.offline = false;
    if (issue === "project_unbound") w.t.port.run("UPDATE project_binding SET state='active' WHERE id='b1'");
    await vi.waitFor(async () => {
      await tick();
      expect(w.run()).toMatchObject({ wait_reason: "result_ready", wait_params: {}, rev: command.expected_rev });
      expect(w.run().wait_params?.resultVerification).toBeUndefined();
      expect(w.run().wait_params?.resultVerificationIssue).toBeUndefined();
    }, { timeout: 50_000, interval: 100 });
    expect(await w.press(true)).toMatchObject(MERGED);
  }, 115_000);

  it("успешный ответ машины после отвязки проекта не открывает приёмку", async () => {
    let tick!: () => Promise<void>;
    const w = await world(step => { tick = step; return () => undefined; });
    const command = await w.body(true);
    w.around.artifactReply = () => {
      w.t.port.run("UPDATE project_binding SET state='unbound', rev=rev+1 WHERE id='b1'");
      return { ok: true, files: [{ sha256: "0000000000000000000000000000000000000000000000000000000000000000" }] };
    };
    await w.t.reload("threads");
    await tick();
    await vi.waitFor(() => {
      expect(w.run()).toMatchObject({
        wait_params: { resultVerification: "pending", resultVerificationIssue: "project_unbound" },
        rev: command.expected_rev,
      });
    }, { timeout: 50_000, interval: 100 });
    expect(await w.call("pipeline.run.accept", command)).toMatchObject({ status: "rejected", error: { code: "result_unverified" } });
  }, 65_000);

  it("зависшая машина не задерживает соседнюю, на следующем такте порядок меняется", async () => {
    let tick!: () => Promise<void>;
    const w = await world(step => { tick = step; return () => undefined; });
    w.t.port.run("INSERT INTO project (id,name,created_at,updated_at,created_by) VALUES ('p2','Соседний проект',1,1,'seed')");
    w.t.port.run("INSERT INTO project_binding (id,project_id,node_id,bb_project_id,state,created_at,updated_at,created_by) VALUES ('b2','p2',?,'bbp2','active',1,1,'seed')", [w.t.nodeId]);
    w.t.port.run("INSERT INTO campaign (id,project_id,title,state,created_at,updated_at,created_by) VALUES ('peer','p2','Соседняя','active',1,1,'seed')");
    w.t.port.run(`INSERT INTO pipeline_run (campaign_id,pipeline_id,version,branch,state,stage_key,wait_reason,wait_params_json,wait_since,result_head,created_at,updated_at,created_by)
      VALUES ('peer','short',1,'imperium/peer','waiting_owner','own','result_ready','{}',2,?,1,1,'seed')`, [w.work]);
    w.t.port.run("INSERT INTO campaign (id,project_id,title,state,created_at,updated_at,created_by) VALUES ('peer-2','p2','Другая','active',1,1,'seed')");
    w.t.port.run(`INSERT INTO pipeline_run (campaign_id,pipeline_id,version,branch,state,stage_key,wait_reason,wait_params_json,wait_since,result_head,created_at,updated_at,created_by)
      VALUES ('peer-2','short',1,'imperium/peer-2','waiting_owner','own','result_ready','{}',2,?,1,1,'seed')`, [w.work]);
    w.around.projectHosts = { bbp2: "h2" };
    let release!: () => void;
    const hanging = new Promise<void>(resolve => { release = resolve; });
    const calls: string[] = [];
    w.around.artifact = async (_method, hostId) => { calls.push(hostId); if (hostId === "h1") await hanging; };
    let peerReplies = 0;
    w.around.artifactReply = hostId => ({ ok: true, files: hostId === "h2" && ++peerReplies === 1
      ? [{ sha256: "0000000000000000000000000000000000000000000000000000000000000000" }, { unavailable: true }]
      : [{ unavailable: true }] });
    try {
      await w.t.reload("threads");
      await tick();
      await vi.waitFor(() => {
        expect(calls).toEqual(["h1", "h2"]);
        expect(w.t.port.all(`SELECT campaign_id AS id, json_extract(wait_params_json,'$.resultVerification') AS status
          FROM pipeline_run WHERE campaign_id IN ('peer','peer-2') ORDER BY campaign_id`))
          .toEqual([{ id: "peer", status: null }, { id: "peer-2", status: "pending" }]);
      }, { timeout: 8_000, interval: 100 });
      await vi.waitFor(() => expect(w.run().wait_params?.resultVerificationIssue).toBe("host_unavailable"), { timeout: 50_000, interval: 100 });
      await vi.waitFor(async () => {
        await tick();
        expect(calls).toEqual(["h1", "h2", "h2", "h1"]);
      }, { timeout: 50_000, interval: 100 });
    } finally { release(); }
  }, 65_000);

  it("после готовности сверяет итоги проекта одним запросом и не пишет после выгрузки", async () => {
    let tick!: () => Promise<void>;
    const w = await world(step => { tick = step; return () => undefined; });
    w.t.port.run("INSERT INTO campaign (id,project_id,title,state,created_at,updated_at,created_by) VALUES ('peer','p1','Соседняя','active',1,1,'seed')");
    w.t.port.run(`INSERT INTO pipeline_run (campaign_id,pipeline_id,version,branch,state,stage_key,wait_reason,wait_params_json,wait_since,result_head,created_at,updated_at,created_by)
      VALUES ('peer','short',1,'imperium/peer','waiting_owner','own','result_ready','{}',2,?,1,1,'seed')`, [w.work]);
    const reads: string[] = [];
    let finished = 0;
    w.around.artifactSettled = () => { finished += 1; };
    let release!: () => void;
    const hold = new Promise<void>(resolve => { release = resolve; });
    let paused = false;
    w.around.artifact = async method => { reads.push(method); if (paused) await hold; };
    await w.t.reload("threads");
    expect(w.t.imperium.status().outcome).toBe("ready");
    expect(reads).toEqual([]);
    paused = true;
    try {
      await tick();
      await vi.waitFor(() => expect(reads).toEqual(["verifyResultFiles"]), { timeout: 50_000 });
      const read = () => w.t.port.all("SELECT campaign_id,rev,seq,state,result_head,wait_params_json FROM pipeline_run ORDER BY campaign_id");
      const before = read();
      await w.t.h.unload();
      release();
      await vi.waitFor(() => expect(finished).toBe(1), { timeout: 50_000 });
      expect(read()).toEqual(before);
    } finally { release(); }
  }, 65_000);

  it("«принять и влить»: ветка заявки влита в копию владельца от автора заявки, заявка закрыта", async () => {
    const w = await world();
    expect(await w.press(true)).toMatchObject(MERGED);
    expect(w.run()).toMatchObject(DONE);
    expect(w.run().ended_at).toEqual(expect.any(Number));
    expect((await w.sandbox.git(w.repo, "log", "-1", "--format=%P", "main")).split(" ")).toEqual([w.base, w.work]);
    expect(await w.sandbox.git(w.repo, "log", "-1", "--format=%an <%ae>", "main")).toBe("Анна Тестовая <owner@example.invalid>");
    expect(await w.sandbox.git(w.repo, "status", "--porcelain")).toBe("");
    expect(w.summary()).toBe("accepted");
  }, 30_000);

  it("«ветку оставить»: слияния нет, ветка цела, заявка закрыта", async () => {
    const w = await world();
    expect(await w.press(false)).toMatchObject({ status: "ok", result: { result: "branch_kept", hooks_skipped: false, author: "" } });
    expect(w.run()).toMatchObject({ state: "done", result: "branch_kept", wait_reason: null });
    expect(await w.head()).toBe(w.base);
    expect(await w.sandbox.git(w.repo, "rev-parse", w.branch)).toBe(w.work);
    expect(w.summary()).toBe("accepted");
  }, 30_000);

  it("итог без команд: «ветку оставить» отвергает показанный чужой SHA", async () => {
    const w = await world();
    const wrong = w.t.envelope("pipeline.run.accept", { merge: false, shown_head: w.base }, {
      scope: { campaign: w.id }, expected_rev: w.run().rev,
    });
    expect(await w.call("pipeline.run.accept", wrong)).toMatchObject({ status: "rejected", error: { code: "result_shown_changed" } });
    expect(w.run()).toMatchObject({ state: "waiting_owner", result: null });
    expect(await w.merges()).toBe(0);
  }, 30_000);

  it("итог без команд: «ветку оставить» сверяет сдвинувшуюся вершину Git", async () => {
    const w = await world();
    const seen = await w.body(false);
    const later = await w.advance("без-проверок.txt");
    expect(await w.call("pipeline.run.accept", seen)).toMatchObject({ status: "rejected", error: { code: "result_shown_changed" } });
    expect(w.run()).toMatchObject({ state: "waiting_owner", result: null, result_head: later });
    expect(await w.merges()).toBe(0);
  }, 30_000);

  it("грязная копия: отказ с файлами списком, заявка ждёт; после уборки повтор вливает", async () => {
    const w = await world();
    w.sandbox.write(join(w.repo, "README.txt"), "правка владельца\n");
    const refused = await w.press(true);
    expect(refused).toMatchObject({ status: "rejected", error: { code: "merge_dirty", retryable: false } });
    expect(refused.error!.params).toEqual({ files: ["README.txt"] });
    expect(w.run()).toMatchObject({ state: "waiting_owner", wait_reason: "result_ready", result: null });
    expect([await w.head(), await w.sandbox.git(w.repo, "rev-parse", w.branch)]).toEqual([w.base, w.work]);
    expect(w.summary()).toBe("inbox");

    await w.sandbox.git(w.repo, "checkout", "--", "README.txt");
    expect(await w.press(true)).toMatchObject(MERGED);
    expect(w.run()).toMatchObject(DONE);
  }, 30_000);

  it("конфликт: отказ называет файл, копия владельца не тронута", async () => {
    const w = await world();
    w.sandbox.write(join(w.repo, "result.md"), "свой итог\n");
    const own = await w.sandbox.commit(w.repo, "своё");
    const refused = await w.press(true);
    expect([refused.error?.code, refused.error?.params]).toEqual(["merge_conflict", { files: ["result.md"] }]);
    expect(w.run()).toMatchObject({ state: "waiting_owner", result: null });
    expect([await w.head(), await w.sandbox.git(w.repo, "status", "--porcelain")]).toEqual([own, ""]);
  }, 30_000);

  it("копия не на ветке по умолчанию: merge_busy без параметров", async () => {
    const w = await world();
    await w.sandbox.git(w.repo, "checkout", "-q", "-b", "side");
    const refused = await w.press(true);
    expect([refused.error?.code, refused.error?.params]).toEqual(["merge_busy", {}]);
    expect(w.run()).toMatchObject({ state: "waiting_owner", result: null });
  }, 30_000);
});

describe("сбои и повторы", () => {
  it("до открытия приёмки снимает отсутствующий RESULT.md и собирает итог на той же ветке", async () => {
    let tick!: () => Promise<void>;
    const w = await world(step => {
      tick = step;
      return () => undefined;
    });
    expect(w.t.storage().uow.run(tx => {
      const by = { actor: "seed", now: 3 };
      patchRun(tx, w.id, { stage_key: "own", deadline_at: Date.now() + 60_000 }, by);
      tx.run("INSERT INTO task (id, campaign_id, project_id, title, phase, availability, rev, created_at, updated_at, created_by) VALUES ('completed', ?, 'p1', 'Работа', 'accepted', 'runnable', 1, 1, 1, 'seed')", [w.id]);
      addCard(tx, { task_id: "completed", campaign_id: w.id, stage_key: "need", kind: "work", plan_key: null, role: null, label: null,
        what: null, commands: null, subject_task_id: null, step: null, round: 1 }, by);
    })).toMatchObject({ ok: true });

    await w.t.reload("threads");
    expect(w.t.imperium.status().outcome).toBe("ready");
    expect(w.run()).toMatchObject({ state: "waiting_owner", wait_reason: "result_ready", wait_params: { resultVerification: "pending" } });
    await vi.waitFor(async () => {
      await tick();
      expect(w.run()).toMatchObject({ state: "waiting_owner", wait_reason: "result_ready" });
      expect(w.run().result_head).not.toBe(w.work);
    }, { timeout: 50_000, interval: 100 });
    const shown = await w.resultHead();
    const shownRev = w.run().rev;
    expect(shown).not.toBe(w.work);
    expect(await w.sandbox.git(w.repo, "show", `${shown}:docs/imperium/${w.id}/RESULT.md`))
      .toContain("# Итог заявки «Список дел»");
    expect(await w.sandbox.git(w.repo, "rev-list", "--count", `${w.work}..${shown}`)).toBe("1");
    w.t.port.run("UPDATE pipeline_run SET wait_params_json = json_set(wait_params_json, '$.resultFileHash', ?) WHERE campaign_id = ?",
      ["0000000000000000000000000000000000000000000000000000000000000000", w.id]);
    await w.t.reload("threads");
    expect(w.run().wait_params?.resultVerification).toBe("pending");
    await vi.waitFor(async () => {
      await tick();
      expect(w.run()).toMatchObject({ state: "waiting_owner", wait_reason: "result_ready", result_head: shown });
      expect(w.run().rev).toBeGreaterThan(shownRev);
      expect(w.run().wait_params?.resultVerification).toBeUndefined();
    }, { timeout: 50_000, interval: 100 });
    expect(await w.press(true)).toMatchObject(MERGED);
    expect(await w.merges()).toBe(1);
  }, 115_000);

  it("ответ потерян после слияния, плагин перезапущен: повтор видит «уже влито», второго слияния нет", async () => {
    const w = await world();
    w.around.lose = "answer";
    const body = await w.body(true);
    const lost = await w.call("pipeline.run.accept", body);
    expect(lost).toMatchObject({ status: "unknown", error: { code: "outcome_unknown", retryable: true } });
    expect(w.run()).toMatchObject({ state: "waiting_owner", result: null });
    expect(await w.merges()).toBe(1);

    w.around.lose = undefined;
    await w.t.reload();
    expect(await w.call("pipeline.run.accept", body)).toMatchObject(MERGED);
    expect(w.run()).toMatchObject(DONE);
    expect(await w.merges()).toBe(1);
  }, 30_000);

  it("двойное нажатие двумя командами: одно слияние, обе отвечают «влито»", async () => {
    const w = await world();
    const [first, second] = await Promise.all([w.press(true), w.press(true)]);
    expect(first).toMatchObject(MERGED);
    expect(second).toMatchObject(MERGED);
    expect(await w.merges()).toBe(1);
    expect(w.run()).toMatchObject(DONE);
  }, 30_000);

  it("повтор той же команды после успеха отвечает тем же и заявку не переписывает", async () => {
    const w = await world();
    const body = await w.body(true);
    expect(await w.call("pipeline.run.accept", body)).toMatchObject(MERGED);
    const closed = w.run();
    expect(await w.call("pipeline.run.accept", body)).toMatchObject(MERGED);
    expect(w.run()).toEqual(closed);
    expect(await w.merges()).toBe(1);
  }, 30_000);

  it("слияние откатано владельцем: повтор той же команды не вливает снова", async () => {
    const w = await world();
    const body = await w.body(true);
    expect(await w.call("pipeline.run.accept", body)).toMatchObject(MERGED);
    await w.sandbox.git(w.repo, "reset", "-q", "--hard", w.base);
    expect(await w.call("pipeline.run.accept", body)).toMatchObject(MERGED);
    expect(await w.head()).toBe(w.base);

    await w.t.reload();
    expect(await w.call("pipeline.run.accept", body)).toMatchObject({ status: "ok", result: { result: "merged", hooks_skipped: false, author: "" } });
    expect(await w.head()).toBe(w.base);
  }, 30_000);

  it("итог переделан после отказа: старая команда его не вливает", async () => {
    const w = await world();
    w.sandbox.write(join(w.repo, "README.txt"), "правка владельца\n");
    const old = await w.body(true);
    expect((await w.call("pipeline.run.accept", old)).error?.code).toBe("merge_dirty");
    await w.sandbox.git(w.repo, "checkout", "--", "README.txt");
    // Владелец вернул заявку на стадию, и она снова дошла до итога.
    expect(w.t.storage().uow.run((tx) => {
      const by = { actor: "k6", now: 3 };
      setRunState(tx, w.id, "running", by);
      patchRun(tx, w.id, { wait_reason: "result_ready", wait_params: {}, wait_since: 3 }, by);
      setRunState(tx, w.id, "waiting_owner", by);
    })).toMatchObject({ ok: true });
    const replayed = await w.call("pipeline.run.accept", old);
    expect([replayed.status, replayed.error?.code]).toEqual(["rejected", "merge_dirty"]);
    expect([await w.head(), w.run().state]).toEqual([w.base, "waiting_owner"]);
  }, 30_000);

  it.each([["pause", "done"], ["stop", "stopped"]] as const)("%s во время слияния сохраняет итог у закрытой заявки", async (name, state) => {
    const w = await world();
    let other: unknown;
    w.around.before = async () => void (other = await w.control(name));
    expect(await w.press(true)).toMatchObject(MERGED);
    expect(other).toMatchObject({ status: "ok" });
    expect(w.run()).toMatchObject({ state, result: "merged", merging_head: null, wait_reason: null });
  }, 30_000);

  it("старая команда «влить» после решения «ветку оставить» не вливает", async () => {
    const w = await world();
    w.sandbox.write(join(w.repo, "README.txt"), "правка владельца\n");
    const old = await w.body(true);
    expect((await w.call("pipeline.run.accept", old)).error?.code).toBe("merge_dirty");
    await w.sandbox.git(w.repo, "checkout", "--", "README.txt");
    expect(await w.press(false)).toMatchObject({ status: "ok" });

    const replayed = await w.call("pipeline.run.accept", old);
    // Записанный отказ повторяется как есть: ни слияния, ни новой записи.
    expect([replayed.status, replayed.error?.code]).toEqual(["rejected", "merge_dirty"]);
    expect(await w.head()).toBe(w.base);
    expect(w.run()).toMatchObject({ state: "done", result: "branch_kept" });
  }, 30_000);
});

describe("итог как есть после общей проверки", () => {
  it.each([[false, false], [true, false], [false, true]] as const)(
    "показывает итог после красной команды (ветка сдвинулась: %s, хвост потерян: %s)", async (moved, lostTail) => {
    let tick!: () => Promise<void>;
    const w = await world((step) => {
      tick = step;
      return () => undefined;
    });
    const command = "sh -c 'exit 7'";
    const warning = "Общая проверка не пройдена: sh -c 'exit 7', код 7";
    const entry = { key: "work", title: "Работа", what: "Подготовить работу", role: null, label: null, after: [], commands: [command] };
    expect(w.t.storage().uow.run((tx) => {
      const by = { actor: "pipeline", now: 3 };
      const definition = { ...DEFINITION, stages: [
        { ...AGENT, key: "plan", kind: "plan" as const, produces: "docs/{run}/plan.json" },
        { ...AGENT, key: "build", kind: "fanout" as const, returns: 0, verify: [{ kind: "commands" as const }] },
        DEFINITION.stages[1]!,
      ] };
      expect(saveVersion(tx, { id: "red", name: "План с проверкой", definition, base_version: 0 }, by)).toMatchObject({ ok: true });
      tx.run("UPDATE pipeline_run SET pipeline_id = 'red' WHERE campaign_id = ?", [w.id]);
      setRunState(tx, w.id, "running", by);
      patchRun(tx, w.id, { stage_key: "own", deadline_at: Date.now() + 60_000, result_head: null, wait_reason: null, wait_params: null, wait_since: null }, by);
      patchCard(tx, "summary", { asked_round: null, wait_reason: null, wait_params: null, wait_since: null }, by);
      for (const [id, stage, planned] of [["plan", "plan", false], ["work", "build", true]] as const) {
        tx.run("INSERT INTO task (id, campaign_id, project_id, title, phase, availability, rev, created_at, updated_at, created_by) VALUES (?, ?, 'p1', ?, 'accepted', 'runnable', 1, 1, 1, 'pipeline')", [id, w.id, stage]);
        addCard(tx, { task_id: id, campaign_id: w.id, stage_key: stage, kind: "work", plan_key: planned ? "work" : null, role: null, label: null, what: null, commands: planned ? [command] : null, subject_task_id: null, step: null, round: 1 }, by);
      }
      patchCard(tx, "plan", { plan: { ok: true, cards: [entry] }, plan_round: 1 }, by);
    })).toMatchObject({ ok: true });
    const view = async () => (await w.t.h.rpc["view.run"]!({ runId: w.id }, PANEL)) as {
      value: { run: { waiting: unknown }; cards: { cardId: string; rev: number; waiting: unknown }[] };
    };
    const summary = await vi.waitFor(async () => {
      await tick();
      const card = (await view()).value.cards.find(({ cardId }) => cardId === "summary")!;
      expect(card.waiting, w.run().wait_reason ?? "").toMatchObject({ reason: "returns_exceeded", actions: ["repeat", "show_as_is", "stop"] });
      return card;
    }, { timeout: 50_000, interval: 100 });
    expect(w.run()).toMatchObject({ result_head: null });
    expect(w.run().wait_reason).not.toBe("result_ready");
    const show = w.t.envelope("pipeline.run.repeat", { card_id: "summary", show_as_is: true }, { scope: { campaign: w.id }, expected_rev: summary.rev });
    expect(await w.call("pipeline.run.repeat", show)).toMatchObject({ status: "ok" });
    await vi.waitFor(async () => {
      await tick();
      expect((await view()).value.run.waiting).toMatchObject({ reason: "result_ready", params: { wholeCheckWarning: warning } });
    }, { timeout: 50_000, interval: 100 });
    expect(wholeCheckOf(w.t.port, w.id)).toMatchObject({ outcome: "fail", checks: [{ command: "sh -c 'exit 7'", exitCode: 7 }] });
    if (lostTail) {
      w.t.port.run("DELETE FROM meta WHERE key = ?", [`pipeline:whole-check:${w.id}:tail`]);
      await w.t.reload("threads");
      expect(w.run().wait_params?.resultVerification).toBe("pending");
      await vi.waitFor(async () => {
        await tick();
        expect(w.run()).toMatchObject({ state: "waiting_owner", wait_reason: "result_ready" });
        expect(w.run().wait_params?.resultVerification).toBeUndefined();
      }, { timeout: 50_000, interval: 100 });
      expect(w.t.port.get<{ value: string }>("SELECT value FROM meta WHERE key = ?", [`pipeline:whole-check:${w.id}:tail`]))
        .toEqual({ value: "" });
    }
    const shown = (await w.resultHead())!;
    const result = await w.sandbox.git(w.repo, "show", `${shown}:docs/imperium/${w.id}/RESULT.md`);
    expect(result).toContain(warning);
    if (moved) {
      const offered = await w.body(true);
      const other = await w.advance("after-show.txt");
      const request = w.t.envelope("pipeline.run.accept", { merge: true, shown_head: other }, { scope: { campaign: w.id }, expected_rev: offered.expected_rev! });
      expect(await w.call("pipeline.run.accept", request)).toMatchObject({ status: "rejected", error: { code: "result_shown_changed" } });
      expect(await w.call("pipeline.run.accept", offered)).toMatchObject({ status: "rejected", error: { code: "result_shown_changed" } });
      await tick();
      expect(w.run()).toMatchObject({ result_head: null });
      expect(w.run().wait_reason).not.toBe("result_ready");
      expect(await w.merges()).toBe(0);
    } else {
      expect(await w.press(true)).toMatchObject(MERGED);
      expect((await w.sandbox.git(w.repo, "log", "-1", "--format=%P", "main")).split(" ")).toEqual([w.base, shown]);
      expect(wholeCheckOf(w.t.port, w.id)?.outcome).toBe("fail");
    }
  }, 165_000);
});

describe("вливается только показанная вершина", () => {
  function checked(w: Awaited<ReturnType<typeof world>>) {
    expect(w.t.storage().uow.run((tx) => {
      const by = { actor: "pipeline", now: 3 };
      patchRun(tx, w.id, { stage_key: "own", wait_params: { checkedCommands: 1, checkedHead: w.work, checkedResultHead: w.work } }, by);
      saveCheckedResult(tx, { runId: w.id, candidateHead: w.work, outcome: "pass", checks: [
        { sourceRefs: [{ taskId: "work", round: 1, commandNo: 1 }], command: "true", exitCode: 0, timedOut: false },
      ] }, "", 3);
    })).toMatchObject({ ok: true });
  }

  it.each([true, false])("сдвиг проверенного итога снимает приёмку и запрещает повторное нажатие с новым SHA (влить: %s)", async (merge) => {
    const w = await world();
    checked(w);
    const body = await w.body(merge);
    const later = await w.advance("after-check.txt");
    expect(await w.call("pipeline.run.accept", body)).toMatchObject({ status: "rejected", error: { code: "result_shown_changed" } });
    const second = w.t.envelope("pipeline.run.accept", { merge: true, shown_head: later }, { scope: { campaign: w.id }, expected_rev: w.run().rev });
    expect(await w.call("pipeline.run.accept", second)).toMatchObject({ status: "rejected", error: { code: "run_not_ready" } });
    expect(w.run()).toMatchObject({ state: "running", result_head: null, wait_reason: null });
    expect(await w.merges()).toBe(0);
    expect(await w.head()).toBe(w.base);
  }, 30_000);

  it("сервер отклоняет SHA, который записан как итог, но не связан с прошедшей проверкой", async () => {
    const w = await world();
    checked(w);
    const later = await w.advance("after-proof.txt");
    w.t.storage().uow.run((tx) => patchRun(tx, w.id, { result_head: later }, { actor: "pipeline", now: 4 }));
    // Вершина задана явно: фоновый такт может раньше снять «итог готов», и окно её уже не отдаст.
    const direct = w.t.envelope("pipeline.run.accept", { merge: true, shown_head: later }, { scope: { campaign: w.id }, expected_rev: w.run().rev });
    expect(await w.call("pipeline.run.accept", direct)).toMatchObject({ status: "rejected", error: { code: "run_not_ready" } });
    expect(await w.press(false)).toMatchObject({ status: "rejected", error: { code: "run_not_ready" } });
    expect(await w.merges()).toBe(0);
  }, 30_000);

  it("коммит после показа: отказ «итог изменился», вершина обновляется, второе нажатие вливает её", async () => {
    const w = await world();
    const body = await w.body(true);
    const later = await w.advance("later.md");
    const refused = await w.call("pipeline.run.accept", body);
    expect([refused.status, refused.error?.code]).toEqual(["rejected", "result_shown_changed"]);
    expect([await w.head(), w.run().state]).toEqual([w.base, "waiting_owner"]);
    expect(await w.resultHead()).toBe(later);
    expect(w.logged(body.command_id)).toMatchObject({ status: "rejected", error: { code: "result_shown_changed" } });

    expect(await w.press(true)).toMatchObject(MERGED);
    expect((await w.sandbox.git(w.repo, "log", "-1", "--format=%P", "main")).split(" ")).toEqual([w.base, later]);
  }, 30_000);

  it("вершина Git совпала с командой, но ещё не показана в итоге — не вливается", async () => {
    const w = await world();
    const later = await w.advance("later.txt");
    const body = w.t.envelope("pipeline.run.accept", { merge: true, shown_head: later }, { scope: { campaign: w.id }, expected_rev: w.run().rev });
    const refused = await w.call("pipeline.run.accept", body);
    expect([refused.status, refused.error?.code]).toEqual(["rejected", "result_shown_changed"]);
    expect(await w.merges()).toBe(0);
    expect(w.run()).toMatchObject({ state: "waiting_owner", result: null });
    expect(await w.resultHead()).toBe(w.work);
  }, 30_000);

  it("вершина не названа — не вливается", async () => {
    const w = await world();
    const body = w.t.envelope("pipeline.run.accept", { merge: true }, { scope: { campaign: w.id }, expected_rev: w.run().rev });
    const refused = await w.call("pipeline.run.accept", body);
    expect([refused.status, refused.error?.code]).toEqual(["rejected", "result_shown_changed"]);
    expect(await w.head()).toBe(w.base);
  }, 30_000);
});

function corruptAppliedChange(w: Awaited<ReturnType<typeof world>>) {
  expect(w.t.storage().uow.run(tx => {
    tx.run(`INSERT INTO change_request (id,campaign_id,kind,state,impact_json,created_at,updated_at,created_by)
      VALUES ('broken',?,'proposal','applied','{}',1,1,'seed')`, [w.id]);
    tx.run(`INSERT INTO plan_revision (id,campaign_id,rev_no,change_request_id,created_at,updated_at,created_by)
      VALUES ('v2',?,2,'broken',1,1,'seed')`, [w.id]);
  }).ok).toBe(true);
}

it("конверт без имени ждёт сверки незаконченного слияния", async () => {
  const w = await world();
  w.t.port.run("UPDATE pipeline_run SET merging_head=? WHERE campaign_id=?", [w.work, w.id]);
  const open = vi.fn(async () => undefined);
  const next = vi.fn();
  const context = { storage: w.t.storage(), clock: { now: Date.now } } as TransportsContext;
  const wrapped = createPipelineAccept(open).settling(context, next);
  await expect(wrapped({ scope: { campaign: w.id } }, w.t.signed(await w.body(false)), () => false))
    .resolves.toMatchObject({ status: "rejected", error: { code: "host_unavailable" } });
  expect(open).toHaveBeenCalledTimes(1);
  expect(next).not.toHaveBeenCalled();
}, 30_000);

it("повреждённую заявку можно остановить, фоновая сверка сохраняет отметку слияния", async () => {
  let tick!: () => Promise<void>;
  const w = await world(step => { tick = step; return () => undefined; });
  w.around.lose = "answer";
  expect(await w.press(true)).toMatchObject({ status: "unknown" });
  corruptAppliedChange(w);
  const mergeRead = vi.fn();
  w.around.mergeRead = mergeRead;
  expect(await w.control("stop")).toMatchObject({ status: "ok" });
  expect(w.run()).toMatchObject({ state: "stopped", merging_head: w.work, result: null });
  w.around.lose = undefined;
  await tick();
  expect(w.run()).toMatchObject({ state: "stopped", merging_head: w.work, result: null });
  expect(mergeRead).not.toHaveBeenCalled();
  expect(await w.merges()).toBe(1);
}, 30_000);

it("пауза во время слияния сохраняет неподтверждённую вершину", async () => {
  let tick!: () => Promise<void>;
  const w = await world(step => { tick = step; return () => undefined; });
  let paused: unknown;
  w.around.before = async () => { paused = await w.control("pause"); };
  w.around.lose = "answer";
  expect(await w.press(true)).toMatchObject({ status: "unknown" });
  expect(paused).toMatchObject({ status: "ok" });
  expect(w.run()).toMatchObject({ state: "paused", merging_head: w.work, result: null });
  await tick();
  expect(w.run()).toMatchObject({ state: "done", merging_head: null, result: "merged" });
}, 30_000);

it("повреждение отключает фоновое чтение файла итога", async () => {
  let tick!: () => Promise<void>;
  const w = await world(step => { tick = step; return () => undefined; });
  corruptAppliedChange(w);
  const reads: string[] = [];
  w.around.artifact = async method => { reads.push(method); };
  w.t.port.run("UPDATE pipeline_run SET wait_params_json = json_object('resultVerification','pending') WHERE campaign_id = ?", [w.id]);
  await tick();
  expect(w.run()).toMatchObject({ state: "waiting_owner", wait_reason: "change_damaged", result_head: null });
  expect(reads).toEqual([]);
}, 30_000);

describe("исход неизвестен", () => {
  it.each([["влить", true], ["оставить ветку", false]] as const)("после перезапуска нельзя «%s», пока прежний вызов ещё может писать (merge=%s)", async (_label, merge) => {
    separateMergeFlows();
    let wall = 1_800_000_000_000;
    vi.spyOn(Date, "now").mockImplementation(() => wall);
    let tick!: () => Promise<void>;
    const w = await world((step) => { tick = step; return () => undefined; });
    const entered = deferred<void>();
    const resume = deferred<void>();
    let calls = 0;
    w.around.before = async () => {
      calls += 1;
      if (calls === 1) {
        entered.resolve();
        await resume.promise;
      }
    };
    const old = w.press(true);
    try {
      await entered.promise;
      wall += 30_000;
      await w.t.reload();
      await tick();
      const answer = await w.press(merge);
      expect(answer).toMatchObject({ status: "rejected", error: { code: "merge_pending" } });
      expect(w.run()).toMatchObject({ state: "waiting_owner", result: null, merging_head: w.work });
      expect(calls).toBe(1);
    } finally {
      resume.resolve();
      await old;
    }
    await tick();
    expect(await w.merges()).toBe(0);
    wall += 160_000;
    await tick();
    expect(await w.press(false)).toMatchObject({ status: "ok", result: { result: "branch_kept" } });
    expect(await w.head()).toBe(w.base);
  }, 30_000);

  it("при задержанном ответе подтверждает уже записанное слияние сразу после перезапуска", async () => {
    separateMergeFlows();
    let tick!: () => Promise<void>;
    const w = await world((step) => { tick = step; return () => undefined; });
    const entered = deferred<unknown>();
    const resume = deferred<void>();
    w.around.after = async (answer) => {
      entered.resolve(answer);
      await resume.promise;
    };
    const old = w.press(true);
    try {
      await expect(entered.promise).resolves.toMatchObject({ ok: true, outcome: "merged" });
      expect(await w.merges()).toBe(1);
      await w.t.reload();
      await tick();
      expect(w.run()).toMatchObject({ state: "done", merging_head: null, result: "merged" });
    } finally {
      resume.resolve();
      await old;
    }
    expect(await w.merges()).toBe(1);
  }, 30_000);

  it("подтверждённое Git слияние показывается рядом с решением оставить ветку", async () => {
    let tick!: () => Promise<void>;
    const w = await world((step) => { tick = step; return () => undefined; });
    expect(await w.press(false)).toMatchObject({ status: "ok", result: { result: "branch_kept" } });
    const ended = w.run().ended_at;
    // Воспроизводим чужую запись Git, о которой ещё осталась отметка сверки.
    w.t.port.run("UPDATE pipeline_run SET merging_head = ? WHERE campaign_id = ?", [w.work, w.id]);
    await w.sandbox.git(w.repo, "merge", "--no-edit", "--no-ff", w.branch);
    await tick();
    expect(w.run()).toMatchObject({ state: "done", result: "branch_kept", ended_at: ended, merging_head: null });
    expect(await w.t.h.rpc["view.run"]!({ runId: w.id }, PANEL)).toMatchObject({
      value: { run: { result: "branch_kept", mergeAfterDecision: true } },
    });
  }, 30_000);

  it("выгрузка ждёт задержанный отрицательный ответ, новая сверка фиксирует состоявшееся слияние", async () => {
    let tick!: () => Promise<void>;
    const w = await world((step) => { tick = step; return () => undefined; });
    w.around.lose = "request";
    expect(await w.press(true)).toMatchObject({ status: "unknown" });
    w.around.lose = undefined;

    const reply = deferred<void>();
    const captured = deferred<unknown>();
    const reads = vi.fn();
    w.around.mergeRead = reads;
    w.around.mergeReply = async (answer) => {
      w.around.mergeReply = undefined;
      captured.resolve(answer);
      await reply.promise;
    };
    const prior = tick();
    await expect(captured.promise).resolves.toMatchObject({ ok: true, merged: false });
    await w.sandbox.git(w.repo, "merge", "--no-edit", "--no-ff", w.branch);

    const oldTick = tick;
    const reloaded = w.t.reload();
    try {
      // Дадим хосту обработать хуки и возможный запуск, пока старое чтение ещё не вернулось.
      await new Promise<void>((done) => setImmediate(done));
      expect(tick).toBe(oldTick);
      expect(reads).toHaveBeenCalledTimes(1);
    } finally {
      reply.resolve();
      await prior;
      await reloaded;
    }
    expect(w.run()).toMatchObject({ state: "waiting_owner", result: null, merging_head: w.work });
    await tick();
    expect(w.run()).toMatchObject({ state: "done", result: "merged", merging_head: null });
    expect(reads).toHaveBeenCalledTimes(2);
  }, 30_000);

  it("стоп перед записью и потеря ответа: после перезапуска сверяется единственное слияние", async () => {
    const w = await world();
    let stop: unknown;
    w.around.before = async () => { stop = await w.control("stop"); };
    w.around.lose = "answer";
    expect(await w.press(true)).toMatchObject({ status: "unknown" });
    expect(stop).toMatchObject({ status: "ok" });
    expect(await w.merges()).toBe(1);
    expect(w.run()).toMatchObject({ state: "stopped", result: null, merging_head: w.work });
    w.around.before = undefined;
    w.around.lose = undefined;
    await w.t.reload();
    await vi.waitFor(() => expect(w.run()).toMatchObject({
      state: "stopped", result: "merged", merging_head: null,
    }), { timeout: 20_000, interval: 100 });
    expect(await w.merges()).toBe(1);
    expect((await w.press(true)).status).toBe("rejected");
    expect(await w.merges()).toBe(1);
  }, 60_000);

  it("отсутствие коммита при открытом MERGE_HEAD ещё не подтверждает исход", async () => {
    const advanceClock = movableClock();
    const w = await world();
    w.around.lose = "request";
    expect(await w.press(true)).toMatchObject({ status: "unknown" });
    w.sandbox.write(join(w.repo, ".git", "MERGE_HEAD"), `${w.work}\n`);
    w.around.lose = undefined;
    advanceClock(150_000);
    expect(await w.control("stop")).toMatchObject({ status: "ok" });
    expect(w.run()).toMatchObject({ state: "stopped", result: null, merging_head: w.work });
    await w.sandbox.git(w.repo, "merge", "--quit");
    await w.t.reload();
    await vi.waitFor(() => expect(w.run()).toMatchObject({
      state: "stopped", result: null, merging_head: null,
    }), { timeout: 20_000, interval: 100 });
    expect(await w.merges()).toBe(0);
  }, 60_000);

  it.each([
    ["«ветку оставить»", (w: Awaited<ReturnType<typeof world>>) => w.press(false)],
    ["«стоп»", (w: Awaited<ReturnType<typeof world>>) => w.control("stop")],
    ["«пауза»", (w: Awaited<ReturnType<typeof world>>) => w.control("pause")],
  ])("слияние прошло, ответ потерян: %s после этого записывает правду — done / merged", async (_name, next) => {
    const w = await world();
    w.around.lose = "answer";
    expect((await w.press(true)).status).toBe("unknown");
    w.around.lose = undefined;
    expect((await next(w)).status).not.toBe("ok");
    expect(w.run()).toMatchObject(DONE);
    expect([await w.merges(), w.summary()]).toEqual([1, "accepted"]);
  }, 30_000);

  it("пауза CLI сначала подтверждает уже записанное Git слияние с потерянным ответом", async () => {
    const w = await world();
    w.around.lose = "answer";
    expect(await w.press(true)).toMatchObject({ status: "unknown" });
    w.around.lose = undefined;
    expect(await w.t.h.callCli(["pause", w.id, "--json"])).toMatchObject({ exitCode: 4 });
    expect(w.run()).toMatchObject(DONE);
    expect([await w.merges(), w.summary()]).toEqual([1, "accepted"]);
  }, 30_000);

  it("стоп, пока ответ о состоявшемся слиянии не дошёл и так и не дошёл: done / merged", async () => {
    const w = await world();
    let other: { status: string } | undefined;
    w.around.after = async () => void (other = await w.control("stop"));
    w.around.lose = "answer";
    await w.press(true);
    expect(other?.status).not.toBe("ok");
    expect(w.run()).toMatchObject(DONE);
  }, 30_000);

  it("без единого нажатия: такт после перезапуска записывает done / merged", async () => {
    const w = await world();
    w.around.lose = "answer";
    expect((await w.press(true)).status).toBe("unknown");
    expect(w.run()).toMatchObject({ state: "waiting_owner", result: null });
    w.around.lose = undefined;
    await w.t.reload();
    await vi.waitFor(() => expect(w.run()).toMatchObject(DONE), { timeout: 10_000, interval: 100 });
    expect([await w.merges(), w.summary()]).toEqual([1, "accepted"]);
  }, 30_000);

  it("слияния не было: «ветку оставить» закрывает заявку без него", async () => {
    const advanceClock = movableClock();
    const w = await world();
    w.around.lose = "request";
    expect((await w.press(true)).status).toBe("unknown");
    w.around.lose = undefined;
    expect(await w.press(false)).toMatchObject({ status: "rejected", error: { code: "merge_pending" } });
    advanceClock(150_000);
    expect(await w.press(false)).toMatchObject({ status: "ok", result: { result: "branch_kept" } });
    expect([w.run().result, await w.head()]).toEqual(["branch_kept", w.base]);
  }, 30_000);

  it("проверить нечем — действие не выполняется и ничего не пишет", async () => {
    const advanceClock = movableClock();
    const w = await world();
    w.around.lose = "answer";
    await w.press(true);
    w.around.offline = true;
    advanceClock(150_000);
    const refused = await w.press(false);
    expect([refused.status, refused.error?.code, refused.error?.retryable]).toEqual(["rejected", "host_unavailable", true]);
    expect(w.run()).toMatchObject({ state: "waiting_owner", result: null });
  }, 30_000);

  it.each([
    ["answer", "merged"],
    ["request", null],
  ] as const)("стоп без Git сохраняется после сверки потерянного %s", async (lost, result) => {
    const advanceClock = movableClock();
    const w = await world();
    const view = () => w.t.h.rpc["view.run"]!({ runId: w.id }, PANEL);
    w.around.lose = lost;
    expect(await w.press(true)).toMatchObject({ status: "unknown" });
    w.around.offline = true;
    expect(await w.control("stop")).toMatchObject({ status: "ok" });
    expect(w.run()).toMatchObject({ state: "stopped", result: null, merging_head: w.work });
    expect(await view()).toMatchObject({ value: { run: { mergeUnconfirmed: true } } });
    const stoppedAt = w.run().ended_at;
    expect(stoppedAt).not.toBeNull();
    w.around.offline = false;
    w.around.lose = undefined;
    if (lost === "request") advanceClock(150_000);
    await w.t.reload();
    await vi.waitFor(() => expect(w.run()).toMatchObject({
      state: "stopped", ended_at: stoppedAt, result, merging_head: null,
    }), { timeout: 10_000, interval: 100 });
    expect(await view()).toMatchObject({ value: { run: { mergeUnconfirmed: false, result } } });
  }, 30_000);
});

describe("причины словами и журнал", () => {
  it("нет ветки заявки", async () => {
    const w = await world();
    const body = await w.body(true);
    await w.sandbox.git(w.repo, "branch", "-q", "-D", w.branch);
    const refused = await w.call("pipeline.run.accept", body);
    expect([refused.status, refused.error?.code]).toEqual(["rejected", "request_branch_missing"]);
    expect(w.logged(body.command_id)).toMatchObject({ status: "rejected", error: { code: "request_branch_missing" } });
  }, 30_000);

  it("машина не отвечает", async () => {
    const w = await world();
    const body = await w.body(true);
    w.around.offline = true;
    const refused = await w.call("pipeline.run.accept", body);
    expect([refused.status, refused.error?.code, refused.error?.retryable]).toEqual(["rejected", "host_unavailable", true]);
    expect(w.logged(body.command_id)).toBeUndefined();
  }, 30_000);

  it("git не смог записать копию — merge_failed", async () => {
    const w = await world();
    const body = await w.body(true);
    chmodSync(w.repo, 0o555);
    try {
      const refused = await w.call("pipeline.run.accept", body);
      expect([refused.status, refused.error?.code]).toEqual(["rejected", "merge_failed"]);
    } finally {
      chmodSync(w.repo, 0o755);
    }
    expect([await w.head(), w.run().state]).toEqual([w.base, "waiting_owner"]);
  }, 30_000);

  it("отказ слияния в журнале — отказ, а не ok; событие об успехе не пишется", async () => {
    const w = await world();
    w.sandbox.write(join(w.repo, "README.txt"), "правка владельца\n");
    const body = await w.body(true);
    await w.call("pipeline.run.accept", body);
    expect(w.logged(body.command_id)).toMatchObject({ status: "rejected", error: { code: "merge_dirty" } });
    expect(w.t.port.all("SELECT 1 FROM event WHERE action = 'pipeline.run.accept' AND result = 'ok'")).toEqual([]);
  }, 30_000);
});

describe("подтверждение владельца — как у приёмки задачи", () => {
  it.each([true, false])("фраза (влить: %s): без неё ничего не происходит, с ней принимается", async (merge) => {
    const w = await world();
    w.mode("phrase");
    const body = await w.body(merge);
    const asked = await w.call("pipeline.run.accept", body);
    expect(asked).toMatchObject({ status: "rejected", error: { code: "permission_denied", params: { reason: "confirmation_required", method: "phrase" } } });
    expect([w.run().state, await w.head()]).toEqual(["waiting_owner", w.base]);

    expect(await w.call("pipeline.run.accept", body, w.t.proof(body))).toMatchObject({ status: "ok" });
    expect(w.run()).toMatchObject({ state: "done", result: merge ? "merged" : "branch_kept" });
  }, 30_000);

  it.each([
    [true, "Империум: принять итог «Список дел» и влить"],
    [false, "Империум: принять итог «Список дел», ветку оставить"],
  ])("отпечаток (влить: %s): окно системы называет заявку и действие", async (merge, reason) => {
    const w = await world();
    w.mode("touchid");
    expect(await w.press(merge)).toMatchObject({ status: "ok" });
    expect(w.touch.asked).toEqual([reason]);
    expect(w.run().state).toBe("done");
  }, 30_000);

  it("отпечаток отклонён: ни слияния, ни записи", async () => {
    const w = await world();
    w.mode("touchid");
    w.touch.answer = "declined";
    const refused = await w.press(true);
    expect(refused.error).toMatchObject({ code: "permission_denied", params: { reason: "confirmation_declined" } });
    expect([w.run().state, await w.head()]).toEqual(["waiting_owner", w.base]);
  }, 30_000);

  it("итога нет — окно системы не спрашивают", async () => {
    const w = await world();
    w.mode("touchid");
    expect(await w.control("pause")).toMatchObject({ status: "ok" });
    const refused = await w.press(true);
    expect([refused.error?.code, refused.error?.params]).toEqual(["run_not_ready", { state: "paused" }]);
    expect(w.touch.asked).toEqual([]);
  }, 30_000);
});
