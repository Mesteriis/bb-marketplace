import { damagedChange } from "../src/core/storage/applied-pipeline-change.ts";
import { launchRefusal } from "../src/core/storage/launch-run.ts";
import { pipelineAllows } from "../src/core/application/pipeline-gate.ts";
// К8 (T1575, ревью чтений): запись, после которой карточка выглядит иначе, видна в `view.changes` и даёт сигнал — кто бы
// её ни сделал: инструмент агента, такт исполнителя или сверка треда. Настоящий корень и git; двойники — BB и криптография.
import { experimental_createHostEntryHarness } from "@get-bb/plugin-sdk/testing/host";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import entry from "../host.ts";
import { createRustCore } from "../src/adapters/bb/rust-core.ts";
import { graphCore } from "../src/composition/graph-core.ts";
import { modelCatalog } from "../src/composition/roster.ts";
import { nodeIdentity } from "../src/composition/node-local.ts";
import { pipelineAuthor } from "../src/composition/pipeline-author.ts";
import type { CommandEnvelope } from "../src/core/application/envelope.ts";
import type { PipelineDefinition } from "../src/core/orchestration/pipeline/types.ts";
import { changePreview, changeWorkFingerprint, reviewKey } from "../src/core/storage/applied-pipeline-change.ts";
import { addCard, patchCard, saveVersion, startRun } from "../src/core/orchestration/pipeline/store.ts";
import { recordDecision, reviseAcceptedContract } from "../src/core/planning/apply-change.ts";
import { insertPipelineChange } from "../src/core/storage/pipeline-changes.ts";
import { saveRequirementsEdition } from "../src/core/storage/pipeline-requirements.ts";
import { closeCommandCriteria } from "../src/core/quality/check-store.ts";
import { savePlanWorkOrigin } from "../src/core/storage/pipeline-requirement-snapshot.ts";
import { disposeStorageHosts } from "./support/fake-storage-host.ts";
import { createSandbox, type Sandbox } from "./support/p3c-repo-facts.ts";
import { booted, seed, unloadWorlds } from "./support/root-world.ts";

const MODELS = ["claude-sonnet-5-5", "claude-opus-5-5", "claude-haiku-5-5"];
const SONNET = { provider_id: "claude-code", model_id: MODELS[0]! };
const AGENT = {
  key: "need", title: "Требования", kind: "agent" as const, roles: [{ role: "imperium-developer", model: SONNET }], permissionMode: "full" as const,
  parallel: 1, verify: [], waitOwner: false, returns: 3, cardMinutes: 60,
};
const DEFINITION = { stages: [AGENT, { key: "own", title: "Приёмка", kind: "owner" as const }], limits: { cards: 10, runHours: 12 } };

let s: Sandbox | undefined;
let core: ReturnType<typeof createRustCore> | undefined;
afterAll(() => disposeStorageHosts());
afterEach(async () => {
  await unloadWorlds();
  core?.dispose();
  core = undefined;
  s?.close();
  vi.unstubAllEnvs();
});

async function world(launchModels: readonly string[] = MODELS) {
  s = createSandbox();
  const repo = await s.repo("web");
  s.write(join(repo, "README.txt"), "проект\n");
  await s.commit(repo, "начало");
  await s.git(repo, "config", "user.name", "Владелец");
  await s.git(repo, "config", "user.email", "owner@example.invalid");
  const data = s.path("data");
  mkdirSync(data);
  vi.stubEnv("HOME", s.path());
  const harness = experimental_createHostEntryHarness(entry, { experimental_paths: { dataDir: data, tempDir: s.path() } });
  const card = s.path("card");
  const copy = { path: card, branch: "card/need" };
  const listed = [{ id: "bbp1", name: "web", sources: [{ id: "src", type: "local_path", hostId: "h1", path: repo, isDefault: true }] }];
  const catalog = { models: [...MODELS], launchModels: [...launchModels] };
  const t = await booted(undefined, undefined, undefined, {
    parts: { presence: { available: async () => ({ available: true }), confirm: async () => "confirmed" } },
    hosts: { experimental_client: () => ({ call: (method: string, input: unknown) => harness.experimental_call(method as never, input as never) }) },
    projects: { list: async () => listed, get: async () => listed[0], branches: async () => ({ defaultBranch: "main" }) },
    environments: { get: async () => ({ hostId: "h1", path: copy.path, branchName: copy.branch }) },
    providers: { list: async () => [{ id: "claude-code", available: true }], models: async () => ({ models: catalog.launchModels.map((model) => ({ model })), modelLoadError: null }) },
    executionOptions: async () => ({ providers: [{ id: "claude-code", available: true }], modelLoadError: null, models: catalog.models.map((model) => ({ id: model, model })) }),
  });
  await vi.waitFor(() => expect(nodeIdentity.diagnostics().admitted).toBe(true));
  seed(t);
  await vi.waitFor(() => expect(t.port.all("SELECT 1 FROM host_environment")).toHaveLength(1));
  await vi.waitFor(() => expect(t.port.all("SELECT 1 FROM agent_role WHERE id = 'imperium-developer'")).toHaveLength(1), { timeout: 50_000 });
  return { t, repo, card, copy, sandbox: s, catalog };
}

type World = Awaited<ReturnType<typeof world>>;
type Changes = { seq: number; runs: string[]; list: boolean };

/** Заявка пущена: карточка стоит за исполнителем, его тред заведён. */
async function startedRun(definition: PipelineDefinition, launchModels?: readonly string[], start = true) {
  const w = await world(launchModels);
  const { t } = w;
  const owner = async (name: string, payload: unknown, over: Partial<CommandEnvelope> = {}) => {
    const body = t.envelope(name, payload, over);
    return modelCatalog.execute(body, t.signed(body));
  };
  const made = await owner("profile.create", { name: "Разработчик", role_id: "imperium-developer", model: SONNET, tools: ["result.report", "task.transition"], host_id: "h1" }, { scope: {} });
  const [profile, revision] = made.entity_refs;
  const publish = { profile_id: profile!.id, revision_id: revision!.id };
  const asked = await owner("profile.publish", publish, { scope: {}, expected_rev: 1 });
  const params = (asked.error?.params ?? {}) as { content_hash: string; widened_json: string };
  await owner("profile.publish", { ...publish, grant: { content_hash: params.content_hash, widened: JSON.parse(params.widened_json) as string[] } }, { scope: {}, expected_rev: 1 });
  t.storage().uow.run((tx) => saveVersion(tx, { id: "short", name: "Короткий", definition, base_version: 0 }, { actor: "owner", now: 1 }));
  const body = t.envelope("pipeline.run.create", { pipeline_id: "short", title: "Список дел", text: "Сделать список дел", start }, { scope: { project: "p1" } });
  const { command_id, scope, payload, correlation_id } = body;
  const started = await t.h.rpc["pipeline.run.create"]!({ command_id, scope, payload, correlation_id, owner_proof: t.proof(body) }, { experimental_caller: { kind: "client" } });
  expect(started).toMatchObject({ status: "ok" });
  const { campaign_id: campaign, branch } = t.port.get<{ campaign_id: string; branch: string }>("SELECT campaign_id, branch FROM pipeline_run")!;
  return { ...w, campaign, branch, commandId: command_id };
}

async function launched(definition: PipelineDefinition = DEFINITION) {
  const w = await startedRun(definition);
  const { t, repo, card, sandbox, branch } = w;
  const thread = () => t.port.get<{ thread_id: string | null }>("SELECT a.thread_id FROM pipeline_card c JOIN task k ON k.id = c.task_id JOIN execution_attempt a ON a.id = k.current_attempt_id")?.thread_id;
  await vi.waitFor(async () => {
    await t.imperium.tick();
    expect(thread()).toBeTruthy();
  }, { timeout: 50_000, interval: 200 });
  await sandbox.git(repo, "worktree", "add", "-q", "-b", "card/need", card, branch);
  sandbox.write(join(card, "need.md"), "требования\n");
  const task = t.port.get<{ task_id: string }>("SELECT task_id FROM pipeline_card WHERE kind = 'work'")!.task_id;
  const executor = (name: string, input: unknown) => t.application().execute(t.envelope(name, input, { scope: { task } }), t.tool(thread()!));
  return { ...w, task, threadId: thread()!, executor };
}

/** Что окно узнало после действия: сигналы и заявки, изменившиеся с прежнего номера. */
function watching(w: Pick<World, "t">) {
  const changes = async (since: number | null) => (await w.t.h.rpc["view.changes"]!({ since }, { experimental_caller: { kind: "client" } }) as { value: Changes }).value;
  const publish = vi.spyOn(w.t.h.bb.realtime, "publish");
  let seq = 0;
  const mark = async () => {
    seq = (await changes(null)).seq;
    publish.mockClear();
  };
  const seen = async () => ({
    runs: (await changes(seq)).runs,
    signalled: publish.mock.calls.some(([channel]) => channel === "pipeline-changed"),
  });
  return { mark, seen };
}

describe("изменения заявки видны окну, кто бы ни писал", () => {
  it("агент сдал отчёт и перевёл карточку на проверку — каждое в view.changes и с сигналом", async () => {
    const w = await launched();
    const window = watching(w);
    await window.mark();
    expect(w.executor("result.report", { result: "pass", summary: "Сделано" })).toMatchObject({ status: "ok" });
    expect(await window.seen()).toEqual({ runs: [w.campaign], signalled: true });
    await window.mark();
    expect(w.executor("task.transition", { to: "review" })).toMatchObject({ status: "ok" });
    expect(await window.seen()).toEqual({ runs: [w.campaign], signalled: true });
  }, 120_000);

  it("такт принял карточку — в view.changes и с сигналом", async () => {
    const w = await launched();
    w.executor("result.report", { result: "pass", summary: "Сделано" });
    w.executor("task.transition", { to: "review" });
    const window = watching(w);
    await window.mark();
    w.t.h.fake.controls.confirmStop(w.threadId);
    await w.t.h.idle(w.threadId);
    await vi.waitFor(async () => {
      await w.t.imperium.tick();
      expect(w.t.port.all("SELECT 1 FROM acceptance WHERE task_id = ?", [w.task])).toHaveLength(1);
    }, { timeout: 50_000, interval: 300 });
    expect(await window.seen()).toEqual({ runs: [w.campaign], signalled: true });
  }, 120_000);

  it("попытка потеряна вместе с тредом — в view.changes и с сигналом", async () => {
    const w = await launched();
    const window = watching(w);
    const state = () => w.t.port.get<{ execution_state: string }>("SELECT execution_state FROM execution_attempt WHERE task_id = ?", [w.task])!.execution_state;
    const before = state();
    await window.mark();
    // Тред убран из-под попытки: сверка треда, а не команда, помечает её потерянной.
    w.t.h.fake.controls.archiveThread(w.threadId);
    await w.t.h.settle(w.threadId);
    await vi.waitFor(() => expect(state()).not.toBe(before), { timeout: 50_000, interval: 50 });
    await vi.waitFor(async () => {
      await w.t.imperium.tick();
      expect(state()).not.toBe(before);
    }, { timeout: 50_000, interval: 100 });
    expect(await window.seen()).toEqual({ runs: [w.campaign], signalled: true });
  }, 120_000);

  // Забыть отметку в команде, такте или надзоре нельзя: её ставит сама база на любую запись того, что видно в окне.
  it("прямая запись в любую такую таблицу видна в view.changes и даёт сигнал", async () => {
    const w = await launched();
    const window = watching(w);
    const write = (sql: string, params: readonly string[]) => expect(w.t.storage().uow.run((tx) => void tx.run(sql, params))).toMatchObject({ ok: true });
    const written: readonly (readonly [string, readonly string[]])[] = [
      ["UPDATE task SET updated_at = updated_at WHERE id = ?", [w.task]],
      ["UPDATE execution_attempt SET updated_at = updated_at WHERE task_id = ?", [w.task]],
      ["UPDATE remote_dispatch SET updated_at = updated_at WHERE attempt_id IN (SELECT id FROM execution_attempt WHERE task_id = ?)", [w.task]],
      ["UPDATE campaign SET title = title WHERE id = ?", [w.campaign]],
      ["UPDATE pipeline_card SET updated_at = updated_at WHERE campaign_id = ?", [w.campaign]],
      ["UPDATE pipeline_run SET updated_at = updated_at WHERE campaign_id = ?", [w.campaign]],
      ["INSERT INTO pipeline_check (task_id, step, round, commit_sha, started_at, created_at, updated_at, created_by) VALUES (?, 0, 1, 'abc', 1, 1, 1, 'seed')", [w.task]],
      ["UPDATE pipeline_check SET finished_at = 2, outcome = 'pass' WHERE task_id = ?", [w.task]],
      ["INSERT INTO task_dependency (task_id, depends_on_task_id, kind, created_at, updated_at, created_by) VALUES (?, 't1', 'blocks', 1, 1, 'seed')", [w.task]],
      ["DELETE FROM task_dependency WHERE task_id = ?", [w.task]],
      ["INSERT INTO event (id, origin_node_id, origin_seq, source_ts, received_ts, confidence, action, entity_refs_json, result, payload_json, created_at, updated_at, created_by) VALUES ('seeded', 'n-seed', 1, 1, 1, 'observed', 'result.report', json_array(json_object('type', 'task', 'id', ?)), 'ok', '{}', 1, 1, 'seed')", [w.task]],
      // Названия роли и проекта видны в заявке, хотя своей строки у неё они не меняют.
      ["UPDATE agent_role SET name = name || ' II' WHERE id = ?", ["imperium-developer"]],
      ["UPDATE project SET name = name || ' II' WHERE id = ?", ["p1"]],
      ["DELETE FROM pipeline_card WHERE task_id = ?", [w.task]],
    ];
    for (const [sql, params] of written) {
      await window.mark();
      write(sql, params);
      expect([sql, await window.seen()]).toEqual([sql, { runs: [w.campaign], signalled: true }]);
    }
  }, 120_000);

  it("чужая задача и откат заявку не меняют", async () => {
    const w = await launched();
    const window = watching(w);
    await window.mark();
    w.t.storage().uow.run((tx) => void tx.run("UPDATE task SET updated_at = updated_at WHERE id = 't1'"));
    w.t.storage().uow.run((tx) => {
      tx.run("UPDATE task SET updated_at = updated_at WHERE id = ?", [w.task]);
      tx.run("INSERT INTO pipeline_run (campaign_id) VALUES ('broken')");
    });
    expect(await window.seen()).toEqual({ runs: [], signalled: false });
  }, 120_000);
});

describe("автор коммитов заявки", () => {
  it("прочитанный перед пуском записан в заявку и не переживает свою команду", async () => {
    const w = await launched();
    expect(w.t.port.all("SELECT 1 FROM pipeline_run WHERE author_json LIKE '%Владелец%'")).toHaveLength(1);
    expect(pipelineAuthor.observed(w.commandId)).toBeUndefined();
  }, 120_000);
});

describe("сигнал и номер изменения: края", () => {
  const touchCard = "UPDATE pipeline_card SET updated_at = updated_at WHERE campaign_id = ?";

  it("вложенная единица не сигналит раньше внешней: откат внешней не съедает сигнал следующей записи", async () => {
    const w = await launched();
    const window = watching(w);
    await window.mark();
    w.t.storage().uow.run((tx) => {
      w.t.storage().uow.run((inner) => void inner.run(touchCard, [w.campaign]));
      tx.run("INSERT INTO pipeline_run (campaign_id) VALUES ('broken')");
    });
    expect(await window.seen()).toEqual({ runs: [], signalled: false });
    expect(w.t.storage().uow.run((tx) => void tx.run(touchCard, [w.campaign]))).toMatchObject({ ok: true });
    expect(await window.seen()).toEqual({ runs: [w.campaign], signalled: true });
  }, 120_000);

  it("отказ доставки сигнала не превращает записанное в отказ", async () => {
    const w = await launched();
    vi.spyOn(w.t.h.bb.realtime, "publish").mockImplementation(() => {
      throw new Error("хост выгружен");
    });
    expect(w.t.storage().uow.run((tx) => void tx.run(touchCard, [w.campaign]))).toMatchObject({ ok: true });
  }, 120_000);
});


const HAIKU = { provider_id: "claude-code", model_id: "claude-haiku-5-5" };

async function modelRetryWorld(conflict: boolean, later = false) {
  const author = conflict ? { ...AGENT, verify: [{ kind: "agent" as const, role: "imperium-reviewer", model: HAIKU }] } : AGENT;
  const following = later ? [{ ...AGENT, key: "later", title: "Следующий шаг" }] : [];
  const w = await launched({ ...DEFINITION, stages: [author, ...following, DEFINITION.stages[1]!] });
  const control = modelControls(w, w.task);
  w.catalog.models = ["claude-haiku-5-5"];
  w.catalog.launchModels = ["claude-haiku-5-5"];
  control.mark();
  return { ...w, ...control };
}

function modelControls(w: Awaited<ReturnType<typeof startedRun>>, task: string) {
  const { t, campaign } = w;
  const mark = () => t.storage().uow.run((tx) => {
    tx.run("UPDATE pipeline_card SET asked_round = round, wait_reason = 'step_refused', wait_params_json = json_object('code', 'model_unavailable'), wait_since = 1 WHERE task_id = ?", [task]);
  });
  const terminal = () => t.storage().uow.run((tx) => {
    tx.run("UPDATE execution_attempt SET execution_state = 'stopped' WHERE task_id = ?", [task]);
  });
  const publish = () => t.storage().uow.run((tx) => {
    expect(saveVersion(tx, { id: "short", name: "Короткий", definition: {
      ...DEFINITION, stages: [{ ...AGENT, roles: [{ role: "imperium-developer", model: HAIKU }] }, DEFINITION.stages[1]!],
    }, base_version: 1 }, { actor: "owner", now: 2 })).toEqual({ ok: true, version: 2 });
  });
  const view = () => t.h.rpc["view.run"]!({ runId: campaign }, { experimental_caller: { kind: "client" } });
  const command = (name: string, payload: unknown) => {
    const expected_rev = name === "pipeline.run.repeat"
      ? t.port.get<{ rev: number }>("SELECT rev FROM pipeline_card WHERE task_id = ?", [task])!.rev
      : t.port.get<{ rev: number }>("SELECT rev FROM pipeline_run WHERE campaign_id = ?", [campaign])!.rev;
    const body = t.envelope(name, payload, { scope: { campaign }, expected_rev });
    const { command_id, scope, correlation_id } = body;
    return t.h.rpc[name]!({ command_id, scope, payload, correlation_id, expected_rev, owner_proof: t.proof(body) }, { experimental_caller: { kind: "client" } });
  };
  const retry = (payload: unknown) => command("pipeline.run.repeat", payload);
  const assigned = () => t.port.get<{ model_id: string }>(
    "SELECT s.model_id FROM task t JOIN assignment a ON a.id = t.current_assignment_id JOIN agent_profile_revision_source s ON s.revision_id = a.profile_revision_id WHERE t.id = ?", [task]);
  return { mark, terminal, publish, view, retry, assigned, command };
}

async function expectReplacementThread(w: Awaited<ReturnType<typeof startedRun>>, task: string, attempt: number) {
  await vi.waitFor(async () => {
    await w.t.imperium.tick();
    const seen = w.t.port.get<{ id: string; assignment_id: string; thread_id: string | null; model: string }>(
      "SELECT id, assignment_id, thread_id, model FROM execution_attempt WHERE task_id = ? AND attempt_no = ?", [task, attempt]);
    expect(seen).toMatchObject({ model: "claude-haiku-5-5", thread_id: expect.any(String) });
    expect(w.t.port.all("SELECT result FROM event WHERE action = 'task.assign' AND json_extract(payload_json, '$.assignment_id') = ?", [seen!.assignment_id])).toEqual([{ result: "ok" }]);
    expect(w.t.h.fake.calls.filter((call) => call.method === "threads.spawn").map((call) => call.args))
      .toContainEqual(expect.objectContaining({ model: "claude-haiku-5-5", pluginMetadata: expect.objectContaining({
        imperium: expect.objectContaining({ attemptId: seen!.id }),
      }) }));
  }, { timeout: 50_000, interval: 200 });
}

describe("повтор с заменой недоступной модели", () => {
  it("после трёх отказов до первого пуска запускает тред на новой модели", async () => {
    const baseTime = Date.now();
    let elapsed = 0;
    const clock = vi.spyOn(Date, "now").mockImplementation(() => baseTime + elapsed);
    try {
      const w = await startedRun(DEFINITION, ["claude-haiku-5-5"]);
      const refused = () => w.t.port.all("SELECT 1 FROM command_log WHERE name = 'attempt.start' AND json_extract(outcome_json, '$.result.error.code') = 'model_unavailable'").length;
      for (const [at, failures] of [[0, 1], [5_000, 2], [20_000, 3]] as const) {
        elapsed = at;
        w.t.port.run("UPDATE pipeline_run SET seq = seq + 1 WHERE campaign_id = ?", [w.campaign]);
        await vi.waitFor(async () => {
          await w.t.imperium.tick();
          expect(refused()).toBe(failures);
        }, { timeout: 50_000, interval: 200 });
      }
      const { task_id: task } = w.t.port.get<{ task_id: string }>("SELECT task_id FROM pipeline_card WHERE wait_reason = 'step_refused'")!;
      expect(w.t.port.all("SELECT attempt_no FROM execution_attempt WHERE task_id = ?", [task])).toEqual([]);
      const control = modelControls(w, task);
      control.publish();
      w.catalog.models = ["claude-haiku-5-5"];
      await expect(control.retry({ card_id: task, model: HAIKU })).resolves.toMatchObject({ status: "ok" });
      await expectReplacementThread(w, task, 1);
    } finally { clock.mockRestore(); }
  }, 120_000);

  it("после паузы и перезапуска запускает новый тред на сохранённой модели", async () => {
    const w = await modelRetryWorld(false);
    w.terminal();
    w.publish();
    await expect(w.command("pipeline.run.pause", {})).resolves.toMatchObject({ status: "ok" });
    await expect(w.retry({ card_id: w.task, model: HAIKU })).resolves.toMatchObject({ status: "ok" });
    await w.t.reload("threads");
    w.t.h.fake.controls.confirmStop(w.threadId);
    expect(w.t.port.get("SELECT thread_id FROM execution_attempt WHERE task_id = ? AND attempt_no = 2", [w.task])).toEqual({ thread_id: null });
    await expect(w.command("pipeline.run.resume", {})).resolves.toMatchObject({ status: "ok" });
    await expectReplacementThread(w, w.task, 2);
  }, 120_000);

  it("предлагает пару последней версии и меняет назначение только по явной команде", async () => {
    const w = await modelRetryWorld(false);
    const { t, campaign, task } = w;
    await expect(w.retry({ card_id: task, model: HAIKU })).resolves.toMatchObject({ status: "rejected", error: { code: "card_not_waiting" } });
    w.terminal();
    await expect(w.view()).resolves.toMatchObject({ ok: true, value: { cards: [{ modelOfferRefusal: "profile_unavailable", modelOverride: null }] } });
    await expect(w.retry({ card_id: task, model: HAIKU })).resolves.toMatchObject({ status: "rejected", error: { code: "profile_unavailable" } });
    w.publish();
    await expect(w.view()).resolves.toMatchObject({ ok: true, value: { cards: [{ modelOffer: { providerId: "claude-code", modelId: "claude-haiku-5-5" }, modelOverride: null }] } });
    await expect(w.retry({ card_id: task })).resolves.toMatchObject({ status: "ok" });
    expect(w.assigned()).toEqual({ model_id: "claude-sonnet-5-5" });
    w.mark();
    await expect(w.retry({ card_id: task, model: HAIKU })).resolves.toMatchObject({ status: "ok" });
    expect(w.assigned()).toEqual({ model_id: "claude-haiku-5-5" });
    expect(t.port.get("SELECT model, attempt_no FROM execution_attempt WHERE task_id = ? ORDER BY attempt_no DESC LIMIT 1", [task]))
      .toEqual({ model: "claude-haiku-5-5", attempt_no: 2 });
    t.h.fake.controls.confirmStop(w.threadId);
    await expectReplacementThread(w, task, 2);
    expect(t.port.get("SELECT version FROM pipeline_run WHERE campaign_id = ?", [campaign])).toEqual({ version: 1 });
    await expect(w.view()).resolves.toMatchObject({ ok: true, value: { cards: [{ modelOverride: { providerId: "claude-code", modelId: "claude-haiku-5-5" } }] } });
    expect(t.port.get("SELECT json_extract(payload_json, '$.model_override.model_id') AS model FROM event WHERE action = 'pipeline.run.repeat' AND json_extract(payload_json, '$.model_override') IS NOT NULL"))
      .toEqual({ model: "claude-haiku-5-5" });
  }, 120_000);

  it.each([false, true])("автору конфликта не выдаёт права проверяющего, совпадение модели: %s", async (conflict) => {
    const w = await modelRetryWorld(conflict);
    // В рабочей заявке конфликт ссылается на прежнюю работу, но остаётся карточкой автора.
    expect(w.t.storage().uow.run((tx) => {
      tx.run("UPDATE pipeline_card SET kind = 'conflict', subject_task_id = 'origin' WHERE task_id = ?", [w.task]);
    }).ok).toBe(true);
    w.terminal();
    w.publish();
    if (conflict) {
      await expect(w.retry({ card_id: w.task, model: HAIKU })).resolves.toMatchObject({ status: "rejected", error: { code: "verifier_same_model" } });
      expect(w.assigned()).toEqual({ model_id: "claude-sonnet-5-5" });
      return;
    }
    await expect(w.retry({ card_id: w.task, model: HAIKU })).resolves.toMatchObject({ status: "ok" });
    expect(w.t.port.get("SELECT authority_json FROM assignment WHERE id = (SELECT current_assignment_id FROM task WHERE id = ?)", [w.task]))
      .toEqual({ authority_json: "{}" });
  }, 120_000);

  it.each([
    [false, "ok", "running"], [true, "rejected", "paused"],
  ])("продолжает после явной замены, прежняя модель нужна следующей стадии: %s", async (later, status, state) => {
    const w = await modelRetryWorld(false, later);
    w.terminal();
    w.publish();
    await expect(w.command("pipeline.run.pause", {})).resolves.toMatchObject({ status: "ok" });
    await expect(w.retry({ card_id: w.task, model: HAIKU })).resolves.toMatchObject({ status: "ok" });
    const resumed = await w.command("pipeline.run.resume", {});
    expect(resumed).toMatchObject({ status });
    if (later) expect(resumed).toMatchObject({ error: { code: "profile_unavailable", params: { model: "claude-sonnet-5-5" } } });
    expect(w.t.port.get("SELECT state FROM pipeline_run WHERE campaign_id = ?", [w.campaign])).toEqual({ state });
  }, 120_000);

  it("после замены автора конфликта не требует модель сданной исходной работы", async () => {
    const w = await modelRetryWorld(false);
    await expect(w.command("pipeline.run.pause", {})).resolves.toMatchObject({ status: "ok" });
    expect(w.t.storage().uow.run((tx) => {
      tx.run("INSERT INTO task (id, campaign_id, project_id, title, phase, availability, rev, created_at, updated_at, created_by) " +
        "SELECT 'origin', campaign_id, project_id, 'Исходная работа', 'review', availability, 1, created_at, updated_at, created_by FROM task WHERE id = ?", [w.task]);
      tx.run("UPDATE pipeline_card SET kind = 'conflict', subject_task_id = 'origin' WHERE task_id = ?", [w.task]);
      tx.run("INSERT INTO pipeline_card (task_id, campaign_id, stage_key, kind, merge_json, round, no, created_at, updated_at, created_by) " +
        "SELECT 'origin', campaign_id, stage_key, 'work', json_object('round', 1, 'outcome', 'conflict', 'files', json_array('need.md')), 1, 2, created_at, updated_at, created_by FROM pipeline_card WHERE task_id = ?", [w.task]);
    }).ok).toBe(true);
    w.terminal();
    w.publish();
    await expect(w.retry({ card_id: w.task, model: HAIKU })).resolves.toMatchObject({ status: "ok" });
    await expect(w.command("pipeline.run.resume", {})).resolves.toMatchObject({ status: "ok" });
    expect(w.t.port.get("SELECT state FROM pipeline_run WHERE campaign_id = ?", [w.campaign])).toEqual({ state: "running" });
  }, 120_000);

  it("не предлагает модель проверяющего закреплённой версии и отклоняет её в команде", async () => {
    const w = await modelRetryWorld(true);
    w.terminal();
    w.publish();
    const shown = await w.view();
    expect(shown).toMatchObject({ ok: true, value: { cards: [{ modelOfferRefusal: "verifier_same_model", modelOverride: null }] } });
    expect((shown as { value: { cards: readonly object[] } }).value.cards[0]).not.toHaveProperty("modelOffer");
    await expect(w.retry({ card_id: w.task, model: HAIKU })).resolves.toMatchObject({ status: "rejected", error: { code: "verifier_same_model" } });
    expect(w.assigned()).toEqual({ model_id: "claude-sonnet-5-5" });
  }, 120_000);
});

describe("решение владельца об изменении заявки", () => {
  const changeId = "01930000-0000-7000-a000-000000000701";
  const shown = "a".repeat(64);

  async function presented() {
    const w = await startedRun(DEFINITION);
    const { t, campaign } = w;
    const { contract } = t.port.get<{ contract: string }>("SELECT contract_rev_id AS contract FROM campaign WHERE id = ?", [campaign])!;
    expect(t.storage().uow.run((tx) => {
      const impact = {
        v: 1, text: "Добавь Android", sourceTs: 1, source: { kind: "panel", actorId: "owner" },
        basis: { contractRevisionId: contract, requirements: null, plan: null }, classification: "proposal",
        proposal: { v: 1, kind: "requirements", requirements: [{ id: "R1", title: "Android", check: "Открыть", expected: "Открыто" }],
          changes: [], scenarios: ["Открыть на Android"], previewHash: shown },
      };
      insertPipelineChange(tx, { commandId: changeId, runId: campaign, text: "Добавь Android", source: { kind: "panel", actorId: "owner" },
        sourceTs: 1, now: 1, actor: "owner" });
      tx.run("UPDATE change_request SET state='awaiting_decision',impact_json=?,rev=2 WHERE id=?", [JSON.stringify(impact), changeId]);
    }).ok).toBe(true);
    function decide(optionId: string, previewHash = shown, id = changeId) {
      const body = t.envelope("change.decide", { id, optionId, previewHash }, { scope: { campaign }, expected_rev: 2 });
      return t.h.rpc["change.decide"]?.({ command_id: body.command_id, scope: body.scope, expected_rev: 2,
        payload: body.payload, owner_proof: t.proof(body) }, { experimental_caller: { kind: "client" } });
    }
    const revisions = () => t.port.all("SELECT rev_no,status,purpose FROM product_contract_revision WHERE campaign_id = ? ORDER BY rev_no", [campaign]);
    return { ...w, decide, revisions };
  }

  it("два нажатия записывают одно решение и одну новую редакцию", async () => {
    const w = await presented();
    expect(await w.decide("apply")).toMatchObject({ status: "ok" });
    expect(await w.decide("apply")).toMatchObject({ status: "ok" });
    expect(w.revisions()).toEqual([
      { rev_no: 1, status: "superseded", purpose: "Сделать список дел" },
      { rev_no: 2, status: "accepted", purpose: "Сделать список дел" },
    ]);
    expect(w.t.port.get("SELECT 1 AS sealed FROM meta WHERE key = ?", [`pipeline:change-digest:${w.campaign}:${changeId}`]))
      .toEqual({ sealed: 1 });
    expect(damagedChange(w.t.port, w.campaign)).toBeUndefined();
    expect(w.t.port.all("SELECT kind FROM decision WHERE kind = 'change_apply'")).toEqual([{ kind: "change_apply" }]);
    expect(w.t.port.all("SELECT code,text,status FROM requirement WHERE campaign_id = ? ORDER BY rowid", [w.campaign])).toEqual([
      { code: "R-1", text: "Сделать список дел", status: "withdrawn" },
      { code: "R-1", text: "Сделать список дел", status: "active" },
    ]);
  }, 120_000);

  it("отказ записать контрольную сумму откатывает решение и редакцию", async () => {
    const w = await presented();
    w.t.port.run(`CREATE TRIGGER refuse_digest BEFORE INSERT ON meta
      WHEN NEW.key GLOB 'pipeline:change-digest:*' BEGIN SELECT RAISE(ABORT, 'Сбой записи суммы'); END`);
    expect(await w.decide("apply")).not.toMatchObject({ status: "ok" });
    expect(w.revisions()).toEqual([{ rev_no: 1, status: "accepted", purpose: "Сделать список дел" }]);
    expect(w.t.port.get("SELECT state,rev,decision_id FROM change_request WHERE id=?", [changeId]))
      .toEqual({ state: "awaiting_decision", rev: 2, decision_id: null });
    expect(w.t.port.all("SELECT kind FROM decision WHERE kind = 'change_apply'")).toEqual([]);
    expect(w.t.port.all("SELECT rev_no FROM plan_revision WHERE campaign_id = ? ORDER BY rev_no", [w.campaign])).toEqual([{ rev_no: 1 }]);
  }, 30_000);

  it("устаревший показ и сдвиг договора не применяют изменение", async () => {
    const w = await presented();
    expect(await w.decide("apply", "b".repeat(64))).toMatchObject({ status: "rejected", error: { code: "change_stale" } });
    expect(w.t.storage().uow.run((tx) => void tx.run("UPDATE campaign SET contract_rev_id = 'new' WHERE id = ?", [w.campaign])).ok).toBe(true);
    expect(await w.decide("apply")).toMatchObject({ status: "rejected", error: { code: "change_stale" } });
    expect(w.revisions()).toEqual([{ rev_no: 1, status: "accepted", purpose: "Сделать список дел" }]);
  }, 120_000);

  it("после потери отметки о записи следующий такт доводит тот же файл", async () => {
    const w = await presented();
    expect(await w.decide("apply")).toMatchObject({ status: "ok" });
    const path = `docs/imperium/${w.campaign}/changes/v2.md`;
    const mark = () => w.t.port.get<{ value: string }>("SELECT value FROM meta WHERE key = ?", ["pipeline:change-file:" + changeId]);
    await vi.waitFor(async () => {
      await w.t.imperium.tick();
      expect(mark()?.value).toContain('"path":' + JSON.stringify(path));
    }, { timeout: 50_000 });
    expect(await w.sandbox.git(w.repo, "show", `${w.branch}:${path}`)).toContain("Решение владельца.");
    const commits = () => w.sandbox.git(w.repo, "log", "--format=%s", w.branch, "--", path);
    expect(await commits()).toBe("Редакция требований и плана");
    expect(w.t.storage().uow.run(tx => void tx.run("DELETE FROM meta WHERE key = ?", ["pipeline:change-file:" + changeId])).ok).toBe(true);
    await vi.waitFor(async () => {
      await w.t.imperium.tick();
      expect(mark()?.value).toContain('"path":' + JSON.stringify(path));
    }, { timeout: 50_000 });
    expect(await commits()).toBe("Редакция требований и плана");
    expect(damagedChange(w.t.port, w.campaign)).toBeUndefined();
    expect(w.t.port.all("SELECT kind FROM decision WHERE kind = 'change_apply'")).toEqual([{ kind: "change_apply" }]);
  }, 120_000);

  it.each([
    "json_set(impact_json,'$.v',0)",
    "json_remove(impact_json,'$.basis')",
    "json_set(impact_json,'$.proposal.v',0)",
  ])("повреждённая применённая редакция %s запрещает приёмку и оставляет Стоп", async (damage) => {
    const w = await presented();
    const { t, campaign } = w;
    expect(await w.decide("apply")).toMatchObject({ status: "ok" });
    const command = (name: string, payload: unknown) => {
      const { rev } = t.port.get<{ rev: number }>("SELECT rev FROM pipeline_run WHERE campaign_id=?", [campaign])!;
      const body = t.envelope(name, payload, { scope: { campaign }, expected_rev: rev });
      return t.h.rpc[name]!({ command_id: body.command_id, scope: body.scope, payload: body.payload,
        expected_rev: rev, correlation_id: body.correlation_id, owner_proof: t.proof(body) },
        { experimental_caller: { kind: "client" } });
    };
    expect(t.storage().uow.run(tx => {
      tx.run("INSERT OR REPLACE INTO meta (key,value,created_at,updated_at,created_by) VALUES (?,'{}',1,1,'seed')",
        ["pipeline:change-file:" + changeId]);
      tx.run("UPDATE pipeline_run SET state='running',main_thread=NULL WHERE campaign_id=?", [campaign]);
      tx.run(`UPDATE change_request SET impact_json=${damage} WHERE id=?`, [changeId]);
      expect.soft(launchRefusal(t.storage().uow)({ metadata: { kind: "main", runId: campaign } })).toBe("run_not_running");
      expect.soft(pipelineAllows(tx, { campaign }, "task.create", "task.create")).toBe(false);
      tx.run("UPDATE pipeline_run SET state='waiting_owner',wait_reason='result_ready',wait_params_json='{}',wait_since=1,result_head=? WHERE campaign_id=?", [shown, campaign]);
    }).ok).toBe(true);
    for (const merge of [false, true]) {
      await expect.soft(command("pipeline.run.accept", { merge, shown_head: shown })).resolves.toMatchObject({ status: "rejected", error: { code: "run_not_ready" } });
    }
    await t.imperium.tick();
    const read = await t.h.rpc["view.run"]!({ runId: campaign }, { experimental_caller: { kind: "client" } });
    expect.soft(read).toMatchObject({ ok: true, value: { run: { state: "waiting_owner", resultHead: null,
      note: "Изменение заявки повреждено · редакция 2 (01930000-0000-7000-a000-000000000701)",
      waiting: { reason: "change_damaged", actions: ["stop"] } }, requirements: { status: "unavailable" } } });
    await expect(command("pipeline.run.stop", {})).resolves.toMatchObject({ status: "ok" });
  }, 30_000);

  it.each(["apply", "reject"])("решение %s по второму предложению блокирует повреждение первой редакции", async optionId => {
    const w = await presented();
    const id = "01930000-0000-7000-a000-000000000702";
    const { t, campaign } = w;
    expect(await w.decide("apply")).toMatchObject({ status: "ok" });
    expect(t.storage().uow.run(tx => {
      tx.run("INSERT OR REPLACE INTO meta (key,value,created_at,updated_at,created_by) VALUES (?,'{}',1,1,'seed')",
        ["pipeline:change-file:" + changeId]);
      const first = tx.get<{ proposal: string }>("SELECT json_extract(impact_json,'$.proposal') AS proposal FROM change_request WHERE id=?", [changeId])!;
      insertPipelineChange(tx, { commandId: id, runId: campaign, text: "Уточни Android", source: { kind: "panel", actorId: "owner" },
        sourceTs: 2, now: 2, actor: "owner" });
      tx.run("UPDATE change_request SET state='awaiting_decision',impact_json=json_set(impact_json,'$.proposal',json(?)),rev=2 WHERE id=?", [first.proposal, id]);
      tx.run(`UPDATE change_request SET impact_json=json_set(impact_json,'$.v',0) WHERE id=?`, [changeId]);
    }).ok).toBe(true);
    await t.imperium.tick();
    const view = await t.h.rpc["view.run"]!({ runId: campaign }, { experimental_caller: { kind: "client" } });
    expect(view).toMatchObject({ value: { run: { waiting: { reason: "change_damaged" } } } });
    expect.soft(await w.decide(optionId, shown, id)).toMatchObject({ status: "rejected", error: { code: "change_damaged" } });
    expect.soft(w.revisions()).toEqual([
      { rev_no: 1, status: "superseded", purpose: "Сделать список дел" },
      { rev_no: 2, status: "accepted", purpose: "Сделать список дел" },
    ]);
    expect(t.port.get("SELECT state,rev,decision_id FROM change_request WHERE id=?", [id]))
      .toEqual({ state: "awaiting_decision", rev: 2, decision_id: null });
    expect(t.port.all("SELECT kind FROM decision WHERE kind IN ('change_apply','change_reject')")).toEqual([{ kind: "change_apply" }]);
  }, 30_000);

  it("при замене отменяет только затронутую карточку и сохраняет её ветку", async () => {
    const w = await presented();
    expect(w.t.storage().uow.run(tx => {
      tx.run("UPDATE pipeline_run SET state = 'paused' WHERE campaign_id = ?", [w.campaign]);
      for (const id of ["changed-card", "independent-card"]) {
        tx.run(`INSERT INTO task (id,campaign_id,project_id,title,phase,availability,created_at,updated_at,created_by)
          VALUES (?,?,'p1',?,'work','runnable',1,1,'seed')`, [id, w.campaign, id]);
        tx.run(`INSERT INTO pipeline_card (task_id,campaign_id,stage_key,kind,plan_key,round,head_branch,created_at,updated_at,created_by)
          VALUES (?,?,'need','work',?,1,?,1,1,'seed')`, [id, w.campaign, id, `card/${id}`]);
      }
      const newCard = (key: string) => ({ key, title: "Задача", what: "Уточнение", role: null, label: null, after: [], commands: [] });
      const proposal = { v: 1, kind: "plan", requirements: [], changes: [], previewHash: shown,
        positions: [{ key: "changed-card", nextKey: "v2-android", effect: "replace", reason: "Новый критерий",
          fact: { taskId: "changed-card", merged: "absent", conflicts: [], bundles: [], evidence: [] } }],
        plan: [newCard("v2-android"), newCard("independent-card")] };
      tx.run("UPDATE change_request SET impact_json = json_set(impact_json,'$.proposal',json(?)) WHERE id = ?", [JSON.stringify(proposal), changeId]);
      const fingerprint = changeWorkFingerprint(tx, w.campaign, changePreview(proposal)!);
      tx.run("INSERT INTO meta (key,value,created_at,updated_at,created_by) VALUES (?,?,1,1,'seed')",
        [reviewKey(changeId), JSON.stringify({ fingerprint })]);
    }).ok).toBe(true);
    const update = (id: string, round: number) => w.t.storage().uow.run(tx => void tx.run(
      "UPDATE pipeline_card SET round = ? WHERE task_id = ?", [round, id],
    ));
    expect(update("changed-card", 2).ok).toBe(true);
    expect(await w.decide("apply")).toMatchObject({ status: "rejected", error: { code: "change_stale" } });
    expect(update("changed-card", 1).ok).toBe(true);
    expect(update("independent-card", 2).ok).toBe(true);
    const decision = await w.decide("apply") as { status: string; error?: unknown };
    expect(decision.error).toBeUndefined();
    expect(decision.status).toBe("accepted_pending");
    expect(w.t.port.all(`SELECT t.id,t.phase,c.head_branch FROM task t JOIN pipeline_card c ON c.task_id=t.id
      WHERE t.id IN ('changed-card','independent-card') ORDER BY t.id`)).toEqual([
      { id: "changed-card", phase: "cancelled", head_branch: "card/changed-card" },
      { id: "independent-card", phase: "work", head_branch: "card/independent-card" },
    ]);
    expect(w.t.port.get("SELECT state FROM pipeline_run WHERE campaign_id = ?", [w.campaign])).toEqual({ state: "paused" });
    expect(w.t.port.get("SELECT key FROM meta WHERE key = ?", ["pipeline:change-file:" + changeId])).toBeUndefined();
  }, 120_000);

  it("правка принятой идеи сохраняет первый текст договора", async () => {
    const { t, campaign } = await startedRun(DEFINITION, undefined, false);
    const { rev } = t.port.get<{ rev: number }>("SELECT rev FROM pipeline_run WHERE campaign_id = ?", [campaign])!;
    const body = t.envelope("pipeline.run.update", { text: "Сделать список покупок" }, { scope: { campaign }, expected_rev: rev });
    const answer = await t.h.rpc["pipeline.run.update"]!({ command_id: body.command_id, scope: body.scope, expected_rev: rev,
      payload: body.payload, owner_proof: t.proof(body) }, { experimental_caller: { kind: "client" } });
    expect(answer).toMatchObject({ status: "ok" });
    expect(t.port.all("SELECT rev_no,purpose,status FROM product_contract_revision WHERE campaign_id = ? ORDER BY rev_no", [campaign])).toEqual([
      { rev_no: 1, purpose: "Сделать список дел", status: "superseded" },
      { rev_no: 2, purpose: "Сделать список покупок", status: "accepted" },
    ]);
  }, 120_000);

  it("Рассмотреть заново сохраняет исходные слова и сбрасывает предел", async () => {
    const w = await presented();
    expect(w.t.storage().uow.run(tx => {
      tx.run("UPDATE pipeline_run SET state='paused' WHERE campaign_id=?", [w.campaign]);
      tx.run(`UPDATE change_request SET impact_json=json_set(impact_json,'$.reanalysis',json(?),'$.failure',json(?))
        WHERE id=?`, [JSON.stringify({ count: 2, reason: "compensation_required search" }),
        JSON.stringify({ code: "change_reanalysis_exhausted", retryable: false }), changeId]);
    }).ok).toBe(true);
    const body = w.t.envelope("change.analyze", { id: changeId }, { scope: { campaign: w.campaign }, expected_rev: 2 });
    expect(await w.t.h.rpc["change.analyze"]!({ command_id: body.command_id, scope: body.scope, expected_rev: 2,
      payload: body.payload, owner_proof: w.t.proof(body) }, { experimental_caller: { kind: "client" } })).toMatchObject({ status: "ok" });
    expect(w.t.port.get(`SELECT state,rev,json_extract(impact_json,'$.text') AS text,
      json_extract(impact_json,'$.reanalysis.count') AS rounds,json_extract(impact_json,'$.proposal') AS proposal
      FROM change_request WHERE id=?`, [changeId])).toEqual({ state: "received", rev: 3, text: "Добавь Android", rounds: 0, proposal: null });
    expect(await w.decide("apply")).toMatchObject({ status: "rejected", error: { code: "change_stale" } });
  }, 15_000);

  it("условия приёмки отражают правку и снятие требования, исходное условие остаётся", async () => {
    const w = await startedRun(DEFINITION, undefined, false);
    const { t, campaign } = w;
    const r1 = { id: "R1", title: "Заказ", check: "Открыть", expected: "Открыт", notes: [], missing: [] };
    const r2 = { id: "R2", title: "Android", check: "Нажать", expected: "Старый ответ", notes: [], missing: [] };
    expect(t.storage().uow.run(tx => {
      tx.run("UPDATE product_contract_revision SET acceptance_json='[\"Договорное условие\"]' WHERE campaign_id=?", [campaign]);
      let count = 0;
      const by = { actor: "owner", now: 2, newId: () => "fixture-edit-" + ++count };
      const save = (requirements: typeof r1[]) => {
        const decision = recordDecision(tx, campaign, null, "change_apply", "Проверено", by);
        return reviseAcceptedContract(tx, campaign, { changeId: null, decision,
          preview: { v: 1, kind: "requirements", previewHash: "показано", requirements, changes: [] } }, by);
      };
      const conditions = () => JSON.parse(tx.get<{ acceptance_json: string }>(
        "SELECT acceptance_json FROM product_contract_revision WHERE campaign_id=? AND status='accepted'", [campaign])!.acceptance_json);
      expect(save([r1, r2])).toBeTruthy();
      expect(conditions()).toEqual(["Договорное условие", "R1: Открыть → Открыт", "R2: Нажать → Старый ответ"]);
      expect(save([r1, { ...r2, expected: "Новый ответ" }])).toBeTruthy();
      expect(conditions()).toEqual(["Договорное условие", "R1: Открыть → Открыт", "R2: Нажать → Новый ответ"]);
      expect(save([r1])).toBeTruthy();
      return conditions();
    })).toEqual({ ok: true, value: ["Договорное условие", "R1: Открыть → Открыт"] });
  });

  it("отказ записывает решение и сохраняет редакцию", async () => {
    const w = await presented();
    expect(await w.decide("reject")).toMatchObject({ status: "ok" });
    expect(w.t.port.all("SELECT state FROM change_request")).toEqual([{ state: "rejected" }]);
    expect(w.revisions()).toEqual([{ rev_no: 1, status: "accepted", purpose: "Сделать список дел" }]);
  }, 120_000);
});

it("главный тред классифицирует только сохранённое сообщение своей привязки", async () => {
  const { t, campaign } = await startedRun(DEFINITION);
  const own = t.h.fake.controls.seedForeignThread({ projectId: "bbp1", originPluginId: null });
  const foreign = t.h.fake.controls.seedForeignThread({ projectId: "bbp1", originPluginId: null });
  const id = "01930000-0000-7000-a000-000000000819";
  const node = t.port.get<{ value: string }>("SELECT value FROM meta WHERE key='node_id'")!.value;
  expect(t.storage().uow.run(tx => {
    tx.run("UPDATE pipeline_run SET main_thread=?,state='paused' WHERE campaign_id=?", [own, campaign]);
    insertPipelineChange(tx, { commandId: id, runId: campaign, text: "Добавь Android", sourceTs: 1, now: 1, actor: "owner",
      source: { kind: "thread", nodeId: node, threadId: own, requestId: "owner-rq", seq: 1 } });
  }).ok).toBe(true);
  const tool = "imperium_change_classify";
  const call = (thread: string, input: object) => t.h.callTool(tool, input, thread);
  expect(await call(foreign, { id, verdict: "proposal" })).toMatchObject({ isError: true });
  const listed = await call(own, {});
  expect(JSON.parse(listed.content[0]!.text)).toEqual([{ id, text: "Добавь Android" }]);
  expect(await call(own, { id, verdict: "proposal" })).not.toMatchObject({ isError: true });
  expect(t.port.get("SELECT kind, json_extract(impact_json,'$.classification') AS classification FROM change_request WHERE id=?", [id]))
    .toEqual({ kind: "proposal", classification: "proposal" });
  expect(t.port.get("SELECT decision_id FROM change_request WHERE id=?", [id])).toEqual({ decision_id: null });
}, 20_000);

type ExistingCard = { key: string; title: string; what: string; after: string[]; commands: string[]; covers: string[] };
const orderCard: ExistingCard = { key: "order", title: "Открыть заказ", what: "Экран заказа", after: [], commands: ["test -s README.txt"], covers: ["R1"] };
const orderRequirement = { id: "R1", title: "Заказ", check: "Открыть", expected: "Открыт", notes: [], missing: [] };

const ESTIMATE = { author: [480, 1200, 3000], verify: [[40, 120, 360]], finish: [5, 20, 90] };
const ESTIMATED = { estimate: { author: [480, 1200, 3000] as const, verify: [[40, 120, 360] as const], finish: [5, 20, 90] as const }, estimateGaps: [] };

async function seedExistingPlan(w: Awaited<ReturnType<typeof startedRun>>, cards: readonly ExistingCard[],
  items: readonly typeof orderRequirement[], phase: "ready" | "work") {
  const { t, campaign, sandbox, repo, branch } = w;
  const by = { actor: "seed", now: 1 };
  const base = await sandbox.git(repo, "rev-parse", "HEAD");
  const stages = { analyst: "fixture-analyst", plan: "fixture-plan" };
  const origin = { planTaskId: stages.plan, planRound: 1, planHead: base, fanoutKey: "build" };
  await sandbox.git(repo, "branch", branch, base);
  expect(t.storage().uow.run(tx => {
    expect(startRun(tx, campaign, { actor: "owner", now: Date.now() }, { name: "Владелец", email: "owner@example.invalid" })).toBe(true);
    function seedCard(id: string, stage_key: string, state: string, plan_key: string | null, commands: readonly string[] | null = null) {
      tx.run("INSERT INTO task (id,campaign_id,project_id,title,phase,availability,created_at,updated_at,created_by) VALUES (?,?,'p1',?,?,'runnable',1,1,'seed')",
        [id, campaign, id, state]);
      addCard(tx, { task_id: id, campaign_id: campaign, stage_key, kind: "work", round: 1, plan_key,
        role: null, label: null, what: null, commands, step: null, subject_task_id: null }, by);
    }
    seedCard(stages.analyst, "analysis", "review", null);
    seedCard(stages.plan, "plan", "accepted", null);
    const requirements = { taskId: stages.analyst, round: 1, head: base, path: "docs/requirements.md", fileHash: "fixture-file" };
    patchCard(tx, stages.analyst, { head_commit: base }, by);
    saveRequirementsEdition(tx, campaign, requirements, { ok: true, items }, by);
    tx.run("UPDATE task SET phase='accepted' WHERE id=?", [stages.analyst]);
    patchCard(tx, stages.plan, { head_commit: base, plan_round: 1, plan: { ok: true, requirementsRevision: requirements,
      // Поля как у принятого плана настоящей заявки: оценка со служебными пробелами, пути и метка.
      cards: cards.map(card => ({ ...card, role: null, label: "Данные", paths: ["README.txt"], ...ESTIMATED })) } }, by);
    for (const card of cards) {
      const id = "old-" + card.key;
      seedCard(id, "build", phase, card.key, card.commands);
      savePlanWorkOrigin(tx, id, { ...origin, planKey: card.key }, by.now);
    }
    tx.run("UPDATE pipeline_run SET stage_key='build' WHERE campaign_id=?", [campaign]);
  }).ok).toBe(true);
  return base;
}

async function changeScenario() {
  const definition: PipelineDefinition = { ...DEFINITION, stages: [
    { ...AGENT, key: "analysis", roles: [{ role: "imperium-analyst", model: SONNET }], produces: "docs/requirements.md" },
    // Как в «Разработке»: план смотрит ревьюер, а служебный разбор изменения по этой стадии проверяет сам код.
    { ...AGENT, kind: "plan", key: "plan", produces: "docs/plan.json", verify: [{ kind: "agent", role: "imperium-reviewer", model: HAIKU }] },
    { ...AGENT, kind: "fanout", key: "build", parallel: 3, verify: [{ kind: "commands" }] },
    DEFINITION.stages[1]!,
  ] };
  const w = await startedRun(definition, undefined, false);
  core = createRustCore();
  await core.start();
  graphCore.connect(undefined, core);
  const { t, campaign } = w;
  const rpc = (name: string, input: unknown, rev?: number) => {
    const body = t.envelope(name, input, { scope: { campaign }, ...(rev === undefined ? {} : { expected_rev: rev }) });
    return t.h.rpc[name]!({ command_id: body.command_id, scope: body.scope, payload: body.payload, correlation_id: body.correlation_id, owner_proof: t.proof(body),
      ...(rev === undefined ? {} : { expected_rev: rev }) }, { experimental_caller: { kind: "client" } });
  };
  const active = (key: string) => t.port.get<{ task: string; thread: string; round: number }>(`SELECT c.task_id AS task,a.thread_id AS thread,c.round
    FROM pipeline_card c JOIN task k ON k.id=c.task_id JOIN execution_attempt a ON a.id=k.current_attempt_id
    WHERE c.campaign_id=? AND c.plan_key=? AND a.thread_id IS NOT NULL ORDER BY c.round DESC LIMIT 1`, [campaign, key]);
  const tickUntil = (check: () => void) => vi.waitFor(async () => { await t.imperium.tick(); check(); }, { timeout: 50_000, interval: 150 });
  const report = (job: { task: string; thread: string }, input: unknown) =>
    t.application().execute(t.envelope("result.report", input, { scope: { task: job.task } }), t.tool(job.thread));
  const read = () => t.h.rpc["view.run"]!({ runId: campaign }, { experimental_caller: { kind: "client" } });
  const end = async (thread: string) => {
    t.h.fake.controls.confirmStop(thread);
    await t.h.idle(thread);
  };
  const trace = () => JSON.stringify({
    run: t.port.get("SELECT state,stage_key,wait_reason,wait_params_json,main_thread FROM pipeline_run WHERE campaign_id=?", [campaign]),
    cards: t.port.all(`SELECT c.plan_key,c.stage_key,c.wait_reason,c.wait_params_json,t.phase,a.execution_state,a.thread_id FROM pipeline_card c
      JOIN task t ON t.id=c.task_id LEFT JOIN execution_attempt a ON a.id=t.current_attempt_id WHERE c.campaign_id=? ORDER BY c.no`, [campaign]),
    changes: t.port.all("SELECT state,json_extract(impact_json,'$.failure') AS failure FROM change_request WHERE campaign_id=?", [campaign]),
  });
  async function propose(text: string, proposal: unknown) {
    const received = await rpc("change.create", { text }) as { status: string; change: { id: string; state: string } };
    expect(received).toMatchObject({ status: "ok", change: { state: "received" } });
    const id = received.change.id;
    return present(id, 1, proposal);
  }
  async function present(id: string, round: number, proposal: unknown) {
    await tickUntil(() => expect(active("change:" + id)?.round, trace()).toBe(round));
    const analyst = active("change:" + id)!;
    expect(report(analyst, { result: "pass", proposal })).toMatchObject({ status: "ok" });
    await end(analyst.thread);
    const decision = () => t.port.get<{ rev: number; hash: string }>(`SELECT rev,json_extract(impact_json,'$.proposal.previewHash') AS hash
      FROM change_request WHERE id=? AND state='awaiting_decision'`, [id]);
    await tickUntil(() => expect(decision()?.hash, JSON.stringify(t.port.get(
      "SELECT state,json_extract(impact_json,'$.failure') AS failure FROM change_request WHERE id=?", [id]))).toBeTruthy());
    return { id, ...decision()! };
  }
  async function apply(shown: { id: string; rev: number; hash: string }, path: string, status: "accepted_pending" | "ok", alternativeId?: string) {
    expect(await rpc("change.decide", { id: shown.id, previewHash: shown.hash, optionId: "apply", ...(alternativeId ? { alternativeId } : {}) }, shown.rev))
      .toMatchObject({ status });
    await tickUntil(() => expect(t.port.get<{ value: string }>("SELECT value FROM meta WHERE key=?", ["pipeline:change-file:" + shown.id])?.value).toContain(path));
  }
  return { w, rpc, active, tickUntil, report, read, end, propose, present, apply, trace };
}

it.each([false, true])("три изменения после перезапуска доходят до приёмки (третье с вариантами: %s)", async (alternatives) => {
  const { w, rpc, active, tickUntil, report, read, end, propose, apply, trace } = await changeScenario();
  const { t, campaign, sandbox, repo, branch, card, copy } = w;
  const initial = orderCard;
  await seedExistingPlan(w, [initial], [orderRequirement], "ready");
  const oldCopy = sandbox.path("old-order");
  copy.path = oldCopy;
  copy.branch = "card/order";
  await sandbox.git(repo, "worktree", "add", "-q", "-b", "card/order", oldCopy, branch);
  sandbox.write(join(oldCopy, "draft.txt"), "Черновик первого автора\n");
  await tickUntil(() => expect(active("order"), trace()).toBeTruthy());
  const old = active("order")!;
  expect(t.h.fake.controls.beginTurn(old.thread)).toBe(true);
  expect(report(old, { result: "pass", summary: "Подготовил черновик" })).toMatchObject({ status: "ok" });
  expect(t.port.get(`SELECT t.phase,a.execution_state FROM task t JOIN execution_attempt a ON a.id=t.current_attempt_id WHERE t.id=?`, [old.task]))
    .toEqual({ phase: "work", execution_state: "running" });
  t.h.faults.unreadable = old.thread;
  const first = await propose("Добавь проверку открытия заказа на Android", {
    requirements: [{ kind: "add", title: "Android", check: "Открыть заказ на Android", expected: "Заказ открыт" }],
    positions: [{ kind: "replace", key: "order", card: { ...initial, key: "android-order", commands: ["test -s android.txt"],
      covers: ["R1", "R2"] }, reason: "Проверка Android" }], interfaces: [], scenarios: ["Открыть заказ на Android"],
  });
  expect(await read()).toMatchObject({ ok: true, value: { changes: [{ state: "awaiting_decision",
    impact: { proposal: { positions: [{ key: "order", group: "rework", effect: "replace", nextKey: "android-order" }] } } }] } });
  await apply(first, "changes/v2.md", "accepted_pending");
  expect(t.port.get("SELECT phase FROM task WHERE id=?", [old.task])).toEqual({ phase: "cancelled" });
  expect(active("android-order")).toBeUndefined();

  await t.reload("threads");
  const second = await propose("Добавь iOS", {
    requirements: [{ kind: "add", title: "iOS", check: "Открыть заказ на iOS", expected: "Заказ открыт" }],
    positions: [{ kind: "add", card: { ...initial, key: "ios-order", commands: ["test -s README.txt"], covers: ["R3"] }, reason: "Новая платформа" }],
    interfaces: [], scenarios: [],
  });
  await apply(second, "changes/v3.md", "ok");
  await tickUntil(() => expect(active("ios-order")).toBeTruthy());
  expect(t.h.fake.controls.beginTurn(active("ios-order")!.thread)).toBe(true);
  expect(active("android-order"), trace()).toBeUndefined();

  await t.reload("threads");
  const remove = {
    requirements: [{ kind: "withdraw", id: "R3", quote: "Убери iOS", reason: "Снято владельцем" }],
    positions: [{ kind: "remove", key: "ios-order", reason: "iOS больше не нужен" }], interfaces: [], scenarios: [],
  };
  const keep = {
    requirements: [{ kind: "edit", id: "R3", title: "Проверка iOS", check: "Открыть на iOS", expected: "Виден заказ", reason: "Сохранить iOS" }],
    positions: [{ kind: "compatible", key: "ios-order", reason: "Проверить заново", checks: ["test -s README.txt"] }], interfaces: [], scenarios: [],
  };
  const third = await propose("Убери iOS", alternatives ? {
    disposition: "choice", reasonKind: "scenario", affectedR: ["R3"], recommendation: "remove", why: "Упрощает выпуск",
    alternatives: [{ id: "remove", label: "Убрать iOS", consequence: "Останется Android", proposal: remove },
      { id: "keep", label: "Оставить iOS", consequence: "Проверять обе платформы", proposal: keep }],
  } : remove);
  if (!alternatives) await apply(third, "changes/v4.md", "accepted_pending");
  expect(active("android-order")).toBeUndefined();
  delete t.h.faults.unreadable;
  if (!alternatives) await end(active("ios-order")!.thread);
  copy.path = card;
  copy.branch = "card/need";
  await end(old.thread);
  await tickUntil(() => expect(active("android-order"), trace()).toBeTruthy());
  const author = active("android-order")!;
  await sandbox.git(repo, "worktree", "add", "-q", "-b", "card/need", card, branch);
  sandbox.write(join(card, "android.txt"), "Заказ открыт на Android\n");
  expect(report(author, { result: "pass", summary: "Открытие заказа проверено" })).toMatchObject({ status: "ok" });
  expect(t.application().execute(t.envelope("task.transition", { to: "review" }, { scope: { task: author.task } }), t.tool(author.thread)))
    .toMatchObject({ status: "ok" });
  t.h.fake.controls.confirmStop(author.thread);
  await t.h.idle(author.thread);
  if (alternatives) {
    await tickUntil(() => expect(t.port.get("SELECT phase FROM task WHERE id=?", [author.task])).toEqual({ phase: "accepted" }));
    expect(t.port.all("SELECT status FROM question")).toEqual([{ status: "open" }]);
    expect(t.port.get("SELECT state,rev,json_extract(impact_json,'$.proposal.previewHash') AS hash FROM change_request WHERE id=?", [third.id]))
      .toEqual({ state: "awaiting_decision", rev: third.rev, hash: third.hash });
    await apply(third, "changes/v4.md", "accepted_pending", "remove");
    expect(t.port.all("SELECT status FROM question")).toEqual([{ status: "answered" }]);
    await end(active("ios-order")!.thread);
  }
  expect(t.port.all("SELECT state FROM change_request WHERE campaign_id=? ORDER BY rowid", [campaign]))
    .toEqual([{ state: "applied" }, { state: "applied" }, { state: "applied" }]);
  const result = () => t.port.get<{ head: string; rev: number }>("SELECT result_head AS head, rev FROM pipeline_run WHERE campaign_id=? AND wait_reason='result_ready'", [campaign]);
  await tickUntil(() => expect(result()?.head, JSON.stringify({
    run: t.port.get("SELECT state,stage_key,wait_reason,wait_params_json FROM pipeline_run WHERE campaign_id=?", [campaign]),
    work: t.port.get(`SELECT t.phase,c.round,c.wait_reason,c.wait_params_json,c.merge_json FROM task t JOIN pipeline_card c ON c.task_id=t.id WHERE t.id=?`, [author.task]),
    commands: t.port.all("SELECT step,outcome FROM pipeline_check WHERE task_id=?", [author.task]),
  })).toBeTruthy());
  expect(await read()).toMatchObject({ ok: true, value: { requirements: { mode: "snapshot", rows: [
    { id: "R1", title: "Заказ" }, { id: "R2", title: "Android" },
  ] } } });
  const exported = (await t.h.rpc["export.make"]!({ scope: "request", id: campaign }, { experimental_caller: { kind: "client" } }) as { ok: boolean; value: { content: string } });
  expect(exported).toMatchObject({ ok: true, value: { skipped: [] } });
  const portability = JSON.parse(exported.value.content).requests[0];

  expect(portability.changes.length).toBeGreaterThan(0);
  expect(portability.journal.some(({ action }: { action: string }) => action === "stop.requested")).toBe(true);
  const ready = result()!;
  const accepted = await rpc("pipeline.run.accept", { merge: false, shown_head: ready.head }, ready.rev);
  expect(accepted, JSON.stringify(accepted)).toMatchObject({ status: "ok", result: { result: "branch_kept" } });
  expect(t.port.get("SELECT state,result FROM pipeline_run WHERE campaign_id=?", [campaign])).toEqual({ state: "done", result: "branch_kept" });
  expect(await sandbox.git(repo, "show", `${branch}:android.txt`)).toBe("Заказ открыт на Android");
}, 150_000);

it("пересчитывает развилку после реальной приёмки затронутой карточки", async () => {
  const { w, rpc, active, tickUntil, report, end, propose, present, trace } = await changeScenario();
  const { t, campaign, sandbox, repo, branch, card } = w;
  const archive = { ...orderCard, key: "archive", covers: ["R2"] };
  await seedExistingPlan(w, [archive, orderCard], [orderRequirement, { ...orderRequirement, id: "R2", title: "Архив" }], "ready");
  let criterion = 0;
  expect(t.storage().uow.run(tx => closeCommandCriteria(tx, { taskId: "old-archive", commands: archive.commands,
    actorId: "seed", originNodeId: t.nodeId, now: 1, correlationId: "fixture-command", newId: () => `archive-check-${++criterion}` })).ok).toBe(true);
  await sandbox.git(repo, "worktree", "add", "-q", "-b", "card/need", card, branch);
  sandbox.write(join(card, "archive.txt"), "Копия архива\n");
  await tickUntil(() => expect(active("archive"), trace()).toBeTruthy());
  const author = active("archive")!;
  expect(t.h.fake.controls.beginTurn(author.thread)).toBe(true);
  const text = "Сними старый архив";
  const draft = (compensate: boolean) => ({
    disposition: "choice", reasonKind: "deletion", affectedR: ["R2"], recommendation: "remove", why: "Архив больше не используется",
    alternatives: [{ id: "remove", label: "Убрать архив", consequence: "Архив исчезнет", proposal: {
      requirements: [{ kind: "withdraw", id: "R2", quote: text, reason: "Просьба владельца" }],
      positions: [{ kind: "remove", key: "archive", reason: "Архив не нужен", ...(compensate ? { compensation: {
        ...archive, key: "remove-archive", commands: ["test ! -e archive.txt"], covers: [],
      } } : {}) }], interfaces: [], scenarios: [],
    } }, { id: "keep", label: "Оставить архив", consequence: "Данные доступны", proposal: {
      requirements: [{ kind: "edit", id: "R2", title: "Доступ к архиву", check: "Открыть архив", expected: "Виден архив", reason: "Сохранить архив" }],
      positions: [{ kind: "compatible", key: "archive", checks: ["test -s archive.txt"], reason: "Перепроверить" }], interfaces: [], scenarios: [],
    } }],
  });
  const first = await propose(text, draft(false));
  const questionRows = () => t.port.all("SELECT status FROM question ORDER BY rowid");
  expect(questionRows()).toEqual([{ status: "open" }]);
  expect(report(author, { result: "pass", summary: "Архив записан" })).toMatchObject({ status: "ok" });
  expect(t.application().execute(t.envelope("task.transition", { to: "review" }, { scope: { task: author.task } }), t.tool(author.thread)))
    .toMatchObject({ status: "ok" });
  await end(author.thread);
  await tickUntil(() => expect(t.port.get("SELECT phase FROM task WHERE id=?", [author.task]), trace()).toEqual({ phase: "accepted" }));
  expect(await rpc("change.decide", { id: first.id, previewHash: first.hash, optionId: "apply", alternativeId: "remove" }, first.rev))
    .toMatchObject({ status: "rejected", error: { code: "change_stale" } });
  const fresh = await present(first.id, 2, draft(true));
  expect(questionRows()).toEqual([{ status: "superseded" }, { status: "open" }]);
  expect(await rpc("change.decide", { id: fresh.id, previewHash: fresh.hash, optionId: "apply", alternativeId: "keep" }, fresh.rev))
    .toMatchObject({ status: "ok" });
  expect(questionRows()).toEqual([{ status: "superseded" }, { status: "answered" }]);
  expect(t.port.all("SELECT state FROM change_request WHERE campaign_id=?", [campaign])).toEqual([{ state: "applied" }]);
}, 150_000);

it("два автоматических пересчёта проходят через тред, сдачу и проверку И2", async () => {
  const { w, propose, present, tickUntil } = await changeScenario();
  const { t, campaign } = w;
  const keys = ["first", "second", "third"] as const;
  const requirements = ["R2", "R3", "R4"].map(id => ({ ...orderRequirement, id, title: id }));
  const items = [orderRequirement, ...requirements];
  const cards = keys.map((key, index) => ({ ...orderCard, key, covers: [requirements[index]!.id] }));
  const head = await seedExistingPlan(w, [orderCard, ...cards], items, "work");
  const quote = "Сними три устаревшие работы";
  const draft = (merged: readonly string[]) => ({
    requirements: requirements.map(({ id }) => ({ kind: "withdraw", id, quote, reason: "Снято владельцем" })),
    positions: keys.map(key => ({ kind: "remove", key, reason: "Устарело",
      ...(merged.includes(key) ? { compensation: { ...orderCard, key: "correct-" + key, covers: [] } } : {}) })),
    interfaces: [], scenarios: [],
  });
  const first = await propose(quote, draft([]));
  for (const [merged, count, exhaust] of [
    ["first", 1, false], ["second", 2, false], ["third", 2, true],
  ] as const) {
    expect(t.storage().uow.run(tx => {
      tx.run("UPDATE task SET phase='accepted' WHERE id=?", ["old-" + merged]);
      patchCard(tx, "old-" + merged, { head_commit: head, merge: { outcome: "merged", round: 1, files: [] } }, { actor: "pipeline", now: 1 });
    }).ok).toBe(true);
    await tickUntil(() => expect(t.port.get(`SELECT json_extract(impact_json,'$.reanalysis.count') AS rounds,
      json_extract(impact_json,'$.failure.code') AS failure,json_extract(impact_json,'$.text') AS text
      FROM change_request WHERE id=?`, [first.id]))
      .toEqual({ rounds: count, failure: exhaust ? "change_reanalysis_exhausted" : null, text: "Сними три устаревшие работы" }));
    if (!exhaust) await present(first.id, count + 1, draft(merged === "first" ? ["first"] : ["first", "second"]));
  }
  expect(t.port.all("SELECT round FROM pipeline_card WHERE campaign_id=? AND plan_key LIKE 'change:%' ORDER BY round", [campaign]))
    .toEqual([{ round: 1 }, { round: 2 }, { round: 3 }]);
}, 75_000);

it("объединяет две карточки: разбор, применение и пуск одной новой после остановки обеих прежних", async () => {
  const { w, active, tickUntil, end, propose, apply, trace } = await changeScenario();
  const list: ExistingCard = { ...orderCard, key: "list", title: "Список", covers: ["R1"] };
  const late: ExistingCard = { ...orderCard, key: "late", title: "Итог", after: ["order", "list"], covers: ["R1"] };
  await seedExistingPlan(w, [orderCard, list, late], [orderRequirement], "ready");
  await tickUntil(() => expect([active("order"), active("list")].every(Boolean), trace()).toBe(true));
  const before = [active("order")!.thread, active("list")!.thread];
  const shown = await propose("Объедини заказ и список", { requirements: [], interfaces: [], scenarios: [], positions: [
    { kind: "replace", key: "order", card: { ...orderCard, key: "both", title: "Заказ и список", estimate: ESTIMATE, paths: ["README.txt"], label: "Данные" }, reason: "Один образец" },
    { kind: "remove", key: "list", into: "both", reason: "Вошла в both" },
    { kind: "replace", key: "late", card: { ...late, key: "late-2", after: ["both"] }, reason: "Ждёт объединённую" },
  ] });
  await apply(shown, "changes/v2.md", "accepted_pending");
  await end(before[0]!);
  for (let n = 0; n < 5; n += 1) await w.t.imperium.tick();
  expect(active("both"), trace()).toBeUndefined();
  await end(before[1]!);
  await tickUntil(() => expect(active("both"), trace()).toBeTruthy());
  const rows = w.t.port.all<{ key: string; phase: string }>(`SELECT c.plan_key AS key,t.phase FROM pipeline_card c JOIN task t ON t.id=c.task_id
    WHERE c.campaign_id=? AND c.stage_key='build' ORDER BY c.plan_key`, [w.campaign]);
  expect(rows.filter(row => row.phase === "cancelled").map(row => row.key)).toEqual(["late", "list", "order"]);
  expect(rows.filter(row => row.phase !== "cancelled").map(row => row.key)).toEqual(["both", "late-2"]);
  expect(active("late-2")).toBeUndefined();
}, 60_000);

it("«Оставить как было» закрывает предложение настоящего плана с оценками", async () => {
  const { w, rpc, propose } = await changeScenario();
  await seedExistingPlan(w, [orderCard], [orderRequirement], "ready");
  const shown = await propose("Ничего не менять", { requirements: [], interfaces: [], scenarios: ["Не выполнено"], positions: [] });
  expect(await rpc("change.decide", { id: shown.id, previewHash: shown.hash, optionId: "reject" }, shown.rev)).toMatchObject({ status: "ok" });
  expect(w.t.port.get("SELECT state FROM change_request WHERE id=?", [shown.id])).toEqual({ state: "rejected" });
}, 60_000);
