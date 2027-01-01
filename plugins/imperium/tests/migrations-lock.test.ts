// P3A-04 (5а): замок migrations.lock в репозитории против фактического состава MIGRATIONS.
// Лежит в tests/, потому что чтение файла (node:fs) запрещено в src/core (tests/architecture.test.ts).
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { blockedBreakingGroup, flattenMigrations, fingerprintStatements, parseMigrationLock, runMigrations, schemaVersionStatement, verifyMigrationLock, type MigrationDef } from "../src/core/storage/migrate.ts";
import { MIGRATIONS, MIGRATION_DEFS } from "../src/core/storage/migrations/index.ts";
import { RELEASED_MIGRATIONS, RELEASED_STATEMENTS, RELEASED_VERSION } from "./support/released-migrations.ts";
import { createTestStorage } from "./support/sqlite-port.ts";

const lock = parseMigrationLock(readFileSync(new URL("../migrations.lock", import.meta.url), "utf8"));

const lockText = readFileSync(new URL("../migrations.lock", import.meta.url), "utf8");
const lockLines = lockText.split("\n").filter((l) => l !== "" && !l.startsWith("#"));

/** Префикс определений = закреплённый список один в один; хвост — только новые записи с версией «предыдущая + 1». */
const matchesPinned = (defs: readonly MigrationDef[]): boolean =>
  defs.length >= RELEASED_MIGRATIONS.length &&
  RELEASED_MIGRATIONS.every((p, i) => {
    const d = defs[i] as MigrationDef;
    return d.logical === p.logical && d.version === p.version && d.statements.length === p.statements && fingerprintStatements(d.statements) === p.fingerprint;
  }) &&
  defs.slice(RELEASED_MIGRATIONS.length).every((d, i) => d.version === (defs[RELEASED_MIGRATIONS.length + i - 1] as MigrationDef).version + 1);

const fixtureDef = (logical: string, version: number): MigrationDef => ({
  logical, version, group: "additive", statements: [`CREATE TABLE t${logical} (x TEXT)`, schemaVersionStatement(version)],
});

describe("migrations.lock", () => {
  it("замок = закреплённый список: строки migrations.lock и литерал совпадают один в один (выпуск дописывается в одном месте)", () => {
    // Замок содержит ровно выпущенные миграции: запись в замке без записи в литерале (и наоборот) краснит этот тест.
    expect(lockLines).toEqual(RELEASED_MIGRATIONS.map((p) => `${p.logical} version=${p.version} statements=${p.statements} fingerprint=${p.fingerprint}`));
    expect(lock.map((e) => [e.logical, e.version, e.statements, e.fingerprint])).toEqual(
      RELEASED_MIGRATIONS.map((p) => [p.logical, p.version, p.statements, p.fingerprint]),
    );
    expect(RELEASED_MIGRATIONS.map((p) => p.version)).toEqual(RELEASED_MIGRATIONS.map((_, i) => i + 1));
  });

  it("MIGRATIONS начинается с закреплённого списка один в один; хвост — новые записи с версией «предыдущая + 1»", () => {
    expect(matchesPinned(MIGRATION_DEFS)).toBe(true);
    expect(MIGRATION_DEFS.slice(0, RELEASED_MIGRATIONS.length).every((d) => d.group === "additive")).toBe(true);
    expect(verifyMigrationLock(MIGRATION_DEFS, lock)).toEqual({ ok: true, value: lock.length });
    expect(MIGRATIONS).toEqual(flattenMigrations(MIGRATION_DEFS));
    const tail = MIGRATION_DEFS.slice(RELEASED_MIGRATIONS.length);
    // Выведенные ожидания: закреплённый список плюс хвост (только проверка монотонности, не литерал).
    expect(MIGRATIONS).toHaveLength(RELEASED_STATEMENTS + tail.reduce((n, d) => n + d.statements.length, 0));
    expect(MIGRATION_DEFS.at(-1)?.version).toBe(RELEASED_VERSION + tail.length);
  });

  it("мутант: подмена версии последней миграции, числа операторов или текста краснит проверку префикса/хвоста", () => {
    const last = MIGRATION_DEFS.length - 1;
    const withLast = (patch: Partial<MigrationDef>): MigrationDef[] => MIGRATION_DEFS.map((d, i) => (i === last ? { ...d, ...patch } : d));
    expect(matchesPinned(withLast({ version: (MIGRATION_DEFS[last] as MigrationDef).version + 1 }))).toBe(false);
    expect(matchesPinned(withLast({ version: 2 }))).toBe(false);
    expect(matchesPinned(MIGRATION_DEFS.slice(0, 2))).toBe(false);
    const first = MIGRATION_DEFS[0] as MigrationDef;
    expect(matchesPinned([{ ...first, statements: first.statements.map((s, i) => (i === 10 ? `${s} ` : s)) }, ...MIGRATION_DEFS.slice(1)])).toBe(false);
  });

  it("фикстура: добавление новой миграции не нарушает закреплённый список и не меняет ожиданий", () => {
    const next = fixtureDef("0449", MIGRATION_DEFS.at(-1)!.version + 1);
    const withNext = [...MIGRATION_DEFS, next];
    expect(matchesPinned(withNext)).toBe(true);
    expect(matchesPinned(withNext.slice(0, RELEASED_MIGRATIONS.length))).toBe(true);
    expect(verifyMigrationLock(withNext, lock)).toEqual({ ok: true, value: lock.length });
    expect(flattenMigrations(withNext).slice(0, RELEASED_STATEMENTS)).toEqual(flattenMigrations(MIGRATION_DEFS.slice(0, RELEASED_MIGRATIONS.length)));
  });

  it("runMigrations отвергает повтор логического номера: [..., 0010, 0010] → migration_lock_violation / duplicate_logical, хост не вызван", () => {
    const st = createTestStorage();
    try {
      const calls: string[] = [];
      const host = { appliedCount: () => (calls.push("count"), 0), apply: () => void calls.push("apply") };
      const dup = fixtureDef("0010", 4);
      const r = runMigrations({ holdBreaking: false, port: st.port, host, defs: [...MIGRATION_DEFS.slice(0, RELEASED_MIGRATIONS.length), dup], now: () => 0 });
      expect(r).toEqual({
        ok: false,
        error: { code: "migration_lock_violation", message: "Номер миграции 0010 повторяется в списке определений.", reason: "duplicate_logical" },
      });
      expect(calls).toEqual([]);
      expect(st.port.get("SELECT 1 AS present FROM sqlite_master WHERE type='table' AND name='meta'")).toBeUndefined();
    } finally {
      st.close();
    }
  });

  it("повтор НЕ подряд ([0001, 0101, 0010, 0101]) тоже отвергается раннером до хоста (M9 QA)", () => {
    const st = createTestStorage();
    try {
      let calls = 0;
      const host = { appliedCount: () => (calls += 1, 0), apply: () => void (calls += 1) };
      const r = runMigrations({ holdBreaking: false, port: st.port, host, defs: [...MIGRATION_DEFS.slice(0, RELEASED_MIGRATIONS.length), fixtureDef("0101", RELEASED_VERSION + 1)], now: () => 0 });
      expect(r).toMatchObject({ ok: false, error: { code: "migration_lock_violation", reason: "duplicate_logical" } });
      expect(calls).toBe(0);
    } finally {
      st.close();
    }
  });

  it("R-04: ошибка списка раньше состояния базы — при нечитаемой версии схемы повтор номера даёт duplicate_logical, а не safe_mode", () => {
    const st = createTestStorage();
    try {
      expect(runMigrations({ holdBreaking: false, port: st.port, host: st.host, defs: MIGRATION_DEFS.slice(0, 1), now: () => 0 }).ok).toBe(true);
      st.port.run("UPDATE meta SET value = 'abc' WHERE key = 'schema_version'");
      const r = runMigrations({ holdBreaking: false, port: st.port, host: st.host, defs: [...MIGRATION_DEFS.slice(0, 1), fixtureDef("0101", 2), fixtureDef("0101", 3)], now: () => 0 });
      expect(r).toMatchObject({ ok: false, error: { code: "migration_lock_violation", reason: "duplicate_logical" } });
    } finally {
      st.close();
    }
  });

  it("N-04: порядок отказов — оператор «a; b» и повтор номера одновременно → multi_statement (раньше duplicate_logical)", () => {
    const st = createTestStorage();
    try {
      const multi: MigrationDef = { logical: "0010", version: 4, group: "additive", statements: ["CREATE TABLE a (x TEXT); CREATE TABLE b (x TEXT)", schemaVersionStatement(4)] };
      const r = runMigrations({ holdBreaking: false, port: st.port, host: st.host, defs: [...MIGRATION_DEFS.slice(0, RELEASED_MIGRATIONS.length), multi], now: () => 0 });
      expect(r).toMatchObject({ ok: false, error: { code: "migration_lock_violation", reason: "multi_statement" } });
    } finally {
      st.close();
    }
  });

  it("R-01: повтор номера и breaking → blockedBreakingGroup null (копия не нужна), раннер duplicate_logical (копия и backup_* — в storage-start.test.ts)", () => {
    const st = createTestStorage();
    try {
      expect(runMigrations({ holdBreaking: false, port: st.port, host: st.host, defs: MIGRATION_DEFS.slice(0, RELEASED_MIGRATIONS.length), now: () => 0 }).ok).toBe(true);
      const dupBreaking: MigrationDef = { ...fixtureDef("0010", RELEASED_VERSION + 1), group: "breaking" };
      const defs = [...MIGRATION_DEFS.slice(0, RELEASED_MIGRATIONS.length), dupBreaking];
      expect(blockedBreakingGroup(defs, st.host, { holdBreaking: false, reader: st.port, now: () => 0 })).toBeNull();
      expect(runMigrations({ holdBreaking: false, port: st.port, host: st.host, defs, now: () => 0 })).toMatchObject({ ok: false, error: { code: "migration_lock_violation", reason: "duplicate_logical" } });
    } finally {
      st.close();
    }
  });

  it("правка любого выпущенного оператора замок замечает", () => {
    const first = MIGRATION_DEFS[0];
    if (!first) throw new Error("нет миграции 0001");
    const edited = { ...first, statements: first.statements.map((s, i) => (i === 10 ? `${s} ` : s)) };
    const r = verifyMigrationLock([edited, ...MIGRATION_DEFS.slice(1)], lock);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.reason).toBe("modified");
  });
});

it("0419 оставляет режим выключенным у записей схемы 28", () => {
  const st = createTestStorage();
  try {
    const migrate = (defs: readonly MigrationDef[]) => runMigrations({
      holdBreaking: false, port: st.port, host: st.host, defs, now: () => 1,
    });
    expect(migrate(MIGRATION_DEFS.filter(def => def.version <= 28)).ok).toBe(true);
    st.port.run(`INSERT INTO pipeline_run (campaign_id,pipeline_id,version,branch,state,created_at,updated_at,created_by)
      VALUES ('invoices','development',1,'imperium/invoices','running',1,1,'seed')`);
    st.port.run(`INSERT INTO pipeline_card (task_id,campaign_id,stage_key,kind,round,created_at,updated_at,created_by)
      VALUES ('history-api','invoices','build','work',1,1,1,'seed')`);
    expect(migrate(MIGRATION_DEFS).ok).toBe(true);
    expect(st.port.get("SELECT finish_started FROM pipeline_run")).toEqual({ finish_started: 0 });
    expect(st.port.get("SELECT continues_started FROM pipeline_card")).toEqual({ continues_started: 0 });
    expect(st.port.get("SELECT value FROM meta WHERE key='schema_version'")).toEqual({ value: "29" });
  } finally {
    st.close();
  }
});
