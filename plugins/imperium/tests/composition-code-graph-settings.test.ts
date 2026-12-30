import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { installTool, verifiedTool } from "../src/adapters/bb/code-graph/install.ts";
import { afterAll, afterEach, expect, it, vi } from "vitest";
import { createSnapshotLoader } from "../src/core/application/ops/snapshot.ts";
import { OPEN_LAYERS } from "./support/ops-kit.ts";
import { projectSourceKey } from "../src/adapters/bb/pipeline-files.ts";
import { queueGraph, beginGraphJob, finishGraphJob, nextGraphJob, saveGraph } from "../src/core/storage/code-graph.ts";
import { createUnitOfWork } from "../src/core/storage/unit-of-work.ts";
import { meta, owned, seedExecutor, sql, unloadAll } from "./support/adapter-bb-kit.ts";
import { disposeStorageHosts } from "./support/fake-storage-host.ts";
import { bbOfSource } from "./support/p3c-repo-facts.ts";
import { fakeSource } from "./support/projects-kit.ts";

afterEach(unloadAll);
afterAll(disposeStorageHosts);

async function world(machine: (method: string, input: unknown, options: unknown) => Promise<unknown>, deny?: "project.bind" | "campaign.view") {
  const repository = bbOfSource(fakeSource(), "fixture-node");
  const client = repository.hosts.experimental_client;
  repository.hosts.experimental_client = ((options: Parameters<typeof client>[0]) => {
    const transport = client(options);
    return { ...transport, call: async (method: string, ...args: unknown[]) => method.startsWith("codeGraph")
      ? machine(method, args[0], args[1]) : Reflect.apply(transport.call, transport, [method, ...args]) };
  }) as typeof client;
  const { h } = await owned(deny === undefined ? {} : { loadSnapshot: createSnapshotLoader({ profileLayers: () => ({
    layers: { ...OPEN_LAYERS, project: { allow: "all", deny: [{ action: deny, scope: { project: "p1" } }] } },
    invariantClass: "ordinary",
  }) }) }, { repo: repository });
  const db = sql(h);
  db.run(`INSERT INTO project_binding(id,project_id,node_id,bb_project_id,state,created_at,updated_at,created_by)
    VALUES ('b1','p1',?,'bb-map','active',1,1,'seed')`, [meta(h, "node_id")]);
  const uow = createUnitOfWork(db, () => null);
  const commit = "1111111111111111111111111111111111111111";
  const sourceKey = projectSourceKey({ type: "local_path", hostId: "host-own", path: "/srv/bb-map" });
  expect(uow.run(tx => {
    queueGraph(tx, "p1", commit, 10);
    const lease = beginGraphJob(tx, nextGraphJob(tx)!, { token: "lease-1", bindingId: "b1", sourceKey, commit })!;
    finishGraphJob(tx, lease);
  }).ok).toBe(true);
  return { db, h, uow, rpc: h.callRpc };
}

it("даёт инструмент новым тредам сразу после установки и забирает после выключения", async () => {
  let installed = false;
  const machine = vi.fn(async (method: string, _input: unknown, _options: unknown) => {
    if (method === "codeGraphState") return { supported: true, builders: [{ id: "graphicle", version: "fixture", installed }] };
    if (method === "codeGraphInstall") { installed = true; return { ok: true, version: "fixture" }; }
    return { ok: true, nodes: [{ id: "x", name: "Find", file: "src/find.go", line: null }], hidden: 2 };
  });
  const { h, rpc, uow } = await world(machine);
  const thread = () => h.fake.controls.seedForeignThread({ projectId: "bb-map", originPluginId: null });
  const selection = () => h.configure(thread(), "claude-code", { projectId: "bb-map" }).tools;
  expect(selection()).not.toContain("imperium_code_graph");
  expect(h.toolNames()).not.toContain("imperium_code_graph");
  expect(await rpc("projects.code_graph", { projectId: "p1", kind: "install", builderId: "graphicle", approved: true })).toMatchObject({ ok: true });
  expect(selection()).toContain("imperium_code_graph");
  const commit = "1111111111111111111111111111111111111111";
  expect(uow.run(tx => saveGraph(tx, "p1", "graphicle", { ok: true, commit, files: [], counts: { files: 1, symbols: 1, edges: 0 }, bytes: 42, ms: 1 }, 11)).ok).toBe(true);
  const reply = await h.callTool("imperium_code_graph", { ask: "callers", target: "Lookup" }, { threadId: thread(), projectId: "bb-map" });
  expect(JSON.parse(reply.content[0].text)).toEqual({ note: "Граф вызовов основной ветки.", results: [{ symbol: "Find", file: "src/find.go" }], hidden: 2 });
  expect(machine).toHaveBeenCalledWith("codeGraphQuery", { builder: "graphicle", projectId: "p1", ask: { kind: "callers", symbol: "Lookup" } },
    expect.objectContaining({ hostId: "host-own" }));
  expect(await rpc("projects.code_graph", { projectId: "p1", kind: "enable", builderId: "graphicle", enabled: false })).toMatchObject({ ok: true });
  expect(selection()).not.toContain("imperium_code_graph");
});

it("показывает коммит ответа машины при расхождении с готовым снимком базы", async () => {
  const { h, rpc, uow } = await world(async method => method === "codeGraphState"
    ? { supported: true, builders: [{ id: "graphicle", version: "fixture", installed: true }] }
    : { ok: true, commit: "2222222222222222222222222222222222222222", nodes: [{ id: "x", name: "Find", file: "src/find.go", line: null }], hidden: 0 });
  expect(uow.run(tx => saveGraph(tx, "p1", "graphicle", { ok: true, commit: "1111111111111111111111111111111111111111",
    files: [], counts: { files: 1, symbols: 1, edges: 0 }, bytes: 42, ms: 1 }, 11)).ok).toBe(true);
  expect(await rpc("projects.code_graph", { projectId: "p1" })).toMatchObject({ ok: true });
  const threadId = h.fake.controls.seedForeignThread({ projectId: "bb-map", originPluginId: null });
  const reply = await h.callTool("imperium_code_graph", { ask: "callers", target: "Lookup" }, { threadId, projectId: "bb-map" });
  expect(JSON.parse(reply.content[0].text)).toEqual({
    note: "Граф вызовов основной ветки, коммит 2222222222222222222222222222222222222222. Снимок в базе другой, свежесть ответа не подтверждена.",
    results: [{ symbol: "Find", file: "src/find.go" }], hidden: 0,
  });
});

it("первый сеанс после простоя сохраняет инструмент и строку до подтверждённого снятия построителя", async () => {
  let state: "installed" | "offline" | "uninstalled" = "installed";
  const machine = vi.fn(async () => {
    if (state === "offline") throw new Error("Временный отказ машины");
    return { supported: true, builders: [{ id: "graphicle", version: "fixture", installed: state === "installed" }] };
  });
  const { h, db, rpc } = await world(machine);
  const thread = seedExecutor({ h });
  db.run(`INSERT INTO pipeline_card(task_id,campaign_id,stage_key,kind,role,round,created_at,updated_at,created_by)
    VALUES ('t1','c1','dev-plan','work','imperium-lead',1,1,1,'seed')`);
  expect(await rpc("projects.code_graph", { projectId: "p1" })).toMatchObject({ ok: true });
  const now = Date.now();
  const clock = vi.spyOn(Date, "now").mockReturnValue(now + 31_000);
  const configure = () => h.configure(thread, "claude-code", { projectId: "bb-map", pluginId: "imperium" });
  try {
    state = "offline";
    expect(configure().tools).toContain("imperium_code_graph");
    expect(configure().instructions).toBe("О связях сначала спроси imperium_code_graph, вывод подтверди кодом.");
    await vi.waitFor(() => expect(machine).toHaveBeenCalledTimes(2));
    expect(configure().tools).toContain("imperium_code_graph");
    state = "uninstalled";
    clock.mockReturnValue(now + 62_000);
    expect(configure().tools).toContain("imperium_code_graph");
    await vi.waitFor(() => expect(configure().tools).not.toContain("imperium_code_graph"));
    expect(configure().instructions).toBeUndefined();
  } finally { clock.mockRestore(); }
});

it("RPC настроек требует права владельца и явное согласие, проверяет поддельный выпуск и ставит перестройку", async () => {
  const root = await mkdtemp(join(tmpdir(), "imperium-graph-rpc-"));
  const release = {
    id: "ast-bro" as const, version: "fixture", url: "https://github.com/acme/test/releases/download/v1/archive.zip",
    member: "program", archiveSha: "0eb3e36bfb24dcd9bb1d1bece1531216b59539a8fde17ee80224af0653c92aa3",
    binarySha: "1310ca2c8932dbd118668bd97442558a3e1f546b5e15c69699dfbd6024f548d8",
  };
  const download = vi.fn(async () => Buffer.from("archive"));
  const machine = vi.fn(async (method: string, input: unknown) => {
    if (method === "codeGraphState") return { supported: true, builders: [{
      id: "ast-bro", version: "fixture", installed: await verifiedTool(root, release) !== undefined,
    }] };
    expect(method).toBe("codeGraphInstall");
    expect(input).toEqual({ builder: "ast-bro", approved: true });
    return installTool(root, release, true, AbortSignal.timeout(1500), {
      platform: "darwin", arch: "arm64", download, extract: async () => Buffer.from("program"),
    });
  });
  try {
    const { db, rpc } = await world(machine);
    const input = { projectId: "p1", kind: "install", builderId: "ast-bro" };
    expect(await rpc("projects.code_graph", input)).toMatchObject({ ok: false, code: "invalid_input" });
    expect(await rpc("projects.code_graph", { ...input, approved: false })).toMatchObject({ ok: false, code: "invalid_input" });
    expect(machine).not.toHaveBeenCalled();
    expect(await rpc("projects.code_graph", { projectId: "p1" })).toMatchObject({ ok: true, value: {
      editable: true, builders: [{ id: "ast-bro", name: "ast-bro", license: "MIT", version: "fixture", state: "not_installed" }],
    } });
    expect(await rpc("projects.code_graph", { ...input, approved: true })).toMatchObject({ ok: true });
    expect(download).toHaveBeenCalledTimes(1);
    expect(await readFile(join(root, "bin", "ast-bro"), "utf8")).toBe("program");
    expect(await rpc("projects.code_graph", { projectId: "p1", kind: "enable", builderId: "ast-bro", enabled: false }))
      .toMatchObject({ ok: true, value: { builders: [{ enabled: false }] } });
    expect(await rpc("projects.code_graph", { projectId: "p1", kind: "enable", builderId: "ast-bro", enabled: true }))
      .toMatchObject({ ok: true, value: { builders: [{ enabled: true }] } });
    db.run("UPDATE code_graph_job SET pending=0 WHERE project_id='p1'");
    expect(await rpc("projects.code_graph", { projectId: "p1", kind: "rebuild", builderId: "ast-bro" }))
      .toMatchObject({ ok: true, value: { builders: [{ state: "queued" }] } });
    expect(db.get("SELECT force FROM code_graph_job WHERE project_id='p1'")).toEqual({ force: 1 });
    await expect(rpc("projects.code_graph", { ...input, approved: true }, { kind: "plugin" })).rejects.toThrow("transport_not_allowed");
    expect(machine.mock.calls.filter(([method]) => method === "codeGraphInstall")).toHaveLength(1);
    expect(download).toHaveBeenCalledTimes(1);
  } finally { await rm(root, { recursive: true, force: true }); }
});

it.each([
  { deny: "project.bind" as const, readCode: undefined, writeCode: "permission_denied" },
  { deny: "campaign.view" as const, readCode: "not_found", writeCode: "not_found" },
])("применяет те же права проекта, что настройки карты ($deny)", async ({ deny, readCode, writeCode }) => {
  const machine = vi.fn(async () => ({ supported: true, builders: [] }));
  const { rpc } = await world(machine, deny);
  const scope = { projectId: "p1" };
  const read = await rpc("projects.code_graph", scope);
  if (readCode === undefined) expect(read).toEqual({ ok: true, value: { editable: false, builders: [] } });
  else expect(read).toEqual({ ok: false, code: readCode });
  machine.mockClear();
  expect(await rpc("projects.code_graph", { ...scope, kind: "install", builderId: "ast-bro", approved: true }))
    .toEqual({ ok: false, code: writeCode });
  expect(machine).not.toHaveBeenCalled();
});

it("Перестроить проверяет вернувшийся путь до истечения паузы и ставит один новый пуск", async () => {
  const { db, rpc } = await world(async () => ({ supported: true, builders: [{ id: "graphicle", version: "fixture", installed: true }] }));
  db.run("UPDATE code_graph_job SET source_gone=1,source_check_after=9000000000000 WHERE project_id='p1'");
  expect(await rpc("projects.code_graph", { projectId: "p1", kind: "rebuild", builderId: "graphicle" })).toMatchObject({ ok: true });
  expect(db.get("SELECT source_gone,pending,force FROM code_graph_job WHERE project_id='p1'"))
    .toEqual({ source_gone: 0, pending: 1, force: 1 });
});
