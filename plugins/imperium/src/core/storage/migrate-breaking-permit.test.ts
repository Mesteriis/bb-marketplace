// P3A-04f: срок и одноразовость разрешения `breaking` по копии (ADR-0002 §3, T257 R-04).
// Все числа — литералы из ADR: 24 ч = 86 400 000 мс, граница включительно.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createTestStorage, type TestStorage } from "../../../tests/support/sqlite-port.ts";
import { INITIAL_MIGRATION } from "./migrations/0001-initial.ts";

/** Основа: только выпущенная 0001 (версия 1); миграции этого файла лежат поверх неё, а не поверх всего списка. */
const MIGRATION_DEFS = [INITIAL_MIGRATION];
import { runMigrations, schemaVersionStatement, type MigrationDef, type MigrationDeps } from "./migrate.ts";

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
const d2 = mk("0101", 2, "breaking");
const d3 = mk("0102", 3, "additive");
const d4 = mk("0103", 4, "breaking");
const metaValue = (key: string) => st.port.get<{ value: string }>("SELECT value FROM meta WHERE key=?", [key])?.value;
const tableExists = (name: string) => (st.port.get<{ c: number }>("SELECT COUNT(*) AS c FROM sqlite_master WHERE name=?", [name]) as { c: number }).c;
const setMeta = (key: string, value: string) =>
  st.port.run("INSERT OR REPLACE INTO meta (key, value, created_at, updated_at, created_by) VALUES (?, ?, 1, 1, 'test')", [key, value]);
const permit = (o: { version?: string; sha?: string; file?: string; at?: string } = {}) => {
  setMeta("backup_verified_for_version", o.version ?? "2");
  setMeta("backup_last_sha256", o.sha ?? "a".repeat(64));
  setMeta("backup_last_file", o.file ?? "backup-2.db");
  setMeta("backup_last_verified_at", o.at ?? String(T));
};
const migrateAt = (defs: readonly MigrationDef[], now: number) => runMigrations({ holdBreaking: false, port: st.port, host: st.host, defs, now: () => now });
const BACKUP_REQUIRED = (schemaVersion: number) => ({ ok: true, value: { status: "safe_mode", schemaVersion, reason: "backup_required" } });

describe("P3A-04f: срок разрешения", () => {
  beforeEach(() => {
    expect(migrateAt(MIGRATION_DEFS, T).ok).toBe(true);
  });

  it("(1) ровно 24 ч (T + 86 400 000 мс): breaking применяется", () => {
    permit();
    expect(migrateAt([...MIGRATION_DEFS, d2], T + 86_400_000)).toEqual({ ok: true, value: { status: "ready", schemaVersion: 2 } });
    expect(tableExists("t0101")).toBe(1);
  });

  it("(1) 24 ч + 1 мс (T + 86 400 001): backup_required, группа не применена, схема прежняя", () => {
    permit();
    expect(migrateAt([...MIGRATION_DEFS, d2], T + 86_400_001)).toEqual(BACKUP_REQUIRED(1));
    expect(tableExists("t0101")).toBe(0);
    expect(metaValue("schema_version")).toBe("1");
  });

  it("(1) сразу после копии (возраст 0) — применяется", () => {
    permit();
    expect(migrateAt([...MIGRATION_DEFS, d2], T)).toEqual({ ok: true, value: { status: "ready", schemaVersion: 2 } });
  });

  it("(1) отметка проверки из будущего (T + 1 при now = T) и нечисловая отметка не открывают группу", () => {
    permit({ at: String(T + 1) });
    expect(migrateAt([...MIGRATION_DEFS, d2], T)).toEqual(BACKUP_REQUIRED(1));
    for (const bad of ["", "abc", "-5", "1.5", "NaN"]) {
      setMeta("backup_last_verified_at", bad);
      expect(migrateAt([...MIGRATION_DEFS, d2], T)).toEqual(BACKUP_REQUIRED(1));
    }
    expect(tableExists("t0101")).toBe(0);
  });

  it("(1) отметки времени нет вовсе — backup_required", () => {
    permit();
    st.port.run("DELETE FROM meta WHERE key='backup_last_verified_at'");
    expect(migrateAt([...MIGRATION_DEFS, d2], T)).toEqual(BACKUP_REQUIRED(1));
  });

  it("время берётся только из переданного источника: он вызывается, возраст считается по его значению", () => {
    permit();
    let calls = 0;
    const r = runMigrations({ holdBreaking: false, port: st.port, host: st.host, defs: [...MIGRATION_DEFS, d2], now: () => { calls += 1; return T + 86_400_001; } });
    expect(r).toEqual(BACKUP_REQUIRED(1));
    expect(calls).toBe(1);
  });

  it("R-01: без источника времени (поле не передано или не функция) breaking не применяется, срок невозможно проверить", () => {
    permit();
    const defs = [...MIGRATION_DEFS, d2];
    for (const now of [undefined, null, 5, "now"]) {
      const deps = { holdBreaking: false, port: st.port, host: st.host, defs, now } as unknown as MigrationDeps;
      expect(runMigrations(deps)).toEqual(BACKUP_REQUIRED(1));
    }
    expect(tableExists("t0101")).toBe(0);
  });

  it("R-01: без источника времени additive-миграции и пустая база работают как раньше", () => {
    const fresh = createTestStorage();
    try {
      const deps = { holdBreaking: false, port: fresh.port, host: fresh.host, defs: [...MIGRATION_DEFS, mk("0101", 2, "additive")] } as unknown as MigrationDeps;
      expect(runMigrations(deps)).toEqual({ ok: true, value: { status: "ready", schemaVersion: 2 } });
      // пустая база с breaking: терять нечего, копия и время не нужны
      const empty = createTestStorage();
      try {
        const emptyDeps = { holdBreaking: false, port: empty.port, host: empty.host, defs: [...MIGRATION_DEFS, d2] } as unknown as MigrationDeps;
        expect(runMigrations(emptyDeps)).toEqual({ ok: true, value: { status: "ready", schemaVersion: 2 } });
      } finally {
        empty.close();
      }
    } finally {
      fresh.close();
    }
  });

  it("R-03: число в недопустимой записи отметки времени (при now = T) не открывает группу", () => {
    permit();
    for (const bad of ["1.8e12", ` ${T}`, `${T} `, String(T - 0.5), `+${T}`, `0x${T.toString(16)}`]) {
      setMeta("backup_last_verified_at", bad);
      expect(migrateAt([...MIGRATION_DEFS, d2], T), bad).toEqual(BACKUP_REQUIRED(1));
    }
    expect(tableExists("t0101")).toBe(0);
  });

  it("источник времени вернул не число — отказ закрытым (backup_required)", () => {
    permit();
    expect(migrateAt([...MIGRATION_DEFS, d2], Number.NaN)).toEqual(BACKUP_REQUIRED(1));
  });
});

describe("P3A-04f: целостность разрешения", () => {
  beforeEach(() => {
    expect(migrateAt(MIGRATION_DEFS, T).ok).toBe(true);
  });

  it("(2) backup_verified_for_version = 2, breaking-группа версии 3 — не применяется (additive версии 2 до неё применяется)", () => {
    const add2 = mk("0101", 2, "additive");
    const break3 = mk("0102", 3, "breaking");
    permit({ version: "2" });
    expect(migrateAt([...MIGRATION_DEFS, add2, break3], T)).toEqual(BACKUP_REQUIRED(2));
    expect([tableExists("t0101"), tableExists("t0102")]).toEqual([1, 0]);
  });

  it("(3) пустой backup_last_sha256 — группа не применяется", () => {
    permit({ sha: "" });
    expect(migrateAt([...MIGRATION_DEFS, d2], T)).toEqual(BACKUP_REQUIRED(1));
    expect(tableExists("t0101")).toBe(0);
  });

  it("(3) пустой backup_last_file — группа не применяется", () => {
    permit({ file: "" });
    expect(migrateAt([...MIGRATION_DEFS, d2], T)).toEqual(BACKUP_REQUIRED(1));
    expect(tableExists("t0101")).toBe(0);
  });

  it("(3) из пробелов вместо sha256 или файла, либо ключа нет вовсе — тоже не применяется", () => {
    permit({ sha: "  " });
    expect(migrateAt([...MIGRATION_DEFS, d2], T)).toEqual(BACKUP_REQUIRED(1));
    permit({ file: "\t" });
    expect(migrateAt([...MIGRATION_DEFS, d2], T)).toEqual(BACKUP_REQUIRED(1));
    permit();
    st.port.run("DELETE FROM meta WHERE key='backup_last_sha256'");
    expect(migrateAt([...MIGRATION_DEFS, d2], T)).toEqual(BACKUP_REQUIRED(1));
    permit();
    st.port.run("DELETE FROM meta WHERE key='backup_last_file'");
    expect(migrateAt([...MIGRATION_DEFS, d2], T)).toEqual(BACKUP_REQUIRED(1));
    expect(tableExists("t0101")).toBe(0);
  });

  it("полный набор ключей и свежая отметка — применяется (контроль к отказным случаям)", () => {
    permit();
    expect(migrateAt([...MIGRATION_DEFS, d2], T + 1000)).toEqual({ ok: true, value: { status: "ready", schemaVersion: 2 } });
  });
});

describe("P3A-04f: одноразовость разрешения", () => {
  beforeEach(() => {
    expect(migrateAt(MIGRATION_DEFS, T).ok).toBe(true);
  });

  it("(4) после применения группы версии 2 ключ backup_verified_for_version отсутствует; группа версии 4 без новой копии — backup_required", () => {
    permit();
    expect(migrateAt([...MIGRATION_DEFS, d2, d3], T)).toEqual({ ok: true, value: { status: "ready", schemaVersion: 3 } });
    expect(metaValue("backup_verified_for_version")).toBeUndefined();
    expect(migrateAt([...MIGRATION_DEFS, d2, d3, d4], T)).toEqual(BACKUP_REQUIRED(3));
    expect(tableExists("t0103")).toBe(0);
  });

  it("(4) разрешение для версии 2 в одном вызове не открывает группу версии 4: применяется до неё, затем backup_required", () => {
    permit();
    expect(migrateAt([...MIGRATION_DEFS, d2, d3, d4], T)).toEqual(BACKUP_REQUIRED(3));
    expect([tableExists("t0101"), tableExists("t0102"), tableExists("t0103")]).toEqual([1, 1, 0]);
    expect(metaValue("backup_verified_for_version")).toBeUndefined();
  });

  it("новая копия для версии 4 открывает группу 4 и снова гасится после применения", () => {
    permit();
    expect(migrateAt([...MIGRATION_DEFS, d2, d3], T).ok).toBe(true);
    permit({ version: "4", at: String(T + 5) });
    expect(migrateAt([...MIGRATION_DEFS, d2, d3, d4], T + 10)).toEqual({ ok: true, value: { status: "ready", schemaVersion: 4 } });
    expect(metaValue("backup_verified_for_version")).toBeUndefined();
  });

  it("отказ (просрочка) не гасит разрешение: ключи остаются как были для диагностики", () => {
    permit();
    expect(migrateAt([...MIGRATION_DEFS, d2], T + 86_400_001)).toEqual(BACKUP_REQUIRED(1));
    expect(metaValue("backup_verified_for_version")).toBe("2");
  });

  it("если применение отвергнуто хостом, разрешение не сбрасывается", () => {
    permit();
    const failing = { ...st.host, apply: () => { throw new Error("boom"); } };
    expect(() => runMigrations({ holdBreaking: false, port: st.port, host: failing, defs: [...MIGRATION_DEFS, d2], now: () => T })).toThrow("boom");
    expect(metaValue("backup_verified_for_version")).toBe("2");
  });

  it("R-02: остаток разрешения «2» при schema_version = 2 (обрыв после применения) снимается следующим запуском и ничего не открывает", () => {
    permit();
    expect(migrateAt([...MIGRATION_DEFS, d2], T).ok).toBe(true);
    // имитация обрыва между применением группы и снятием ключа
    setMeta("backup_verified_for_version", "2");
    expect(metaValue("schema_version")).toBe("2");
    expect(migrateAt([...MIGRATION_DEFS, d2], T)).toEqual({ ok: true, value: { status: "ready", schemaVersion: 2 } });
    expect(metaValue("backup_verified_for_version")).toBeUndefined();
    // остаток не открыл следующую breaking-группу версии 4 (версии идут подряд, 3 — additive)
    expect(migrateAt([...MIGRATION_DEFS, d2, d3, d4], T)).toEqual(BACKUP_REQUIRED(3));
    expect(tableExists("t0103")).toBe(0);
  });

  it("additive-применение другой версии разрешение, ещё не использованное, не гасит", () => {
    permit({ version: "4" });
    expect(migrateAt([...MIGRATION_DEFS, mk("0101", 2, "additive")], T)).toEqual({ ok: true, value: { status: "ready", schemaVersion: 2 } });
    expect(metaValue("backup_verified_for_version")).toBe("4");
  });
});
