import { createStorageHost, retainForWorker } from "../support/fake-storage-host.ts";
import { createHostSql } from "../../src/adapters/bb/storage.ts";

import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Worker } from "node:worker_threads";
import { buildCoreWasm } from "../support/rust-artifact.ts";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import { createRustCore, type RustCore } from "../../src/adapters/bb/rust-core.ts";
import type { DependencyEdge } from "../../src/core/domain/dependencies.ts";
import { findCommand } from "../../src/core/storage/command-log.ts";
import { execute } from "./task-graph-execute.ts";
import { runMigrations } from "../../src/core/storage/migrate.ts";
import { MIGRATION_DEFS } from "../../src/core/storage/migrations/index.ts";
import { createUnitOfWork } from "../../src/core/storage/unit-of-work.ts";
import type { SqlPort } from "../../src/core/storage/sql-port.ts";
import { startGraphCore } from "../support/rust-graph.ts";
import { createTestStorage, type TestStorage } from "../support/sqlite-port.ts";
import { withFileDatabases, withFileRace, withFileWriter } from "../support/sqlite-file-port.ts";
import * as legacy from "./legacy/dependencies-legacy.ts";
import * as graph from "../../src/core/application/rust-task-graph.ts";

// ADR-0013 §5.1: тест, создавший экземпляр ядра, освобождает его.
const owned: { dispose(): void }[] = [];
const own = <Core extends { dispose(): void }>(core: Core): Core => (owned.push(core), core);
afterEach(() => {
  for (const core of owned.splice(0)) core.dispose();
});

let core: RustCore | undefined;
beforeAll(async () => { core = await startGraphCore(); }, 120_000);
afterAll(() => { core?.dispose(); core = undefined; });

const ab = { task: "A", dependsOn: "B" };
const ba = { task: "B", dependsOn: "A" };
const bc = { task: "B", dependsOn: "C" };
const ca = { task: "C", dependsOn: "A" };

it("D84: правильное имя во вложенном каталоге не разрешает открытие", () => {
  const parent = mkdtempSync(join(tmpdir(), "outside-"));
  try {
    const nested = mkdtempSync(join(parent, "imperium-sqlite-"));
    writeFileSync(join(nested, "graph.db"), "", { flag: "wx" });
    expect(() => withFileWriter(nested, () => {})).toThrow("Ожидался каталог временной базы графа");
  } finally { rmSync(parent, { recursive: true, force: true }); }
});

it("D84: путь за пределами каталога теста, в том числе через ссылку, запрещён", () => {
  const dir = mkdtempSync(join(tmpdir(), "imperium-sqlite-"));
  const outside = mkdtempSync(join(tmpdir(), "outside-"));
  try {
    expect(() => withFileWriter(outside, () => {})).toThrow("Ожидался каталог временной базы графа");
    symlinkSync(join(outside, "other.db"), join(dir, "graph.db"));
    expect(() => withFileWriter(dir, () => {})).toThrow("Ожидался каталог временной базы графа");
    expect(readdirSync(outside)).toEqual([]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  }
});

it.each([false, true])("D84: закрытие и удаление WAL, исключение: %s", throws => {
  let directory = "";
  const run = () => withFileDatabases((first, second) => {
    directory = first.dir;
    expect(existsSync(directory)).toBe(true);
    for (const { port } of [first, second]) {
      expect(port.get("PRAGMA journal_mode")).toEqual({ journal_mode: "wal" });
      expect(port.get("PRAGMA busy_timeout")).toEqual({ timeout: 1000 });
    }
    if (throws) throw new Error("Тест отката");
  });
  if (throws) expect(run).toThrow("Тест отката");
  else run();
  expect(existsSync(directory)).toBe(false);
});
const revision = (port: SqlPort) => port.get<{value:string}>("SELECT value FROM meta WHERE key='task_graph_rev:c'")?.value ?? "0";
const rows = (port: SqlPort) => port.all("SELECT task_id, depends_on_task_id, kind FROM task_dependency ORDER BY task_id, depends_on_task_id, kind");
const context = () => ({ core: core!, now: 1, createdBy: "user" });
const write = (port: SqlPort, edges: DependencyEdge[], expectedRev?: string, campaignId = "c", engine = core!) =>
  graph.runGraphCommand(createUnitOfWork(port, () => null), tx =>
    graph.recordTaskDependencies(tx, { campaignId, edges, expectedRev }, { ...context(), core: engine }));

function initialize(storage: Pick<TestStorage, "port" | "host">) {
  runMigrations({ ...storage, defs: MIGRATION_DEFS, holdBreaking: false, now: () => 1 });
  for (const id of ["A", "B", "C", "D", "X", "Y", "Z", "foreign"]) {
    storage.port.run(`INSERT INTO task (id, campaign_id, project_id, title, phase, availability, created_at, updated_at, created_by)
      VALUES (?, ?, 'p', 'task', 'inbox', 'runnable', 1, 1, 'user')`, [id, id === "foreign" ? "other" : "c"]);
  }
}

function memory(fn: (port: SqlPort) => void) {
  const storage = createTestStorage();
  try { initialize(storage); fn(storage.port); } finally { storage.close(); }
}

it.each(["", "a:b", "я", "a".repeat(129)])("T759-04: недопустимый ключ кампании %s", campaignId => memory(port => {
  expect(write(port, [ab], undefined, campaignId))
    .toMatchObject({ ok: false, error: { code: "invalid_argument", params: { reason: "meta_task_graph_key" }, retryable: false } });
  expect(rows(port)).toEqual([]);
  expect(port.all("SELECT * FROM meta WHERE key LIKE 'task_graph_rev:%'")).toEqual([]);
}));

it("T759-04: 128 байт допустимы для ключа кампании", () => memory(port => {
  const campaignId = "Az0_".repeat(32);
  port.run("UPDATE task SET campaign_id=? WHERE id IN ('A','B')", [campaignId]);
  expect(write(port, [ab], undefined, campaignId)).toMatchObject({ ok: true, value: { recorded: 1 } });
}));

it("T758-02: петля другой кампании не мешает локальной записи", () => memory(port => {
  port.run("INSERT INTO task_dependency VALUES ('foreign','foreign','blocks',1,1,'user')");
  expect(write(port, [ab])).toMatchObject({ ok: true, value: { recorded: 1 } });
  expect(rows(port)).toEqual([
    { task_id: "A", depends_on_task_id: "B", kind: "blocks" },
    { task_id: "foreign", depends_on_task_id: "foreign", kind: "blocks" },
  ]);
  expect(revision(port)).toBe("1");
}));

it.each([
  { edge: ba, code: "dependency_cycle" },
  { edge: { task: "C", dependsOn: "D" }, code: "rev_conflict" },
])("K3, K4: снимок 0, ожидание писателя и $code", async ({ edge, code }) => {
  await withFileRace(async first => {
    initialize(first);
    const { port, dir } = first;
    port.run("UPDATE task SET rev=7 WHERE id='B'");
    const expected = revision(port);
    expect(expected).toBe("0");
    expect(rows(port)).toEqual([]);
    const barrier = new Int32Array(new SharedArrayBuffer(4));
    const worker = new Worker(new URL("./task-graph-writer.ts", import.meta.url), {
      execArgv: ["--experimental-transform-types"], workerData: { dir, barrier, artifactPath: buildCoreWasm().path },
    });
    let failure: Error | undefined;
    worker.once("error", error => { failure = error; });
    const finished = new Promise<number>(resolve => worker.once("exit", resolve));
    let result;
    try {
      expect(Atomics.wait(barrier, 0, 0, 15000)).not.toBe("timed-out");
      traceSql(sql => {
        if (sql !== "BEGIN IMMEDIATE") return;
        expect(Atomics.compareExchange(barrier, 0, 1, 2)).toBe(1);
        Atomics.notify(barrier, 0);
      }, () => { result = execute(core!, port, "loser", [edge], expected); });
    } finally {
      const exit = await finished;
      expect(failure).toBeUndefined();
      expect(exit).toBe(0);
    }
    expect(Atomics.load(barrier, 0)).toBe(3);
    expect(result).toMatchObject({ ok: false, error: { code, retryable: code === "rev_conflict" } });
    if (code === "rev_conflict") expect(result).toEqual(conflict);
    expect(findCommand(port, "winner")).toMatchObject({
      name: "decomposition.accept",
      outcome: { ok: true, status: "ok", value: { recorded: 1, already_exists: 0 } },
    });
    expect(port.all("SELECT command_id FROM command_log ORDER BY command_id")).toEqual(code === "rev_conflict"
      ? [{ command_id: "winner" }] : [{ command_id: "loser" }, { command_id: "winner" }]);
    if (code === "dependency_cycle") expect(findCommand(port, "loser")?.outcome).toEqual(result);
    expect(port.get("SELECT rev FROM task WHERE id='A'")).toEqual({ rev: 2 });
    expect(port.all("SELECT command_id, action, result FROM event")).toEqual([
      { command_id: "winner", action: "decomposition.accept", result: "ok" },
    ]);
    expect(rows(port)).toEqual([{ task_id: "A", depends_on_task_id: "B", kind: "blocks" }]);
    expect(revision(port)).toBe("1");
    expect(port.all("SELECT * FROM outbox")).toEqual([]);
    expect(port.all("SELECT * FROM assignment")).toEqual([]);
  });
}, 25000);

it("K8: отказ COMMIT откатывает журнал, версию и ребро; повтор исполняется", () => memory(port => {
  port.run("PRAGMA foreign_keys=ON");
  port.run("CREATE TABLE fault (id TEXT REFERENCES task(id) DEFERRABLE INITIALLY DEFERRED)");
  port.run(`CREATE TRIGGER refuse AFTER INSERT ON task_dependency BEGIN INSERT INTO fault VALUES ('missing'); END`);
  expect(execute(core!, port, "retry", [ab])).toMatchObject({ status: "unknown", error: { code: "transaction_aborted" } });
  expect(rows(port)).toEqual([]);
  expect(revision(port)).toBe("0");
  expect(findCommand(port, "retry")).toBeUndefined();
  expect(port.all("SELECT * FROM event")).toEqual([]);
  port.run("DROP TRIGGER refuse");
  expect(execute(core!, port, "retry", [ab])).toMatchObject({ status: "ok" });
  expect(rows(port)).toHaveLength(1);
}));

it("T668: цикл в базе не позволяет добавить даже Z→X", () => memory(port => {
  port.run("INSERT INTO task_dependency VALUES ('X','Y','blocks',1,1,'user'),('Y','X','blocks',1,1,'user')");
  expect(write(port, [{ task: "Z", dependsOn: "X" }])).toMatchObject({ error: { code: "task_graph_corrupt", params: { path: ["X", "Y", "X"] } } });
  expect(rows(port)).toHaveLength(2);
  expect(revision(port)).toBe("0");
}));

it("Q10: лимит не сохраняется, отказ пакета атомарен", () => memory(port => {
  const edges = Array.from({ length: 200001 }, (_, index) => ({ task: "A", dependsOn: String(index) }));
  expect(execute(core!, port, "large", edges)).toMatchObject({ error: { code: "limit_exceeded" } });
  expect(findCommand(port, "large")).toBeUndefined();
  expect(write(port, [ba, ab])).toMatchObject({ error: { code: "dependency_cycle", params: { path: ["A", "B", "A"], index: 1 } } });
  expect(write(port, [ab, { task: "foreign", dependsOn: "B" }])).toMatchObject({ error: { code: "invalid_id" } });
  expect(write(port, [ab, { ...bc, kind: "other" }])).toMatchObject({ error: { code: "unsupported_value" } });
  expect(rows(port)).toEqual([]);
  expect(revision(port)).toBe("0");
}), 30000);

it("Q9: отказ второй вставки откатывает первую и CAS", () => memory(port => {
  port.run(`CREATE TRIGGER refuse BEFORE INSERT ON task_dependency WHEN NEW.task_id='B' BEGIN SELECT RAISE(ABORT,'stop'); END`);
  expect(write(port, [ab, bc])).toMatchObject({ error: { code: "constraint_violation" } });
  expect(rows(port)).toEqual([]);
  expect(revision(port)).toBe("0");
}));

it("ADR-0013 §5: отказ ядра без записи и без запасного обхода", async () => {
  const failed = own(createRustCore({ exists: () => false }));
  await expect(failed.start()).rejects.toMatchObject({ code: "core_artifact_missing" });
  expect(failed.state()).toBe("failed");
  memory(port => {
    expect(write(port, [ab], undefined, "c", failed))
      .toMatchObject({ error: { code: "core_unavailable" } });
    expect(rows(port)).toEqual([]);
    expect(revision(port)).toBe("0");
    expect(port.all("SELECT * FROM command_log")).toEqual([]);
  });
});

it("PR-02b: единственный путь вставки и версии, нет прежнего обхода", () => {
  const root = new URL("../../src/", import.meta.url);
  const files = readdirSync(root, { recursive: true, encoding: "utf8" }).filter(file => /(?<!\.test)\.tsx?$/.test(file));
  const containing = (pattern: RegExp) => files.filter(file => pattern.test(readFileSync(new URL(file, root), "utf8"))).sort();
  expect(containing(/INSERT\s+(?:OR\s+\w+\s+)?INTO\s+task_dependency\b/i)).toEqual(["core/application/rust-task-graph.ts"]);
  expect(containing(/task_graph_rev/)).toEqual(["core/application/rust-task-graph.ts", "core/storage/meta.ts"]);
  expect(containing(/dependencies-legacy|support\/rust-graph/)).toEqual([]);
  const operation = readFileSync(new URL("core/application/rust-task-graph.ts", root), "utf8");
  expect(operation).toMatch(/compareAndSetMeta\(/);
  expect(operation).not.toMatch(/(?:INSERT INTO|UPDATE)\s+meta\b/i);
  expect(readFileSync(new URL("core/domain/dependencies.ts", root), "utf8")).not.toMatch(/while\s*\(|\bcursor\b|path\.push\(/);
});

it("K1, K5, K7: запись, повтор команды и повтор ребра", () => memory(port => {
  const old = vi.spyOn(legacy, "validateDependencyEdge");
  const success = { ok: true, status: "ok", value: { recorded: 1, already_exists: 0 } };
  expect(execute(core!, port, "one", [ab])).toEqual(success);
  expect(rows(port)).toEqual([{ task_id: "A", depends_on_task_id: "B", kind: "blocks" }]);
  expect(revision(port)).toBe("1");
  expect(findCommand(port, "one")).toMatchObject({ name: "decomposition.accept", outcome: success });
  expect(execute(core!, port, "one", [ab])).toEqual(success);
  expect(port.all("SELECT command_id FROM event")).toEqual([{ command_id: "one" }]);
  expect(rows(port)).toHaveLength(1);
  expect(execute(core!, port, "again", [ab])).toEqual({ ok: true, status: "ok", value: { recorded: 0, already_exists: 1 } });
  expect(rows(port)).toHaveLength(1);
  expect(revision(port)).toBe("1");
  expect(old).not.toHaveBeenCalled();
  old.mockRestore();
}));

it("K2, K6: отказ с путём в журнале, повтор не меняет базу", () => memory(port => {
  expect(execute(core!, port, "one", [ab, bc])).toMatchObject({ value: { recorded: 2 } });
  expect(rows(port)).toHaveLength(2);
  const rejected = { status: "rejected", error: { code: "dependency_cycle", retryable: false, params: { index: 0, path: ["A", "B", "C", "A"] } } };
  for (let attempt = 0; attempt < 2; attempt++) {
    expect(execute(core!, port, "two", [ca])).toMatchObject(rejected);
    expect(findCommand(port, "two")).toMatchObject({ name: "decomposition.accept", outcome: rejected });
    expect(rows(port)).toHaveLength(2);
    expect(port.all("SELECT * FROM task_dependency WHERE task_id='C'")).toEqual([]);
    expect(port.all("SELECT * FROM assignment")).toEqual([]);
    expect(port.all("SELECT * FROM outbox")).toEqual([]);
    expect(port.all("SELECT * FROM task WHERE current_assignment_id IS NOT NULL")).toEqual([]);
    expect(port.all("SELECT command_id FROM event")).toEqual([{ command_id: "one" }]);
    expect(revision(port)).toBe("1");
  }
}));

function hostMemory(fn: (port: SqlPort) => void) {
  const host = createStorageHost({ directory: false });
  try {
    const sql = createHostSql(host.storage);
    retainForWorker(sql);
    try { initialize(sql); fn(sql.port); } finally { sql.release(); }
  } finally { host.dispose(); }
}

function wal(fn: (port: SqlPort) => void) {
  withFileDatabases((first, second) => { initialize(first); fn(second.port); });
}

// Двойник хоста удерживает образец Statement до завершения воркера.
// Наблюдаем выполнение даже уже закэшированных выражений в обоих портах.
function traceSql(before: (sql: string) => void, fn: () => void) {
  const host = createStorageHost({ directory: false });
  try {
    const sample = host.storage.database().prepare("SELECT 1");
    const proto: {run(this: {source:string}, ...args: unknown[]): unknown} = Object.getPrototypeOf(sample);
    const run = proto.run;
    const spy = vi.spyOn(proto, "run").mockImplementation(function(this: {source:string}, ...args) {
      before(this.source);
      return run.apply(this, args);
    });
    try { fn(); } finally { spy.mockRestore(); }
  } finally { host.dispose(); }
}

const busy = { ok: false, status: "rejected", error: { code: "storage_busy", params: {}, retryable: true } };
const required = { ok: false, status: "rejected", error: { code: "invalid_argument", params: { reason: "immediate_required" }, retryable: false } };
const conflict = { ok: false, status: "conflict", error: { code: "rev_conflict", params: {}, retryable: true } };
const aborted = { ok: false, status: "unknown", error: { code: "transaction_aborted", params: {}, retryable: true } };

function unchanged(port: SqlPort) {
  expect(rows(port)).toEqual([]);
  expect(revision(port)).toBe("0");
  expect(port.get("SELECT rev FROM task WHERE id='A'")).toEqual({ rev: 1 });
  for (const table of ["command_log", "event", "assignment", "outbox"]) expect(port.all("SELECT * FROM " + table)).toEqual([]);
}

for (const setup of [memory, hostMemory, wal]) {
  it.each(["SQLITE_BUSY_SNAPSHOT", "SQLITE_BUSY"])("T794-02 " + setup.name + ": чужой %s до первого SQL", code => setup(port => {
    const original = Object.assign(new Error("отказ обработчика"), { code });
    let caught: unknown;
    try {
      graph.runGraphCommand(createUnitOfWork(port, () => null), () => { throw original; });
    } catch (error) { caught = error; }
    expect(caught).toBe(original);
    unchanged(port);
  }));

  it("T766 " + setup.name + ": обычный run открывает BEGIN, неподтверждённый режим не читает граф", () => setup(port => {
    const sql: string[] = [];
    const unit = createUnitOfWork(port, () => null);
    const get = vi.spyOn(port, "get");
    const all = vi.spyOn(port, "all");
    try {
      traceSql(text => sql.push(text), () => {
        expect(unit.run(tx => {
          const { immediate, ...unconfirmed } = tx;
          expect(immediate).toBe(false);
          return graph.recordTaskDependencies(unconfirmed, { campaignId: "c", edges: [ab] }, context());
        })).toEqual({ ok: true, value: required });
      });
      expect(sql).toEqual(["BEGIN", "COMMIT"]);
      expect(get).not.toHaveBeenCalled();
      expect(all).not.toHaveBeenCalled();
    } finally { get.mockRestore(); all.mockRestore(); }
  }));

  it("T766 " + setup.name + ": исключение после записи отменяет и граф, и версию", () => setup(port => {
    const unit = createUnitOfWork(port, () => null);
    const error = Object.assign(new Error("отказ обработчика"), { code: "SQLITE_BUSY" });
    expect(() => graph.runGraphCommand(unit, tx => {
      const written = graph.recordTaskDependencies(tx, { campaignId: "c", edges: [ab] }, context());
      expect(written).toMatchObject({ ok: true, value: { recorded: 1 } });
      expect(revision(port)).toBe("1");
      throw error;
    })).toThrow(error);
    unchanged(port);
  }));

  it("T766 " + setup.name + ": BUSY_SNAPSHOT на CAS внутри немедленной транзакции", () => setup(port => {
    const seen: string[] = [];
    traceSql(sql => {
      seen.push(sql);
      if (sql.startsWith("UPDATE meta")) throw Object.assign(new Error("снимок"), { code: "SQLITE_BUSY_SNAPSHOT" });
    }, () => port.transaction(() => {
      expect(execute(core!, port, "nested-snapshot", [ab])).toEqual(busy);
      expect(seen.slice(-2)).toEqual(["ROLLBACK TO sp1", "RELEASE sp1"]);
    }, { immediate: true }));
    unchanged(port);
  }));

  it("T766 " + setup.name + ": конфликт отменяет подготовительные записи", () => setup(port => {
    expect(execute(core!, port, "conflict", [ab], "3")).toEqual(conflict);
    unchanged(port);
  }));

  it("T766 " + setup.name + ": режим переданного Tx проверяется до чтения", () => setup(port => {
    const unit = createUnitOfWork(port, () => null);
    const ordinary = unit.run(tx => graph.recordTaskDependencies(tx, { campaignId: "c", edges: [ab] }, context()));
    expect(ordinary).toEqual({ ok: true, value: required });
    const nested = unit.run(() => unit.run(tx => tx.immediate), { immediate: true });
    expect(nested).toEqual({ ok: true, value: { ok: true, value: true } });
    expect(unit.run(tx => tx.immediate)).toEqual({ ok: true, value: false });
    unchanged(port);
  }));

  it("T766 " + setup.name + ": BEGIN после записи не повышается", () => setup(port => {
    const get = vi.spyOn(port, "get");
    const all = vi.spyOn(port, "all");
    try {
      port.transaction(() => {
        port.run("UPDATE task SET title=title WHERE id='A'");
        expect(execute(core!, port, "nested", [ab])).toEqual(required);
        expect(get).not.toHaveBeenCalled();
        expect(all).not.toHaveBeenCalled();
      });
    } finally { get.mockRestore(); all.mockRestore(); }
    unchanged(port);
  }));

  it("T766 " + setup.name + ": вложение наследует единственный BEGIN IMMEDIATE", () => setup(port => {
    const sql: string[] = [];
    traceSql(text => sql.push(text), () => {
      port.transaction(() => expect(execute(core!, port, "nested", [ab])).toMatchObject({ ok: true }), { immediate: true });
    });
    expect(sql.filter(text => text.startsWith("BEGIN"))).toEqual(["BEGIN IMMEDIATE"]);
    expect(rows(port)).toHaveLength(1);
    expect(revision(port)).toBe("1");
  }));

  it.each([
    { sql: "BEGIN IMMEDIATE", code: "SQLITE_BUSY_TIMEOUT", expected: busy },
    { sql: "UPDATE meta", code: "SQLITE_BUSY_SNAPSHOT", expected: busy },
    { sql: "COMMIT", code: "SQLITE_BUSY", expected: aborted },
  ])("T766 " + setup.name + ": $code на $sql", ({ sql, code, expected }) => setup(port => {
    const seen: string[] = [];
    traceSql(text => {
      seen.push(text);
      if (text.startsWith(sql)) throw Object.assign(new Error("Внедрённый отказ"), { code });
    }, () => expect(execute(core!, port, "fault", [ab])).toEqual(expected));
    if (sql === "BEGIN IMMEDIATE") expect(seen).toEqual(["BEGIN IMMEDIATE"]);
    else expect(seen.at(-1)).toBe("ROLLBACK");
    unchanged(port);
    expect(execute(core!, port, "fault", [ab])).toMatchObject({ ok: true });
  }));
}

it("T766 WAL: таймаут до входа в callback, повтор того же ID", () => withFileDatabases((first, second) => {
  initialize(first);
  const port = second.port;
  port.get("PRAGMA busy_timeout = 25");
  const get = vi.spyOn(port, "get");
  const invoke = vi.spyOn(core!, "call");
  try {
    first.port.transaction(() => {
      expect(execute(core!, port, "timeout", [ab])).toEqual(busy);
      expect(get).not.toHaveBeenCalled();
      expect(invoke).not.toHaveBeenCalled();
    }, { immediate: true });
  } finally { get.mockRestore(); invoke.mockRestore(); }
  unchanged(port);
  expect(execute(core!, port, "timeout", [ab])).toMatchObject({ ok: true });
  expect(rows(first.port)).toHaveLength(1);
  expect(revision(first.port)).toBe("1");
}));
