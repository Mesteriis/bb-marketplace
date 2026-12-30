// P3C-04, src/adapters/bb/storage-start.ts (R-06(б)): «результат раннера → безопасный режим → единица работы».
// Двойник хоста — tests/support/fake-storage-host.ts (настоящая функция миграций хоста SDK, better-sqlite3 в памяти).
import { afterAll, describe, expect, it, vi } from "vitest";
import { createStorageHost, disposeStorageHosts, retainForWorker } from "../../../tests/support/fake-storage-host.ts";
import { initIdentity } from "../../core/storage/instance-identity.ts";
import * as migrationRunner from "../../core/storage/migrate.ts";
import * as backupRunner from "../../core/storage/backup/run.ts";
import { createHostSql } from "./storage.ts";
import { INITIAL_MIGRATION } from "../../core/storage/migrations/0001-initial.ts";
import { MIGRATION_DEFS } from "../../core/storage/migrations/index.ts";
import { flattenMigrations, MigrationHostRejected, schemaVersionStatement, type MigrationDef, type MigrationHost } from "../../core/storage/migrate.ts";
import { preStartQuarantine, safeModeReasonOf, startStorage, type StorageStartDeps } from "./storage-start.ts";
import { createTestBackupFiles, fileExists, makeTempDir, removeTempDirs, withTruncatingVacuum } from "../../../tests/support/backup-files.ts";
import type { KvPort } from "../../core/storage/kv-port.ts";
import type { SqlPort } from "../../core/storage/sql-port.ts";
import { readdirSync } from "node:fs";

afterAll(() => {
  removeTempDirs();
  disposeStorageHosts();
});

const make = () => {
  const h = createStorageHost();
  const sql = createHostSql(h.storage);
  retainForWorker(sql);
  return { h, sql };
};

// Тесты не зависят от последней версии (P3A-04g): работают с префиксом из трёх миграций (0001, 0101, 0010, версия 3).
// Число 3 зафиксировано здесь намеренно: выпуск следующей миграции этот файл не меняет.
const RELEASED_DEFS = MIGRATION_DEFS.slice(0, 3);
const RELEASED_VERSION = 3;

// Фикстуры носят номера 0011 и 0012, не занятые выпущенными миграциями (0001, 0101, 0010): раннер отвергает повтор номера.
const BREAKING: MigrationDef = {
  logical: "0011",
  version: RELEASED_VERSION + 1,
  group: "breaking",
  statements: ["CREATE TABLE later (x TEXT)", schemaVersionStatement(RELEASED_VERSION + 1)],
};

function instance(sql: ReturnType<typeof make>["sql"], defs: readonly MigrationDef[], time: number) {
  const now = () => time;
  const started = startStorage({ ...sql, defs, now, register: vi.fn(), backup: null, quarantine: null });
  expect(started.ok).toBe(true);
  if (!started.ok) throw new Error("Не удалось открыть тестовую базу");
  let seq = 0;
  expect(initIdentity(started.value.uow, { newId: () => `uuid-${++seq}`, now, createdBy: "system" }).ok).toBe(true);
}

// @ts-expect-error P3C-04g: отсутствие карантина нужно передавать явно.
const missingQuarantine: Pick<StorageStartDeps, "quarantine"> = {};

describe("startStorage: ready", () => {
  it("(9) миграции применены, режим не включён, единица работы пишет, версия схемы — из определений", () => {
    const { sql } = make();
    const r = startStorage({ quarantine: null, backup: null, port: sql.port, host: sql.host, defs: RELEASED_DEFS, now: () => 0, register: () => undefined });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.outcome).toEqual({ status: "ready", schemaVersion: 3 });
    expect(r.value.safeMode.current()).toBeNull();
    const w = r.value.uow.run((tx) => tx.run("INSERT INTO meta (key, value, created_at, updated_at, created_by) VALUES ('probe','1',1,1,'t')"));
    expect(w.ok).toBe(true);
    expect(r.value.uow.read((rd) => rd.get("SELECT value FROM meta WHERE key='probe'"))).toEqual({ value: "1" });
  });
});

describe("startStorage: безопасный режим", () => {
  it("(10) schema_too_new: хост применил больше, чем знает программа — запись отказ safe_mode, чтение работает", () => {
    const { sql } = make();
    sql.host.apply([...flattenMigrations(RELEASED_DEFS), "CREATE TABLE future (x TEXT)"]);
    const r = startStorage({ quarantine: null, backup: null, port: sql.port, host: sql.host, defs: RELEASED_DEFS, now: () => 0, register: () => undefined });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.outcome).toEqual({ status: "safe_mode", schemaVersion: 3, reason: "schema_too_new" });
    expect(r.value.safeMode.current()).toBe("schema_too_new");
    const w = r.value.uow.run((tx) => tx.run("INSERT INTO meta (key, value, created_at, updated_at, created_by) VALUES ('p','1',1,1,'t')"));
    expect(w.ok).toBe(false);
    if (!w.ok) expect(w.error).toMatchObject({ code: "safe_mode", reason: "schema_too_new" });
    expect(r.value.uow.read((rd) => rd.get("SELECT COUNT(*) AS n FROM meta WHERE key='p'"))).toEqual({ n: 0 });
  });

  it("(10) backup_required: впереди breaking без проверенной копии — применён префикс, запись отказ, чтение работает", () => {
    const { sql } = make();
    // Обновление установленной версии 1: breaking-миграция 2 приходит позже, копии нет.
    expect(startStorage({ quarantine: null, backup: null, port: sql.port, host: sql.host, defs: RELEASED_DEFS, now: () => 0, register: () => undefined }).ok).toBe(true);
    const r = startStorage({ quarantine: null, backup: null, port: sql.port, host: sql.host, defs: [...RELEASED_DEFS, BREAKING], now: () => 0, register: () => undefined });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.outcome).toEqual({ status: "safe_mode", schemaVersion: 3, reason: "backup_required" });
    expect(r.value.safeMode.current()).toBe("backup_required");
    const w = r.value.uow.run((tx) => tx.run("CREATE TABLE nope (x TEXT)"));
    expect(w.ok).toBe(false);
    if (!w.ok) expect(w.error.code).toBe("safe_mode");
    expect(r.value.uow.read((rd) => rd.get("SELECT 1 AS present FROM sqlite_master WHERE name='later'"))).toBeUndefined();
    expect(r.value.uow.read((rd) => rd.get("SELECT value FROM meta WHERE key='schema_version'"))).toEqual({ value: "3" });
  });
});

describe("S-08: хранилище не открывается (ADR-0003 §3 п.1, вариант (а))", () => {
  it("исключение раннера: порт упал посреди запуска (хэндл базы отключён) — отказ migration_failed/runner_exception, обработчики не регистрируются, текст без деталей", () => {
    const { sql } = make();
    sql.release();
    let registered = 0;
    const r = startStorage({ quarantine: null, backup: null, port: sql.port, host: sql.host, defs: RELEASED_DEFS, now: () => 0, register: () => void (registered += 1) });
    expect(r).toMatchObject({ ok: false, error: { code: "migration_failed", reason: "runner_exception" } });
    if (!r.ok) expect(r.error.message).not.toContain("отключён");
    expect(registered).toBe(0);
  });

  it("исключение раннера любого вида: reason runner_exception, исходный объект ошибки не пробрасывается", () => {
    const { sql } = make();
    const host: MigrationHost = { appliedCount: () => { throw new Error("boom S3CR3T"); }, apply: () => undefined };
    let registered = 0;
    const r = startStorage({ quarantine: null, backup: null, port: sql.port, host, defs: RELEASED_DEFS, now: () => 0, register: () => void (registered += 1) });
    expect(r).toMatchObject({ ok: false, error: { code: "migration_failed", reason: "runner_exception" } });
    expect(JSON.stringify(r)).not.toContain("S3CR3T");
    expect(registered).toBe(0);
  });

  it("R2-S1: исключение раннера с code SQLITE_CORRUPT — в отказе {name, code}, литерал из message нигде; журнал не обещан", () => {
    const { sql } = make();
    const corrupt = Object.assign(new Error("database disk image is malformed: S3CR3T"), { name: "SqliteError", code: "SQLITE_CORRUPT" });
    const host: MigrationHost = { appliedCount: () => { throw corrupt; }, apply: () => undefined };
    const r = startStorage({ quarantine: null, backup: null, port: sql.port, host, defs: RELEASED_DEFS, now: () => 0, register: () => undefined });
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
    const r = startStorage({ quarantine: null, backup: null, port: sql.port, host, defs: RELEASED_DEFS, now: () => 0, register: () => undefined });
    expect(r).toMatchObject({ ok: false, error: { reason: "runner_exception", cause: { name: "Error" } } });
    expect(JSON.stringify(r)).not.toContain("S3CR3T");
    if (!r.ok) expect(r.error.cause).toEqual({ name: "Error" });
  });

  it("R2-S1: брошено не Error (строка) — cause {name:\"Error\"}, текст не виден", () => {
    const { sql } = make();
    const host: MigrationHost = { appliedCount: () => { throw "S3CR3T-plain"; }, apply: () => undefined };
    const r = startStorage({ quarantine: null, backup: null, port: sql.port, host, defs: RELEASED_DEFS, now: () => 0, register: () => undefined });
    expect(r).toMatchObject({ ok: false, error: { cause: { name: "Error" } } });
    expect(JSON.stringify(r)).not.toContain("S3CR3T-plain");
  });

  it("T213-S1: хост при применении бросил SQLITE_CORRUPT — отказ migration_failed с cause {SqliteError, SQLITE_CORRUPT}, текста хоста нет", () => {
    const h = createStorageHost();
    const corrupt = Object.assign(new Error("database disk image is malformed: S3CR3T"), { name: "SqliteError", code: "SQLITE_CORRUPT" });
    const sql = createHostSql({ ...h.storage, migrate: () => { throw corrupt; } });
    retainForWorker(sql);
    let registered = 0;
    const r = startStorage({ quarantine: null, backup: null, port: sql.port, host: sql.host, defs: RELEASED_DEFS, now: () => 0, register: () => void (registered += 1) });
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
    const r = startStorage({ quarantine: null, backup: null, port: sql.port, host: sql.host, defs: RELEASED_DEFS, now: () => 0, register: () => undefined });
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
    const r = startStorage({ quarantine: null, backup: null, port: sql.port, host: sql.host, defs: RELEASED_DEFS, now: () => 0, register: () => void (registered += 1) });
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
      const r = startStorage({ quarantine: null, backup: null, port: sql.port, host, defs: RELEASED_DEFS, now: () => 0, register: () => undefined });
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
      const r = startStorage({ quarantine: null, backup: null, port: sql.port, host, defs: RELEASED_DEFS, now: () => 0, register: () => undefined });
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
      expect(() => { r = startStorage({ quarantine: null, backup: null, port: sql.port, host, defs: RELEASED_DEFS, now: () => 0, register: () => void (registered += 1) }); }, label).not.toThrow();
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
    expect(() => { r = startStorage({ quarantine: null, backup: null, port: sql.port, host, defs: RELEASED_DEFS, now: () => 0, register: () => undefined }); }).not.toThrow();
    expect(r).toMatchObject({ ok: false, error: { reason: "runner_exception", cause: { name: "SqliteError" } } });
    expect(JSON.stringify(r)).not.toContain("S3CR3T");
  });

  it("N-1: упавший и изменённый оператор миграции — текст хоста в сообщение не попадает, причина в reason", () => {
    for (const [kind, reason] of [["failed", "migration_failed"], ["modified", "migration_modified"]] as const) {
      const { sql } = make();
      const host: MigrationHost = { appliedCount: () => 0, apply: () => { throw new MigrationHostRejected(kind, "boom-LEAK-1"); } };
      let registered = 0;
      const r = startStorage({ quarantine: null, backup: null, port: sql.port, host, defs: RELEASED_DEFS, now: () => 0, register: () => void (registered += 1) });
      expect(r).toMatchObject({ ok: false, error: { code: "migration_failed", reason } });
      expect(JSON.stringify(r)).not.toContain("boom-LEAK-1");
      expect(registered).toBe(0);
    }
  });

  it("schema_too_new остаётся безопасным режимом: единица работы создана, чтение работает", () => {
    const { sql } = make();
    sql.host.apply([...flattenMigrations(RELEASED_DEFS), "CREATE TABLE future (x TEXT)"]);
    let registered = 0;
    const r = startStorage({ quarantine: null, backup: null, port: sql.port, host: sql.host, defs: RELEASED_DEFS, now: () => 0, register: () => void (registered += 1) });
    expect(r.ok).toBe(true);
    expect(registered).toBe(1);
  });
});

describe("P3A-04f R-01: срок копии на рабочем пути запуска", () => {
  const T = 1_800_000_000_000;
  const permit = (sql: ReturnType<typeof make>["sql"], at: number) => {
    for (const [key, value] of [["backup_verified_for_version", String(RELEASED_VERSION + 1)], ["backup_last_sha256", "b".repeat(64)], ["backup_last_file", "copy.db"], ["backup_last_verified_at", String(at)]] as const) {
      sql.port.run("INSERT INTO meta (key, value, created_at, updated_at, created_by) VALUES (?, ?, 1, 1, 't')", [key, value]);
    }
  };
  const startPlain = (sql: ReturnType<typeof make>["sql"]) =>
    startStorage({ quarantine: null, backup: null, port: sql.port, host: sql.host, defs: RELEASED_DEFS, now: () => T, register: () => undefined });
  const startAt = (sql: ReturnType<typeof make>["sql"], now: number) =>
    startStorage({ quarantine: null, backup: null, port: sql.port, host: sql.host, defs: [...RELEASED_DEFS, BREAKING], now: () => now, register: () => undefined });
  const laterExists = (sql: ReturnType<typeof make>["sql"]) => sql.port.get("SELECT 1 AS present FROM sqlite_master WHERE name='later'") !== undefined;

  it("копия от 1970 года (T = 1 мс), старт сейчас → backup_required, группа не применена", () => {
    const { sql } = make();
    expect(startPlain(sql).ok).toBe(true);
    // база уже на версии 1 без breaking; затем разрешение с древней отметкой
    permit(sql, 1);
    const r = startAt(sql, T);
    expect(r.ok && r.value.outcome).toEqual({ status: "safe_mode", schemaVersion: 3, reason: "backup_required" });
    expect(laterExists(sql)).toBe(false);
  });

  it("копия старше 24 ч на 1 мс → backup_required; ровно 24 ч и свежая → группа применена", () => {
    const old = make().sql;
    startPlain(old);
    permit(old, T);
    const late = startAt(old, T + 86_400_001);
    expect(late.ok && late.value.outcome).toEqual({ status: "safe_mode", schemaVersion: 3, reason: "backup_required" });
    expect(laterExists(old)).toBe(false);
    const edge = startAt(old, T + 86_400_000);
    expect(edge.ok && edge.value.outcome).toEqual({ status: "ready", schemaVersion: 4 });
    expect(laterExists(old)).toBe(true);
    const fresh = make().sql;
    startPlain(fresh);
    permit(fresh, T);
    const ok = startAt(fresh, T + 1000);
    expect(ok.ok && ok.value.outcome).toEqual({ status: "ready", schemaVersion: 4 });
    expect(laterExists(fresh)).toBe(true);
  });
});

describe("P3A-04f: additive-миграция 0101 копии не требует", () => {
  it("база получает additive-миграции без копии и без разрешения: ready, backup_* в meta не появляются", () => {
    const { sql } = make();
    expect(startStorage({ quarantine: null, backup: null, port: sql.port, host: sql.host, defs: [INITIAL_MIGRATION], now: () => 1_800_000_000_000, register: () => undefined }).ok).toBe(true);
    const r = startStorage({ quarantine: null, backup: null, port: sql.port, host: sql.host, defs: RELEASED_DEFS, now: () => 1_800_000_000_000, register: () => undefined });
    expect(r.ok && r.value.outcome).toEqual({ status: "ready", schemaVersion: 3 });
    expect(sql.port.get("SELECT COUNT(*) AS n FROM meta WHERE key LIKE 'backup\\_%' ESCAPE '\\'")).toEqual({ n: 0 });
  });
});

describe("P3C-04b (8): пустая база без обхода", () => {
  it("breaking-миграция на пустой базе → ready: копии не требуется, терять нечего", () => {
    const { sql } = make();
    const r = startStorage({ quarantine: null, backup: null, port: sql.port, host: sql.host, defs: [...RELEASED_DEFS, BREAKING], now: () => 0, register: () => undefined });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.value.outcome).toEqual({ status: "ready", schemaVersion: 4 });
      expect(r.value.safeMode.current()).toBeNull();
    }
  });

  it("meta без столбца value → safe_mode schema_unreadable (чтение работает), а не исключение", () => {
    const { sql } = make();
    sql.host.apply(["CREATE TABLE meta (key TEXT PRIMARY KEY)"]);
    const r = startStorage({ quarantine: null, backup: null, port: sql.port, host: sql.host, defs: RELEASED_DEFS, now: () => 0, register: () => undefined });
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
      quarantine: null,
      backup: null,
      now: () => 0,
      port: sql.port,
      host,
      defs: RELEASED_DEFS,
      register: (s) => log.push(`register:${s.outcome.status}:${s.uow.read((rd) => rd.get("SELECT 1 AS present FROM sqlite_master WHERE name='meta'") !== undefined)}`),
    });
    expect(r.ok).toBe(true);
    expect(log).toEqual(["migrate", "register:ready:true"]);
  });

  it("(11) упавшая миграция: обработчики не регистрируются, результат — ошибка migration_failed", () => {
    const { sql } = make();
    const bad: MigrationDef = { ...RELEASED_DEFS[0] as MigrationDef, statements: ["CREATE TABLE a (x TEXT)", "INSERT INTO нет_такой (x) VALUES (1)", schemaVersionStatement(1)] };
    let registered = 0;
    const r = startStorage({ quarantine: null, backup: null, port: sql.port, host: sql.host, defs: [bad], now: () => 0, register: () => void (registered += 1) });
    expect(r).toMatchObject({ ok: false, error: { code: "migration_failed" } });
    expect(registered).toBe(0);
  });

  it("(11) изменённый выпущенный оператор: migration_modified, обработчики не регистрируются", () => {
    const { sql } = make();
    const released = flattenMigrations(RELEASED_DEFS);
    sql.host.apply([`${released[0] as string} `, ...released.slice(1)]);
    let registered = 0;
    const r = startStorage({ quarantine: null, backup: null, port: sql.port, host: sql.host, defs: RELEASED_DEFS, now: () => 0, register: () => void (registered += 1) });
    expect(r).toMatchObject({ ok: false, error: { code: "migration_failed", reason: "migration_modified" } });
    expect(registered).toBe(0);
  });

  it("оператор из нескольких инструкций отвергается правилом ядра до обращения к хосту", () => {
    const { sql } = make();
    let calls = 0;
    const host: MigrationHost = { appliedCount: () => 0, apply: () => void (calls += 1) };
    const multi: MigrationDef = { logical: "0010", version: 2, group: "additive", statements: ["CREATE TABLE a (x TEXT); CREATE TABLE b (x TEXT)", schemaVersionStatement(2)] };
    const r = startStorage({ quarantine: null, backup: null, port: sql.port, host, defs: [multi], now: () => 0, register: () => undefined });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatchObject({ code: "migration_lock_violation", reason: "multi_statement" });
    expect(calls).toBe(0);
  });
});

describe("P3C-04e: копия перед миграцией при обновлении плагина", () => {
  const T = 1_800_000_000_000;
  const PLUGIN_DIRS = ["/nonexistent-plugin/files", "/nonexistent-plugin"];
  // Порт, считающий `VACUUM INTO`; хост, фиксирующий, что уже есть на момент применения операторов.
  const harness = (sql: ReturnType<typeof make>["sql"], wrap: (p: SqlPort) => SqlPort = (p) => p) => {
    const vacuums: string[] = [];
    const inner = wrap(sql.port);
    const port: SqlPort = {
      ...inner,
      run: (q, a) => {
        if (/^\s*VACUUM\s+INTO\b/i.test(q)) vacuums.push(q);
        return inner.run(q, a);
      },
    };
    const atApply: { vacuumsBefore: number; copyRecorded: boolean }[] = [];
    const host: MigrationHost = {
      appliedCount: () => sql.host.appliedCount(),
      apply: (st) => {
        if (st.includes("CREATE TABLE later (x TEXT)")) {
          atApply.push({ vacuumsBefore: vacuums.length, copyRecorded: port.get("SELECT 1 AS present FROM sqlite_master WHERE name='meta'") !== undefined && port.get("SELECT 1 AS present FROM meta WHERE key='backup_last_file'") !== undefined });
        }
        sql.host.apply(st);
      },
    };
    return { port, host, vacuums, atApply };
  };
  const upgraded = () => {
    const m = make();
    instance(m.sql, RELEASED_DEFS, T);
    return m.sql;
  };
  const start = (h: ReturnType<typeof harness>, backup: StorageStartDeps["backup"], defs: readonly MigrationDef[] = [...RELEASED_DEFS, BREAKING], quarantine: StorageStartDeps["quarantine"] = null) =>
    startStorage({ port: h.port, host: h.host, defs, now: () => T, register: () => undefined, backup, quarantine });
  const laterExists = (sql: ReturnType<typeof make>["sql"]) => sql.port.get("SELECT 1 AS present FROM sqlite_master WHERE name='later'") !== undefined;
  const cfg = (path: string | undefined, over: Partial<NonNullable<StorageStartDeps["backup"]>> = {}) => ({
    path, files: createTestBackupFiles(), pluginDirs: PLUGIN_DIRS, ...over,
  });

  it.each([T, 0])("P3C-04g S4b/M7: карантин на пустой базе удерживает breaking при now=%i", (time) => {
    const { sql } = make();
    const r = startStorage({
      ...sql, defs: [...RELEASED_DEFS, BREAKING], now: () => time, register: vi.fn(),
      backup: cfg(makeTempDir()), quarantine: "db_rollback_detected",
    });
    expect(laterExists(sql)).toBe(false);
    expect(r).toMatchObject({ ok: true, value: {
      backup: { status: "quarantined" },
      outcome: { status: "safe_mode", schemaVersion: 0, reason: "db_rollback_detected" },
    } });
    expect(sql.port.get("SELECT name FROM sqlite_master WHERE name = 'meta'")).toBeUndefined();
  });

  it("P3C-04g M14: schema_too_new сильнее карантина", () => {
    const sql = upgraded();
    sql.port.run("UPDATE meta SET value='9' WHERE key='schema_version'");
    const r = start(harness(sql), cfg(makeTempDir()), RELEASED_DEFS, "db_rollback_detected");
    expect(r.ok && r.value.outcome).toEqual({ status: "safe_mode", schemaVersion: 9, reason: "schema_too_new" });
    expect(r.ok && r.value.safeMode.current()).toBe("schema_too_new");
  });

  it("T812-01: при карантине раннер получает исходные часы даже при нулевом времени", () => {
    const { sql } = make();
    const now = () => 0;
    const runner = vi.spyOn(migrationRunner, "runMigrations");
    try {
      const r = startStorage({
        ...sql, defs: [...RELEASED_DEFS, BREAKING], now, register: vi.fn(),
        backup: cfg(makeTempDir()), quarantine: "db_rollback_detected",
      });
      expect(r).toMatchObject({ ok: true, value: { outcome: { reason: "db_rollback_detected" } } });
      expect(runner.mock.calls[0]?.[0].now).toBe(now);
    } finally {
      runner.mockRestore();
    }
  });

  it("T812-02 M14: schema_unreadable сильнее карантина", () => {
    const { sql } = make();
    sql.host.apply(["CREATE TABLE meta (key TEXT PRIMARY KEY)"]);
    const r = start(harness(sql), cfg(makeTempDir()), RELEASED_DEFS, "db_rollback_detected");
    expect(r).toMatchObject({ ok: true, value: { outcome: { status: "safe_mode", reason: "schema_unreadable" } } });
    expect(r.ok && r.value.safeMode.current()).toBe("schema_unreadable");
  });

  it("T813-02: при карантине разрыв журнала прерывает запуск до копии, миграций и регистрации", () => {
    const sql = upgraded();
    sql.port.run("DELETE FROM _bb_migrations WHERE id=2");
    const now = vi.fn(() => T);
    const register = vi.fn();
    const apply = vi.spyOn(sql.host, "apply");
    const copy = vi.spyOn(backupRunner, "runBackup");
    try {
      const r = startStorage({
        ...sql, defs: [...RELEASED_DEFS, BREAKING], now, register,
        backup: cfg(makeTempDir()), quarantine: "db_rollback_detected",
      });
      expect(r).toMatchObject({ ok: false, error: { code: "migration_failed", reason: "migration_journal_gap" } });
      expect(copy).not.toHaveBeenCalled();
      expect(apply).not.toHaveBeenCalled();
      expect(register).not.toHaveBeenCalled();
      expect(now).not.toHaveBeenCalled();
    } finally {
      copy.mockRestore();
      apply.mockRestore();
    }
  });

  it("P3C-04g M19: runBackup получает имена и значения секретов настроек", () => {
    const spy = vi.spyOn(backupRunner, "runBackup");
    try {
      const r = start(harness(upgraded()), cfg(makeTempDir(), { forbiddenLiterals: () => ["test_setting", "fixture-value"] }));
      expect(spy.mock.calls[0]?.[0].forbiddenLiterals?.()).toEqual(["test_setting", "fixture-value"]);
      expect(r.ok && r.value.backup).toEqual({ status: "done" });
    } finally {
      spy.mockRestore();
    }
  });

  it("отказ копирования блокирует и аддитивный префикс перед breaking", () => {
    const sql = upgraded();
    const h = harness(sql, (port) => withTruncatingVacuum(port, 10));
    const additive: MigrationDef = { ...BREAKING, group: "additive" };
    const next: MigrationDef = { logical: "0012", version: 5, group: "breaking", statements: ["CREATE TABLE after_later (x TEXT)", schemaVersionStatement(5)] };
    const r = start(h, cfg(makeTempDir()), [...RELEASED_DEFS, additive, next]);
    expect(r.ok && r.value.backup).toEqual({ status: "failed", code: "unreadable" });
    expect(r.ok && r.value.outcome).toEqual({ status: "safe_mode", schemaVersion: 3, reason: "backup_required" });
    expect(h.atApply).toEqual([]);
  });

  it("перед аддитивным обновлением сохраняется текущая схема", () => {
    const sql = upgraded();
    const dir = makeTempDir();
    const h = harness(sql);
    const r = start(h, cfg(dir, { beforeEveryMigration: true }), [...RELEASED_DEFS, { ...BREAKING, group: "additive" }]);
    expect(h.atApply).toEqual([{ vacuumsBefore: 1, copyRecorded: true }]);
    expect(r.ok && r.value.backup).toEqual({ status: "done" });
    expect(r.ok && r.value.outcome.schemaVersion).toBe(4);
    expect(readdirSync(dir)).toHaveLength(1);
  });

  it("без проверенной копии аддитивное обновление ждёт", () => {
    const sql = upgraded();
    const h = harness(sql, (port) => withTruncatingVacuum(port, 10));
    const r = start(h, cfg(makeTempDir(), { beforeEveryMigration: true }), [...RELEASED_DEFS, { ...BREAKING, group: "additive" }]);
    expect(r.ok && r.value.outcome).toEqual({ status: "safe_mode", schemaVersion: 3, reason: "backup_required" });
    expect(h.atApply).toEqual([]);
    expect(laterExists(sql)).toBe(false);
  });

  it("(1) breaking на обновляемой базе, backup.path задан: копия ровно 1 раз ДО применения группы, затем группа применена", () => {
    const sql = upgraded();
    const dir = makeTempDir();
    const h = harness(sql);
    const r = start(h, cfg(dir));
    expect(r.ok && r.value.outcome).toEqual({ status: "ready", schemaVersion: RELEASED_VERSION + 1 });
    expect(h.vacuums.length).toBe(1);
    expect(h.atApply).toEqual([{ vacuumsBefore: 1, copyRecorded: true }]);
    expect(laterExists(sql)).toBe(true);
    expect(readdirSync(dir).length).toBe(1);
    expect(r.ok && r.value.backup).toEqual({ status: "done" });
    // разрешение одноразовое: после применения группы ключ снят
    expect(sql.port.get("SELECT COUNT(*) AS n FROM meta WHERE key='backup_verified_for_version'")).toEqual({ n: 0 });
  });

  it("(2) backup.path не задан (undefined и пустая строка): backup_required, группа не применена, запись отказывает, копия не делалась", () => {
    for (const path of [undefined, ""]) {
      const sql = upgraded();
      const h = harness(sql);
      const r = start(h, cfg(path));
      expect(r.ok && r.value.outcome).toEqual({ status: "safe_mode", schemaVersion: RELEASED_VERSION, reason: "backup_required" });
      expect(r.ok && r.value.backup).toEqual({ status: "no_path" });
      expect(h.vacuums.length).toBe(0);
      expect(laterExists(sql)).toBe(false);
      if (r.ok) expect(r.value.uow.run((tx) => tx.run("CREATE TABLE nope (x TEXT)"))).toMatchObject({ ok: false, error: { code: "safe_mode" } });
    }
  });

  it("(2) блок backup вовсе не передан: поведение прежнее — backup_required, копии нет", () => {
    const sql = upgraded();
    const h = harness(sql);
    const r = start(h, null);
    expect(r.ok && r.value.outcome).toEqual({ status: "safe_mode", schemaVersion: RELEASED_VERSION, reason: "backup_required" });
    expect(r.ok && r.value.backup).toEqual({ status: "not_configured" });
    expect(h.vacuums.length).toBe(0);
  });

  it("(3) копия не прошла проверку (файл обрезан после VACUUM): backup_required, группа не применена, файла копии и записи о ней нет", () => {
    const sql = upgraded();
    const dir = makeTempDir();
    const h = harness(sql, (p) => withTruncatingVacuum(p, 10));
    const r = start(h, cfg(dir));
    expect(r.ok && r.value.outcome).toEqual({ status: "safe_mode", schemaVersion: RELEASED_VERSION, reason: "backup_required" });
    expect(r.ok && r.value.backup).toEqual({ status: "failed", code: "unreadable" });
    expect(h.vacuums.length).toBe(1);
    expect(laterExists(sql)).toBe(false);
    expect(readdirSync(dir)).toEqual([]);
    expect(sql.port.get("SELECT COUNT(*) AS n FROM meta WHERE key LIKE 'backup\\_%' ESCAPE '\\'")).toEqual({ n: 0 });
  });

  it("(3) путь внутри каталога плагина и относительный путь — отказ копии, backup_required, VACUUM не вызывался", () => {
    for (const [path, code] of [["/nonexistent-plugin/files/backups", "path_inside_plugin"], ["relative/dir", "path_not_absolute"]] as const) {
      const sql = upgraded();
      const h = harness(sql);
      const r = start(h, cfg(path));
      expect(r.ok && r.value.outcome).toEqual({ status: "safe_mode", schemaVersion: RELEASED_VERSION, reason: "backup_required" });
      expect(r.ok && r.value.backup).toEqual({ status: "failed", code });
      expect(h.vacuums.length).toBe(0);
      expect(laterExists(sql)).toBe(false);
    }
  });

  it("(3) P8-02d: часы отдают NaN при настроенном пути и ожидающей breaking-группе: record_failed, backup_required, VACUUM не вызывался, группа не применена", () => {
    const sql = upgraded();
    const h = harness(sql);
    const dir = makeTempDir();
    const r = startStorage({ port: h.port, host: h.host, defs: [...RELEASED_DEFS, BREAKING], now: () => Number.NaN, register: () => undefined, backup: cfg(dir), quarantine: null });
    expect(r.ok && r.value.outcome).toEqual({ status: "safe_mode", schemaVersion: RELEASED_VERSION, reason: "backup_required" });
    expect(r.ok && r.value.backup).toEqual({ status: "failed", code: "record_failed" });
    expect(h.vacuums.length).toBe(0);
    expect(readdirSync(dir)).toEqual([]);
    expect(laterExists(sql)).toBe(false);
  });

  it("(3) порт файлов бросает исключение: наружу оно не выходит, backup_required, текст не утекает", () => {
    const sql = upgraded();
    const h = harness(sql);
    const files = { ...createTestBackupFiles(), directoryMode: () => { throw new Error("boom S3CR3T"); } };
    const r = start(h, cfg(makeTempDir(), { files }));
    expect(r.ok && r.value.outcome).toEqual({ status: "safe_mode", schemaVersion: RELEASED_VERSION, reason: "backup_required" });
    expect(r.ok && r.value.backup).toEqual({ status: "failed", code: "copy_failed" });
    expect(JSON.stringify(r)).not.toContain("S3CR3T");
    expect(laterExists(sql)).toBe(false);
  });

  it("(4) только additive: runBackup не вызывается, копии нет, группа применена", () => {
    const m = make();
    expect(startStorage({ quarantine: null, backup: null, port: m.sql.port, host: m.sql.host, defs: [INITIAL_MIGRATION], now: () => T, register: () => undefined }).ok).toBe(true);
    const dir = makeTempDir();
    const h = harness(m.sql);
    const r = start(h, cfg(dir), RELEASED_DEFS);
    expect(r.ok && r.value.outcome).toEqual({ status: "ready", schemaVersion: RELEASED_VERSION });
    expect(r.ok && r.value.backup).toEqual({ status: "not_needed" });
    expect(h.vacuums.length).toBe(0);
    expect(readdirSync(dir)).toEqual([]);
  });

  it("граница: повторный старт после применения группы — копия не делается, лишнего файла нет", () => {
    const sql = upgraded();
    const dir = makeTempDir();
    expect(start(harness(sql), cfg(dir), [...RELEASED_DEFS, BREAKING]).ok).toBe(true);
    // второй запуск после применения: схема v3, группы нет — копий больше нет
    const h2 = harness(sql);
    const again = start(h2, cfg(dir));
    expect(again.ok && again.value.backup).toEqual({ status: "not_needed" });
    expect(h2.vacuums.length).toBe(0);
    expect(readdirSync(dir).length).toBe(1);
    expect(fileExists(dir)).toBe(true);
  });

  it("граница: разрешение на эту группу свежее (записано владельцем) — копия не повторяется", () => {
    const sql = upgraded();
    for (const [key, value] of [["backup_verified_for_version", String(RELEASED_VERSION + 1)], ["backup_last_sha256", "b".repeat(64)], ["backup_last_file", "copy.db"], ["backup_last_verified_at", String(T - 1000)]] as const) {
      sql.port.run("INSERT INTO meta (key, value, created_at, updated_at, created_by) VALUES (?, ?, 1, 1, 't')", [key, value]);
    }
    const h = harness(sql);
    const r = start(h, cfg(makeTempDir()));
    expect(r.ok && r.value.outcome).toEqual({ status: "ready", schemaVersion: RELEASED_VERSION + 1 });
    expect(r.ok && r.value.backup).toEqual({ status: "not_needed" });
    expect(h.vacuums.length).toBe(0);
  });

  it("граница: разрешение просрочено на 1 мс (24 ч + 1) — копия делается заново, группа применена", () => {
    const sql = upgraded();
    for (const [key, value] of [["backup_verified_for_version", String(RELEASED_VERSION + 1)], ["backup_last_sha256", "b".repeat(64)], ["backup_last_file", "copy.db"], ["backup_last_verified_at", String(T - 86_400_001)]] as const) {
      sql.port.run("INSERT INTO meta (key, value, created_at, updated_at, created_by) VALUES (?, ?, 1, 1, 't')", [key, value]);
    }
    const h = harness(sql);
    const r = start(h, cfg(makeTempDir()));
    expect(r.ok && r.value.outcome).toEqual({ status: "ready", schemaVersion: RELEASED_VERSION + 1 });
    expect(h.vacuums.length).toBe(1);
  });

  it("P3A-04g R-01/D-2: повтор логического номера и breaking → отказ duplicate_logical ДО хоста: копии нет (VACUUM 0, каталог пуст), группа не применена, backup_* 0", () => {
    const sql = upgraded();
    const dir = makeTempDir();
    const h = harness(sql);
    const duplicate: MigrationDef = { ...BREAKING, logical: "0010" };
    const r = start(h, cfg(dir), [...RELEASED_DEFS, duplicate]);
    expect(r).toMatchObject({ ok: false, error: { code: "migration_lock_violation", reason: "duplicate_logical" } });
    expect(h.vacuums.length).toBe(0);
    expect(h.atApply).toEqual([]);
    expect(readdirSync(dir).length).toBe(0);
    expect(laterExists(sql)).toBe(false);
    expect(sql.port.get("SELECT COUNT(*) AS n FROM meta WHERE key LIKE 'backup\\_%' ESCAPE '\\'")).toEqual({ n: 0 });
    expect(sql.port.get("SELECT value FROM meta WHERE key='schema_version'")).toEqual({ value: "3" });
  });

  it("граница: пустая база — копии нет, терять нечего; breaking применяется", () => {
    const { sql } = make();
    const h = harness(sql);
    const r = start(h, cfg(makeTempDir()));
    if (!r.ok) throw new Error(JSON.stringify(r.error));
    expect(r.value.outcome).toEqual({ status: "ready", schemaVersion: RELEASED_VERSION + 1 });
    expect(r.value.backup).toEqual({ status: "not_needed" });
    expect(h.vacuums.length).toBe(0);
  });

  it("R-01/D-02: база новее кода по числу операторов хоста (schema_version не поднят), в списке ЕСТЬ breaking — копии нет, ключей backup_* нет, исход schema_too_new", () => {
    const sql = upgraded();
    sql.host.apply([...flattenMigrations([...RELEASED_DEFS, BREAKING]), "CREATE TABLE future (x TEXT)"]);
    sql.port.run("UPDATE meta SET value='"+RELEASED_VERSION+"' WHERE key='schema_version'");
    const dir = makeTempDir();
    const h = harness(sql);
    const r = start(h, cfg(dir));
    expect(r.ok && r.value.outcome).toEqual({ status: "safe_mode", schemaVersion: RELEASED_VERSION, reason: "schema_too_new" });
    expect(r.ok && r.value.backup).toEqual({ status: "not_needed" });
    expect(h.vacuums.length).toBe(0);
    expect(readdirSync(dir)).toEqual([]);
    expect(sql.port.get("SELECT COUNT(*) AS n FROM meta WHERE key LIKE 'backup\\_%' ESCAPE '\\'")).toEqual({ n: 0 });
    expect(h.atApply).toEqual([]);
  });

  it("граница: meta.schema_version выше известной (schema_too_new по версии), breaking в списке — копии нет", () => {
    const sql = upgraded();
    sql.port.run("UPDATE meta SET value='9' WHERE key='schema_version'");
    const h = harness(sql);
    const r = start(h, cfg(makeTempDir()));
    expect(r.ok && r.value.outcome).toEqual({ status: "safe_mode", schemaVersion: 9, reason: "schema_too_new" });
    expect(r.ok && r.value.backup).toEqual({ status: "not_needed" });
    expect(h.vacuums.length).toBe(0);
  });

  const permitKeys = (sql: ReturnType<typeof make>["sql"], over: Record<string, string>) => {
    const base: Record<string, string> = { backup_verified_for_version: String(RELEASED_VERSION + 1), backup_last_sha256: "b".repeat(64), backup_last_file: "copy.db", backup_last_verified_at: String(T - 1000), ...over };
    for (const [key, value] of Object.entries(base)) {
      sql.port.run("INSERT INTO meta (key, value, created_at, updated_at, created_by) VALUES (?, ?, 1, 1, 't')", [key, value]);
    }
  };

  it("R-02/D-01: свежая отметка, но sha256 пуст (неполное разрешение) — решение то же, что у раннера: копия делается, группа применяется", () => {
    const sql = upgraded();
    permitKeys(sql, { backup_last_sha256: "" });
    const h = harness(sql);
    const r = start(h, cfg(makeTempDir()));
    expect(r.ok && r.value.outcome).toEqual({ status: "ready", schemaVersion: RELEASED_VERSION + 1 });
    expect(r.ok && r.value.backup).toEqual({ status: "done" });
    expect(h.vacuums.length).toBe(1);
  });

  it("R-02: пустой backup_last_file при свежей отметке — копия делается", () => {
    const sql = upgraded();
    permitKeys(sql, { backup_last_file: "" });
    const h = harness(sql);
    const r = start(h, cfg(makeTempDir()));
    expect(r.ok && r.value.backup).toEqual({ status: "done" });
    expect(h.vacuums.length).toBe(1);
  });

  it("R-02: неполное разрешение и нет пути — исход и у адаптера, и у раннера один: no_path / backup_required (не «копия не нужна»)", () => {
    const sql = upgraded();
    permitKeys(sql, { backup_last_sha256: "" });
    const h = harness(sql);
    const r = start(h, cfg(undefined));
    expect(r.ok && r.value.outcome).toEqual({ status: "safe_mode", schemaVersion: RELEASED_VERSION, reason: "backup_required" });
    expect(r.ok && r.value.backup).toEqual({ status: "no_path" });
  });

  it("M7 (по решению ядра): две breaking-группы, свежее полное разрешение только на первую — заблокирована вторая, копия делается (1 VACUUM), применена первая, вторая ждёт", () => {
    const sql = upgraded();
    permitKeys(sql, {});
    const BREAKING4: MigrationDef = { logical: "0012", version: RELEASED_VERSION + 2, group: "breaking", statements: ["CREATE TABLE later4 (x TEXT)", schemaVersionStatement(RELEASED_VERSION + 2)] };
    const h = harness(sql);
    const r = start(h, cfg(makeTempDir()), [...RELEASED_DEFS, BREAKING, BREAKING4]);
    expect(r.ok && r.value.outcome).toEqual({ status: "safe_mode", schemaVersion: RELEASED_VERSION + 1, reason: "backup_required" });
    expect(r.ok && r.value.backup).toEqual({ status: "done" });
    expect(h.vacuums.length).toBe(1);
    expect(laterExists(sql)).toBe(true);
  });

  it("M7: две breaking-группы, разрешения нет — одна копия, применена только первая группа (вторая ждёт следующего старта)", () => {
    const sql = upgraded();
    const BREAKING4: MigrationDef = { logical: "0012", version: RELEASED_VERSION + 2, group: "breaking", statements: ["CREATE TABLE later4 (x TEXT)", schemaVersionStatement(RELEASED_VERSION + 2)] };
    const h = harness(sql);
    const r = start(h, cfg(makeTempDir()), [...RELEASED_DEFS, BREAKING, BREAKING4]);
    expect(r.ok && r.value.outcome).toEqual({ status: "safe_mode", schemaVersion: RELEASED_VERSION + 1, reason: "backup_required" });
    expect(r.ok && r.value.backup).toEqual({ status: "done" });
    expect(h.vacuums.length).toBe(1);
    expect(laterExists(sql)).toBe(true);
  });

  it("D-03: чтение состояния упало на пробе (хост бросил один раз) — backup {failed, state_unreadable}, не «не нужна»; группа не применена", () => {
    const sql = upgraded();
    let calls = 0;
    const h = harness(sql);
    const host: MigrationHost = {
      apply: (st) => h.host.apply(st),
      appliedCount: () => {
        calls += 1;
        if (calls === 1) throw new Error("boom S3CR3T");
        return sql.host.appliedCount();
      },
    };
    const r = startStorage({ quarantine: null, port: h.port, host, defs: [...RELEASED_DEFS, BREAKING], now: () => T, register: () => undefined, backup: cfg(makeTempDir()) });
    expect(r.ok && r.value.backup).toEqual({ status: "failed", code: "state_unreadable" });
    expect(r.ok && r.value.outcome).toEqual({ status: "safe_mode", schemaVersion: RELEASED_VERSION, reason: "backup_required" });
    expect(JSON.stringify(r)).not.toContain("S3CR3T");
    expect(h.vacuums.length).toBe(0);
    expect(laterExists(sql)).toBe(false);
  });

  it("проба раннера ничего не пишет: устаревший ключ разрешения (версия ≤ схемы) остаётся до настоящего прогона, исход корректен", () => {
    const sql = upgraded();
    permitKeys(sql, { backup_verified_for_version: String(RELEASED_VERSION) });
    const h = harness(sql);
    const r = start(h, cfg(makeTempDir()));
    expect(r.ok && r.value.outcome).toEqual({ status: "ready", schemaVersion: RELEASED_VERSION + 1 });
    expect(r.ok && r.value.backup).toEqual({ status: "done" });
  });
});

describe("P3C-04e R-03: предварительные карантинные проверки до копии и миграций", () => {
  const T = 1_800_000_000_000;
  const UUID = "aaaaaaaa-0000-4000-8000-000000000000";
  const seedIdentity = (sql: ReturnType<typeof make>["sql"], over: Record<string, string> = {}) => {
    const rows: Record<string, string> = { instance_uuid: UUID, node_id: "n1", role: "standalone", persist_gen: "5", key_state: "ok", ...over };
    for (const [key, value] of Object.entries(rows)) {
      sql.port.run("INSERT INTO meta (key, value, created_at, updated_at, created_by) VALUES (?, ?, 1, 1, 't') ON CONFLICT(key) DO UPDATE SET value = excluded.value", [key, value]);
    }
  };
  const kvOf = (value: unknown, fail = false): KvPort => ({
    get: (async () => { if (fail) throw new Error("kv down"); return value; }) as KvPort["get"],
    set: async () => undefined,
  });
  const base = (): ReturnType<typeof make>["sql"] => {
    const { sql } = make();
    expect(startStorage({ quarantine: null, backup: null, port: sql.port, host: sql.host, defs: RELEASED_DEFS, now: () => T, register: () => undefined }).ok).toBe(true);
    seedIdentity(sql);
    return sql;
  };
  const laterExists = (sql: ReturnType<typeof make>["sql"]) => sql.port.get("SELECT 1 AS present FROM sqlite_master WHERE name='later'") !== undefined;

  it("preStartQuarantine: литералы причин", async () => {
    const sql = base();
    expect(await preStartQuarantine(sql.port, kvOf(undefined))).toBeNull();
    expect(await preStartQuarantine(sql.port, kvOf({ instance_uuid: UUID, gen: 5 }))).toBeNull();
    expect(await preStartQuarantine(sql.port, kvOf({ instance_uuid: UUID, gen: 6 }))).toBe("db_rollback_detected");
    expect(await preStartQuarantine(sql.port, kvOf({ instance_uuid: "other", gen: 0 }))).toBe("instance_mismatch");
    expect(await preStartQuarantine(sql.port, kvOf("мусор"))).toBe("kv_unreadable");
    expect(await preStartQuarantine(sql.port, kvOf(undefined, true))).toBe("kv_unreadable");
  });

  it("preStartQuarantine: key_missing — после миграций, не здесь; повреждённая meta — meta_unreadable; пустая база и нет идентичности — не карантин", async () => {
    const keyMissing = base();
    seedIdentity(keyMissing, { key_state: "key_missing" });
    expect(await preStartQuarantine(keyMissing.port, kvOf({ instance_uuid: UUID, gen: 5 }))).toBeNull();
    const broken = base();
    seedIdentity(broken, { role: "king" });
    expect(await preStartQuarantine(broken.port, kvOf(undefined))).toBe("meta_unreadable");
    expect(await preStartQuarantine(make().sql.port, kvOf({ instance_uuid: "x", gen: 99 }))).toBeNull();
    const noIdentity = make().sql;
    expect(startStorage({ quarantine: null, backup: null, port: noIdentity.port, host: noIdentity.host, defs: RELEASED_DEFS, now: () => T, register: () => undefined }).ok).toBe(true);
    expect(await preStartQuarantine(noIdentity.port, kvOf({ instance_uuid: "x", gen: 99 }))).toBeNull();
  });

  const run = (sql: ReturnType<typeof make>["sql"], quarantine: "db_rollback_detected" | "instance_mismatch", dir: string, defs: readonly MigrationDef[] = [...RELEASED_DEFS, BREAKING]) => {
    let vacuums = 0;
    const port: SqlPort = { ...sql.port, run: (q, a) => { if (/^\s*VACUUM\s+INTO\b/i.test(q)) vacuums += 1; return sql.port.run(q, a); } };
    const r = startStorage({ port, host: sql.host, defs, now: () => T, register: () => undefined, quarantine, backup: { path: dir, files: createTestBackupFiles(), pluginDirs: ["/nonexistent-plugin/files", "/nonexistent-plugin"] } });
    return { r, vacuums: () => vacuums };
  };

  it("db_rollback_detected / instance_mismatch: копия не делается, breaking не применена, backup_* не записаны, запись отказывает с причиной", () => {
    for (const reason of ["db_rollback_detected", "instance_mismatch"] as const) {
      const sql = base();
      const dir = makeTempDir();
      const { r, vacuums } = run(sql, reason, dir);
      expect(r.ok && r.value.outcome).toEqual({ status: "safe_mode", schemaVersion: RELEASED_VERSION, reason });
      expect(r.ok && r.value.backup).toEqual({ status: "quarantined" });
      expect(r.ok && r.value.safeMode.current()).toBe(reason);
      expect(vacuums()).toBe(0);
      expect(readdirSync(dir)).toEqual([]);
      expect(laterExists(sql)).toBe(false);
      expect(sql.port.get("SELECT COUNT(*) AS n FROM meta WHERE key LIKE 'backup\\_%' ESCAPE '\\'")).toEqual({ n: 0 });
      if (r.ok) expect(r.value.uow.run((tx) => tx.run("CREATE TABLE nope (x TEXT)"))).toMatchObject({ ok: false, error: { code: "safe_mode", reason } });
    }
  });

  it("карантин и УЖЕ действующее полное разрешение (ручная копия): breaking всё равно не применяется, ключи разрешения не тронуты", () => {
    const sql = base();
    for (const [key, value] of [["backup_verified_for_version", String(RELEASED_VERSION + 1)], ["backup_last_sha256", "b".repeat(64)], ["backup_last_file", "copy.db"], ["backup_last_verified_at", String(T - 1000)]] as const) {
      sql.port.run("INSERT INTO meta (key, value, created_at, updated_at, created_by) VALUES (?, ?, 1, 1, 't')", [key, value]);
    }
    const { r } = run(sql, "db_rollback_detected", makeTempDir());
    expect(r.ok && r.value.outcome).toEqual({ status: "safe_mode", schemaVersion: RELEASED_VERSION, reason: "db_rollback_detected" });
    expect(laterExists(sql)).toBe(false);
    expect(sql.port.get("SELECT value FROM meta WHERE key='backup_verified_for_version'")).toEqual({ value: String(RELEASED_VERSION + 1) });
    expect(sql.port.get("SELECT value FROM meta WHERE key='backup_last_file'")).toEqual({ value: "copy.db" });
  });

  it("карантин: все новые миграции ждут, схема остаётся прежней", () => {
    const { sql } = make();
    expect(startStorage({ quarantine: null, backup: null, port: sql.port, host: sql.host, defs: [INITIAL_MIGRATION], now: () => T, register: () => undefined }).ok).toBe(true);
    seedIdentity(sql);
    const { r, vacuums } = run(sql, "instance_mismatch", makeTempDir());
    expect(r.ok && r.value.outcome).toEqual({ status: "safe_mode", schemaVersion: 1, reason: "instance_mismatch" });
    expect(vacuums()).toBe(0);
    expect(laterExists(sql)).toBe(false);
  });

  it("без карантина (null) порядок прежний: копия, затем группа", () => {
    const sql = base();
    const dir = makeTempDir();
    const r = startStorage({ port: sql.port, host: sql.host, defs: [...RELEASED_DEFS, BREAKING], now: () => T, register: () => undefined, quarantine: null, backup: { path: dir, files: createTestBackupFiles(), pluginDirs: ["/nonexistent-plugin"] } });
    expect(r.ok && r.value.outcome).toEqual({ status: "ready", schemaVersion: RELEASED_VERSION + 1 });
    expect(r.ok && r.value.backup).toEqual({ status: "done" });
  });
});

describe("P3C-04e (T453): адаптер и раннер на одной базе", () => {
  const T = 1_800_000_000_000;
  const B2: MigrationDef = { logical: "0010", version: 2, group: "breaking", statements: ["CREATE TABLE later (x TEXT)", schemaVersionStatement(2)] };
  const files = () => createTestBackupFiles();
  const counted = (sql: ReturnType<typeof make>["sql"]) => {
    const log: string[] = [];
    const port: SqlPort = { ...sql.port, run: (q, a) => { if (/^\s*VACUUM\s+INTO\b/i.test(q)) log.push("vacuum"); return sql.port.run(q, a); } };
    const host: MigrationHost = { appliedCount: () => sql.host.appliedCount(), apply: (st) => (log.push("apply"), sql.host.apply(st)) };
    return { port, host, log };
  };
  it("начальная схема и следующая breaking-группа: копия 1 раз до apply, затем группа применена", () => {
    const { sql } = make();
    instance(sql, [INITIAL_MIGRATION], T);
    const c = counted(sql);
    const r = startStorage({ quarantine: null, port: c.port, host: c.host, defs: [INITIAL_MIGRATION, B2], now: () => T, register: () => undefined, backup: { path: makeTempDir(), files: files(), pluginDirs: ["/nonexistent-plugin"] } });
    expect(r.ok && r.value.outcome).toEqual({ status: "ready", schemaVersion: 2 });
    expect(r.ok && r.value.backup).toEqual({ status: "done" });
    expect(c.log).toEqual(["vacuum", "apply"]);
  });

  it("список с оператором из нескольких инструкций: копии нет, VACUUM 0, ключей backup_* 0, раннер — migration_lock_violation/multi_statement", () => {
    const { sql } = make();
    instance(sql, [INITIAL_MIGRATION], T);
    const multi: MigrationDef = { logical: "0010", version: 2, group: "breaking", statements: ["CREATE TABLE a (x TEXT); CREATE TABLE b (x TEXT)", schemaVersionStatement(2)] };
    const c = counted(sql);
    const r = startStorage({ quarantine: null, port: c.port, host: c.host, defs: [INITIAL_MIGRATION, multi], now: () => T, register: () => undefined, backup: { path: makeTempDir(), files: files(), pluginDirs: ["/nonexistent-plugin"] } });
    expect(r).toMatchObject({ ok: false, error: { code: "migration_lock_violation", reason: "multi_statement" } });
    expect(c.log).toEqual([]);
    expect(sql.port.get("SELECT COUNT(*) AS n FROM meta WHERE key LIKE 'backup\\_%' ESCAPE '\\'")).toEqual({ n: 0 });
  });

  it("при утраченной отметке схемы отказ копии блокирует вызов миграций хоста", () => {
    const { sql } = make();
    instance(sql, [INITIAL_MIGRATION, B2], T);
    sql.port.run("DELETE FROM meta WHERE key='schema_version'");
    const c = counted(sql);
    const r = startStorage({ quarantine: null, port: c.port, host: c.host, defs: [INITIAL_MIGRATION, B2], now: () => T, register: () => undefined, backup: { path: makeTempDir(), files: files(), pluginDirs: ["/nonexistent-plugin"] } });
    expect(r.ok && r.value.backup).toEqual({ status: "failed", code: "source_unreadable" });
    expect(r.ok && r.value.outcome).toMatchObject({ status: "safe_mode", reason: "backup_required" });
    expect(c.log).toEqual([]);
    expect(sql.port.get("SELECT value FROM meta WHERE key = 'schema_version'")).toBeUndefined();
  });
});
