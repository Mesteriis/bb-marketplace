// P3A-04h: одна функция «какая `breaking`-группа заблокирована» (ADR-0002 §3, T346 R-02).
// Ожидания — литералы из карточки; раннер сверяется на тех же входах: функция и раннер дают один ответ.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createTestStorage, type TestStorage } from "../../../tests/support/sqlite-port.ts";
import { INITIAL_MIGRATION } from "./migrations/0001-initial.ts";
import {
  blockedBreakingGroup, flattenMigrations, runMigrations, schemaVersionStatement, type MigrationDef,
} from "./migrate.ts";
import type { SqlPort, SqlReader } from "./sql-port.ts";

/** Момент проверки копии T (мс эпохи), произвольный литерал. */
const T = 1_800_000_000_000;

let st: TestStorage;
beforeEach(() => {
  st = createTestStorage();
});
afterEach(() => st.close());

const mk = (logical: string, version: number, group: "additive" | "breaking"): MigrationDef => ({
  logical, version, group, statements: [`CREATE TABLE t${logical} (x TEXT)`, schemaVersionStatement(version)],
});
const a2 = mk("0101", 2, "additive");
const b2 = mk("0101", 2, "breaking");
const b3 = mk("0102", 3, "breaking");
const setMeta = (key: string, value: string) =>
  st.port.run("INSERT OR REPLACE INTO meta (key, value, created_at, updated_at, created_by) VALUES (?, ?, 1, 1, 'test')", [key, value]);
const permit = (o: { version?: string; sha?: string; file?: string; at?: string } = {}) => {
  setMeta("backup_verified_for_version", o.version ?? "3");
  setMeta("backup_last_sha256", o.sha ?? "a".repeat(64));
  setMeta("backup_last_file", o.file ?? "backup-3.db");
  setMeta("backup_last_verified_at", o.at ?? String(T));
};
const tableExists = (name: string) => (st.port.get<{ c: number }>("SELECT COUNT(*) AS c FROM sqlite_master WHERE name=?", [name]) as { c: number }).c;
const backupKeys = () => st.port.all<{ key: string }>("SELECT key FROM meta WHERE key LIKE 'backup\\_%' ESCAPE '\\'").length;

/** Ответ функции на текущем состоянии хранилища (состояние схемы функция читает сама, как раннер). */
const ask = (defs: readonly MigrationDef[], now: () => number = () => T) =>
  blockedBreakingGroup(defs, st.host, { holdBreaking: false, reader: st.port, now });
const run = (defs: readonly MigrationDef[]) => runMigrations({ holdBreaking: false, port: st.port, host: st.host, defs, now: () => T });

/** Схема v2 (применены 0001 и a2) и три лишних оператора поверх списка из трёх миграций. */
const setupV2 = () => {
  expect(run([INITIAL_MIGRATION, a2]).ok).toBe(true);
};

describe("P3A-04h: blockedBreakingGroup и раннер — один ответ", () => {
  it("(1) E1: база v2, хост применил лишний оператор, в списке breaking v3 → null; раннер: schema_too_new, 0 ключей backup_*", () => {
    setupV2();
    const defs = [INITIAL_MIGRATION, a2, b3];
    const extra = Array.from({ length: flattenMigrations(defs).length + 1 }, (_, i) => `CREATE TABLE extra${i} (x TEXT)`);
    st.host.apply([...flattenMigrations([INITIAL_MIGRATION, a2]), ...extra]);
    expect(st.host.appliedCount()).toBeGreaterThan(flattenMigrations(defs).length);
    expect(ask(defs)).toBeNull();
    expect(run(defs)).toEqual({ ok: true, value: { status: "safe_mode", schemaVersion: 2, reason: "schema_too_new" } });
    expect(backupKeys()).toBe(0);
    expect(tableExists("t0102")).toBe(0);
  });

  it("(2) нет meta, но хост применял операторы → null; раннер: schema_unreadable", () => {
    st.host.apply(["CREATE TABLE stray (x TEXT)"]);
    const defs = [INITIAL_MIGRATION, b2];
    expect(ask(defs)).toBeNull();
    expect(run(defs)).toEqual({ ok: true, value: { status: "safe_mode", schemaVersion: 0, reason: "schema_unreadable" } });
  });

  it("(3) E2: backup_verified_for_version=3, свежая отметка, sha256 пуст → {version:3}; раннер: backup_required", () => {
    setupV2();
    permit({ sha: "" });
    const defs = [INITIAL_MIGRATION, a2, b3];
    expect(ask(defs)).toEqual({ version: 3 });
    expect(run(defs)).toEqual({ ok: true, value: { status: "safe_mode", schemaVersion: 2, reason: "backup_required" } });
    expect(tableExists("t0102")).toBe(0);
  });

  it("(4) свежая полная четвёрка → null; раннер применяет группу", () => {
    setupV2();
    permit();
    const defs = [INITIAL_MIGRATION, a2, b3];
    expect(ask(defs)).toBeNull();
    expect(run(defs)).toEqual({ ok: true, value: { status: "ready", schemaVersion: 3 } });
  });

  it("(5) пустая база → null; раннер применяет всё, копия не нужна", () => {
    const defs = [INITIAL_MIGRATION, b2];
    expect(ask(defs)).toBeNull();
    expect(run(defs)).toEqual({ ok: true, value: { status: "ready", schemaVersion: 2 } });
    expect(backupKeys()).toBe(0);
  });

  it("нет разрешения вовсе → {version:3}; раннер: backup_required", () => {
    setupV2();
    const defs = [INITIAL_MIGRATION, a2, b3];
    expect(ask(defs)).toEqual({ version: 3 });
    expect(run(defs)).toEqual({ ok: true, value: { status: "safe_mode", schemaVersion: 2, reason: "backup_required" } });
  });

  it("срок: ровно 24 ч → null; 24 ч + 1 мс → {version:3}", () => {
    setupV2();
    permit();
    const defs = [INITIAL_MIGRATION, a2, b3];
    expect(ask(defs, () => T + 86_400_000)).toBeNull();
    expect(ask(defs, () => T + 86_400_001)).toEqual({ version: 3 });
  });

  it("разрешение другой версии (2 для группы 3) → {version:3}", () => {
    setupV2();
    permit({ version: "2" });
    expect(ask([INITIAL_MIGRATION, a2, b3])).toEqual({ version: 3 });
  });

  it("пустой backup_last_file → {version:3}; источник времени не функция → {version:3}", () => {
    setupV2();
    permit({ file: "" });
    const defs = [INITIAL_MIGRATION, a2, b3];
    expect(ask(defs)).toEqual({ version: 3 });
    permit();
    expect(ask(defs, null as unknown as () => number)).toEqual({ version: 3 });
  });

  it("две breaking-группы подряд (v2, v3): без разрешения заблокирована v2; с разрешением на 2 — v3", () => {
    expect(run([INITIAL_MIGRATION]).ok).toBe(true);
    const defs = [INITIAL_MIGRATION, b2, b3];
    expect(ask(defs)).toEqual({ version: 2 });
    permit({ version: "2" });
    expect(ask(defs)).toEqual({ version: 3 });
    expect(run(defs)).toEqual({ ok: true, value: { status: "safe_mode", schemaVersion: 2, reason: "backup_required" } });
  });

  it("база новее кода по meta.schema_version → null (state.safeMode)", () => {
    setupV2();
    expect(ask([INITIAL_MIGRATION])).toBeNull();
  });

  it("чистая: читает только через reader (у него нет run), ничего не пишет", () => {
    setupV2();
    permit({ sha: "" });
    const before = JSON.stringify(st.port.all("SELECT key, value, updated_at FROM meta ORDER BY key"));
    const calls: string[] = [];
    const reader: SqlReader = {
      get: (sql, params) => (calls.push("get"), st.port.get(sql, params)),
      all: (sql, params) => (calls.push("all"), st.port.all(sql, params)),
    };
    const defs = [INITIAL_MIGRATION, a2, b3];
    expect(blockedBreakingGroup(defs, st.host, { holdBreaking: false, reader, now: () => T })).toEqual({ version: 3 });
    expect(new Set(calls)).toEqual(new Set(["get", "all"]));
    expect(JSON.stringify(st.port.all("SELECT key, value, updated_at FROM meta ORDER BY key"))).toBe(before);
  });

  it("QA372-01: разрешение версии 4 не открывает группу 3 → {version:3}; раннер: backup_required", () => {
    setupV2();
    permit({ version: "4" });
    const defs = [INITIAL_MIGRATION, a2, b3];
    expect(ask(defs)).toEqual({ version: 3 });
    expect(run(defs)).toEqual({ ok: true, value: { status: "safe_mode", schemaVersion: 2, reason: "backup_required" } });
    expect(tableExists("t0102")).toBe(0);
  });

  it("QA372-03: полный сброс (нет meta и _bb_migrations, есть пользовательская таблица) → null; раннер: schema_unreadable", () => {
    st.port.run("CREATE TABLE user_data (x TEXT)");
    expect(st.host.appliedCount()).toBe(0);
    const defs = [INITIAL_MIGRATION, b2];
    expect(ask(defs)).toBeNull();
    expect(run(defs)).toEqual({ ok: true, value: { status: "safe_mode", schemaVersion: 0, reason: "schema_unreadable" } });
  });

  it("QA372-03: база новее кода (schema_version=5, код знает 3) → null; раннер: schema_too_new", () => {
    setupV2();
    setMeta("schema_version", "5");
    const defs = [INITIAL_MIGRATION, a2, b3];
    expect(ask(defs)).toBeNull();
    expect(run(defs)).toEqual({ ok: true, value: { status: "safe_mode", schemaVersion: 5, reason: "schema_too_new" } });
    expect(backupKeys()).toBe(0);
  });

  it("R-01: база v1, defs=[0001, b2] → функция {version:2}, раннер backup_required (состояние функция строит сама)", () => {
    expect(run([INITIAL_MIGRATION]).ok).toBe(true);
    const defs = [INITIAL_MIGRATION, b2];
    expect(ask(defs)).toEqual({ version: 2 });
    expect(run(defs)).toEqual({ ok: true, value: { status: "safe_mode", schemaVersion: 1, reason: "backup_required" } });
  });

  it("R-02: schema_version='abc', в списке breaking v2 → null; раннер: schema_unreadable, версия 0", () => {
    expect(run([INITIAL_MIGRATION]).ok).toBe(true);
    setMeta("schema_version", "abc");
    const defs = [INITIAL_MIGRATION, b2];
    expect(ask(defs)).toBeNull();
    expect(run(defs)).toEqual({ ok: true, value: { status: "safe_mode", schemaVersion: 0, reason: "schema_unreadable" } });
    expect(backupKeys()).toBe(0);
  });

  it("R-02: UPDATE meta SET value='9' при applied ≤ flat → null; раннер: schema_too_new, версия 9", () => {
    expect(run([INITIAL_MIGRATION]).ok).toBe(true);
    st.port.run("UPDATE meta SET value='9' WHERE key='schema_version'");
    const defs = [INITIAL_MIGRATION, b2];
    expect(st.host.appliedCount()).toBeLessThanOrEqual(flattenMigrations(defs).length);
    expect(ask(defs)).toBeNull();
    expect(run(defs)).toEqual({ ok: true, value: { status: "safe_mode", schemaVersion: 9, reason: "schema_too_new" } });
    expect(backupKeys()).toBe(0);
  });

  it("R-03: оператор «a; b» и breaking v2 → функция null (копия не нужна); раннер отказывает multi_statement, VACUUM 0, ключей backup_* 0", () => {
    expect(run([INITIAL_MIGRATION]).ok).toBe(true);
    const multi: MigrationDef = { ...b2, statements: ["CREATE TABLE m1 (x TEXT); CREATE TABLE m2 (y TEXT)", schemaVersionStatement(2)] };
    const defs = [INITIAL_MIGRATION, multi];
    const sqlSeen: string[] = [];
    const port: SqlPort = { ...st.port, run: (q, p) => (sqlSeen.push(q), st.port.run(q, p)) };
    expect(blockedBreakingGroup(defs, st.host, { holdBreaking: false, reader: st.port, now: () => T })).toBeNull();
    expect(runMigrations({ holdBreaking: false, port, host: st.host, defs, now: () => T })).toMatchObject({ ok: false, error: { code: "migration_lock_violation", reason: "multi_statement" } });
    expect(sqlSeen.filter((q) => /vacuum/i.test(q))).toEqual([]);
    expect(tableExists("m1")).toBe(0);
    expect(backupKeys()).toBe(0);
  });
});
