import { afterAll, afterEach, expect, it, vi } from "vitest";
import { projectSourceKey } from "../src/adapters/bb/pipeline-files.ts";
import { codeGraphMapView } from "../src/core/application/view/code-graph-map.ts";
import { imperiumParts } from "../src/composition/root.ts";
import { beginGraphJob, finishGraphJob, nextGraphJob, queueGraph, saveGraph } from "../src/core/storage/code-graph.ts";
import { saveProjectMap } from "../src/core/storage/project-map.ts";
import type { SqlReader } from "../src/core/storage/sql-port.ts";
import { createUnitOfWork } from "../src/core/storage/unit-of-work.ts";
import { meta, owned, sql, unloadAll } from "./support/adapter-bb-kit.ts";
import { disposeStorageHosts } from "./support/fake-storage-host.ts";
import { bbOfSource } from "./support/p3c-repo-facts.ts";
import { fakeSource } from "./support/projects-kit.ts";

afterEach(unloadAll);
afterAll(disposeStorageHosts);

const base = "1111111111111111111111111111111111111111";
const advanced = "2222222222222222222222222222222222222222";
const feature = "3333333333333333333333333333333333333333";
const sourceKey = projectSourceKey({ type: "local_path", hostId: "host-own", path: "/srv/bb-map" });
const part = (key: string) => ({ key, title: key, purpose: "Описание", paths: [key + ".ts"], mainFiles: [], dependsOn: [], tests: [] });
const map = { overview: "Карта", parts: [part("a"), part("b")], howTo: { build: null, run: null, check: null, install: null }, external: [], unread: [] };

async function world() {
  const repository = bbOfSource(fakeSource(), "fixture-node");
  let main = base;
  let changed = () => {};
  let rewritten = false;
  let unavailable = false;
  const head = vi.fn(async (input: { branch?: string }) => {
    if (input.branch === "trunk") {
      changed();
      if (unavailable) return { ok: false };
      if (rewritten) return { ok: false, reason: "base_unrelated", head: main };
    }
    return { ok: true, head: input.branch === "trunk" ? main : feature, changedPaths: [] };
  });
  const client = repository.hosts.experimental_client;
  repository.hosts.experimental_client = ((options: Parameters<typeof client>[0]) => {
    const transport = client(options);
    return { ...transport, call: async (method: string, ...args: unknown[]) => method === "readProjectMapChanges"
      ? Reflect.apply(head, undefined, args) : Reflect.apply(transport.call, transport, [method, ...args]) };
  }) as typeof client;
  const branches = vi.fn(async () => ({ defaultBranch: "trunk", checkout: { kind: "branch", branchName: "feature", headSha: feature } }));
  const t = await owned({ loadSnapshot: imperiumParts.loadSnapshot }, { repo: repository, areas: { projects: { branches } } });
  const db = sql(t.h);
  db.run(`INSERT INTO project_binding(id,project_id,node_id,bb_project_id,state,created_at,updated_at,created_by)
    VALUES ('b1','p1',?,'bb-map','active',1,1,'seed')`, [meta(t.h, "node_id")]);
  const uow = createUnitOfWork(db, () => null);
  const seeded = uow.run(tx => {
    saveProjectMap(tx, { projectId: "p1", runId: "c1", bindingId: "b1", sourceKey, commit: base, map, now: 10 });
    queueGraph(tx, "p1", base, 10);
    const lease = beginGraphJob(tx, nextGraphJob(tx)!, { token: "lease-1", bindingId: "b1", sourceKey, commit: base })!;
    for (const builder of ["first", "third"]) saveGraph(tx, "p1", builder, {
      ok: true, commit: base, files: [{ from: "b.ts", to: "a.ts", line: 12 }],
      counts: { files: 2, symbols: 0, edges: 1 }, bytes: 42, ms: 1,
    }, 11);
    finishGraphJob(tx, lease);
  });
  expect(seeded.ok).toBe(true);
  return { db, uow, head, branches, read: () => t.h.callRpc("projects.map", { projectId: "p1" }),
    rewriteMain: () => { main = advanced; rewritten = true; },
    disableRead: () => { unavailable = true; },
    moveMain: () => { main = advanced; }, duringRead: (work: () => void) => { changed = work; } };
}

it("RPC карты показывает проверенные связи и ставит новое задание только при сдвиге основной ветки", async () => {
  const { db, read, moveMain, head } = await world();
  expect(await read()).toMatchObject({ ok: true, value: { checked: true, saved: { stale: [] } } });
  expect(head.mock.calls.map(([input]) => input.branch)).toEqual(["trunk"]);
  expect(await read()).toMatchObject({ ok: true, value: { graph: {
    builders: [
      { id: "first", name: "first", state: "ready", commit: "1111111111111111111111111111111111111111" },
      { id: "third", name: "third", state: "ready", commit: "1111111111111111111111111111111111111111" },
    ],
    hasFileGraph: true, links: [{ from: "b", to: "a", count: 1, sample: [{ from: "b.ts", to: "a.ts", line: 12 }],
      confirmed: true, builders: ["first", "third"] }],
  } } });
  expect(nextGraphJob(db)).toBeUndefined();
  expect(head).toHaveBeenCalledWith(
    { path: "/srv/bb-map", commit: "1111111111111111111111111111111111111111", branch: "trunk" }, expect.anything(),
  );
  moveMain();
  expect(await read()).toMatchObject({ ok: true, value: { graph: {
    activity: "queued", hasFileGraph: true, links: [{ from: "b", to: "a" }],
    builders: [{ state: "stale", commit: "1111111111111111111111111111111111111111" }, { state: "stale" }],
  } } });
  expect(nextGraphJob(db)).toMatchObject({ projectId: "p1", commit: "2222222222222222222222222222222222222222" });
  db.run("UPDATE code_graph_job SET queued_at=55 WHERE project_id='p1'");
  expect(await read()).toMatchObject({ ok: true });
  expect(nextGraphJob(db)).toEqual({ projectId: "p1", commit: "2222222222222222222222222222222222222222", queuedAt: 55, eventNo: 4 });
});

it("запоздалое чтение основной ветки не ставит задачу после изменения привязки", async () => {
  const { db, read, moveMain, duringRead } = await world();
  moveMain();
  duringRead(() => db.run("UPDATE project_binding SET state='unbound',rev=rev+1 WHERE id='b1'"));
  expect(await read()).toMatchObject({ ok: true, value: { bindingId: null } });
  expect(nextGraphJob(db)).toBeUndefined();
});

it("первая перестройка видна до получения отчёта от любого построителя", async () => {
  const { db, read } = await world();
  db.run("DELETE FROM code_graph WHERE project_id='p1'");
  db.run("UPDATE code_graph_job SET pending=1,binding_id=NULL,source_key=NULL WHERE project_id='p1'");
  expect(await read()).toMatchObject({ ok: true, value: {
    graph: { activity: "queued", builders: [], hasFileGraph: false, links: [] },
  } });
  db.run("UPDATE code_graph_job SET pending=0,lease='first-build',binding_id='b1',source_key=? WHERE project_id='p1'", [sourceKey]);
  expect(await read()).toMatchObject({ ok: true, value: {
    graph: { activity: "building", builders: [], hasFileGraph: false, links: [] },
  } });
});

it("показывает последний успех вместе с причиной отказа построителя", async () => {
  const { uow, read } = await world();
  uow.run(tx => saveGraph(tx, "p1", "first", { ok: false, code: "failed", detail: "Индекс повреждён" }, 12));
  expect(await read()).toMatchObject({ ok: true, value: { graph: {
    hasFileGraph: true, links: [{ from: "b", to: "a" }],
    builders: [{ state: "stale", commit: "1111111111111111111111111111111111111111", reason: "Индекс повреждён" }, { state: "ready" }],
  } } });
});

it("аренда показывается поверх готового графа того же коммита", async () => {
  const { db, read } = await world();
  db.run("UPDATE code_graph_job SET lease='same-commit' WHERE project_id='p1'");
  expect(await read()).toMatchObject({ ok: true, value: { graph: {
    activity: "building", hasFileGraph: true, builders: [{ state: "ready" }, { state: "ready" }],
  } } });
});

it("повтор карты использует готовые связи без чтения JSON построителей", async () => {
  const { db, uow } = await world();
  const all = vi.fn<(statement: string) => void>();
  const reader: SqlReader = {
    get: db.get.bind(db),
    all(statement, args) {
      all(statement);
      return db.all(statement, args);
    },
  };
  const first = codeGraphMapView(reader, "p1", map.parts, "b1", sourceKey, false);
  const second = codeGraphMapView(reader, "p1", map.parts, "b1", sourceKey, false);
  expect(all.mock.calls.filter(([sql]) => sql.includes("builder,revision,payload_json"))).toHaveLength(1);
  expect(second?.links).toBe(first?.links);
  expect(uow.run(tx => queueGraph(tx, "p1", base, 55, { force: true })).ok).toBe(true);
  const queued = codeGraphMapView(reader, "p1", map.parts, "b1", sourceKey, false);
  expect(queued?.activity).toBe("queued");
  expect(queued?.links).toBe(first?.links);
  expect(all.mock.calls.filter(([sql]) => sql.includes("builder,revision,payload_json"))).toHaveLength(1);
});

it("переписанная история ставит новый коммит в очередь один раз", async () => {
  const { db, read, rewriteMain } = await world();
  rewriteMain();
  expect(await read()).toMatchObject({ ok: true, value: { graph: {
    activity: "queued", hasFileGraph: true, links: [{ from: "b", to: "a" }], builders: [{ state: "stale" }, { state: "stale" }],
  } } });
  expect(nextGraphJob(db)).toMatchObject({ commit: "2222222222222222222222222222222222222222" });
  db.run("UPDATE code_graph_job SET queued_at=55 WHERE project_id='p1'");
  await read();
  expect(nextGraphJob(db)).toEqual({ projectId: "p1", commit: "2222222222222222222222222222222222222222", queuedAt: 55, eventNo: 4 });
});

it("недоступная основная ветка оставляет граф и предупреждение", async () => {
  const { read, disableRead } = await world();
  disableRead();
  expect(await read()).toMatchObject({ ok: true, value: { graph: {
    freshness: "unchecked", hasFileGraph: true, links: [{ from: "b", to: "a" }],
  } } });
});

it("не передаёт больше 256 КиБ и сообщает о скрытых примерах", async () => {
  const { db, uow } = await world();
  const parts = Array.from({ length: 40 }, (_, index) => {
    const key = String(index).padStart(2, "0");
    return { ...part(key), paths: [1, 2, 3, 4].map(number => key + "я".repeat(220) + number + ".ts") };
  });
  const files = parts.flatMap(from => parts.filter(to => from !== to).flatMap(to =>
    [1, 2, 3, 4].map(line => ({ from: from.paths[0]!, to: to.paths[line - 1]!, line }))));
  expect(uow.run(tx => saveGraph(tx, "p1", "first", {
    ok: true, commit: base, files, counts: { files: 160, symbols: 0, edges: 6240 }, bytes: 8_000_000, ms: 1,
  }, 12)).ok).toBe(true);
  const graph = codeGraphMapView(db, "p1", parts, "b1", sourceKey, false)!;
  expect(Buffer.byteLength(JSON.stringify(graph))).toBeLessThanOrEqual(262144);
  expect(graph.links).toHaveLength(1560);
  expect(graph.links.every(link => link.sample.length <= 3)).toBe(true);
  expect(graph.links[0]).toMatchObject({ from: "00", to: "01", hidden: 1 });
  expect(graph).toMatchObject({ hidden: expect.any(Number) });
});

it("наблюдение основной ветки не затирает более новое событие того же коммита", async () => {
  const { db, uow, read, moveMain, duringRead } = await world();
  moveMain();
  duringRead(() => uow.run(tx => queueGraph(tx, "p1", base, 55, { force: true })));
  expect(await read()).toMatchObject({ ok: true });
  expect(nextGraphJob(db)).toEqual({ projectId: "p1", commit: "1111111111111111111111111111111111111111", queuedAt: 55, eventNo: 4 });
});

it("открытие карты схемы 21 создаёт первое задание ровно один раз", async () => {
  const { db, read } = await world();
  db.run("DELETE FROM code_graph WHERE project_id='p1'");
  db.run("DELETE FROM code_graph_job WHERE project_id='p1'");
  expect(await read()).toMatchObject({ ok: true, value: { graph: { activity: "queued" } } });
  expect(db.get("SELECT event_no FROM code_graph_job WHERE project_id='p1'")).toEqual({ event_no: 4 });
  await read();
  expect(db.get("SELECT event_no FROM code_graph_job WHERE project_id='p1'")).toEqual({ event_no: 4 });
});

it("без обоих построителей возвращает прежний ответ карты без graph", async () => {
  const { db, uow, read } = await world();
  db.run("DELETE FROM code_graph WHERE project_id='p1'");
  for (const id of ["ast-bro", "graphicle"]) {
    expect(uow.run(tx => saveGraph(tx, "p1", id, { ok: false, code: "not_installed", detail: "Не установлен" }, 12)).ok).toBe(true);
  }
  expect(await read()).toMatchObject({ ok: true, value: { checked: true, saved: { commit: "1111111111111111111111111111111111111111" } } });
  expect(await read()).not.toHaveProperty("value.graph");
});
