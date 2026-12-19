// P3C-04, src/adapters/bb/storage-start.ts (R-06(б)): «результат раннера → безопасный режим → единица работы».
// Двойник хоста — tests/support/fake-storage-host.ts (настоящая функция миграций хоста SDK, better-sqlite3 в памяти).
import { afterAll, describe, expect, it } from "vitest";
import { createStorageHost, disposeStorageHosts, retainForWorker } from "../../../tests/support/fake-storage-host.ts";
import { createHostSql } from "./storage.ts";
import { INITIAL_MIGRATION } from "../../core/storage/migrations/0001-initial.ts";
import { KNOWN_SCHEMA_VERSION, MIGRATION_DEFS } from "../../core/storage/migrations/index.ts";
import { flattenMigrations, MigrationHostRejected, schemaVersionStatement, type MigrationDef, type MigrationHost } from "../../core/storage/migrate.ts";
import { safeModeReasonOf, startStorage } from "./storage-start.ts";

afterAll(() => disposeStorageHosts());

const make = () => {
  const h = createStorageHost();
  const sql = createHostSql(h.storage);
  retainForWorker(sql);
  return { h, sql };
};

const BREAKING: MigrationDef = {
  logical: "0010",
  version: KNOWN_SCHEMA_VERSION + 1,
  group: "breaking",
  statements: ["CREATE TABLE later (x TEXT)", schemaVersionStatement(KNOWN_SCHEMA_VERSION + 1)],
};

describe("startStorage: ready", () => {
  it("(9) миграции применены, режим не включён, единица работы пишет, версия схемы — из определений", () => {
    const { sql } = make();
    const r = startStorage({ port: sql.port, host: sql.host, defs: MIGRATION_DEFS, now: () => 0, register: () => undefined });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.outcome).toEqual({ status: "ready", schemaVersion: 2 });
    expect(r.value.safeMode.current()).toBeNull();
    const w = r.value.uow.run((tx) => tx.run("INSERT INTO meta (key, value, created_at, updated_at, created_by) VALUES ('probe','1',1,1,'t')"));
    expect(w.ok).toBe(true);
    expect(r.value.uow.read((rd) => rd.get("SELECT value FROM meta WHERE key='probe'"))).toEqual({ value: "1" });
  });
});

describe("startStorage: безопасный режим", () => {
  it("(10) schema_too_new: хост применил больше, чем знает программа — запись отказ safe_mode, чтение работает", () => {
    const { sql } = make();
    sql.host.apply([...flattenMigrations(MIGRATION_DEFS), "CREATE TABLE future (x TEXT)"]);
    const r = startStorage({ port: sql.port, host: sql.host, defs: MIGRATION_DEFS, now: () => 0, register: () => undefined });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.outcome).toEqual({ status: "safe_mode", schemaVersion: 2, reason: "schema_too_new" });
    expect(r.value.safeMode.current()).toBe("schema_too_new");
    const w = r.value.uow.run((tx) => tx.run("INSERT INTO meta (key, value, created_at, updated_at, created_by) VALUES ('p','1',1,1,'t')"));
    expect(w.ok).toBe(false);
    if (!w.ok) expect(w.error).toMatchObject({ code: "safe_mode", reason: "schema_too_new" });
    expect(r.value.uow.read((rd) => rd.get("SELECT COUNT(*) AS n FROM meta WHERE key='p'"))).toEqual({ n: 0 });
  });

  it("(10) backup_required: впереди breaking без проверенной копии — применён префикс, запись отказ, чтение работает", () => {
    const { sql } = make();
    // Обновление установленной версии 1: breaking-миграция 2 приходит позже, копии нет.
    expect(startStorage({ port: sql.port, host: sql.host, defs: MIGRATION_DEFS, now: () => 0, register: () => undefined }).ok).toBe(true);
    const r = startStorage({ port: sql.port, host: sql.host, defs: [...MIGRATION_DEFS, BREAKING], now: () => 0, register: () => undefined });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.outcome).toEqual({ status: "safe_mode", schemaVersion: 2, reason: "backup_required" });
    expect(r.value.safeMode.current()).toBe("backup_required");
    const w = r.value.uow.run((tx) => tx.run("CREATE TABLE nope (x TEXT)"));
    expect(w.ok).toBe(false);
    if (!w.ok) expect(w.error.code).toBe("safe_mode");
    expect(r.value.uow.read((rd) => rd.get("SELECT 1 AS present FROM sqlite_master WHERE name='later'"))).toBeUndefined();
    expect(r.value.uow.read((rd) => rd.get("SELECT value FROM meta WHERE key='schema_version'"))).toEqual({ value: "2" });
  });
});

describe("S-08: хранилище не открывается (ADR-0003 §3 п.1, вариант (а))", () => {
  it("исключение раннера: порт упал посреди запуска (хэндл базы отключён) — отказ migration_failed/runner_exception, обработчики не регистрируются, текст без деталей", () => {
    const { sql } = make();
    sql.release();
    let registered = 0;
    const r = startStorage({ port: sql.port, host: sql.host, defs: MIGRATION_DEFS, now: () => 0, register: () => void (registered += 1) });
    expect(r).toMatchObject({ ok: false, error: { code: "migration_failed", reason: "runner_exception" } });
    if (!r.ok) expect(r.error.message).not.toContain("отключён");
    expect(registered).toBe(0);
  });

  it("исключение раннера любого вида: reason runner_exception, исходный объект ошибки не пробрасывается", () => {
    const { sql } = make();
    const host: MigrationHost = { appliedCount: () => { throw new Error("boom S3CR3T"); }, apply: () => undefined };
    let registered = 0;
    const r = startStorage({ port: sql.port, host, defs: MIGRATION_DEFS, now: () => 0, register: () => void (registered += 1) });
    expect(r).toMatchObject({ ok: false, error: { code: "migration_failed", reason: "runner_exception" } });
    expect(JSON.stringify(r)).not.toContain("S3CR3T");
    expect(registered).toBe(0);
  });

  it("R2-S1: исключение раннера с code SQLITE_CORRUPT — в отказе {name, code}, литерал из message нигде; журнал не обещан", () => {
    const { sql } = make();
    const corrupt = Object.assign(new Error("database disk image is malformed: S3CR3T"), { name: "SqliteError", code: "SQLITE_CORRUPT" });
    const host: MigrationHost = { appliedCount: () => { throw corrupt; }, apply: () => undefined };
    const r = startStorage({ port: sql.port, host, defs: MIGRATION_DEFS, now: () => 0, register: () => undefined });
    expect(r).toMatchObject({
      ok: false,
      error: { code: "migration_failed", reason: "runner_exception", cause: { name: "SqliteError", code: "SQLITE_CORRUPT" } },
    });
    if (r.ok) return;
    expect(r.error.cause).toEqual({ name: "SqliteError", code: "SQLITE_CORRUPT" });
    expect(JSON.stringify(r)).not.toContain("S3CR3T");
    expect(r.error.message).not.toContain("журнал");
  });

  it("R2-S1: name и code с посторонним текстом не попадают в результат как есть", () => {
    const { sql } = make();
    const evil = Object.assign(new Error("x"), { name: "Err S3CR3T value", code: "lower S3CR3T" });
    const host: MigrationHost = { appliedCount: () => { throw evil; }, apply: () => undefined };
    const r = startStorage({ port: sql.port, host, defs: MIGRATION_DEFS, now: () => 0, register: () => undefined });
    expect(r).toMatchObject({ ok: false, error: { reason: "runner_exception", cause: { name: "Error" } } });
    expect(JSON.stringify(r)).not.toContain("S3CR3T");
    if (!r.ok) expect(r.error.cause).toEqual({ name: "Error" });
  });

  it("R2-S1: брошено не Error (строка) — cause {name:\"Error\"}, текст не виден", () => {
    const { sql } = make();
    const host: MigrationHost = { appliedCount: () => { throw "S3CR3T-plain"; }, apply: () => undefined };
    const r = startStorage({ port: sql.port, host, defs: MIGRATION_DEFS, now: () => 0, register: () => undefined });
    expect(r).toMatchObject({ ok: false, error: { cause: { name: "Error" } } });
    expect(JSON.stringify(r)).not.toContain("S3CR3T-plain");
  });

  it("T213-S1: хост при применении бросил SQLITE_CORRUPT — отказ migration_failed с cause {SqliteError, SQLITE_CORRUPT}, текста хоста нет", () => {
    const h = createStorageHost();
    const corrupt = Object.assign(new Error("database disk image is malformed: S3CR3T"), { name: "SqliteError", code: "SQLITE_CORRUPT" });
    const sql = createHostSql({ ...h.storage, migrate: () => { throw corrupt; } });
    retainForWorker(sql);
    let registered = 0;
    const r = startStorage({ port: sql.port, host: sql.host, defs: MIGRATION_DEFS, now: () => 0, register: () => void (registered += 1) });
    expect(r).toMatchObject({ ok: false, error: { code: "migration_failed", reason: "runner_exception" } });
    if (r.ok) return;
    expect(r.error.cause).toEqual({ name: "SqliteError", code: "SQLITE_CORRUPT" });
    expect(JSON.stringify(r)).not.toContain("S3CR3T");
    expect(registered).toBe(0);
  });

  it("T213-S1: отказ оператора (SQLITE_ERROR) остаётся reason migration_failed без cause", () => {
    const h = createStorageHost();
    const bad = Object.assign(new Error("near \"S3CR3T\": syntax error"), { name: "SqliteError", code: "SQLITE_ERROR" });
    const sql = createHostSql({ ...h.storage, migrate: () => { throw bad; } });
    retainForWorker(sql);
    const r = startStorage({ port: sql.port, host: sql.host, defs: MIGRATION_DEFS, now: () => 0, register: () => undefined });
    expect(r).toMatchObject({ ok: false, error: { code: "migration_failed", reason: "migration_failed" } });
    if (!r.ok) expect(r.error.cause).toBeUndefined();
    expect(JSON.stringify(r)).not.toContain("S3CR3T");
  });

  it("T226-M1: хост при применении бросил SQLITE_CONSTRAINT_UNIQUE — отказ migration_failed/migration_failed без cause, текста нет", () => {
    const h = createStorageHost();
    const bad = Object.assign(new Error("UNIQUE constraint failed: S3CR3T"), { name: "SqliteError", code: "SQLITE_CONSTRAINT_UNIQUE" });
    const sql = createHostSql({ ...h.storage, migrate: () => { throw bad; } });
    retainForWorker(sql);
    let registered = 0;
    const r = startStorage({ port: sql.port, host: sql.host, defs: MIGRATION_DEFS, now: () => 0, register: () => void (registered += 1) });
    expect(r).toMatchObject({ ok: false, error: { code: "migration_failed", reason: "migration_failed" } });
    if (!r.ok) expect(r.error.cause).toBeUndefined();
    expect(JSON.stringify(r)).not.toContain("S3CR3T");
    expect(registered).toBe(0);
  });

  it("M10/M11: имя и код длиной ровно 64 принимаются, 65 — нет", () => {
    const run = (name: string, code: string) => {
      const { sql } = make();
      const thrown = Object.assign(new Error("x"), { name, code });
      const host: MigrationHost = { appliedCount: () => { throw thrown; }, apply: () => undefined };
      const r = startStorage({ port: sql.port, host, defs: MIGRATION_DEFS, now: () => 0, register: () => undefined });
      return r.ok ? undefined : r.error.cause;
    };
    const n64 = `E${"a".repeat(63)}`;
    const c64 = `E${"A".repeat(63)}`;
    expect(n64).toHaveLength(64);
    expect(run(n64, c64)).toEqual({ name: n64, code: c64 });
    expect(run(`${n64}a`, c64)).toEqual({ name: "Error", code: c64 });
    expect(run(n64, `${c64}A`)).toEqual({ name: n64 });
  });

  it("M12/M13: код со строчными буквами и код, начинающийся с цифры, отвергаются; имя с цифры — тоже", () => {
    const run = (name: string, code: string) => {
      const { sql } = make();
      const thrown = Object.assign(new Error("x"), { name, code });
      const host: MigrationHost = { appliedCount: () => { throw thrown; }, apply: () => undefined };
      const r = startStorage({ port: sql.port, host, defs: MIGRATION_DEFS, now: () => 0, register: () => undefined });
      return r.ok ? undefined : r.error.cause;
    };
    expect(run("SqliteError", "sqlite_corrupt")).toEqual({ name: "SqliteError" });
    expect(run("SqliteError", "SQLITE_corrupt")).toEqual({ name: "SqliteError" });
    expect(run("SqliteError", "1SQLITE")).toEqual({ name: "SqliteError" });
    expect(run("1Error", "SQLITE_CORRUPT")).toEqual({ name: "Error", code: "SQLITE_CORRUPT" });
  });

  it("D-03: бросающий геттер name или code — отказ migration_failed/runner_exception, cause нет, исключение наружу не выходит, текст не утекает", () => {
    const throwers: Record<string, () => unknown> = {
      "геттер name": () => Object.defineProperty(new Error("x"), "name", { get() { throw new Error("S3CR3T-name"); } }),
      "геттер code": () => Object.defineProperty(new Error("x"), "code", { get() { throw new Error("S3CR3T-code"); } }),
      "Proxy": () => new Proxy({}, { get() { throw new Error("S3CR3T-proxy"); } }),
    };
    for (const [label, make_] of Object.entries(throwers)) {
      const { sql } = make();
      const host: MigrationHost = { appliedCount: () => { throw make_(); }, apply: () => undefined };
      let registered = 0;
      let r: ReturnType<typeof startStorage> | undefined;
      expect(() => { r = startStorage({ port: sql.port, host, defs: MIGRATION_DEFS, now: () => 0, register: () => void (registered += 1) }); }, label).not.toThrow();
      expect(r, label).toMatchObject({ ok: false, error: { code: "migration_failed", reason: "runner_exception" } });
      if (r && !r.ok) expect(r.error.cause, label).toBeUndefined();
      expect(JSON.stringify(r), label).not.toContain("S3CR3T");
      expect(registered, label).toBe(0);
    }
  });

  it("D-03: геттер, отдающий верное значение в первый раз и бросающий во второй, не даёт ни исключения, ни cause", () => {
    const { sql } = make();
    let reads = 0;
    const flaky = {};
    Object.defineProperty(flaky, "name", { get() { reads += 1; if (reads > 1) throw new Error("S3CR3T-flaky"); return "SqliteError"; } });
    const host: MigrationHost = { appliedCount: () => { throw flaky; }, apply: () => undefined };
    let r: ReturnType<typeof startStorage> | undefined;
    expect(() => { r = startStorage({ port: sql.port, host, defs: MIGRATION_DEFS, now: () => 0, register: () => undefined }); }).not.toThrow();
    expect(r).toMatchObject({ ok: false, error: { reason: "runner_exception", cause: { name: "SqliteError" } } });
    expect(JSON.stringify(r)).not.toContain("S3CR3T");
  });

  it("N-1: упавший и изменённый оператор миграции — текст хоста в сообщение не попадает, причина в reason", () => {
    for (const [kind, reason] of [["failed", "migration_failed"], ["modified", "migration_modified"]] as const) {
      const { sql } = make();
      const host: MigrationHost = { appliedCount: () => 0, apply: () => { throw new MigrationHostRejected(kind, "boom-LEAK-1"); } };
      let registered = 0;
      const r = startStorage({ port: sql.port, host, defs: MIGRATION_DEFS, now: () => 0, register: () => void (registered += 1) });
      expect(r).toMatchObject({ ok: false, error: { code: "migration_failed", reason } });
      expect(JSON.stringify(r)).not.toContain("boom-LEAK-1");
      expect(registered).toBe(0);
    }
  });

  it("schema_too_new остаётся безопасным режимом: единица работы создана, чтение работает", () => {
    const { sql } = make();
    sql.host.apply([...flattenMigrations(MIGRATION_DEFS), "CREATE TABLE future (x TEXT)"]);
    let registered = 0;
    const r = startStorage({ port: sql.port, host: sql.host, defs: MIGRATION_DEFS, now: () => 0, register: () => void (registered += 1) });
    expect(r.ok).toBe(true);
    expect(registered).toBe(1);
  });
});

describe("P3A-04f R-01: срок копии на рабочем пути запуска", () => {
  const T = 1_800_000_000_000;
  const permit = (sql: ReturnType<typeof make>["sql"], at: number) => {
    for (const [key, value] of [["backup_verified_for_version", String(KNOWN_SCHEMA_VERSION + 1)], ["backup_last_sha256", "b".repeat(64)], ["backup_last_file", "copy.db"], ["backup_last_verified_at", String(at)]] as const) {
      sql.port.run("INSERT INTO meta (key, value, created_at, updated_at, created_by) VALUES (?, ?, 1, 1, 't')", [key, value]);
    }
  };
  const startPlain = (sql: ReturnType<typeof make>["sql"]) =>
    startStorage({ port: sql.port, host: sql.host, defs: MIGRATION_DEFS, now: () => T, register: () => undefined });
  const startAt = (sql: ReturnType<typeof make>["sql"], now: number) =>
    startStorage({ port: sql.port, host: sql.host, defs: [...MIGRATION_DEFS, BREAKING], now: () => now, register: () => undefined });
  const laterExists = (sql: ReturnType<typeof make>["sql"]) => sql.port.get("SELECT 1 AS present FROM sqlite_master WHERE name='later'") !== undefined;

  it("копия от 1970 года (T = 1 мс), старт сейчас → backup_required, группа не применена", () => {
    const { sql } = make();
    expect(startPlain(sql).ok).toBe(true);
    // база уже на версии 1 без breaking; затем разрешение с древней отметкой
    permit(sql, 1);
    const r = startAt(sql, T);
    expect(r.ok && r.value.outcome).toEqual({ status: "safe_mode", schemaVersion: 2, reason: "backup_required" });
    expect(laterExists(sql)).toBe(false);
  });

  it("копия старше 24 ч на 1 мс → backup_required; ровно 24 ч и свежая → группа применена", () => {
    const old = make().sql;
    startPlain(old);
    permit(old, T);
    const late = startAt(old, T + 86_400_001);
    expect(late.ok && late.value.outcome).toEqual({ status: "safe_mode", schemaVersion: 2, reason: "backup_required" });
    expect(laterExists(old)).toBe(false);
    const edge = startAt(old, T + 86_400_000);
    expect(edge.ok && edge.value.outcome).toEqual({ status: "ready", schemaVersion: 3 });
    expect(laterExists(old)).toBe(true);
    const fresh = make().sql;
    startPlain(fresh);
    permit(fresh, T);
    const ok = startAt(fresh, T + 1000);
    expect(ok.ok && ok.value.outcome).toEqual({ status: "ready", schemaVersion: 3 });
    expect(laterExists(fresh)).toBe(true);
  });
});

describe("P3A-04f: additive-миграция 0101 копии не требует", () => {
  it("база версии 1 получает версию 2 без копии и без разрешения: ready, backup_* в meta не появляются", () => {
    const { sql } = make();
    expect(startStorage({ port: sql.port, host: sql.host, defs: [INITIAL_MIGRATION], now: () => 1_800_000_000_000, register: () => undefined }).ok).toBe(true);
    const r = startStorage({ port: sql.port, host: sql.host, defs: MIGRATION_DEFS, now: () => 1_800_000_000_000, register: () => undefined });
    expect(r.ok && r.value.outcome).toEqual({ status: "ready", schemaVersion: 2 });
    expect(sql.port.get("SELECT COUNT(*) AS n FROM meta WHERE key LIKE 'backup\\_%' ESCAPE '\\'")).toEqual({ n: 0 });
  });
});

describe("P3C-04b (8): пустая база без обхода", () => {
  it("breaking-миграция на пустой базе → ready: копии не требуется, терять нечего", () => {
    const { sql } = make();
    const r = startStorage({ port: sql.port, host: sql.host, defs: [...MIGRATION_DEFS, BREAKING], now: () => 0, register: () => undefined });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.value.outcome).toEqual({ status: "ready", schemaVersion: 3 });
      expect(r.value.safeMode.current()).toBeNull();
    }
  });

  it("meta без столбца value → safe_mode schema_unreadable (чтение работает), а не исключение", () => {
    const { sql } = make();
    sql.host.apply(["CREATE TABLE meta (key TEXT PRIMARY KEY)"]);
    const r = startStorage({ port: sql.port, host: sql.host, defs: MIGRATION_DEFS, now: () => 0, register: () => undefined });
    expect(r).toMatchObject({ ok: true, value: { outcome: { status: "safe_mode", reason: "schema_unreadable" } } });
  });
});

describe("fail-closed (M-02)", () => {
  it("исход safe_mode без причины не открывает запись: причина schema_unreadable", () => {
    expect(safeModeReasonOf({ status: "safe_mode", schemaVersion: 1 })).toBe("schema_unreadable");
    expect(safeModeReasonOf({ status: "safe_mode", schemaVersion: 1, reason: "backup_required" })).toBe("backup_required");
    expect(safeModeReasonOf({ status: "ready", schemaVersion: 1 })).toBeNull();
  });
});

describe("startStorage: порядок запуска (ADR-0003 §3 п.1–5)", () => {
  it("(11) миграции выполняются до регистрации обработчиков; обработчики получают готовую единицу работы", () => {
    const { sql } = make();
    const log: string[] = [];
    const host: MigrationHost = {
      appliedCount: () => sql.host.appliedCount(),
      apply: (s) => (log.push("migrate"), sql.host.apply(s)),
    };
    const r = startStorage({
      now: () => 0,
      port: sql.port,
      host,
      defs: MIGRATION_DEFS,
      register: (s) => log.push(`register:${s.outcome.status}:${s.uow.read((rd) => rd.get("SELECT 1 AS present FROM sqlite_master WHERE name='meta'") !== undefined)}`),
    });
    expect(r.ok).toBe(true);
    expect(log).toEqual(["migrate", "register:ready:true"]);
  });

  it("(11) упавшая миграция: обработчики не регистрируются, результат — ошибка migration_failed", () => {
    const { sql } = make();
    const bad: MigrationDef = { ...MIGRATION_DEFS[0] as MigrationDef, statements: ["CREATE TABLE a (x TEXT)", "INSERT INTO нет_такой (x) VALUES (1)", schemaVersionStatement(1)] };
    let registered = 0;
    const r = startStorage({ port: sql.port, host: sql.host, defs: [bad], now: () => 0, register: () => void (registered += 1) });
    expect(r).toMatchObject({ ok: false, error: { code: "migration_failed" } });
    expect(registered).toBe(0);
  });

  it("(11) изменённый выпущенный оператор: migration_modified, обработчики не регистрируются", () => {
    const { sql } = make();
    const released = flattenMigrations(MIGRATION_DEFS);
    sql.host.apply([`${released[0] as string} `, ...released.slice(1)]);
    let registered = 0;
    const r = startStorage({ port: sql.port, host: sql.host, defs: MIGRATION_DEFS, now: () => 0, register: () => void (registered += 1) });
    expect(r).toMatchObject({ ok: false, error: { code: "migration_failed", reason: "migration_modified" } });
    expect(registered).toBe(0);
  });

  it("оператор из нескольких инструкций отвергается правилом ядра до обращения к хосту", () => {
    const { sql } = make();
    let calls = 0;
    const host: MigrationHost = { appliedCount: () => 0, apply: () => void (calls += 1) };
    const multi: MigrationDef = { logical: "0010", version: 2, group: "additive", statements: ["CREATE TABLE a (x TEXT); CREATE TABLE b (x TEXT)", schemaVersionStatement(2)] };
    const r = startStorage({ port: sql.port, host, defs: [multi], now: () => 0, register: () => undefined });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatchObject({ code: "migration_lock_violation", reason: "multi_statement" });
    expect(calls).toBe(0);
  });
});
