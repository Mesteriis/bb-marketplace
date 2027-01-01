import { afterEach, beforeEach, expect, it } from "vitest";
import { createTestStorage, type TestStorage } from "../../../tests/support/sqlite-port.ts";
import { runMigrations } from "./migrate.ts";
import { MIGRATION_DEFS } from "./migrations/index.ts";
import { createUnitOfWork, type Tx } from "./unit-of-work.ts";
import { beginGraphJob, finishGraphJob, nextGraphJob, queueGraph, readGraph, readGraphCleanup, saveGraph, settleGraphBuilder } from "./code-graph.ts";

let db: TestStorage;
let uow: ReturnType<typeof createUnitOfWork>;
const edge = { from: "a.ts", to: "b.ts", line: 2 };
const success = (commit: string) => ({ ok: true as const, commit, files: [edge], counts: { files: 2, symbols: 0, edges: 1 }, bytes: 42, ms: 5 });
function write<T>(act: (tx: Tx) => T): T {
  const result = uow.run(act);
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}
function migrate(defs = MIGRATION_DEFS) {
  return runMigrations({ holdBreaking: false, port: db.port, host: db.host, defs, now: () => 1 });
}
function project() {
  write(tx => {
    tx.run("INSERT INTO project (id,name,created_at,updated_at,created_by) VALUES ('p','Стенд',1,1,'seed')");
    tx.run("INSERT INTO project_binding (id,project_id,node_id,bb_project_id,state,created_at,updated_at,created_by) VALUES ('binding','p','n','bb','active',1,1,'seed')");
  });
}
beforeEach(() => {
  db = createTestStorage();
  uow = createUnitOfWork(db.port, () => null);
});
afterEach(() => db.close());

it("обновляет 21 до 22, сохраняет данные и повторяется без изменений", () => {
  expect(migrate(MIGRATION_DEFS.filter(def => def.version <= 21)).ok).toBe(true);
  project();
  const graphMigrations = MIGRATION_DEFS.filter(def => def.version <= 22);
  expect(migrate(graphMigrations).ok).toBe(true);
  expect(db.port.all("SELECT id,name FROM project")).toEqual([{ id: "p", name: "Стенд" }]);
  expect(db.port.all("SELECT value FROM meta WHERE key = 'schema_version'")).toEqual([{ value: "22" }]);
  expect(migrate(graphMigrations).ok).toBe(true);
  expect(db.port.all("SELECT * FROM code_graph")).toEqual([]);
});

it("заменяет двадцать результатов одной строкой, оставляет прежние связи после отказа", () => {
  expect(migrate().ok).toBe(true);
  project();
  write(tx => {
    for (let i = 1; i <= 20; i++) saveGraph(tx, "p", "one", success("head" + i), i);
    saveGraph(tx, "p", "two", success("head21"), 21);
    saveGraph(tx, "p", "one", { ok: false, code: "failed", detail: "сбой" }, 22);
  });
  expect(db.port.all("SELECT builder,commit_sha FROM code_graph ORDER BY builder")).toEqual([
    { builder: "one", commit_sha: "head20" }, { builder: "two", commit_sha: "head21" },
  ]);
  expect(readGraph(db.port, "p")).toMatchObject({ commit: "head21", builders: [
    { builder: "one", commit: "head20", stale: true, files: [edge], failure: { code: "failed", detail: "сбой" } },
    { builder: "two", commit: "head21", stale: false, files: [edge], failure: null },
  ] });
});

it.each(["unbind", "rebind", "delete"] as const)("схлопывает очередь и отбрасывает результат после %s", action => {
  expect(migrate().ok).toBe(true);
  project();
  write(tx => queueGraph(tx, "p", "head1", 1));
  const first = nextGraphJob(db.port)!;
  expect(first).toEqual({ projectId: "p", commit: "head1", queuedAt: 1, eventNo: 1 });
  const lease = write(tx => beginGraphJob(tx, first, { token: "lease-1", bindingId: "binding", sourceKey: "source", commit: "head1" }))!;
  write(tx => { for (let i = 2; i <= 6; i++) queueGraph(tx, "p", "head" + i, i); });
  expect(nextGraphJob(db.port)).toBeUndefined();
  expect(write(tx => settleGraphBuilder(tx, lease, "one", success("head1"), 7))).toBe(true);
  write(tx => {
    if (action === "delete") tx.run("DELETE FROM project WHERE id='p'");
    else if (action === "unbind") tx.run("UPDATE project_binding SET state='unbound',rev=rev+1 WHERE id='binding'");
    else tx.run("UPDATE project_binding SET source_ref='other',rev=rev+1 WHERE id='binding'");
  });
  expect(nextGraphJob(db.port)).toBeUndefined();
  expect(readGraphCleanup(db.port)).toBeUndefined();
  expect(write(tx => settleGraphBuilder(tx, lease, "two", success("head1"), 8))).toBe(false);
  write(tx => finishGraphJob(tx, lease));
  expect(readGraphCleanup(db.port)).toBe("p");
  expect(readGraph(db.port, "p")).toBeUndefined();
});

it("после окончания работы оставляет только последнее из пяти событий", () => {
  expect(migrate().ok).toBe(true);
  project();
  write(tx => queueGraph(tx, "p", null, 1));
  const lease = write(tx => beginGraphJob(tx, nextGraphJob(tx)!, { token: "lease-1", bindingId: "binding", sourceKey: "source", commit: "head1" }))!;
  write(tx => { for (let i = 2; i <= 6; i++) queueGraph(tx, "p", "head" + i, i); });
  write(tx => finishGraphJob(tx, lease));
  expect(nextGraphJob(db.port)).toEqual({ projectId: "p", commit: "head6", queuedAt: 6, eventNo: 6 });
  expect(db.port.all("SELECT project_id FROM code_graph_job")).toEqual([{ project_id: "p" }]);
});

it("повторяет отказавший SHA, пропускает успешный и уважает принудительную перестройку", () => {
  expect(migrate().ok).toBe(true);
  project();
  const claim = () => write(tx => beginGraphJob(tx, nextGraphJob(tx)!, {
    token: "lease-1", bindingId: "binding", sourceKey: "source", commit: "head",
  }))!;
  write(tx => queueGraph(tx, "p", "head", 1));
  const failed = claim();
  write(tx => {
    settleGraphBuilder(tx, failed, "one", { ok: false, code: "failed", detail: "сбой" }, 2);
    finishGraphJob(tx, failed);
    queueGraph(tx, "p", "head", 3);
  });
  expect(nextGraphJob(db.port)).toEqual({ projectId: "p", commit: "head", queuedAt: 3, eventNo: 3 });
  const done = claim();
  write(tx => {
    settleGraphBuilder(tx, done, "one", success("head"), 4);
    finishGraphJob(tx, done);
    queueGraph(tx, "p", "head", 5);
  });
  expect(nextGraphJob(db.port)).toBeUndefined();
  write(tx => queueGraph(tx, "p", "head", 6, { force: true }));
  expect(nextGraphJob(db.port)).toEqual({ projectId: "p", commit: "head", queuedAt: 6, eventNo: 6 });
  const forced = claim();
  expect(forced).toMatchObject({ projectId: "p", commit: "head", token: "lease-1" });
  write(tx => finishGraphJob(tx, forced));
  write(tx => queueGraph(tx, "p", "head", 7));
  expect(nextGraphJob(db.port)).toBeUndefined();
});

it("не трогает граф и работающую задачу при изменении второй привязки", () => {
  expect(migrate().ok).toBe(true);
  project();
  write(tx => queueGraph(tx, "p", "head1", 1));
  const lease = write(tx => beginGraphJob(tx, nextGraphJob(tx)!, {
    token: "lease-1", bindingId: "binding", sourceKey: "source", commit: "head1",
  }))!;
  write(tx => {
    settleGraphBuilder(tx, lease, "one", success("head1"), 2);
    tx.run("INSERT INTO project_binding (id,project_id,node_id,bb_project_id,state,created_at,updated_at,created_by) VALUES ('unused','p','n2','bb2','active',1,1,'seed')");
    tx.run("UPDATE project_binding SET state='unbound',rev=rev+1 WHERE id='unused'");
    tx.run("DELETE FROM project_binding WHERE id='unused'");
  });
  expect(readGraph(db.port, "p")?.bindingId).toBe("binding");
  expect(write(tx => settleGraphBuilder(tx, lease, "two", success("head1"), 3))).toBe(true);
});

it("сохраняет последние успешные рёбра, подтверждая только подходящий коммит", () => {
  expect(migrate().ok).toBe(true);
  project();
  write(tx => {
    saveGraph(tx, "p", "one", success("head1"), 1);
    saveGraph(tx, "p", "two", success("head1"), 2);
    queueGraph(tx, "p", "head2", 3);
    saveGraph(tx, "p", "one", { ok: false, code: "failed", detail: "сбой" }, 4);
  });
  expect(readGraph(db.port, "p")?.files).toEqual([
    { ...edge, confidence: "confirmed", builders: ["one", "two"], commit: "head1", stale: true },
  ]);
  write(tx => saveGraph(tx, "p", "two", { ...success("head2"), files: [{ from: "b.ts", to: "c.ts", line: 4 }] }, 5));
  expect(readGraph(db.port, "p")?.files).toEqual([
    { from: "b.ts", to: "c.ts", line: 4, confidence: "two", builders: ["two"], commit: "head2", stale: false },
    { from: "a.ts", to: "b.ts", line: 2, confidence: "one", builders: ["one"], commit: "head1", stale: true },
  ]);
});

it("оставляет один пример пары, подтверждённой на коммите до отказа, и один пример при разъезде коммитов", () => {
  expect(migrate().ok).toBe(true);
  project();
  write(tx => {
    saveGraph(tx, "p", "alpha", { ...success("head1"), files: [{ from: "a.ts", to: "b.ts", line: 16 }] }, 7);
    saveGraph(tx, "p", "zeta", { ...success("head1"), files: [{ from: "a.ts", to: "b.ts", line: 4 }] }, 7);
    saveGraph(tx, "p", "alpha", { ok: false, code: "failed", detail: "сбой" }, 7);
  });
  expect(readGraph(db.port, "p")?.files).toEqual([
    { from: "a.ts", to: "b.ts", line: 16, confidence: "confirmed", builders: ["alpha", "zeta"], commit: "head1", stale: false },
  ]);
  write(tx => {
    queueGraph(tx, "p", "head2", 7);
    saveGraph(tx, "p", "zeta", success("head2"), 7);
  });
  expect(readGraph(db.port, "p")?.files).toEqual([
    { from: "a.ts", to: "b.ts", line: 2, confidence: "zeta", builders: ["zeta"], commit: "head2", stale: false },
  ]);
});

it("привязка и отвязка меняют номер ещё не закреплённой задачи, время остаётся прежним", () => {
  expect(migrate().ok).toBe(true);
  project();
  write(tx => queueGraph(tx, "p", "head", 1));
  expect(nextGraphJob(db.port)).toEqual({ projectId: "p", commit: "head", queuedAt: 1, eventNo: 1 });
  write(tx => tx.run("UPDATE project_binding SET state='unbound',rev=rev+1 WHERE id='binding'"));
  expect(nextGraphJob(db.port)).toEqual({ projectId: "p", commit: "head", queuedAt: 1, eventNo: 2 });
  write(tx => tx.run("UPDATE project_binding SET state='active',rev=rev+1 WHERE id='binding'"));
  expect(nextGraphJob(db.port)).toEqual({ projectId: "p", commit: "head", queuedAt: 1, eventNo: 3 });
});
