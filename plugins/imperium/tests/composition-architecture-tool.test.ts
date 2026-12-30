import { afterEach, expect, it, vi } from "vitest";
import { registerArchitectureTool } from "../src/adapters/bb/architecture-tool.ts";
import type { CodeGraphToolSource } from "../src/adapters/bb/code-graph-tool.ts";
import { projectSourceKey } from "../src/adapters/bb/pipeline-files.ts";
import { createThreadsAdapter } from "../src/adapters/bb/threads.ts";
import { imperiumParts } from "../src/composition/root.ts";
import { developmentPipeline } from "../src/core/orchestration/pipeline/builtin-development.ts";
import { meta, owned, seedExecutor, sql, unloadAll } from "./support/adapter-bb-kit.ts";

afterEach(unloadAll);

const scheme = { blocks: [{ key: "api", title: "Приём", purpose: "Принимает", parts: [] }], rules: [] };
const change = { op: "put_block", block: { key: "api", title: "Вход", purpose: "Принимает", parts: [] }, why: "Уточнить название" };

async function world(role: string, kind = "work", assigned = role, graph?: CodeGraphToolSource) {
  const t = graph ? await owned({ participants: [...imperiumParts.participants.filter(part => part.section !== "transports"), {
    section: "scheme-test", publicTransports: context => registerArchitectureTool(context, createThreadsAdapter(context.bb.sdk), graph),
  }] }, { getThread: async read => {
    const row = await read();
    return "originPluginId" in row && row.originPluginId === "imperium" ? { ...row, environmentId: "env-scheme" } : row;
  } }) : await owned();
  const threadId = seedExecutor(t);
  const db = sql(t.h);
  db.run("INSERT INTO project_binding(id,project_id,node_id,bb_project_id,state,created_at,updated_at,created_by) VALUES ('binding','p1',?,'p1','active',1,1,'seed')", [meta(t.h, "node_id")]);
  const { definition } = developmentPipeline(family => ({ provider_id: "claude-code", model_id: family }));
  db.run("INSERT INTO pipeline_version(pipeline_id,version,body_json,created_at,updated_at,created_by) VALUES ('architecture-test',1,?,1,1,'seed')", [JSON.stringify(definition)]);
  db.run("INSERT INTO agent_profile_revision_source(revision_id,role_id,tools_json,host_id,provider_id,model_id,created_at,updated_at,created_by) VALUES ('rev-1',?,'[]','host','claude-code','test',1,1,'seed')", [assigned]);
  db.run("INSERT INTO pipeline_run (campaign_id,pipeline_id,version,branch,state,stage_key,created_at,updated_at,created_by) VALUES ('c1','architecture-test',1,'imperium/c1','running','dev-architecture',1,1,'seed')");
  db.run("INSERT INTO pipeline_card(task_id,campaign_id,stage_key,kind,role,round,created_at,updated_at,created_by) VALUES ('t1','c1','dev-architecture',?,?,1,1,1,'seed')", [kind, role]);
  db.run("INSERT INTO project_scheme (project_id,scheme_json,updated_at) VALUES ('p1',?,1)", [JSON.stringify(scheme)]);
  db.run("INSERT INTO project_scheme_proposal (campaign_id,project_id,base_json,scheme_json,updated_at) VALUES ('c1','p1',?,?,1)",
    [JSON.stringify(scheme), JSON.stringify(scheme)]);
  const ask = (body: object, thread = threadId, projectId = "p1") => t.h.callTool("imperium_architecture", body, { threadId: thread, projectId });
  return { ...t, db, threadId, ask };
}

it("архитектор предлагает изменение только в своей активной заявке", async () => {
  const f = await world("imperium-architect");
  expect(f.h.configure(f.threadId, "claude-code", { projectId: "p1", pluginId: "imperium" }).tools).toContain("imperium_architecture");
  const other = await f.ask({ action: "propose", changes: [change] }, f.threadId, "p2");
  expect(other.isError).toBe(true);
  const reply = await f.ask({ action: "propose", changes: [change] });
  expect(reply.isError).toBe(false);
  const view = await f.ask({ action: "show" });
  expect(JSON.parse(view.content[0].text)).toMatchObject({
    results: [
      { section: "difference", id: "block:api", change: { why: "Уточнить название" } },
      { section: "accepted", block: { key: "api", title: "Приём" } },
      { section: "proposed", block: { key: "api", title: "Вход" } },
    ],
  });
});

it.each(["queued", "dispatching", "stop_requested"])("до первого отчёта архитектора попытка %s", async (state) => {
  const f = await world("imperium-architect");
  f.db.run("UPDATE execution_attempt SET execution_state=? WHERE task_id='t1'", [state]);
  expect((await f.ask({ action: "propose", changes: [change] })).isError).toBe(state !== "dispatching");
});

it("помещает показ схемы в 8 КиБ и сообщает число скрытых блоков", async () => {
  const f = await world("imperium-reviewer", "verify");
  const blocks = Array.from({ length: 6 }, (_, index) => ({ key: "b" + index, title: "Блок " + index,
    purpose: "я".repeat(1600), parts: [] }));
  f.db.run("UPDATE project_scheme SET scheme_json=?", [JSON.stringify({ blocks, rules: [] })]);
  f.db.run("DELETE FROM project_scheme_proposal");
  const reply = await f.ask({ action: "show" });
  const message = reply.content[0].text;
  expect(new TextEncoder().encode(message).length).toBeLessThanOrEqual(8192);
  const { results, hidden } = JSON.parse(message);
  expect({ blocks: results.map((item: { block: { key: string } }) => item.block.key), hidden })
    .toEqual({ blocks: ["b0", "b1"], hidden: 4 });
  const inspect = await f.ask({ action: "inspect" });
  expect(JSON.parse(inspect.content[0].text)).toEqual({ status: "not_checked", reason: "Нет схемы, карты или графа файлов.", results: [], hidden: 0 });
});

it("сверяет предложенную схему по наложению изменённых файлов своей копии", async () => {
  const source = { hostId: "host", path: "/fixture/main" };
  const sourceKey = projectSourceKey({ type: "local_path", ...source });
  const commit = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
  const query = vi.fn<CodeGraphToolSource["query"]>(async () => ({ ok: true, files: [{ from: "web/new.ts", to: "core.ts", line: 29 }] }));
  const f = await world("imperium-tester", "verify", "imperium-tester", {
    read: () => ({ bindingId: "binding", sourceKey, files: { builder: "file-test", commit, edges: [{ from: "core.ts", to: "web/known.ts", line: 3 }] } }),
    source: async () => source,
    workspace: async () => ({ hostId: "host", path: "/fixture/card", id: "env-scheme", projectId: "p1",
      heldBy: null, status: "ready", managed: true, isWorktree: true, workspaceProvisionType: "managed-worktree" }),
    changed: async () => ["root.ts", "web/new.ts"], schemeBasis: async () => ({ base: commit, paths: ["root.ts", "web/new.ts"], added: ["root.ts", "web/new.ts"] }),
    query, fileUsers: () => ({ files: [], scope: "file" }),
  });
  f.db.run("UPDATE execution_attempt SET host_id='host' WHERE id='a1'");
  const map = { overview: "Стенд", howTo: { build: null, run: null, install: null, check: null }, external: [], unread: [], parts: [
    { key: "web", title: "Веб", purpose: "Маршруты", paths: ["web/known.ts"], mainFiles: [], dependsOn: [], tests: [] },
    { key: "core", title: "Ядро", purpose: "Расчёт", paths: ["core.ts"], mainFiles: [], dependsOn: [], tests: [] },
  ] };
  f.db.run(`INSERT INTO project_map(project_id,source_run_id,binding_id,source_key,commit_sha,created_at,map_json)
    VALUES ('p1','c1','binding',?,?,1,?)`, [sourceKey, commit, JSON.stringify(map)]);
  const base = { blocks: [
    { key: "entry", title: "Вход", purpose: "Принимает", parts: ["web"] },
    { key: "logic", title: "Ядро", purpose: "Считает", parts: ["core"] },
  ], rules: [] };
  const proposed = { ...base, rules: [{ from: "entry", to: "logic", state: "forbidden", why: "Обход слоя" }] };
  f.db.run("UPDATE project_scheme_proposal SET base_json=?,scheme_json=?", [JSON.stringify(base), JSON.stringify(proposed)]);
  const reply = await f.ask({ action: "check" });
  expect(JSON.parse(reply.content[0].text)).toEqual({ status: "checked", hidden: 0, unchecked: { count: 1, paths: ["root.ts"] },
    results: [{ from: "entry", to: "logic", file: "web/new.ts", line: 29, reason: "forbidden" }],
  });
  expect(query.mock.calls.map(([, request]) => request)).toEqual([
    { builder: "file-test", cardPath: "/fixture/card", ask: { kind: "files", changedPaths: ["root.ts", "web/new.ts"] } },
  ]);
});

it("проверяет роль профиля попытки, даже если на карточке записан архитектор", async () => {
  const f = await world("imperium-architect", "work", "imperium-developer");
  expect((await f.ask({ action: "propose", changes: [change] })).isError).toBe(true);
});

it("архитектор с карточки обоснования создаёт предложение в стадии исполнения", async () => {
  const f = await world("imperium-architect", "verify");
  f.db.run("INSERT INTO task (id,campaign_id,project_id,title,phase,availability,created_at,updated_at,created_by) VALUES ('subject','c1','p1','Исполнение','review','runnable',1,1,'seed')");
  f.db.run(`INSERT INTO pipeline_card(task_id,campaign_id,stage_key,kind,round,created_at,updated_at,created_by)
    VALUES ('subject','c1','dev-build','work',1,1,1,'seed')`);
  f.db.run("UPDATE pipeline_run SET stage_key='dev-build' WHERE campaign_id='c1'");
  f.db.run("UPDATE pipeline_card SET stage_key='dev-build',subject_task_id='subject',step=-1 WHERE task_id='t1'");
  f.db.run("DELETE FROM project_scheme_proposal");
  expect((await f.ask({ action: "propose", changes: [change] })).isError).toBe(false);
  expect(f.db.get("SELECT json_extract(scheme_json,'$.blocks[0].title') AS title FROM project_scheme_proposal WHERE campaign_id='c1'"))
    .toEqual({ title: "Вход" });
  f.db.run("UPDATE pipeline_card SET round=2 WHERE task_id='subject'");
  expect((await f.ask({ action: "propose", changes: [change] })).isError).toBe(true);
});

it.each([
  ["imperium-developer", "work"], ["imperium-reviewer", "verify"], ["imperium-tester", "verify"], ["imperium-architect", "verify"],
])("отказывает в предложении роли %s (%s) и оставляет чтение", async (role, kind) => {
  const f = await world(role, kind);
  expect((await f.ask({ action: "propose", changes: [change] })).isError).toBe(true);
  expect((await f.ask({ action: "show" })).isError).toBe(false);
  const foreign = f.h.fake.controls.seedForeignThread({ projectId: "p1", originPluginId: null });
  expect((await f.ask({ action: "propose", changes: [change] }, foreign)).isError).toBe(true);
  expect(f.db.get("SELECT updated_at FROM project_scheme_proposal WHERE campaign_id='c1'")).toEqual({ updated_at: 1 });
});
