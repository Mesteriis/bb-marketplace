import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createTestStorage, type TestStorage } from "../../../tests/support/sqlite-port.ts";
import { runMigrations } from "../storage/migrate.ts";
import { MIGRATION_DEFS } from "../storage/migrations/index.ts";
import { createUnitOfWork } from "../storage/unit-of-work.ts";
import { createCodeGraphJobs, queueGraph } from "./code-graph-jobs.ts";
import { nextGraphJob, readGraph } from "../storage/code-graph.ts";
import type { AbortSignalLike } from "../ports/errors.ts";
import type { BuildAnswer, CodeGraphBuilder } from "../ports/code-graph.ts";

let db: TestStorage;
let uow: ReturnType<typeof createUnitOfWork>;
beforeEach(() => {
  db = createTestStorage();
  expect(runMigrations({ holdBreaking: false, port: db.port, host: db.host, defs: MIGRATION_DEFS, now: () => 1 }).ok).toBe(true);
  uow = createUnitOfWork(db.port, () => null);
  expect(uow.run(tx => {
    tx.run("INSERT INTO project (id,name,created_at,updated_at,created_by) VALUES ('p','Стенд',1,1,'seed')");
    tx.run("INSERT INTO project_binding (id,project_id,node_id,bb_project_id,state,created_at,updated_at,created_by) VALUES ('binding','p','n','bb','active',1,1,'seed')");
    queueGraph(tx, "p", null, 1);
  }).ok).toBe(true);
});
afterEach(() => db.close());

const answer: BuildAnswer = { ok: true, commit: "head", files: [{ from: "a.ts", to: "b.ts", line: 2 }],
  counts: { files: 2, symbols: 0, edges: 1 }, bytes: 42, ms: 5 };
const origin = { bindingId: "binding", source: { type: "local_path" as const, hostId: "host", path: "/checkout" }, commit: "head" };
function builder(id: string, build: CodeGraphBuilder["build"]): CodeGraphBuilder {
  return { id, version: "fixture", gives: new Set(["files"]), build, forget: vi.fn(async () => undefined) };
}
function latch() {
  let resolve!: (answer: BuildAnswer) => void;
  const promise = new Promise<BuildAnswer>(settle => { resolve = settle; });
  return { promise, resolve };
}
function deps(builders: readonly CodeGraphBuilder[]) {
  return { uow, builders, now: () => 10, newId: () => "lease-1", resolve: vi.fn(async () => origin),
    within: vi.fn(async (_ms: number, work: (signal: AbortSignalLike) => Promise<BuildAnswer>) => work(new AbortController().signal)) };
}

it("запускает пару параллельно, пишет первый результат без ожидания второго и сохраняет отказ отдельно", async () => {
  const slow = latch();
  const first = vi.fn(async () => answer);
  const second = vi.fn(() => slow.promise);
  const ports = deps([builder("one", first), builder("two", second)]);
  const jobs = createCodeGraphJobs(ports);
  const finished = jobs.tick();
  await vi.waitFor(() => expect(readGraph(db.port, "p")?.builders.map(item => item.builder)).toEqual(["one"]));
  expect(first).toHaveBeenCalledTimes(1);
  expect(second).toHaveBeenCalledTimes(1);
  expect(ports.within.mock.calls.map(([ms]) => ms)).toEqual([120000, 120000]);
  await jobs.tick();
  expect(second).toHaveBeenCalledTimes(1);
  slow.resolve({ ok: false, code: "failed", detail: "сбой" });
  await finished;
  expect(readGraph(db.port, "p")?.builders.map(row => [row.builder, row.stale, row.failure?.code ?? null]))
    .toEqual([["one", false, null], ["two", true, "failed"]]);
  expect(nextGraphJob(db.port)).toBeUndefined();
});

it("после отвязки не сохраняет поздний результат и удаляет папку через порт построителя", async () => {
  const slow = latch();
  const build = vi.fn(() => slow.promise);
  const worker = builder("one", build);
  const jobs = createCodeGraphJobs(deps([worker]));
  const finished = jobs.tick();
  await vi.waitFor(() => expect(build).toHaveBeenCalledTimes(1));
  expect(uow.run(tx => tx.run("UPDATE project_binding SET state='unbound',rev=rev+1 WHERE id='binding'")).ok).toBe(true);
  slow.resolve(answer);
  await finished;
  await jobs.tick();
  expect(readGraph(db.port, "p")).toBeUndefined();
  expect(worker.forget).toHaveBeenCalledExactlyOnceWith("p");
  await jobs.tick();
  expect(worker.forget).toHaveBeenCalledTimes(1);
});

it("ограничивает время построителя и оставляет результат второго", async () => {
  const started = [builder("one", async () => answer), builder("two", async () => answer)];
  const ports = deps(started);
  let count = 0;
  const jobs = createCodeGraphJobs({ ...ports, within: async (ms, work) => {
    expect(ms).toBe(120000);
    if (++count === 1) return undefined;
    return work(new AbortController().signal);
  } });
  await jobs.tick();
  expect(readGraph(db.port, "p")?.builders.map(row => [row.builder, row.failure?.code ?? null]))
    .toEqual([["one", "timed_out"], ["two", null]]);
});

it("при новой вершине без события записывает старый результат как устаревший и ставит новую работу", async () => {
  const changing = deps([builder("one", async () => answer)]);
  changing.resolve.mockResolvedValueOnce(origin).mockResolvedValue({ ...origin, commit: "new-head" });
  await createCodeGraphJobs(changing).tick();
  expect(readGraph(db.port, "p")).toMatchObject({
    commit: "new-head", builders: [{ builder: "one", commit: "head", stale: true }],
  });
  expect(nextGraphJob(db.port)).toEqual({ projectId: "p", commit: "new-head", queuedAt: 10, eventNo: 3 });
});

function otherProject() {
  uow.run(tx => {
    tx.run("INSERT INTO project (id,name,created_at,updated_at,created_by) VALUES ('q','Второй проект',1,1,'seed')");
    tx.run("INSERT INTO project_binding (id,project_id,node_id,bb_project_id,state,created_at,updated_at,created_by) VALUES ('second','q','n','bb2','active',1,1,'seed')");
    queueGraph(tx, "q", "head", 2);
  });
}

it("откладывает недоступный проект и соблюдает интервалы 1, 5, 30 и 30 минут", async () => {
  otherProject();
  let time = 10;
  const ports = deps([builder("one", async () => answer)]);
  const resolve = vi.fn(async ({ projectId }: { projectId: string }) =>
    projectId === "p" ? undefined : { ...origin, bindingId: "second" });
  const jobs = createCodeGraphJobs({ ...ports, resolve, now: () => time });
  await jobs.tick();
  await jobs.tick();
  expect(resolve.mock.calls.map(([job]) => job.projectId)).toEqual(["p", "q", "q"]);
  for (const [before, due, calls] of [[60009, 60010, 4], [360009, 360010, 5], [2160009, 2160010, 6], [3960009, 3960010, 7]]) {
    time = before!;
    await jobs.tick();
    expect(resolve).toHaveBeenCalledTimes(calls! - 1);
    time = due!;
    await jobs.tick();
    expect(resolve).toHaveBeenCalledTimes(calls!);
  }
  uow.run(tx => queueGraph(tx, "p", null, 3960011));
  time = 3960011;
  await jobs.tick();
  expect(resolve).toHaveBeenCalledTimes(8);
});

it("источник исчез после постройки: неудачная уборка не держит следующий проект", async () => {
  otherProject();
  let time = 10;
  const worker = { ...builder("one", async () => answer), forget: vi.fn(async () => { throw new Error("нет доступа"); }) };
  const ports = deps([worker]);
  let first = true;
  const jobs = createCodeGraphJobs({ ...ports, now: () => time, resolve: async ({ projectId }) => {
    if (projectId === "p") {
      if (!first) return null;
      first = false;
      return origin;
    }
    return { ...origin, bindingId: "second" };
  } });
  await jobs.tick();
  await jobs.tick();
  await jobs.tick();
  expect(worker.forget).toHaveBeenCalledExactlyOnceWith("p");
  expect(readGraph(db.port, "p")).toBeUndefined();
  expect(readGraph(db.port, "q")?.commit).toBe("head");
  time = 60009;
  await jobs.tick();
  expect(worker.forget).toHaveBeenCalledTimes(1);
  time = 60010;
  await jobs.tick();
  expect(worker.forget).toHaveBeenCalledTimes(2);
});

it.each(["save", "release"] as const)("после отказа записи %s снимает свой lease и продолжает", async where => {
  let time = 10;
  const worker = builder("one", async () => answer);
  const jobs = createCodeGraphJobs({ ...deps([worker]), now: () => time });
  const trigger = where === "save"
    ? "CREATE TRIGGER refused_graph BEFORE INSERT ON code_graph BEGIN SELECT RAISE(ABORT,'сбой'); END"
    : "CREATE TRIGGER refused_graph BEFORE UPDATE OF lease ON code_graph_job WHEN OLD.lease IS NOT NULL AND NEW.lease IS NULL BEGIN SELECT RAISE(ABORT,'сбой'); END";
  db.port.run(trigger);
  await jobs.tick();
  db.port.run("DROP TRIGGER refused_graph");
  time = 60011;
  await jobs.tick();
  expect(db.port.get("SELECT lease FROM code_graph_job WHERE project_id='p'")).toEqual({ lease: null });
  expect(readGraph(db.port, "p")?.commit).toBe("head");
});

it("новое событие во время уборки сбрасывает срок следующей попытки", async () => {
  let time = 10;
  let fail!: (error: Error) => void;
  const pending = new Promise<void>((_resolve, reject) => { fail = reject; });
  const worker = { ...builder("one", async () => answer),
    forget: vi.fn<CodeGraphBuilder["forget"]>().mockReturnValueOnce(pending).mockResolvedValue(undefined) };
  const jobs = createCodeGraphJobs({ ...deps([worker]), now: () => time, resolve: async () => null });
  await jobs.tick();
  const cleaning = jobs.tick();
  await vi.waitFor(() => expect(worker.forget).toHaveBeenCalledExactlyOnceWith("p"));
  expect(uow.run(tx => queueGraph(tx, "p", null, 1)).ok).toBe(true);
  fail(new Error("нет доступа"));
  await cleaning;
  await jobs.tick();
  expect(worker.forget.mock.calls).toEqual([["p"], ["p"]]);
});

it("следующий такт снимает свой lease после отказа завершить уборку", async () => {
  otherProject();
  const worker = builder("one", async () => answer);
  const jobs = createCodeGraphJobs({ ...deps([worker]), resolve: async ({ projectId }) => projectId === "p"
    ? null : { ...origin, bindingId: "second" } });
  await jobs.tick();
  db.port.run("CREATE TRIGGER refused_cleanup BEFORE DELETE ON code_graph_job BEGIN SELECT RAISE(ABORT,'сбой'); END");
  await jobs.tick();
  expect(db.port.get("SELECT lease FROM code_graph_job WHERE project_id='p'")).toEqual({ lease: "lease-1" });
  db.port.run("DROP TRIGGER refused_cleanup");
  await jobs.tick();
  expect(db.port.get("SELECT lease FROM code_graph_job WHERE project_id='p'")).toBeUndefined();
  expect(worker.forget).toHaveBeenCalledExactlyOnceWith("p");
  expect(readGraph(db.port, "q")?.commit).toBe("head");
});

it("запоздалое отсутствие источника не отменяет новое событие с тем же SHA и временем", async () => {
  let reply!: (location: null) => void;
  const previous = new Promise<null>(settle => { reply = settle; });
  const worker = builder("one", vi.fn(async () => answer));
  const jobs = createCodeGraphJobs({ ...deps([worker]), resolve: vi.fn<() => Promise<typeof origin | null>>()
    .mockReturnValueOnce(previous).mockResolvedValue(origin) });
  const first = jobs.tick();
  expect(uow.run(tx => queueGraph(tx, "p", null, 1)).ok).toBe(true);
  reply(null);
  await first;
  await jobs.tick();
  expect(worker.build).toHaveBeenCalledTimes(1);
  expect(readGraph(db.port, "p")?.commit).toBe("head");
});

it("результат последнего построителя откатывается вместе с отказом снять lease", async () => {
  const worker = builder("one", vi.fn(async () => answer));
  const jobs = createCodeGraphJobs(deps([worker]));
  db.port.run("CREATE TRIGGER refused_finish BEFORE UPDATE OF lease ON code_graph_job WHEN OLD.lease IS NOT NULL AND NEW.lease IS NULL BEGIN SELECT RAISE(ABORT,'сбой'); END");
  await jobs.tick();
  expect(readGraph(db.port, "p")).toBeUndefined();
  expect(db.port.get("SELECT lease FROM code_graph_job WHERE project_id='p'")).toEqual({ lease: "lease-1" });
  db.port.run("DROP TRIGGER refused_finish");
  await jobs.tick();
  expect(readGraph(db.port, "p")?.commit).toBe("head");
  expect(worker.build).toHaveBeenCalledTimes(1);
  expect(db.port.get("SELECT lease FROM code_graph_job WHERE project_id='p'")).toEqual({ lease: null });
});

it("сохраняет граф при запоздалом отсутствии источника после постройки и новом событии", async () => {
  let reply!: (location: null) => void;
  const previous = new Promise<null>(settle => { reply = settle; });
  const resolve = vi.fn<() => Promise<typeof origin | null>>().mockResolvedValueOnce(origin)
    .mockReturnValueOnce(previous).mockResolvedValue(origin);
  const worker = builder("one", vi.fn(async () => answer));
  const jobs = createCodeGraphJobs({ ...deps([worker]), resolve });
  const first = jobs.tick();
  await vi.waitFor(() => expect(resolve).toHaveBeenCalledTimes(2));
  expect(uow.run(tx => queueGraph(tx, "p", "head", 1)).ok).toBe(true);
  reply(null);
  await first;
  await jobs.tick();
  expect(worker.forget).not.toHaveBeenCalled();
  expect(worker.build).toHaveBeenCalledTimes(2);
  expect(readGraph(db.port, "p")?.commit).toBe("head");
});

it("выключение скрывает прежние рёбра и не принимает запоздалый результат", async () => {
  const delayed = latch();
  const worker = builder("one", vi.fn().mockResolvedValueOnce(answer).mockReturnValueOnce(delayed.promise));
  const other = builder("two", vi.fn(async () => ({ ...answer, files: [{ from: "c.ts", to: "d.ts", line: 5 }] })));
  const ports = deps([worker, other]);
  const enabled = (reader: import("../storage/sql-port.ts").SqlReader, host: string, id: string) =>
    reader.get("SELECT 1 FROM meta WHERE key=?", ["code-graph:disabled:" + JSON.stringify([host, id])]) === undefined;
  const jobs = createCodeGraphJobs({ ...ports, enabled });
  await jobs.tick();
  expect(uow.run(tx => queueGraph(tx, "p", "head", 10, { force: true })).ok).toBe(true);
  const next = jobs.tick();
  await vi.waitFor(() => expect(worker.build).toHaveBeenCalledTimes(2));
  db.port.run("INSERT INTO meta (key,value,created_at,updated_at,created_by) VALUES (?,'off',1,1,'seed')",
    ['code-graph:disabled:["host","one"]']);
  delayed.resolve({ ...answer, files: [{ from: "wrong.ts", to: "late.ts", line: 9 }] });
  await next;
  expect(readGraph(db.port, "p")?.files).toEqual([
    { from: "c.ts", to: "d.ts", line: 5, builders: ["two"], confidence: "two", commit: "head", stale: false },
  ]);
  expect(db.port.get<{ payload_json: string }>("SELECT payload_json FROM code_graph WHERE builder='one'")?.payload_json).toContain('"a.ts"');
});

it("отказ not_installed не перестраивает удачный граф второго построителя на том же SHA", async () => {
  const installed = builder("one", vi.fn(async () => answer));
  const absent = builder("two", vi.fn(async () => ({ ok: false as const, code: "not_installed" as const, detail: "Не установлен" })));
  const jobs = createCodeGraphJobs(deps([installed, absent]));
  await jobs.tick();
  expect(uow.run(tx => queueGraph(tx, "p", "head", 10)).ok).toBe(true);
  await jobs.tick();
  expect(installed.build).toHaveBeenCalledTimes(1);
  expect(readGraph(db.port, "p")?.files).toMatchObject([{ from: "a.ts", to: "b.ts", commit: "head" }]);
});
