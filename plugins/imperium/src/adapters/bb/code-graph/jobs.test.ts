import { expect, it, vi } from "vitest";
import { createTestStorage } from "../../../../tests/support/sqlite-port.ts";
import { saveProjectMap } from "../../../core/storage/project-map.ts";
import { queueGraph, readGraph } from "../../../core/storage/code-graph.ts";
import { runMigrations } from "../../../core/storage/migrate.ts";
import { MIGRATION_DEFS } from "../../../core/storage/migrations/index.ts";
import { createUnitOfWork } from "../../../core/storage/unit-of-work.ts";
import { projectSourceKey } from "../pipeline-files.ts";
import type { TransportsContext } from "../imperium-start.ts";
import { graphJobsOnMachine } from "./jobs.ts";

it.each([
  { disabled: false, builders: ["ast-bro", "graphicle"], verifications: 3, states: [["ast-bro", false, null], ["graphicle", true, "bad_output"]] },
  { disabled: true, builders: ["ast-bro"], verifications: 2, states: [["ast-bro", false, null]] },
])("возобновляет работу на машине проекта, выключенный построитель не запускает (выключен: $disabled)", async ({ disabled, builders, verifications, states }) => {
  const db = createTestStorage();
  const controller = new AbortController();
  const commit = "b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1";
  try {
    expect(runMigrations({ holdBreaking: false, port: db.port, host: db.host, defs: MIGRATION_DEFS, now: () => 1 }).ok).toBe(true);
    const uow = createUnitOfWork(db.port, () => null);
    expect(uow.run(tx => {
      tx.run("INSERT INTO project (id,name,created_at,updated_at,created_by) VALUES ('p','Стенд',1,1,'seed')");
      tx.run("INSERT INTO project_binding (id,project_id,node_id,bb_project_id,state,created_at,updated_at,created_by) VALUES ('binding','p','n','bb','active',1,1,'seed')");
      if (disabled) tx.run("INSERT INTO meta (key,value,created_at,updated_at,created_by) VALUES (?, 'off', 1, 1, 'seed')",
        ['code-graph:disabled:["mac","graphicle"]']);
      queueGraph(tx, "p", null, 1);
      tx.run("UPDATE code_graph_job SET lease='interrupted', pending=0 WHERE project_id='p'");
    }).ok).toBe(true);
    const branches = vi.fn(async () => ({ defaultBranch: "trunk" }));
    const call = vi.fn(async (method: string, input: { builder?: string }, _options: unknown) => {
      if (method === "tidyAttemptHead") return { ok: true, head: commit };
      if (method === "codeGraphBuild" && input.builder === "ast-bro") return {
        ok: true, commit, files: [{ from: "b.ts", to: "a.ts", line: 2 }],
        counts: { files: 2, symbols: 0, edges: 1 }, bytes: 42, ms: 5,
      };
      return { ok: false, code: "bad_output", detail: "Сбой построителя" };
    });
    const bb = { sdk: { projects: { get: async () => ({ id: "bb", sources: [
      { type: "local_path", hostId: "other", path: "/other" },
      { type: "local_path", hostId: "mac", path: "/trunk path", isDefault: true },
    ] }), branches } }, hosts: { experimental_client: () => ({ call }) } };
    const context = { bb, nodeId: "n", storage: { uow }, clock: { now: () => 10 } } as unknown as TransportsContext;
    await graphJobsOnMachine(context, () => "lease-1", controller.signal).tick();
    expect(branches).toHaveBeenCalledWith({ projectId: "bb", hostId: "mac", limit: 1, signal: expect.any(AbortSignal) });
    expect(call.mock.calls.filter(([method]) => method === "tidyAttemptHead")).toEqual(Array.from({ length: verifications }, () =>
      ["tidyAttemptHead", { repository: "/trunk path", request: "code-graph", branch: "trunk" }, expect.objectContaining({ hostId: "mac" })]));
    expect(call.mock.calls.filter(([method]) => method === "codeGraphBuild").map(([, input]) => input)).toEqual([
      ...builders.map(builder => ({ builder, projectId: "p", repository: "/trunk path", commit })),
    ]);
    expect(readGraph(db.port, "p")?.builders.map(row => [row.builder, row.stale, row.failure?.code ?? null]))
      .toEqual(states);
  } finally { controller.abort(); db.close(); }
});

it("постройка на доступной машине идёт, пока чужая уборка ждёт и затем повторяется", async () => {
  const db = createTestStorage();
  const controller = new AbortController();
  const commit = "b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1";
  let now = 10;
  let first: Promise<void> | undefined;
  let finishOffline!: (result: { ok: boolean }) => void;
  const attempt = new Promise<{ ok: boolean }>(resolve => { finishOffline = resolve; });
  try {
    expect(runMigrations({ holdBreaking: false, port: db.port, host: db.host, defs: MIGRATION_DEFS, now: () => 1 }).ok).toBe(true);
    const uow = createUnitOfWork(db.port, () => null);
    expect(uow.run(tx => {
      for (const id of ["old", "new"]) {
        tx.run("INSERT INTO project (id,name,created_at,updated_at,created_by) VALUES (?,?,1,1,'seed')", [id, id]);
        tx.run("INSERT INTO project_binding (id,project_id,node_id,bb_project_id,state,created_at,updated_at,created_by) VALUES (?,?,'n',?,'active',1,1,'seed')", [id, id, id]);
        queueGraph(tx, id, null, id === "old" ? 0 : 1);
      }
      tx.run("DELETE FROM project WHERE id='old'");
    }).ok).toBe(true);
    let tries = 0;
    const call = vi.fn(async (method: string, _input: unknown, options: { hostId: string }) => {
      if (method === "codeGraphForget") return options.hostId === "offline" && ++tries === 1 ? attempt : { ok: true };
      if (method === "tidyAttemptHead") return { ok: true, head: commit };
      return { ok: true, commit, files: [], counts: { files: 1, symbols: 0, edges: 0 }, bytes: 42, ms: 1 };
    });
    const bb = { sdk: { projects: { get: async () => ({ id: "new", sources: [
      { type: "local_path", hostId: "mac", path: "/checkout", isDefault: true },
    ] }), branches: async () => ({ defaultBranch: "trunk" }) },
      hosts: { list: async () => [{ id: "mac", name: "Mac", status: "connected", os: { family: "macos" } },
        { id: "offline", name: "Offline", status: "offline", os: { family: "macos" } }] } },
      hosts: { experimental_client: () => ({ call }) } };
    const context = { bb, nodeId: "n", storage: { uow }, clock: { now: () => now } } as unknown as TransportsContext;
    const jobs = graphJobsOnMachine(context, () => "lease-1", controller.signal);
    first = jobs.tick();
    await vi.waitFor(() => expect(tries).toBe(1));
    await jobs.tick();
    expect(readGraph(db.port, "new")?.commit).toBe("b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1");
    finishOffline({ ok: false });
    await first;
    await new Promise(resolve => setImmediate(resolve));
    now = 61_000;
    await jobs.tick();
    await vi.waitFor(() => expect(tries).toBe(2));
    expect(call.mock.calls.filter(([method]) => method === "codeGraphForget").map(([, , options]) => options.hostId))
      .toEqual(["mac", "offline", "offline"]);
  } finally { finishOffline({ ok: false }); await first; controller.abort(); db.close(); }
}, 5000);

it("первый такт после миграции создаёт граф для старой карты, без основной ветки использует HEAD", async () => {
  const db = createTestStorage();
  const controller = new AbortController();
  const commit = "b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1";
  try {
    expect(runMigrations({ holdBreaking: false, port: db.port, host: db.host, defs: MIGRATION_DEFS.filter(def => def.version <= 21), now: () => 1 }).ok).toBe(true);
    const uow = createUnitOfWork(db.port, () => null);
    expect(uow.run(tx => {
      tx.run("INSERT INTO project (id,name,created_at,updated_at,created_by) VALUES ('p','Стенд',1,1,'seed')");
      tx.run("INSERT INTO project_binding (id,project_id,node_id,bb_project_id,state,created_at,updated_at,created_by) VALUES ('b','p','n','bb','active',1,1,'seed')");
      saveProjectMap(tx, { projectId: "p", runId: "intro", bindingId: "b", sourceKey: projectSourceKey({ type: "local_path", hostId: "mac", path: "/checkout" }), commit, now: 1,
        map: { overview: "Карта", howTo: { build: null, run: null, install: null, check: null }, external: [], unread: [],
          parts: [{ key: "a", title: "Код", purpose: "Описание", paths: ["a.ts"], mainFiles: [], tests: [], dependsOn: [] }] } });
    }).ok).toBe(true);
    expect(runMigrations({ holdBreaking: false, port: db.port, host: db.host, defs: MIGRATION_DEFS, now: () => 2 }).ok).toBe(true);
    const call = vi.fn(async (method: string, _input: unknown) => method === "collectRepoFacts"
      ? { ok: true, headCommit: commit } : { ok: true, commit, files: [], counts: { files: 1, symbols: 0, edges: 0 }, bytes: 42, ms: 1 });
    const bb = { sdk: { projects: { get: async () => ({ id: "bb", sources: [
      { type: "local_path", hostId: "mac", path: "/checkout", isDefault: true },
    ] }), branches: async () => ({ defaultBranch: null }) } }, hosts: { experimental_client: () => ({ call }) } };
    const context = { bb, nodeId: "n", storage: { uow }, clock: { now: () => 10 } } as unknown as TransportsContext;
    const jobs = graphJobsOnMachine(context, () => "lease-1", controller.signal);
    await jobs.tick();
    await jobs.tick();
    expect(db.port.get("SELECT event_no,pending FROM code_graph_job WHERE project_id='p'")).toEqual({ event_no: 1, pending: 0 });
    expect(call.mock.calls.filter(([method]) => method === "codeGraphBuild").map(([, input]) => input))
      .toEqual([
        { projectId: "p", repository: "/checkout", commit: "b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1", builder: "ast-bro" },
        { projectId: "p", repository: "/checkout", commit: "b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1", builder: "graphicle" },
      ]);
  } finally { controller.abort(); db.close(); }
});

it("карта переживает 410: одна задача, интервалы 1/5/30 и никакой уборки до первой постройки", async () => {
  const db = createTestStorage();
  const controller = new AbortController();
  const commit = "b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1";
  let now = 10;
  try {
    expect(runMigrations({ holdBreaking: false, port: db.port, host: db.host, defs: MIGRATION_DEFS, now: () => 1 }).ok).toBe(true);
    const uow = createUnitOfWork(db.port, () => null);
    expect(uow.run(tx => {
      tx.run("INSERT INTO project (id,name,created_at,updated_at,created_by) VALUES ('p','Стенд',1,1,'seed')");
      tx.run("INSERT INTO project_binding (id,project_id,node_id,bb_project_id,state,created_at,updated_at,created_by) VALUES ('b','p','n','bb','active',1,1,'seed')");
      saveProjectMap(tx, { projectId: "p", runId: "intro", bindingId: "b", sourceKey: projectSourceKey({ type: "local_path", hostId: "mac", path: "/checkout" }), commit, now: 1,
        map: { overview: "Карта", howTo: { build: null, run: null, install: null, check: null }, external: [], unread: [],
          parts: [{ key: "a", title: "Код", purpose: "Описание", paths: ["a.ts"], mainFiles: [], tests: [], dependsOn: [] }] } });
    }).ok).toBe(true);
    const get = vi.fn(async () => { throw Object.assign(new Error("Проект удалён"), { status: 410 }); });
    const list = vi.fn(async () => []);
    const bb = { sdk: { projects: { get }, hosts: { list } }, hosts: { experimental_client: vi.fn() } };
    const context = { bb, nodeId: "n", storage: { uow }, clock: { now: () => now } } as unknown as TransportsContext;
    const jobs = graphJobsOnMachine(context, () => "lease-1", controller.signal);
    for (const [at, calls, due] of [
      [10, 1, 60010], [11, 1, 60010], [60010, 2, 360010], [60011, 2, 360010], [360010, 3, 2160010],
      [2160009, 3, 2160010], [2160010, 4, 3960010],
    ]) {
      now = at!;
      await jobs.tick();
      expect(get).toHaveBeenCalledTimes(calls!);
      expect(db.port.get("SELECT event_no,build_after,needs_forget,pending FROM code_graph_job WHERE project_id='p'"))
        .toEqual({ event_no: 1, build_after: due, needs_forget: 0, pending: 1 });
    }
    expect(list).not.toHaveBeenCalled();
    expect(bb.hosts.experimental_client).not.toHaveBeenCalled();
    expect(db.port.get("SELECT project_id FROM project_map WHERE project_id='p'")).toEqual({ project_id: "p" });
  } finally { controller.abort(); db.close(); }
});

it("такт уборки удаляет граф по 404 один раз и переживает пустой список и восстанавливает прежний путь после паузы", async () => {
  const db = createTestStorage();
  const controller = new AbortController();
  const commit = "b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1";
  const source = { type: "local_path" as const, hostId: "mac", path: "/checkout" };
  let now = 10;
  let status = 200;
  let path: string | null = source.path;
  try {
    expect(runMigrations({ holdBreaking: false, port: db.port, host: db.host, defs: MIGRATION_DEFS, now: () => 1 }).ok).toBe(true);
    const uow = createUnitOfWork(db.port, () => null);
    expect(uow.run(tx => {
      tx.run("INSERT INTO project (id,name,created_at,updated_at,created_by) VALUES ('p','Стенд',1,1,'seed')");
      tx.run("INSERT INTO project_binding (id,project_id,node_id,bb_project_id,state,created_at,updated_at,created_by) VALUES ('b','p','n','bb','active',1,1,'seed')");
      saveProjectMap(tx, { projectId: "p", runId: "intro", bindingId: "b", sourceKey: projectSourceKey(source), commit, now: 1,
        map: { overview: "Карта", howTo: { build: null, run: null, install: null, check: null }, external: [], unread: [],
          parts: [{ key: "a", title: "Код", purpose: "Описание", paths: ["a.ts"], mainFiles: [], tests: [], dependsOn: [] }] } });
    }).ok).toBe(true);
    const get = vi.fn(async () => {
      if (status !== 200) throw Object.assign(new Error("BB"), { status });
      return { id: "bb", sources: path === null ? [] : [{ ...source, path, isDefault: true }] };
    });
    const call = vi.fn(async (method: string, _input: unknown, _options: { hostId: string }) => {
      if (method === "tidyAttemptHead") return { ok: true, head: commit };
      if (method === "codeGraphForget") return { ok: true };
      return { ok: true, commit, files: [], counts: { files: 1, symbols: 0, edges: 0 }, bytes: 42, ms: 1 };
    });
    const bb = { sdk: { projects: { get, branches: async () => ({ defaultBranch: "main" }) }, hosts: { list: async () => [
      { id: "mac", name: "Mac", status: "connected", os: { family: "macos" } },
    ] } }, hosts: { experimental_client: () => ({ call }) } };
    const context = { bb, nodeId: "n", storage: { uow }, clock: { now: () => now } } as unknown as TransportsContext;
    const forgets = () => call.mock.calls.filter(([method]) => method === "codeGraphForget");
    const jobs = graphJobsOnMachine(context, () => "lease-1", controller.signal);
    await jobs.tick();
    expect(get).toHaveBeenCalledTimes(3);
    path = null;
    expect(uow.run(tx => queueGraph(tx, "p", null, 11, { force: true })).ok).toBe(true);
    now = 11;
    await jobs.tick();
    expect(readGraph(db.port, "p")?.commit).toBe("b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1");
    expect(forgets()).toHaveLength(0);
    status = 404;
    now = 60011;
    await jobs.tick();
    await jobs.tick();
    await vi.waitFor(() => expect(forgets()).toHaveLength(1));
    expect(db.port.all("SELECT builder FROM code_graph")).toEqual([]);
    expect(db.port.get("SELECT project_id FROM project_map WHERE project_id='p'")).toEqual({ project_id: "p" });
    status = 200;
    path = "/other";
    const restarted = graphJobsOnMachine(context, () => "lease-2", controller.signal);
    now = 1_860_010;
    await restarted.tick();
    expect(get).toHaveBeenCalledTimes(5);
    now = 1_860_011;
    await restarted.tick();
    expect(get).toHaveBeenCalledTimes(6);
    expect(db.port.get("SELECT source_gone,pending FROM code_graph_job WHERE project_id='p'")).toEqual({ source_gone: 1, pending: 0 });
    path = source.path;
    now = 3_660_011;
    await restarted.tick();
    await vi.waitFor(() => expect(db.port.get("SELECT source_gone,pending FROM code_graph_job WHERE project_id='p'"))
      .toEqual({ source_gone: 0, pending: 1 }));
    await restarted.tick();
    await restarted.tick();
    expect(call.mock.calls.filter(([method]) => method === "codeGraphBuild")).toHaveLength(4);
    expect(forgets()).toHaveLength(1);
  } finally { controller.abort(); db.close(); }
});
