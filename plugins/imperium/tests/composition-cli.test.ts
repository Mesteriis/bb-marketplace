import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import type { PluginCliRegistration } from "@get-bb/plugin-sdk";
import { startImperium, type ImperiumParts } from "../src/adapters/bb/imperium-start.ts";
import { loadProfileSnapshot } from "../src/composition/application.ts";
import { imperiumParts } from "../src/composition/root.ts";
import { saveVersion } from "../src/core/orchestration/pipeline/store.ts";
import { createUnitOfWork } from "../src/core/storage/unit-of-work.ts";
import { disposeStorageHosts } from "./support/fake-storage-host.ts";
import { host, meta, openLayers, owned, sql, start, unloadAll } from "./support/adapter-bb-kit.ts";

afterEach(unloadAll);
afterAll(disposeStorageHosts);

async function world(parts?: Partial<ImperiumParts>) {
  const { h, signed } = await owned({ loadSnapshot: loadProfileSnapshot, ...parts });
  const db = sql(h);
  expect(createUnitOfWork(db, () => null).run(tx => saveVersion(tx, {
    id: "development", name: "Разработка", base_version: 0,
    definition: { limits: { cards: 10, runHours: 12 }, stages: [
      { key: "work", title: "Разработка", kind: "agent", roles: [{ role: "imperium-developer", model: { provider_id: "codex", model_id: "gpt-6" } }],
        permissionMode: "full", parallel: 1, verify: [], waitOwner: false, returns: 1, cardMinutes: 60 },
      { key: "accept", title: "Приёмка", kind: "owner" },
    ] },
  }, { actor: "seed", now: 1 }))).toMatchObject({ ok: true, value: { ok: true } });
  db.run("INSERT INTO project (id,name,created_at,updated_at,created_by) VALUES ('p2','Чужой проект',1,1,'seed')");
  db.run("INSERT INTO campaign (id,project_id,title,state,created_at,updated_at,created_by) VALUES ('c2','p2','Чужая заявка','active',1,1,'seed')");
  db.run(`INSERT INTO project_binding (id,project_id,node_id,bb_project_id,state,created_at,updated_at,created_by) VALUES
    ('b1','p1',?,'bbp1','active',1,1,'seed'), ('b2','p2',?,'bbp2','active',1,1,'seed')`, [meta(h, "node_id"), meta(h, "node_id")]);
  db.run(`INSERT INTO pipeline_run (campaign_id,pipeline_id,version,branch,state,wait_reason,wait_params_json,wait_since,created_at,updated_at,created_by) VALUES
    ('c1','development',1,'imperium/c1','waiting_owner','result_ready','{}',1,1,1,'seed'),
    ('c2','development',1,'imperium/c2','running',NULL,NULL,NULL,1,1,'seed')`);
  const ordinary = h.fake.controls.seedForeignThread({ projectId: "bbp1", originPluginId: null });
  const executor = h.fake.controls.seedForeignThread({ projectId: "bbp1", originPluginId: "imperium" });
  h.configure(executor, "codex", { pluginId: "imperium" });
  return { h, db, ordinary, executor, signed };
}

describe("CLI Империума", () => {
  it("двойник отклоняет пропущенное usage, путь вместо имени и повторную регистрацию", () => {
    const h = host();
    const good = { name: "imperium", summary: "Заявки", commands: [{ name: "runs", summary: "Список", usage: "bb imperium runs" }], run: () => ({ exitCode: 0 }) };
    const invalid = (commands: unknown) => ({ ...good, commands }) as PluginCliRegistration;
    expect(() => h.bb.cli.register(invalid([{ name: "runs", summary: "Список" }]))).toThrow("invalid cli metadata: name, summary, usage");
    expect(() => h.bb.cli.register(invalid([{ name: "run show", summary: "Заявка", usage: "bb imperium run show" }]))).toThrow("invalid cli metadata: name, summary, usage");
    h.bb.cli.register(good);
    expect(() => h.bb.cli.register(good)).toThrow("cli command is already registered");
  });

  it.each([
    ["cli", "команду bb imperium"], ["imperium_idea_add", "инструмент идей"], ["imperium_change_classify", "инструмент классификации"],
  ] as const)("отказ регистрации %s сохраняет старт и виден в диагностике", async (surface, label) => {
    const h = host();
    if (surface === "cli") h.bb.cli.register({ name: "occupied", summary: "Занято", run: () => ({ exitCode: 0 }) });
    else {
      const register = h.bb.agents.registerTool.bind(h.bb.agents);
      vi.spyOn(h.bb.agents, "registerTool").mockImplementation(tool => {
        if (tool.name === surface) throw new Error("fixture-details");
        return register(tool);
      });
    }
    await start(h);
    expect(h.toolNames()).toContain("imperium_task_transition");
    expect(h.toolNames()).not.toContain(surface);
    const warning = `Не удалось зарегистрировать ${label}.`;
    expect(h.logs).toContain(`warn:${warning}`);
    expect(h.logs.join(" ")).not.toContain("fixture-details");
    expect(await h.callRpc("view.diagnostics", {})).toMatchObject({ ok: true, value: { pairs: { warnings: [warning] } } });
    if (surface !== "cli") expect((await h.callCli(["runs"])).exitCode).toBe(0);
  });

  it.each(["rpc", "tool"] as const)("отказ обязательной регистрации %s останавливает старт", async surface => {
    const h = host();
    const reject = () => { throw new Error("fixture-failure"); };
    if (surface === "rpc") vi.spyOn(h.bb.rpc, "register").mockImplementationOnce(reject);
    else vi.spyOn(h.bb.agents, "registerTool").mockImplementationOnce(reject);
    const started = await startImperium(h.bb, { ...imperiumParts, loadSnapshot: openLayers });
    expect(started.status()).toMatchObject({ outcome: "failed", step: "register_handlers" });
  });

  it("при отказе открытия базы CLI объясняет, где восстановить копию, без подробностей драйвера", async () => {
    const h = host();
    vi.spyOn(h.bb.storage, "database").mockImplementation(() => { throw new Error("fixture-path-and-details"); });
    const started = await startImperium(h.bb, imperiumParts);
    expect(started.status()).toMatchObject({ outcome: "failed" });
    expect(h.cliInfo()).toMatchObject({ name: "imperium" });
    const result = await h.callCli(["runs", "--json"]);
    expect(result).toMatchObject({ exitCode: 5, stderr: "Не удалось открыть базу Империума. Откройте «Настройки → Резервные копии»." });
    expect(JSON.parse(result.stdout)).toMatchObject({ ok: false, code: "storage_unavailable" });
    expect(result.stdout + result.stderr).not.toContain("fixture-path-and-details");
  });

  it("регистрирует команды на BB и отдаёт JSON чтений в форме RPC", async () => {
    const { h } = await world();
    expect(h.cliInfo()).toMatchObject({ name: "imperium", commands: [
      { name: "runs", usage: expect.stringContaining("bb imperium runs") },
      { name: "run", usage: expect.stringContaining("bb imperium run") },
      { name: "forecast", usage: expect.stringContaining("bb imperium forecast") },
      { name: "questions", usage: expect.stringContaining("bb imperium questions") },
      { name: "diagnostics", usage: expect.stringContaining("bb imperium diagnostics") },
      { name: "backups", usage: expect.stringContaining("bb imperium backups") },
      { name: "idea", usage: expect.stringContaining("bb imperium idea") },
      { name: "pause", usage: expect.stringContaining("bb imperium pause") },
    ] });
    const reads = [
      { argv: ["runs", "--project", "p1"], method: "view.runs", input: { projectId: "p1" } },
      { argv: ["questions", "--project", "p1"], method: "view.attention", input: { projectId: "p1" } },
    ];
    for (const { argv, method, input } of reads) {
      const read = await h.callCli([...argv, "--json"]);
      expect(read).toMatchObject({ exitCode: 0, stderr: "" });
      expect(JSON.parse(read.stdout)).toEqual(await h.callRpc(method, input));
    }
    const shown = await h.callCli(["run", "c1"]);
    expect(shown).toMatchObject({ exitCode: 0, stdout: expect.stringContaining("Ждёт") });
    expect(shown.stdout).toContain("Прогноз");
    expect(JSON.parse((await h.callCli(["run", "c1", "--json"])).stdout)).toMatchObject({ ok: true, value: { run: { runId: "c1" }, cards: [] } });
    const diagnostics = JSON.parse((await h.callCli(["diagnostics", "--json"])).stdout);
    expect(diagnostics).toMatchObject({ ok: true, value: expect.any(Object) });
    expect(diagnostics.value).toHaveProperty("dispatcher");
    expect(await h.callCli(["forecast", "--help"])).toMatchObject({ exitCode: 0, stdout: expect.stringContaining("bb imperium forecast") });
    const forecast = await h.callCli(["forecast", "c1", "--json"]);
    expect(forecast.exitCode).toBe(0);
    expect(JSON.parse(forecast.stdout)).toMatchObject({ ok: true, value: { forecasts: [{ runId: "c1" }] } });
  });

  it("определяет проект по треду и не показывает чужую заявку, вопросы, общую диагностику и копии", async () => {
    const { h, executor, db } = await world();
    const invoking = { threadId: executor, projectId: "bbp2" };
    const listed = JSON.parse((await h.callCli(["runs", "--json"], invoking)).stdout);
    expect(listed.value.runs.map((run: { runId: string }) => run.runId)).toEqual(["c1"]);
    for (const argv of [["run", "c2"], ["forecast", "c2"], ["questions", "--project", "p2"], ["diagnostics"], ["backups"], ["pause", "c2"]]) {
      const response = await h.callCli([...argv, "--json"], invoking);
      expect(response.exitCode).toBe(3);
      expect(response.stdout).not.toContain("Чужая заявка");
    }
    expect((await h.callCli(["runs"], { threadId: "удалённый" })).exitCode).toBe(3);
    expect(db.get("SELECT state FROM pipeline_run WHERE campaign_id='c2'")).toEqual({ state: "running" });
  });

  it("архивный тред получает тот же отказ, что отсутствующий, и не ставит заявку на паузу", async () => {
    const { h, executor, db } = await world();
    h.fake.controls.archiveThread(executor);
    const expected = { exitCode: 3, stdout: '{"ok":false,"code":"not_found"}', stderr: "Объект не найден или недоступен." };
    expect(await h.callCli(["runs", "--json"], { threadId: executor })).toEqual(expected);
    expect(await h.callCli(["pause", "c1", "--json"], { threadId: executor })).toEqual(expected);
    expect(await h.callCli(["runs", "--json"], { threadId: "not-found" })).toEqual(expected);
    expect(db.get("SELECT state FROM pipeline_run WHERE campaign_id='c1'")).toEqual({ state: "waiting_owner" });
  });

  it("пауза идёт через ядро как A0, команды владельца отправляют в окно", async () => {
    const { h, db, executor } = await world();
    const response = await h.callCli(["pause", "c1", "--json"], { threadId: executor });
    expect(response.exitCode).toBe(0);
    expect(JSON.parse(response.stdout)).toMatchObject({ status: "ok" });
    expect(db.get("SELECT state FROM pipeline_run WHERE campaign_id='c1'")).toEqual({ state: "paused" });
    const event = db.get<{ actor_json: string }>("SELECT actor_json FROM event WHERE action='pipeline.run.pause'");
    expect(JSON.parse(event!.actor_json)).toMatchObject({ id: "cli-unverified", kind: "user", via: "cli", assurance: "A0" });
    for (const command of ["start", "resume", "accept", "merge", "choose", "change", "delete", "settings"]) {
      expect(await h.callCli([command, "c1"])).toMatchObject({ exitCode: 3, stderr: expect.stringContaining("окне Империума") });
    }
    expect(await h.callCli(["run", "--secret=fixture"])).toMatchObject({ exitCode: 2, stderr: expect.not.stringContaining("fixture") });
    expect(await h.callCli(["pause", "c1", "--json"], { threadId: executor })).toMatchObject({ exitCode: 4 });
  });

  it.each(["терминал", "обычный тред"])("доделывание и обычная пауза обходятся без системного окна (%s)", async (where) => {
    const confirm = vi.fn(async () => "declined" as const);
    const { h, db, ordinary } = await world({ presence: { available: async () => ({ available: true }), confirm } });
    db.run("UPDATE pipeline_run SET state='running',wait_reason=NULL,wait_params_json=NULL,wait_since=NULL WHERE campaign_id='c1'");
    const caller = where === "терминал" ? {} : { threadId: ordinary };
    expect(await h.callCli(["pause", "c1", "--finish-started", "--json"], caller)).toMatchObject({ exitCode: 0 });
    expect(db.get("SELECT state,finish_started FROM pipeline_run WHERE campaign_id='c1'")).toEqual({ state: "running", finish_started: 1 });
    const event = db.get<{ actor_json: string }>("SELECT actor_json FROM event WHERE action='pipeline.run.pause' AND result='ok'");
    expect(JSON.parse(event!.actor_json)).toMatchObject({ id: "cli-unverified", kind: "user", via: "cli", assurance: "A0" });
    expect(await h.callCli(["pause", "c1", "--json"], caller)).toMatchObject({ exitCode: 0 });
    expect(db.get("SELECT state,finish_started FROM pipeline_run WHERE campaign_id='c1'")).toEqual({ state: "paused", finish_started: 0 });
    expect(confirm).not.toHaveBeenCalled();
  });

  it.each(["paused", "stopped"])("доделывание из CLI отклоняется в состоянии %s", async state => {
    const confirm = vi.fn(async () => "declined" as const);
    const { h, db } = await world({ presence: { available: async () => ({ available: true }), confirm } });
    db.run("UPDATE pipeline_run SET state=?,rev=7,wait_reason=NULL,wait_params_json=NULL,wait_since=NULL WHERE campaign_id='c1'", [state]);
    expect(await h.callCli(["pause", "c1", "--finish-started", "--json"])).toMatchObject({
      exitCode: 4, stderr: "Доделать начатое можно только у идущей заявки.",
    });
    expect(db.get("SELECT state,finish_started,rev FROM pipeline_run WHERE campaign_id='c1'")).toEqual({ state, finish_started: 0, rev: 7 });
    expect(confirm).not.toHaveBeenCalled();
  });

  it("тред исполнителя не включает и не снимает режим через CLI", async () => {
    const { h, db, executor } = await world();
    db.run("UPDATE pipeline_run SET state='running',wait_reason=NULL,wait_params_json=NULL,wait_since=NULL WHERE campaign_id='c1'");
    const caller = { threadId: executor };
    const flag = ["pause", "c1", "--finish-started", "--json"];
    expect(await h.callCli(flag, caller)).toMatchObject({ exitCode: 3 });
    expect(db.get("SELECT state,finish_started FROM pipeline_run WHERE campaign_id='c1'")).toEqual({ state: "running", finish_started: 0 });
    expect(await h.callCli(flag)).toMatchObject({ exitCode: 0 });
    expect(await h.callCli(["pause", "c1", "--json"], caller)).toMatchObject({ exitCode: 3 });
    expect(await h.callCli(["resume", "c1", "--json"], caller)).toMatchObject({ exitCode: 3 });
    expect(db.get("SELECT state,finish_started FROM pipeline_run WHERE campaign_id='c1'")).toEqual({ state: "running", finish_started: 1 });
  });

  it("тред действующей попытки не меняет режим даже при обычном происхождении треда", async () => {
    const { h, db, ordinary } = await world();
    const nodeId = meta(h, "node_id");
    db.run("UPDATE pipeline_run SET state='running',wait_reason=NULL,wait_params_json=NULL,wait_since=NULL WHERE campaign_id='c1'");
    db.run(`INSERT INTO task (id,campaign_id,project_id,title,phase,availability,current_assignment_id,current_attempt_id,created_at,updated_at,created_by)
      VALUES ('history-api','c1','p1','Отдать историю через API','work','runnable','as1','a1',1,1,'seed')`);
    db.run(`INSERT INTO pipeline_card (task_id,campaign_id,stage_key,kind,round,created_at,updated_at,created_by)
      VALUES ('history-api','c1','work','work',1,1,1,'seed')`);
    db.run(`INSERT INTO assignment (id,task_id,profile_revision_id,assignee_node_id,authority_json,state,created_at,updated_at,created_by)
      VALUES ('as1','history-api','rev-1',?,'{}','active',1,1,'seed')`, [nodeId]);
    db.run(`INSERT INTO execution_attempt (id,task_id,assignment_id,attempt_no,node_id,fence_epoch,fence_attempt,execution_state,thread_node_id,thread_id,created_at,updated_at,created_by)
      VALUES ('a1','history-api','as1',1,?,1,1,'running',?,?,1,1,'seed')`, [nodeId, nodeId, ordinary]);
    const caller = { threadId: ordinary };
    const flag = ["pause", "c1", "--finish-started", "--json"];
    expect(await h.callCli(flag, caller)).toMatchObject({ exitCode: 3, stdout: expect.stringContaining("owner_required") });
    expect(await h.callCli(flag)).toMatchObject({ exitCode: 0 });
    expect(await h.callCli(["pause", "c1", "--json"], caller)).toMatchObject({ exitCode: 3 });
    expect(db.get("SELECT state,finish_started FROM pipeline_run WHERE campaign_id='c1'")).toEqual({ state: "running", finish_started: 1 });
  });

  it("действие в окне не запрашивает отпечаток даже при включённом подтверждении приёмки", async () => {
    const confirm = vi.fn(async () => "declined" as const);
    const { db, signed } = await world({ presence: { available: async () => ({ available: true }), confirm } });
    db.run("UPDATE pipeline_run SET state='running',rev=7,wait_reason=NULL,wait_params_json=NULL,wait_since=NULL WHERE campaign_id='c1'");
    db.run("INSERT INTO meta(key,value,created_at,updated_at,created_by) VALUES ('owner.confirm_mode','touchid',1,1,'seed')");
    expect(await signed("pipeline.run.pause", { scope: { campaign: "c1" }, payload: { finish_started: true }, expected_rev: 7 }))
      .toMatchObject({ status: "ok" });
    expect(db.get("SELECT state,finish_started FROM pipeline_run WHERE campaign_id='c1'")).toEqual({ state: "running", finish_started: 1 });
    expect(confirm).not.toHaveBeenCalled();
  });

  it("без прав ядра чтение, пауза и запись идеи недоступны даже в своём проекте", async () => {
    const { h, ordinary, db } = await world({ loadSnapshot: request => {
      const current = openLayers(request);
      if (!current || request.actor.via !== "cli") return current;
      return { ...current, layers: { ...current.layers, project: { allow: "all", deny: [
        { action: "task.view" }, { action: "campaign.pause" }, { action: "comment.add" },
      ] } } };
    } });
    expect(await h.callCli(["runs", "--json"], { threadId: ordinary })).toMatchObject({ exitCode: 0, stdout: '{"ok":true,"value":{"runs":[]}}' });
    const pause = await h.callCli(["pause", "c1", "--json"], { threadId: ordinary });
    expect(await h.callCli(["pause", "c1", "--finish-started", "--json"], { threadId: ordinary })).toEqual(pause);
    expect(pause).toEqual({ exitCode: 3, stdout: '{"ok":false,"code":"not_found"}', stderr: "Объект не найден или недоступен." });
    expect(await h.callCli(["pause", "absent", "--json"], { threadId: ordinary })).toEqual(pause);
    const idea = await h.callCli(["idea", "Идея", "Описание", "--json"], { threadId: ordinary });
    expect(idea).toEqual(pause);
    expect(db.get("SELECT state FROM pipeline_run WHERE campaign_id='c1'")).toEqual({ state: "waiting_owner" });
    expect(db.all("SELECT 1 FROM pipeline_run WHERE state='backlog'")).toEqual([]);
  });

  it("записывает только идею в бэклог и повтор не плодит заявки", async () => {
    const { h, ordinary, executor, db } = await world();
    const args = ["idea", "Проверить выгрузку", "Сверить строки в отчёте", "--json"];
    expect((await h.callCli(args, { threadId: executor })).exitCode).toBe(3);
    const first = await h.callCli(args, { threadId: ordinary });
    expect(first.exitCode).toBe(0);
    expect(JSON.parse(first.stdout)).toMatchObject({ ok: true, existing: false });
    const again = await h.callCli(args, { threadId: ordinary });
    expect(JSON.parse(again.stdout)).toMatchObject({ ok: true, existing: true });
    expect(db.all("SELECT c.project_id, c.title, r.state FROM pipeline_run r JOIN campaign c ON c.id=r.campaign_id WHERE r.state='backlog'")).toEqual([
      { project_id: "p1", title: "Проверить выгрузку", state: "backlog" },
    ]);
    expect(await h.callCli(["idea", "Проверить терминал", "Проверка из терминала", "--project", "p2"])).toMatchObject({ exitCode: 0 });
    expect(db.get("SELECT m.created_by, json_type(m.value,'$.thread') AS thread FROM meta m JOIN campaign c ON m.key='idea:'||c.id WHERE c.title='Проверить терминал'"))
      .toEqual({ created_by: "cli-unverified", thread: null });
    expect(JSON.parse((await h.callCli(["runs", "--project", "p2", "--json"])).stdout).value.runs).toContainEqual(
      expect.objectContaining({ title: "Проверить терминал", source: "cli", thread: null }),
    );
  });

  it.each([["\u009b\u200d", "Описание"], ["Идея", "\u0001\u009f\u200d"]])("CLI и инструмент отвергают пустую после удаления управляющих символов идею", async (title, text) => {
    const { h, ordinary, db } = await world();
    const args = ["idea", title, text, "--json"];
    expect(await h.callCli(args, { threadId: ordinary })).toMatchObject({ exitCode: 2 });
    expect(await h.callTool("imperium_idea_add", { title, text }, { threadId: ordinary, projectId: "bbp1" })).toMatchObject({ isError: true });
    expect(db.all("SELECT 1 FROM pipeline_run WHERE state='backlog'")).toEqual([]);
  });

  it("JSON экранирует управляющие знаки без потери данных", async () => {
    const { h, db } = await world();
    db.run("UPDATE campaign SET title=? WHERE id='c1'", ["Заявка\u009b\n\u200d"]);
    const result = await h.callCli(["runs", "--project", "p1", "--json"]);
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("Заявка\\u009b\\u000a\\u200d");
    expect(JSON.parse(result.stdout).value.runs[0].title).toBe("Заявка\u009b\n\u200d");
  });
});
