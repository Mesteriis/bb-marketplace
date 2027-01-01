import { afterEach, expect, it, vi } from "vitest";
import { createCodeGraphToolSource, registerCodeGraphTool, type CodeGraphToolPorts } from "../src/adapters/bb/code-graph-tool.ts";
import { registerAgentConfiguration } from "../src/adapters/bb/agent-config.ts";
import { projectSourceKey } from "../src/adapters/bb/pipeline-files.ts";
import { createThreadsAdapter } from "../src/adapters/bb/threads.ts";
import { imperiumParts } from "../src/composition/root.ts";
import { createMapGraphCache } from "../src/core/application/project-map-graph.ts";
import { focusedFileEdges, type FileFocus } from "../src/core/domain/code-graph.ts";
import { developmentPipeline } from "../src/core/orchestration/pipeline/builtin-development.ts";
import { existingProjectPipeline } from "../src/core/orchestration/pipeline/builtin-existing-project.ts";
import type { SqlReader } from "../src/core/storage/sql-port.ts";
import { meta, owned, seedExecutor, sql, unloadAll } from "./support/adapter-bb-kit.ts";

const TOOL = "imperium_code_graph";
const SOURCE = { hostId: "host", path: "/fixture/main" };
const COPY = { hostId: "host", path: "/fixture/card" };
const edges = [{ from: "api/routes.go", to: "devices/package.go", line: 4 }];
afterEach(unloadAll);

async function fixture(stored = false, threadPlace = { projectId: "p1", environmentId: "env-card" }) {
  const calls = vi.fn<CodeGraphToolPorts["query"]>(async (_host, request) => request.ask.kind === "files"
    ? { ok: true, files: [{ from: "new.ts", to: "added.ts", line: 1 }] }
    : { ok: true, symbols: [{ symbol: "Find", file: "devices/store.go" }], hidden: 0 });
  const locate = vi.fn<CodeGraphToolPorts["workspace"]>(async (threadId) => ({ ...COPY, id: "env-card", projectId: "p1",
    heldBy: `thread:${threadId}`, status: "ready", managed: true, isWorktree: true, workspaceProvisionType: "managed-worktree" }));
  const source = vi.fn(async () => SOURCE);
  const changed = vi.fn(async () => ["devices/store.go", "new.ts", "added.ts"]);
  const users = vi.fn<CodeGraphToolPorts["fileUsers"]>(() => ({ files: [{ path: "api/routes.go", depth: 1 }], scope: "package" }));
  const ports: CodeGraphToolPorts = {
    read: () => ({ files: { builder: "file-test", edges, commit: "a".repeat(40) }, symbols: { builder: "symbol-test", commit: "a".repeat(40) } }),
    query: calls, workspace: locate, source, changed, fileUsers: users,
  };
  const cache = createMapGraphCache();
  const readCached = vi.fn((reader: SqlReader, projectId: string) => cache.read(reader, projectId)?.graph);
  const graph = stored ? createCodeGraphToolSource({ ...ports, enabled: () => ({ files: "file-test", symbols: "symbol-test" }) }, readCached) : ports;
  const t = await owned({ participants: [...imperiumParts.participants.filter(part => part.section !== "transports"), {
    section: "graph-test", publicTransports: context => {
      const active = context.registerOptional("codeGraph", () => registerCodeGraphTool(context, createThreadsAdapter(context.bb.sdk), graph));
      registerAgentConfiguration(context, { idea: false, classify: false, ...(active ? { codeGraph: graph } : {}) });
    },
  }] }, { getThread: async read => {
    const row = await read();
    return "originPluginId" in row && row.originPluginId === "imperium" ? { ...row, ...threadPlace } : row;
  } });
  const db = sql(t.h);
  db.run("INSERT INTO project_binding(id,project_id,node_id,bb_project_id,state,created_at,updated_at,created_by) VALUES ('binding','p1',?,?,'active',1,1,'seed')", [meta(t.h, "node_id"), threadPlace.projectId]);
  if (stored) {
    db.run("INSERT INTO code_graph_job(project_id,target_commit,queued_at,pending,binding_id,source_key,event_no) VALUES ('p1',?,1,0,'binding',?,1)",
      ["a".repeat(40), projectSourceKey({ type: "local_path", ...SOURCE })]);
    db.run("INSERT INTO code_graph(project_id,builder,commit_sha,updated_at,success_at,payload_json,revision) VALUES ('p1','file-test',?,1,1,?,1)",
      ["a".repeat(40), JSON.stringify({ files: edges, counts: { files: 2, symbols: 0, edges: 1 }, bytes: 100, ms: 1 })]);
  }
  const thread = t.h.fake.controls.seedForeignThread({ projectId: "p1", originPluginId: null });
  const ask = (body: object, threadId = thread, projectId = "p1") => t.h.callTool(TOOL, body, { threadId, projectId });
  return { ...t, ask, thread, calls, locate, source, changed, users, ports, cache, readCached };
}

function graphCard(f: Awaited<ReturnType<typeof fixture>>): string {
  const thread = seedExecutor(f);
  sql(f.h).run("UPDATE execution_attempt SET host_id='host' WHERE id='a1'");
  return thread;
}

it("обычный тред читает свой граф и сообщает, что поиск Go идёт по пакету", async () => {
  const f = await fixture();
  const reply = await f.ask({ ask: "used_by", target: "devices/store.go", depth: 2 });
  expect(JSON.parse(reply.content[0].text)).toEqual({ scope: "package", note: "Связи Go показаны по пакету.", results: ["api/routes.go"], hidden: 0 });
  expect(f.users).toHaveBeenCalledExactlyOnceWith(edges, "devices/store.go", 2);
  expect(f.locate).not.toHaveBeenCalled();
});

it("карточка спрашивает файлы своей копии, а вызовы графа основной ветки", async () => {
  const f = await fixture();
  const card = graphCard(f);
  await f.ask({ ask: "depends_on", target: "new.ts" }, card);
  const reply = await f.ask({ ask: "callers", target: "pkg.Find" }, card);
  expect(f.calls.mock.calls.map(([host, request]) => [host, request])).toEqual([
    ["host", { builder: "file-test", cardPath: "/fixture/card", ask: { kind: "files", changedPaths: ["devices/store.go", "new.ts", "added.ts"] } }],
    ["host", { builder: "symbol-test", projectId: "p1", ask: { kind: "callers", symbol: "pkg.Find" } }],
  ]);
  expect(JSON.parse(reply.content[0].text).note).toBe("Граф вызовов основной ветки. Затронутые файлы изменены в копии карточки.");
});

it.each([
  { ask: "used_by", target: "../secret" }, { ask: "used_by", target: "/etc/passwd" }, { ask: "used_by", target: "C:\\private" },
  { ask: "impact", target: "--help" }, { ask: "calls", target: 'a"b' }, { ask: "calls", target: "$(id)" },
  { ask: "calls", target: "fn\nhelp" }, { ask: "path", target: "file.go", to: "../private" },
  { ask: "path", target: "foo", to: "/etc/passwd" },
  { ask: "calls", target: "foo", projectId: "foreign" },
])("отклоняет запрос до обращения к машине: %j", async body => {
  const f = await fixture();
  expect((await f.ask(body)).isError).toBe(true);
  expect(f.calls).not.toHaveBeenCalled();
  expect(f.locate).not.toHaveBeenCalled();
});

it("отклоняет подмену проекта и тред чужого проекта", async () => {
  const f = await fixture();
  expect((await f.ask({ ask: "calls", target: "foo" }, f.thread, "foreign")).isError).toBe(true);
  const foreign = f.h.fake.controls.seedForeignThread({ projectId: "foreign", originPluginId: null });
  expect((await f.ask({ ask: "calls", target: "foo" }, foreign, "foreign")).isError).toBe(true);
  expect(f.calls).not.toHaveBeenCalled();
});

it("ограничивает ответ 8192 байтами и считает скрытые строки", async () => {
  const f = await fixture();
  f.calls.mockResolvedValueOnce({ ok: true, symbols: Array.from({ length: 20 }, () => ({ symbol: "Я".repeat(500), file: "devices/store.go" })), hidden: 4 });
  const reply = await f.ask({ ask: "calls", target: "foo" });
  const text = reply.content[0].text as string;
  expect(Buffer.byteLength(text)).toBeLessThanOrEqual(8192);
  expect(JSON.parse(text).hidden).toBe(17);
});

it("подключает настоящее чтение графа и поиск Go по пакету, для копии берёт новые рёбра", async () => {
  const f = await fixture(true);
  const old = await f.ask({ ask: "used_by", target: "devices/store.go" });
  expect(JSON.parse(old.content[0].text)).toEqual({ scope: "package", note: "Связи Go показаны по пакету.",
    results: ["api/routes.go"], hidden: 0 });
  const card = graphCard(f);
  const fresh = await f.ask({ ask: "impact", target: "added.ts" }, card);
  expect(JSON.parse(fresh.content[0].text)).toEqual({ scope: "file", note: "Граф функций недоступен. Последствия показаны по файлам.", results: [
    { kind: "file", value: "added.ts" }, { kind: "file", value: "new.ts" },
  ], hidden: 0 });
  const empty = await f.ask({ ask: "used_by", target: "api/routes.go" });
  expect(JSON.parse(empty.content[0].text).results).toEqual([]);
  sql(f.h).run("DELETE FROM code_graph");
  expect(await f.ask({ ask: "used_by", target: "api/routes.go" })).toEqual({
    isError: true, content: [{ type: "text", text: "Граф ещё не построен." }],
  });
});

it("выдаёт инструкцию роли карточки только при включённом построителе", async () => {
  const f = await fixture();
  const thread = graphCard(f);
  sql(f.h).run(`INSERT INTO pipeline_card(task_id,campaign_id,stage_key,kind,role,round,created_at,updated_at,created_by)
    VALUES ('t1','c1','build','work','imperium-developer',1,1,1,'test')`);
  const configure = () => f.h.configure(thread, "claude-code", { projectId: "p1", pluginId: "imperium" });
  expect(configure().tools).toContain(TOOL);
  expect(configure().instructions).toBe("О связях сначала спроси imperium_code_graph, вывод подтверди кодом.");
  expect(f.h.configure(f.thread, "claude-code", { projectId: "p1" }).tools).toEqual([TOOL]);
  vi.spyOn(f.ports, "read").mockReturnValue({});
  expect(configure().tools).not.toContain(TOOL);
  expect(configure().instructions).toBeUndefined();
});

it("отказывает после перепривязки до завершения чтения", async () => {
  const f = await fixture();
  f.calls.mockImplementationOnce(async () => {
    sql(f.h).run("UPDATE project_binding SET state='inactive',rev=rev+1 WHERE id='binding'");
    return { ok: true, symbols: [{ symbol: "Find", file: "devices/store.go" }], hidden: 0 };
  });
  expect(await f.ask({ ask: "calls", target: "Find" })).toEqual({
    isError: true, content: [{ type: "text", text: "Граф недоступен для этого треда." }],
  });
});

it("не спрашивает старый граф вызовов, ожидающий удаления после перепривязки", async () => {
  const f = await fixture(true);
  sql(f.h).run("UPDATE code_graph_job SET needs_forget=1 WHERE project_id='p1'");
  expect(await f.ask({ ask: "calls", target: "Find" })).toEqual({
    isError: true, content: [{ type: "text", text: "Граф ещё не построен." }],
  });
  expect(f.calls).not.toHaveBeenCalled();
});

it("не наследует копию карточки в её ответвлении", async () => {
  const f = await fixture();
  const card = graphCard(f);
  const fork = f.h.fake.controls.seedForeignThread({ projectId: "p1", originPluginId: null, sourceThreadId: card });
  expect((await f.ask({ ask: "used_by", target: "devices/store.go" }, fork)).isError).toBe(true);
  expect(f.locate).not.toHaveBeenCalled();
});

it("дополняет последствия частями карты и тестами, читая граф из кэша справки", async () => {
  const f = await fixture(true);
  const map = { overview: "Проект", parts: [
    { key: "devices", title: "Устройства", purpose: "Учёт", paths: ["devices/store.go"], mainFiles: ["devices/store.go"], dependsOn: [], tests: ["tests/devices_test.go"] },
    { key: "api", title: "API", purpose: "Маршруты", paths: ["api/routes.go"], mainFiles: ["api/routes.go"], dependsOn: ["devices"], tests: ["tests/api_test.go"] },
  ], howTo: { build: null, run: null, check: null, install: null }, external: [], unread: [] };
  const db = sql(f.h);
  db.run(`INSERT INTO project_map(project_id,source_run_id,binding_id,source_key,commit_sha,created_at,map_json)
    VALUES ('p1','c1','binding',?,?,1,?)`, [projectSourceKey({ type: "local_path", ...SOURCE }), "a".repeat(40), JSON.stringify(map)]);
  const prepared = f.cache.prepare(db, { projectId: "p1", taskId: "t1", runId: "c1", round: 1,
    bindingId: "binding", role: "imperium-developer", text: "Маршруты" });
  expect(prepared?.graph.bindingId).toBe("binding");
  const reply = await f.ask({ ask: "impact", target: "devices/store.go" });
  expect(f.readCached).toHaveBeenCalledTimes(1);
  expect(f.readCached.mock.results[0]?.value).toBe(prepared?.graph);
  expect(JSON.parse(reply.content[0].text)).toEqual({ scope: "package", note: "Связи Go показаны по пакету. Граф функций недоступен. Последствия показаны по файлам.", results: [
    { kind: "part", value: "devices" }, { kind: "part", value: "api" },
    { kind: "file", value: "devices/store.go" }, { kind: "file", value: "api/routes.go" },
    { kind: "test", value: "tests/devices_test.go" }, { kind: "test", value: "tests/api_test.go" },
  ], hidden: 0 });
});

it("находит цепочку файлов в локальном графе", async () => {
  const f = await fixture(true);
  const reply = await f.ask({ ask: "path", target: "api/routes.go", to: "devices/package.go" });
  expect(JSON.parse(reply.content[0].text)).toEqual({ results: ["api/routes.go", "devices/package.go"], hidden: 0 });
  expect(f.calls).not.toHaveBeenCalled();
});

it("показывает связь второго построителя, даже если первый вернул пустой граф", async () => {
  const f = await fixture(true);
  const db = sql(f.h);
  db.run("UPDATE code_graph SET revision=2,payload_json=? WHERE builder='file-test'", [JSON.stringify({ files: [] })]);
  db.run(`INSERT INTO code_graph(project_id,builder,commit_sha,updated_at,success_at,payload_json,revision)
    SELECT project_id,'symbol-test',commit_sha,2,2,?,3 FROM code_graph WHERE builder='file-test'`,
  [JSON.stringify({ files: [{ from: "src/other.ts", to: "src/target.ts", line: 2 }] })]);
  const reply = await f.ask({ ask: "used_by", target: "src/target.ts" });
  expect(JSON.parse(reply.content[0].text)).toEqual({ scope: "file", results: ["src/other.ts"], hidden: 0 });
});

it("копия заменяет связи изменённых файлов и сохраняет связи неизменённых из общего графа", async () => {
  const f = await fixture(true);
  const thread = graphCard(f);
  sql(f.h).run("UPDATE code_graph SET revision=2,payload_json=? WHERE builder='file-test'", [JSON.stringify({ files: [
    { from: "src/edited.ts", to: "src/target.ts", line: 1 }, { from: "src/unchanged.ts", to: "src/target.ts", line: 2 },
  ] })]);
  f.changed.mockResolvedValue(["src/edited.ts", "src/new.ts"]);
  f.calls.mockResolvedValueOnce({ ok: true, files: [
    { from: "src/new.ts", to: "src/target.ts", line: 3 }, { from: "src/only-live.ts", to: "src/target.ts", line: 4 },
  ] });
  const reply = await f.ask({ ask: "used_by", target: "src/target.ts" }, thread);
  expect(JSON.parse(reply.content[0].text)).toEqual({ scope: "file", results: ["src/new.ts", "src/unchanged.ts"], hidden: 0 });
  expect(f.changed).toHaveBeenCalledWith(expect.objectContaining({ campaign: "c1" }), SOURCE, expect.objectContaining(COPY),
    "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", expect.any(AbortSignal));
});

it("обходит общий граф и рёбра копии одной цепочкой до заданной глубины", async () => {
  const f = await fixture(true);
  const thread = graphCard(f);
  const db = sql(f.h);
  db.run("UPDATE code_graph SET revision=2,payload_json=? WHERE builder='file-test'", [JSON.stringify({ files: [] })]);
  db.run(`INSERT INTO code_graph(project_id,builder,commit_sha,updated_at,success_at,payload_json,revision)
    SELECT project_id,'symbol-test',commit_sha,2,2,?,3 FROM code_graph WHERE builder='file-test'`,
  [JSON.stringify({ files: [{ from: "a.ts", to: "b.ts", line: 1 }] })]);
  const live = [{ from: "c.ts", to: "a.ts", line: 2 }, { from: "d.ts", to: "c.ts", line: 3 },
    { from: "other.ts", to: "unrelated.ts", line: 1 }];
  f.changed.mockResolvedValue(["c.ts", "d.ts", "other.ts"]);
  f.calls.mockImplementation(async (_host, { ask }) => ask.kind === "files"
    ? { ok: true, files: "focus" in ask ? focusedFileEdges(live, ask as typeof ask & FileFocus) : live, hidden: 0 }
    : { ok: false, code: "unsupported" });
  const result = await f.ask({ ask: "used_by", target: "b.ts", depth: 2 }, thread);
  expect(JSON.parse(result.content[0].text)).toEqual({ scope: "file", results: ["a.ts", "c.ts"], hidden: 0 });
  expect(f.calls).toHaveBeenCalledExactlyOnceWith("host", {
    builder: "file-test", cardPath: "/fixture/card", ask: { kind: "files", changedPaths: ["c.ts", "d.ts", "other.ts"] },
  }, expect.any(AbortSignal));
});

it("называет коммит прежнего графа файлов и графа вызовов", async () => {
  const f = await fixture(true);
  const db = sql(f.h);
  db.run(`INSERT INTO code_graph(project_id,builder,commit_sha,updated_at,success_at,payload_json,revision)
    SELECT project_id,'symbol-test',commit_sha,updated_at,success_at,payload_json,2 FROM code_graph WHERE builder='file-test'`);
  const current = await f.ask({ ask: "used_by", target: "devices/store.go" });
  expect(JSON.parse(current.content[0].text).note).toBe("Связи Go показаны по пакету.");
  db.run("UPDATE code_graph_job SET target_commit=? WHERE project_id='p1'", ["b".repeat(40)]);
  const files = await f.ask({ ask: "used_by", target: "devices/store.go" });
  const symbols = await f.ask({ ask: "calls", target: "Find" });
  expect(JSON.parse(files.content[0].text).note).toBe("Связи Go показаны по пакету. Граф файлов устарел, коммит aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.");
  expect(JSON.parse(symbols.content[0].text).note).toBe("Граф вызовов основной ветки устарел, коммит aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.");
});

it("прекращает ожидание через 15 секунд и отменяет запрос машине", async () => {
  const f = await fixture();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    let entered!: () => void;
    const running = new Promise<void>(resolve => { entered = resolve; });
    let machineSignal: AbortSignal | undefined;
    f.calls.mockImplementationOnce(async (_host, _request, signal) => {
      machineSignal = signal;
      entered();
      return new Promise(() => {});
    });
    const answer = f.ask({ ask: "calls", target: "Find" });
    await running;
    await vi.advanceTimersByTimeAsync(15_000);
    expect(await answer).toEqual({ isError: true, content: [{ type: "text", text: "Граф не ответил за 15 секунд." }] });
    expect(machineSignal?.aborted).toBe(true);
  } finally { vi.useRealTimers(); }
});


it.each([
  ["запомненное окружение совпало", "env_n4sw7dc7aa", false],
  ["хост назвал окружение треда", null, false],
  ["запомнено другое окружение", "env-other", true],
] as const)("сверяет heldBy из BB 0.52.0: %s", async (_case, remembered, error) => {
  const f = await fixture(false, { projectId: "proj_2nef2rhmfu", environmentId: "env_n4sw7dc7aa" });
  const thread = graphCard(f);
  const db = sql(f.h);
  db.run("UPDATE execution_attempt SET host_id='host_dw7x9zjrjd' WHERE id='a1'");
  if (remembered !== null) db.run("INSERT INTO meta(key,value,created_at,updated_at,created_by) VALUES (?,?,1,1,'seed')",
    [`pipeline:env:${thread}`, remembered]);
  f.source.mockResolvedValue({ hostId: "host_dw7x9zjrjd", path: "/fixture/main" });
  f.locate.mockResolvedValue({ id: "env_n4sw7dc7aa", projectId: "proj_2nef2rhmfu", hostId: "host_dw7x9zjrjd", path: "/fixture/card",
    status: "ready", managed: true, isWorktree: true, workspaceProvisionType: "managed-worktree", heldBy: null });
  const reply = await f.ask({ ask: "depends_on", target: "new.ts" }, thread, "proj_2nef2rhmfu");
  expect(reply.isError).toBe(error);
  if (error) expect(f.calls).not.toHaveBeenCalled();
  else expect(JSON.parse(reply.content[0].text)).toEqual({ scope: "file", results: ["added.ts"], hidden: 0 });
});

it.each([{ id: "env-other" }, { heldBy: "thread:thr_other" }, { path: "/fixture/main" }, { projectId: "p2" }, { hostId: "other-host" }])(
  "отказывает копии другой попытки или проекта: %j", async wrong => {
    const f = await fixture();
    const thread = graphCard(f);
    f.locate.mockImplementationOnce(async () => ({ ...COPY, id: "env-card", projectId: "p1", heldBy: `thread:${thread}`,
      status: "ready", managed: true, isWorktree: true, workspaceProvisionType: "managed-worktree", ...wrong }));
    expect(await f.ask({ ask: "depends_on", target: "new.ts" }, thread)).toEqual({
      isError: true, content: [{ type: "text", text: "Граф недоступен для этого треда." }],
    });
    expect(f.calls).not.toHaveBeenCalled();
  },
);

it.each(["архив", "смена источника"])("после ответа машины учитывает %s", async event => {
  const f = await fixture();
  f.calls.mockImplementationOnce(async () => {
    if (event === "архив") f.h.fake.controls.archiveThread(f.thread);
    else f.source.mockResolvedValue({ hostId: "host", path: "/fixture/new-main" });
    return { ok: true, symbols: [{ symbol: "Find", file: "devices/store.go" }], hidden: 0 };
  });
  expect(await f.ask({ ask: "calls", target: "Find" })).toEqual({
    isError: true, content: [{ type: "text", text: "Граф недоступен для этого треда." }],
  });
});

it("объясняет, почему карта с другим источником не дополняет impact", async () => {
  const f = await fixture(true);
  const body = { overview: "Проект", parts: [
    { key: "api", title: "API", purpose: "Маршруты", paths: ["api/routes.go"], mainFiles: ["api/routes.go"], dependsOn: [], tests: ["tests/api_test.go"] },
  ], howTo: { build: null, run: null, check: null, install: null }, external: [], unread: [] };
  sql(f.h).run(`INSERT INTO project_map(project_id,source_run_id,binding_id,source_key,commit_sha,created_at,map_json)
    VALUES ('p1','c1','binding',?,?,1,?)`, ["d".repeat(64), "a".repeat(40), JSON.stringify(body)]);
  const reply = await f.ask({ ask: "impact", target: "devices/store.go" });
  expect(JSON.parse(reply.content[0].text)).toEqual({ scope: "package",
    note: "Связи Go показаны по пакету. Карта пропущена: привязка или источник отличаются от графа. Граф функций недоступен. Последствия показаны по файлам.",
    results: [{ kind: "file", value: "devices/store.go" }, { kind: "file", value: "api/routes.go" }], hidden: 0 });
});

it.each([
  ["dev-architecture", "work", "development"], ["dev-plan", "work", "development"],
  ["dev-build", "work", "development"], ["dev-requirements", "verify", "development"],
  ["ex-read", "work", "existing-project"], ["renamed-design", "work", "development"],
])(
  "добавляет строку по стадии %s (%s), когда роли нет", async (stage, kind, pipeline) => {
    const f = await fixture();
    const thread = graphCard(f);
    const db = sql(f.h);
    const introduction = pipeline === "existing-project";
    const build = introduction ? existingProjectPipeline : developmentPipeline;
    const { definition } = build(family => ({ provider_id: "fixture", model_id: family }));
    const pinned = { ...definition, stages: definition.stages.map(item => stage === "renamed-design" && item.key === "dev-architecture"
      ? { ...item, key: "renamed-design" } : item) };
    db.run(`INSERT INTO pipeline (id,name,state,head_version,created_at,updated_at,created_by)
      VALUES (?,?,'active',2,1,1,'seed')`, [pipeline, "Конвейер теста"]);
    db.run(`INSERT INTO pipeline_version (pipeline_id,version,body_json,created_at,updated_at,created_by)
      VALUES (?,1,?,1,1,'seed'),(?,2,?,1,1,'seed')`, [pipeline, JSON.stringify(pinned), pipeline, JSON.stringify(definition)]);
    db.run(`INSERT INTO pipeline_run (campaign_id,pipeline_id,version,branch,state,stage_key,created_at,updated_at,created_by)
      VALUES ('c1',?,1,'imperium/c1','running',?,1,1,'seed')`, [pipeline, stage]);
    if (introduction) db.run(`INSERT INTO meta (key,value,created_at,updated_at,created_by)
      VALUES ('pipeline:introduction:c1',?,1,1,'seed')`, [JSON.stringify({
      bindingId: "binding", commit: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", map: true, review: false,
    })]);
    db.run(`INSERT INTO pipeline_card(task_id,campaign_id,stage_key,kind,role,round,created_at,updated_at,created_by)
      VALUES ('t1','c1',?,?,NULL,1,1,1,'test')`, [stage, kind]);
    const configure = () => f.h.configure(thread, "claude-code", { projectId: "p1", pluginId: "imperium" });
    expect(configure().instructions).toBe("О связях сначала спроси imperium_code_graph, вывод подтверди кодом.");
    vi.spyOn(f.ports, "read").mockReturnValue({});
    expect(configure()).toEqual({ tools: ["imperium_task_transition", "imperium_result_report"], skills: [] });
  },
);

it("зависимости Go идут от конкретного теста и не берут соседние файлы пакета", async () => {
  const f = await fixture(true);
  const card = graphCard(f);
  f.changed.mockResolvedValue(["api/routes_test.go"]);
  f.calls.mockResolvedValueOnce({ ok: true, files: [
    { from: "api/routes_test.go", to: "checks/helpers.go", line: 2 },
    { from: "api/routes.go", to: "devices/package.go", line: 5 },
  ] });
  const reply = await f.ask({ ask: "depends_on", target: "api/routes_test.go" }, card);
  expect(JSON.parse(reply.content[0].text)).toEqual({ scope: "file", results: ["checks/helpers.go"], hidden: 0 });
});

it("путь Go явно отмечает переход между файлами пакета", async () => {
  const f = await fixture(true);
  const card = graphCard(f);
  f.calls.mockResolvedValueOnce({ ok: true, files: [
    { from: "api/routes.go", to: "devices/package.go", line: 2 },
    { from: "devices/store.go", to: "db/client.go", line: 5 },
  ] });
  const reply = await f.ask({ ask: "path", target: "api/routes.go", to: "db/client.go", depth: 3 }, card);
  expect(JSON.parse(reply.content[0].text)).toEqual({ scope: "package", note: "Связи Go показаны по пакету.",
    results: ["api/routes.go", "devices/package.go", { file: "devices/store.go", scope: "package" }, "db/client.go"], hidden: 0 });
  expect(f.calls.mock.calls[0]?.[1]).toEqual({ builder: "file-test", cardPath: "/fixture/card",
    ask: { kind: "files", changedPaths: ["devices/store.go", "new.ts", "added.ts"] } });
});

it("показывает имена с кириллицей, апострофом, долларом и пробелом и считает скрытую связь", async () => {
  const f = await fixture(true);
  const card = graphCard(f);
  f.changed.mockResolvedValue(["src/мой '$ файл.ts", "src/target.ts", "src/unrelated.ts"]);
  f.calls.mockResolvedValueOnce({ ok: true, files: [
    { from: "src/мой '$ файл.ts", to: "src/target.ts", line: 2 },
    { from: "/secret/path.ts", to: "src/target.ts", line: 5 },
    { from: "/secret/other.ts", to: "src/unrelated.ts", line: 6 },
  ] });
  const reply = await f.ask({ ask: "used_by", target: "src/target.ts", depth: 2 }, card);
  expect(JSON.parse(reply.content[0].text)).toEqual({ scope: "file", results: ["src/мой '$ файл.ts"], hidden: 1 });
  expect(f.calls.mock.calls[0]?.[1]).toEqual({ builder: "file-test", cardPath: "/fixture/card",
    ask: { kind: "files", changedPaths: ["src/мой '$ файл.ts", "src/target.ts", "src/unrelated.ts"] } });
});

it("impact без графа функций находит файл по имени и распознаёт тест без карты", async () => {
  const f = await fixture(true);
  const db = sql(f.h);
  db.run("UPDATE code_graph SET updated_at=2,revision=2,payload_json=? WHERE builder='file-test'", [JSON.stringify({
    files: [{ from: "spec/test_routes.py", to: "src/Find.py", line: 2 }], counts: { files: 2, symbols: 0, edges: 1 }, bytes: 100, ms: 1,
  })]);
  const reply = await f.ask({ ask: "impact", target: "Find" });
  expect(JSON.parse(reply.content[0].text)).toEqual({ scope: "file", note: "Граф функций недоступен. Последствия показаны по файлам.",
    results: [{ kind: "file", value: "src/Find.py" }, { kind: "file", value: "spec/test_routes.py" }, { kind: "test", value: "spec/test_routes.py" }], hidden: 0 });
});

it.each([["env-card", false], ["env-other", true]] as const)("user-копия доступна только по служебной записи %s", async (saved, denied) => {
  const f = await fixture();
  const thread = graphCard(f);
  sql(f.h).run("INSERT INTO meta(key,value,created_at,updated_at,created_by) VALUES ('toolset-copy:fixture',?,1,1,'seed')",
    [JSON.stringify({ name: "fixture", projectId: "p1", hostId: COPY.hostId, touched: 1, environmentId: saved })]);
  f.locate.mockResolvedValue({ ...COPY, id: "env-card", projectId: "p1", heldBy: "user", status: "ready",
    managed: true, isWorktree: true, workspaceProvisionType: "managed-worktree" });
  const reply = await f.ask({ ask: "depends_on", target: "new.ts" }, thread);
  expect(reply.isError).toBe(denied);
  if (!denied) expect(JSON.parse(reply.content[0].text)).toEqual({ scope: "file", results: ["added.ts"], hidden: 0 });
});
