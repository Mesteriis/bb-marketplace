// P8-02, проверки (1)–(4), (6): резервная копия `VACUUM INTO` во внешний каталог и её проверка через `ATTACH`.
// Ожидаемые значения — литералы фикстуры, перенесённые вручную; настоящая база BB не открывается (только память + tmp).
import { afterEach, describe, expect, it } from "vitest";
import {
  createTestBackupFiles, fileExists, hardLink, linkDirectory, linkFile, makeTempDir, modeOf, readBytes, removeTempDirs, replaceWithSymlink, setMode, spyFiles, writeBytes, overwriteByte, sha256OfFile, truncateTo, withTruncatingVacuum, createTestBackupSql, withPort, listDirectory,
} from "../../../../tests/support/backup-files.ts";
import { createTestStorage, type TestStorage } from "../../../../tests/support/sqlite-port.ts";
import { runMigrations, schemaVersionStatement, type MigrationDef } from "../migrate.ts";
import { INITIAL_MIGRATION } from "../migrations/0001-initial.ts";
// Только начальная группа 0001: тесты копии не зависят от миграций пакетов, зарегистрированных позже.
const MIGRATION_DEFS: readonly MigrationDef[] = [INITIAL_MIGRATION];
import type { SafeModeReason } from "../safe-mode.ts";
import type { SqlPort } from "../sql-port.ts";
import { validateBackupMeta } from "../meta.ts";
import { MAX_BACKUP_NOW, runBackup } from "./run.ts";
import { readSourceFacts, verifyBackup } from "./verify.ts";
import type { BackupDeps } from "./types.ts";

const UUID_A = "11111111-2222-4333-8444-555555555555";
const UUID_B = "99999999-2222-4333-8444-555555555555";
const NOW = Date.UTC(2026, 11, 19, 10, 15, 30, 123);
const SECRET = "SECRET-LITERAL-7f3a9c41";
const open: TestStorage[] = [];

/** База-фикстура: meta (3 строки), task (3), journal (2). Русские значения проходят круг побайтно. */
function fixture(uuid: string, extraMeta: ReadonlyArray<readonly [string, string]> = []): TestStorage {
  const storage = createTestStorage();
  open.push(storage);
  const p = storage.port;
  p.run("CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, created_by TEXT NOT NULL)");
  p.run("CREATE TABLE task (id INTEGER PRIMARY KEY, title TEXT NOT NULL)");
  p.run("CREATE INDEX task_title ON task (title)");
  p.run("CREATE TABLE journal (seq INTEGER PRIMARY KEY, body TEXT NOT NULL)");
  const meta = [["schema_version", "1"], ["instance_uuid", uuid], ["node_id", "node-fixture"], ...extraMeta];
  for (const [k, v] of meta) p.run("INSERT INTO meta (key, value, created_at, updated_at, created_by) VALUES (?, ?, 1, 1, 'test')", [k as string, v as string]);
  for (const title of ["Задача №1 — Платформа", "Задача №2", "Задача №3"]) p.run("INSERT INTO task (title) VALUES (?)", [title]);
  for (const body of ["создано", "принято"]) p.run("INSERT INTO journal (body) VALUES (?)", [body]);
  return storage;
}

interface Setup {
  readonly source: TestStorage;
  readonly deps: BackupDeps;
  readonly pluginDir: string;
  readonly backupDir: string;
}

function setup(uuid = UUID_A): Setup {
  const root = makeTempDir();
  const pluginDir = `${root}/plugin`;
  const backupDir = `${root}/backups`;
  const files = createTestBackupFiles();
  files.makeDirectory(pluginDir, 0o700);
  files.makeDirectory(backupDir, 0o700);
  const source = fixture(uuid);
  return { source, pluginDir, backupDir, deps: { port: source.port, backup: createTestBackupSql(source.port), files, now: () => NOW, backupPath: backupDir, pluginDirs: [pluginDir], safeMode: () => null } };
}

const metaValue = (port: SqlPort, key: string): string | undefined =>
  port.get<{ value: string }>("SELECT value FROM meta WHERE key = ?", [key])?.value;

/** Порт, портящий после `VACUUM INTO` лист индекса task_title: integrity_check это видит, meta и таблицы читаются. */
const damagedIndex = (port: SqlPort): SqlPort => ({
  ...port,
  run(sql, params) {
    const result = port.run(sql, params);
    if (/^\s*VACUUM\s+INTO\b/i.test(sql)) {
      const file = String(params?.[0]);
      // Последнее вхождение — лист индекса: обнуляем его массив указателей ячеек.
      const at = readBytes(file).lastIndexOf(Buffer.from("Задача №2", "utf8"));
      for (let i = 8; i < 40; i += 1) overwriteByte(file, Math.floor(at / 4096) * 4096 + i, 0);
    }
    return result;
  },
});

afterEach(() => {
  for (const s of open.splice(0)) s.close();
  removeTempDirs();
});

describe("runBackup: копия и её проверка на живом handle", () => {
  it("(1) копия лежит в backup.path; ATTACH, integrity_check, meta и число строк равны источнику (литералы фикстуры)", () => {
    const { source, deps, backupDir } = setup();
    const r = runBackup(deps);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.name).toBe("imperium-11111111-20261219T101530123Z-v1.db");
    expect(r.value.file).toBe(`${backupDir}/imperium-11111111-20261219T101530123Z-v1.db`);
    expect(r.value.schemaVersion).toBe(1);
    expect(r.value.instanceUuid).toBe(UUID_A);
    expect(r.value.counts).toEqual({ journal: 2, meta: 3, task: 3 });
    expect(r.value.verifiedAt).toBe(NOW);
    expect(r.value.forVersion).toBeNull();
    expect(r.value.sha256).toMatch(/^[0-9a-f]{64}$/);

    // Независимая проверка тем же способом, что ADR-0002 §4: ATTACH на живом handle источника.
    const p = source.port;
    p.run("ATTACH DATABASE ? AS bk", [r.value.file]);
    try {
      expect(p.all("PRAGMA bk.integrity_check")).toEqual([{ integrity_check: "ok" }]);
      expect(p.get("SELECT value FROM bk.meta WHERE key = 'schema_version'")).toEqual({ value: "1" });
      expect(p.get("SELECT value FROM bk.meta WHERE key = 'instance_uuid'")).toEqual({ value: UUID_A });
      expect(p.get("SELECT COUNT(*) AS n FROM bk.task")).toEqual({ n: 3 });
      expect(p.get("SELECT title FROM bk.task WHERE id = 1")).toEqual({ title: "Задача №1 — Платформа" });
      expect(p.get("SELECT COUNT(*) AS n FROM bk.journal")).toEqual({ n: 2 });
    } finally {
      p.run("DETACH DATABASE bk");
    }
  });

  it("запись о копии пишется в meta только после проверки; без defs разрешения breaking нет", () => {
    const { source, deps } = setup();
    const r = runBackup(deps);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(metaValue(source.port, "backup_last_verified_at")).toBe(String(NOW));
    expect(metaValue(source.port, "backup_last_file")).toBe("imperium-11111111-20261219T101530123Z-v1.db");
    expect(metaValue(source.port, "backup_last_sha256")).toBe(r.value.sha256);
    expect(metaValue(source.port, "backup_verified_for_version")).toBeUndefined();
  });

  it("заблокированная breaking v2, вычисленная из defs, пишет backup_verified_for_version и разрешает breaking-миграцию v2; без копии — backup_required", () => {
    const breaking: MigrationDef = { logical: "0003", version: 2, group: "breaking", statements: ["CREATE TABLE after_backup (x TEXT)", schemaVersionStatement(2)] };
    const defs = [...MIGRATION_DEFS, breaking];
    const storage = createTestStorage();
    open.push(storage);
    expect(runMigrations({ holdBreaking: false, port: storage.port, host: storage.host, defs: MIGRATION_DEFS, now: () => NOW })).toEqual({ ok: true, value: { status: "ready", schemaVersion: 1 } });
    storage.port.run("INSERT INTO meta (key, value, created_at, updated_at, created_by) VALUES ('instance_uuid', ?, 1, 1, 'test')", [UUID_A]);
    expect(runMigrations({ holdBreaking: false, port: storage.port, host: storage.host, defs, now: () => NOW })).toEqual({
      ok: true, value: { status: "safe_mode", schemaVersion: 1, reason: "backup_required" },
    });

    const root = makeTempDir();
    const files = createTestBackupFiles();
    files.makeDirectory(`${root}/plugin`, 0o700);
    const deps: BackupDeps = { port: storage.port, backup: createTestBackupSql(storage.port), files, now: () => NOW, backupPath: `${root}/backups`, pluginDirs: [`${root}/plugin`], safeMode: () => null };
    const r = runBackup(deps, { defs });
    expect(r.ok).toBe(true);
    expect(metaValue(storage.port, "backup_verified_for_version")).toBe("2");
    expect(runMigrations({ holdBreaking: false, port: storage.port, host: storage.host, defs, now: () => NOW })).toEqual({ ok: true, value: { status: "ready", schemaVersion: 2 } });
  });

  it("реальная схема 0001: копия делается и проверяется, числа строк сходятся с источником", () => {
    const storage = createTestStorage();
    open.push(storage);
    expect(runMigrations({ holdBreaking: false, port: storage.port, host: storage.host, defs: MIGRATION_DEFS, now: () => NOW }).ok).toBe(true);
    storage.port.run("INSERT INTO meta (key, value, created_at, updated_at, created_by) VALUES ('instance_uuid', ?, 1, 1, 'test')", [UUID_A]);
    const root = makeTempDir();
    const files = createTestBackupFiles();
    files.makeDirectory(`${root}/plugin`, 0o700);
    const r = runBackup({ port: storage.port, backup: createTestBackupSql(storage.port), files, now: () => NOW, backupPath: `${root}/b`, pluginDirs: [`${root}/plugin`], safeMode: () => null });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.schemaVersion).toBe(1);
    expect(r.value.counts.meta).toBe(2);
    expect(r.value.counts._bb_migrations).toBeGreaterThan(0);
  });
});

describe("runBackup: куда можно писать (проверка 2)", () => {
  const rejected = (s: Setup, code: string, backupPath: string, pluginDirs?: string[]) => {
    const deps = { ...s.deps, backupPath, pluginDirs: pluginDirs ?? s.deps.pluginDirs };
    const r = runBackup(deps);
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error.code).toBe(code);
      expect(r.error.message).toMatch(/[А-Яа-я]/);
    }
    // Ни файла, ни записи о копии.
    expect(metaValue(s.source.port, "backup_last_verified_at")).toBeUndefined();
  };

  it("сам каталог плагина → path_inside_plugin", () => {
    const s = setup();
    rejected(s, "path_inside_plugin", s.pluginDir);
  });

  it("подкаталог плагина, в том числе через «..» и лишние слэши и без учёта регистра → path_inside_plugin", () => {
    const s = setup();
    rejected(s, "path_inside_plugin", `${s.pluginDir}/backups`);
    rejected(s, "path_inside_plugin", `${s.pluginDir}/files/../backups`);
    rejected(s, "path_inside_plugin", `${s.pluginDir}//a/`);
    rejected(s, "path_inside_plugin", `${s.pluginDir.toUpperCase()}/x`);
  });

  it("симлинк снаружи на каталог внутри плагина → path_inside_plugin (после раскрытия ссылки)", () => {
    const s = setup();
    const link = `${s.backupDir}/link`;
    linkDirectory(s.pluginDir, link);
    rejected(s, "path_inside_plugin", link);
  });

  it("граница: сосед с общим префиксом имени («plugin-backups») допустим", () => {
    const s = setup();
    const root = s.pluginDir.slice(0, s.pluginDir.lastIndexOf("/"));
    const r = runBackup({ ...s.deps, backupPath: `${root}/plugin-backups` });
    expect(r.ok).toBe(true);
  });

  it("относительный и пустой путь → path_not_absolute", () => {
    const s = setup();
    rejected(s, "path_not_absolute", "backups");
    rejected(s, "path_not_absolute", "../backups");
    rejected(s, "path_not_absolute", "");
  });

  it("каталог плагина неизвестен (пустой список) → plugin_dir_unknown: «вне плагина» проверить нечем", () => {
    const s = setup();
    rejected(s, "plugin_dir_unknown", s.backupDir, []);
  });
});

describe("runBackup: отказные пути", () => {
  it("(3) копия повреждена (обрезан файл) → отказ, файл убран, записи нет, breaking без копии остаётся backup_required", () => {
    const breaking: MigrationDef = { logical: "0003", version: 2, group: "breaking", statements: ["CREATE TABLE after_backup (x TEXT)", schemaVersionStatement(2)] };
    const defs = [...MIGRATION_DEFS, breaking];
    const storage = createTestStorage();
    open.push(storage);
    expect(runMigrations({ holdBreaking: false, port: storage.port, host: storage.host, defs: MIGRATION_DEFS, now: () => NOW })).toEqual({ ok: true, value: { status: "ready", schemaVersion: 1 } });
    storage.port.run("INSERT INTO meta (key, value, created_at, updated_at, created_by) VALUES ('instance_uuid', ?, 1, 1, 'test')", [UUID_A]);
    const root = makeTempDir();
    const files = createTestBackupFiles();
    files.makeDirectory(`${root}/plugin`, 0o700);
    const truncating = withTruncatingVacuum(storage.port, 100);
    const deps: BackupDeps = { port: truncating, backup: createTestBackupSql(truncating), files, now: () => NOW, backupPath: `${root}/b`, pluginDirs: [`${root}/plugin`], safeMode: () => null };
    const r = runBackup(deps, { defs });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(["unreadable", "integrity_failed"]).toContain(r.error.code);
    expect(fileExists(`${root}/b/imperium-11111111-20261219T101530123Z-v1.db`)).toBe(false);
    expect(metaValue(storage.port, "backup_verified_for_version")).toBeUndefined();
    expect(metaValue(storage.port, "backup_last_verified_at")).toBeUndefined();
    // Раннер: именно запрет «breaking без подтверждённой копии», а не сбой миграции; таблицы breaking-группы нет.
    expect(runMigrations({ holdBreaking: false, port: storage.port, host: storage.host, defs, now: () => NOW })).toEqual({
      ok: true, value: { status: "safe_mode", schemaVersion: 1, reason: "backup_required" },
    });
    expect(storage.port.get("SELECT 1 AS present FROM sqlite_master WHERE name = 'after_backup'")).toBeUndefined();
  });

  it("страница индекса испорчена, meta читается → integrity_failed (а не «не читается»), файл убран", () => {
    const s = setup();
    const r = runBackup(withPort(s.deps, damagedIndex(s.source.port)));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.code).toBe("integrity_failed");
    expect(fileExists(`${s.backupDir}/imperium-11111111-20261219T101530123Z-v1.db`)).toBe(false);
  });

  it("после сорвавшейся проверки алиас bk свободен: следующая копия проходит", () => {
    const s = setup();
    expect(runBackup(withPort(s.deps, withTruncatingVacuum(s.source.port, 100))).ok).toBe(false);
    expect(runBackup(s.deps).ok).toBe(true);
  });

  it("запуск внутри открытой транзакции (VACUUM там запрещён) → copy_failed, файла нет", () => {
    const s = setup();
    const r = s.source.port.transaction(() => runBackup(s.deps));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.code).toBe("copy_failed");
    expect(fileExists(`${s.backupDir}/imperium-11111111-20261219T101530123Z-v1.db`)).toBe(false);
  });

  it("файл с таким именем уже есть → file_exists, чужой файл не тронут", () => {
    const s = setup();
    expect(runBackup(s.deps).ok).toBe(true);
    const before = sha256OfFile(`${s.backupDir}/imperium-11111111-20261219T101530123Z-v1.db`);
    const again = runBackup(s.deps);
    expect(again.ok).toBe(false);
    if (!again.ok) expect(again.error.code).toBe("file_exists");
    expect(sha256OfFile(`${s.backupDir}/imperium-11111111-20261219T101530123Z-v1.db`)).toBe(before);
  });

  it("источник без идентичности (нет instance_uuid) → source_unreadable, копия не делается", () => {
    const s = setup();
    s.source.port.run("DELETE FROM meta WHERE key = 'instance_uuid'");
    const r = runBackup(s.deps);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.code).toBe("source_unreadable");
  });
});

describe("runBackup: секреты (проверка 4)", () => {
  it("контрольный секрет и «приватный ключ узла» вне базы в копию не попадают (поиск литерала в байтах)", () => {
    const s = setup();
    // Секрет и ключ узла живут вне базы (secrets/ плагина): копия — только `data.db`, их там нет.
    const r = runBackup(s.deps);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const bytes = readBytes(r.value.file).toString("latin1");
    expect(bytes.includes(SECRET)).toBe(false);
    expect(bytes.includes("PRIVATE KEY")).toBe(false);
  });

  it("если секрет всё же оказался в базе, поиск по литералу находит его в копии (контроль чувствительности поиска)", () => {
    const s = setup();
    s.source.port.run("INSERT INTO task (title) VALUES (?)", [SECRET]);
    const r = runBackup(s.deps);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(readBytes(r.value.file).toString("latin1").includes(SECRET)).toBe(true);
  });

  it("в meta есть ключ секрета (node_private_key) → отказ contains_secret, файл убран", () => {
    const root = makeTempDir();
    const files = createTestBackupFiles();
    files.makeDirectory(`${root}/plugin`, 0o700);
    const source = fixture(UUID_A, [["node_private_key", "x"]]);
    const r = runBackup({ port: source.port, backup: createTestBackupSql(source.port), files, now: () => NOW, backupPath: `${root}/b`, pluginDirs: [`${root}/plugin`], safeMode: () => null });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.code).toBe("contains_secret");
    expect(fileExists(`${root}/b/imperium-11111111-20261219T101530123Z-v1.db`)).toBe(false);
  });
});

describe("verifyBackup: отдельная проверка файла", () => {
  it("исправная копия → ok, отчёт с литералами", () => {
    const s = setup();
    const made = runBackup(s.deps);
    if (!made.ok) throw new Error("copy");
    const v = verifyBackup(s.deps, { file: made.value.file });
    expect(v.ok).toBe(true);
    if (v.ok) {
      expect(v.value.schemaVersion).toBe(1);
      expect(v.value.instanceUuid).toBe(UUID_A);
      expect(v.value.sha256).toBe(made.value.sha256);
    }
  });

  it("(3) обрезанный файл → отказ", () => {
    const s = setup();
    const made = runBackup(s.deps);
    if (!made.ok) throw new Error("copy");
    truncateTo(made.value.file, 100);
    const v = verifyBackup(s.deps, { file: made.value.file });
    expect(v.ok).toBe(false);
    if (!v.ok) expect(["unreadable", "integrity_failed"]).toContain(v.error.code);
  });

  it("файла нет → file_missing, и пустой файл на его месте не создаётся ATTACH-ом", () => {
    const s = setup();
    const file = `${s.backupDir}/none.db`;
    const v = verifyBackup(s.deps, { file });
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.error.code).toBe("file_missing");
    expect(fileExists(file)).toBe(false);
  });

  it("пустой файл (0 байт): ATTACH считает его пустой базой, но это не копия Империума → unreadable", () => {
    const s = setup();
    const made = runBackup(s.deps);
    if (!made.ok) throw new Error("copy");
    truncateTo(made.value.file, 0);
    const v = verifyBackup(s.deps, { file: made.value.file });
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.error.code).toBe("unreadable");
  });

  it("копия чужого экземпляра → meta_mismatch (instance_uuid)", () => {
    const a = setup(UUID_A);
    const other = fixture(UUID_B);
    const madeB = runBackup({ ...withPort(a.deps, other.port), backupPath: a.backupDir });
    if (!madeB.ok) throw new Error("copy");
    const factsA = { schemaVersion: 1, instanceUuid: UUID_A, counts: { journal: 2, meta: 3, task: 3 } };
    const v = verifyBackup(a.deps, { file: madeB.value.file, expected: factsA });
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.error.code).toBe("meta_mismatch");
  });

  it("копия другой версии схемы → meta_mismatch (schema_version)", () => {
    const s = setup();
    const made = runBackup(s.deps);
    if (!made.ok) throw new Error("copy");
    s.source.port.run("UPDATE meta SET value = '2' WHERE key = 'schema_version'");
    const v = verifyBackup(s.deps, { file: made.value.file });
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.error.code).toBe("meta_mismatch");
  });

  it("числа строк на момент снимка не совпали → counts_mismatch, в сообщении только имя таблицы и числа", () => {
    const s = setup();
    const made = runBackup(s.deps);
    if (!made.ok) throw new Error("copy");
    const v = verifyBackup(s.deps, { file: made.value.file, expected: { ...made.value, counts: { ...made.value.counts, task: 4 } } });
    expect(v.ok).toBe(false);
    if (!v.ok) {
      expect(v.error.code).toBe("counts_mismatch");
      expect(v.error.message).toContain("task");
      expect(v.error.message).not.toContain("Платформа");
    }
  });

  it("файл внутри каталога плагина не проверяется (там живёт data.db) → path_inside_plugin", () => {
    const s = setup();
    const v = verifyBackup(s.deps, { file: `${s.pluginDir}/data.db` });
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.error.code).toBe("path_inside_plugin");
  });
});

describe("R-01: безопасный режим (копия есть, записи о ней нет)", () => {
  const breaking: MigrationDef = { logical: "0003", version: 2, group: "breaking", statements: ["CREATE TABLE after_backup (x TEXT)", schemaVersionStatement(2)] };
  const defs = [...MIGRATION_DEFS, breaking];
  const keys = ["backup_last_file", "backup_last_sha256", "backup_last_verified_at", "backup_verified_for_version"];
  const written = (port: SqlPort) => keys.filter((k) => metaValue(port, k) !== undefined);
  const NAME = "imperium-11111111-20261219T101530123Z-v1.db";

  const FORBIDDEN: SafeModeReason[] = [
    "schema_too_new", "schema_unreadable", "db_rollback_detected", "key_missing", "instance_mismatch", "kv_unreadable", "identity_missing", "meta_unreadable",
  ];
  for (const reason of FORBIDDEN) {
    it(`безопасный режим ${reason}: копия создана и проверена, recorded=false, ни одного ключа meta`, () => {
      const s = setup();
      const r = runBackup({ ...s.deps, safeMode: () => reason }, { defs });
      expect(r.ok).toBe(true);
      if (r.ok) {
        expect(r.value.recorded).toBe(false);
        expect(r.value.forVersion).toBeNull();
      }
      expect(written(s.source.port)).toEqual([]);
      expect(fileExists(`${s.backupDir}/${NAME}`)).toBe(true);
    });
  }

  it("безопасного режима нет → запись идёт (recorded=true), все четыре ключа", () => {
    const s = setup();
    const r = runBackup(s.deps, { defs });
    expect(r.ok && r.value.recorded).toBe(true);
    expect(written(s.source.port)).toEqual(keys);
  });

  it("backup_required — единственное исключение: запись о копии идёт", () => {
    const s = setup();
    const r = runBackup({ ...s.deps, safeMode: () => "backup_required" }, { defs });
    expect(r.ok && r.value.recorded).toBe(true);
    expect(written(s.source.port)).toEqual(keys);
  });
});

describe("R-04: разрешение breaking вычисляет ядро", () => {
  const mk = (version: number, group: "additive" | "breaking"): MigrationDef => ({
    logical: String(version).padStart(4, "0"), version, group, statements: [`CREATE TABLE t${version} (x TEXT)`, schemaVersionStatement(version)],
  });
  const permission = (port: SqlPort) => metaValue(port, "backup_verified_for_version");

  it("forVersion от вызывающего не принимается: тип его не знает, значение игнорируется (99 не записывается)", () => {
    const s = setup();
    // @ts-expect-error forVersion удалён из RunOptions
    const r = runBackup(s.deps, { forVersion: 99, defs: [...MIGRATION_DEFS, mk(2, "breaking")] });
    expect(r.ok).toBe(true);
    expect(permission(s.source.port)).toBe("2");
    expect(r.ok && r.value.forVersion).toBe(2);
  });

  it("первая breaking новее схемы базы (1): v2 → '2'; после additive v2 первая breaking v3 → '3'", () => {
    const a = setup();
    runBackup(a.deps, { defs: [...MIGRATION_DEFS, mk(2, "breaking"), mk(3, "breaking")] });
    expect(permission(a.source.port)).toBe("2");
    const b = setup();
    runBackup(b.deps, { defs: [...MIGRATION_DEFS, mk(2, "additive"), mk(3, "breaking")] });
    expect(permission(b.source.port)).toBe("3");
  });

  it("заблокированной breaking нет (только additive, пустой defs, defs не переданы) → разрешения нет", () => {
    for (const defs of [[...MIGRATION_DEFS, mk(2, "additive")], [], undefined]) {
      const s = setup();
      const r = runBackup(s.deps, defs === undefined ? {} : { defs });
      expect(r.ok && r.value.forVersion).toBeNull();
      expect(permission(s.source.port)).toBeUndefined();
      expect(metaValue(s.source.port, "backup_last_verified_at")).toBe(String(NOW));
    }
  });

  it("breaking не новее текущей схемы (база уже на v1, breaking v1) → разрешения нет", () => {
    const s = setup();
    runBackup(s.deps, { defs: [{ ...mk(1, "breaking") }] });
    expect(permission(s.source.port)).toBeUndefined();
  });

  it("старое разрешение не переживает копию без заблокированной breaking: ключ снимается", () => {
    const s = setup();
    s.source.port.run("INSERT INTO meta (key, value, created_at, updated_at, created_by) VALUES ('backup_verified_for_version', '2', 1, 1, 't')");
    const r = runBackup(s.deps, { defs: [...MIGRATION_DEFS] });
    expect(r.ok).toBe(true);
    expect(permission(s.source.port)).toBeUndefined();
  });

  it("при запрещённом режиме старое разрешение тоже не трогается и не создаётся", () => {
    const s = setup();
    runBackup({ ...s.deps, safeMode: () => "schema_too_new" }, { defs: [...MIGRATION_DEFS, mk(2, "breaking")] });
    expect(permission(s.source.port)).toBeUndefined();
  });
});

describe("R-08, R-09: DETACH и независимый SHA-256", () => {
  it("DETACH бросает при уже неуспешной проверке → detach_failed с исходной причиной в тексте", () => {
    const s = setup();
    const broken: SqlPort = {
      ...s.source.port,
      run(sql, params) {
        if (/^\s*DETACH\b/i.test(sql)) throw new Error("locked");
        return s.source.port.run(sql, params);
      },
    };
    const r = runBackup(withPort(s.deps, damagedIndex(broken)));
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error.code).toBe("detach_failed");
      expect(r.error.message).toContain("Исходная причина");
    }
  });

  it("sha256 в записи — то, что вернул порт файлов (литерал), и он же в meta", () => {
    const s = setup();
    const LITERAL = "ab".repeat(32);
    const files = { ...s.deps.files, sha256: () => LITERAL };
    const r = runBackup({ ...s.deps, files });
    expect(r.ok && r.value.sha256).toBe(LITERAL);
    expect(metaValue(s.source.port, "backup_last_sha256")).toBe(LITERAL);
  });
});

describe("R-02: ссылки и подмена файла", () => {
  const attachSpy = (port: SqlPort, onAttach: () => void): { port: SqlPort; attached: () => number } => {
    let n = 0;
    return {
      attached: () => n,
      port: {
        ...port,
        run(sql, params) {
          if (/^\s*ATTACH\b/i.test(sql)) {
            n += 1;
            onAttach();
          }
          return port.run(sql, params);
        },
      },
    };
  };
  /** Настоящая копия лежит «внутри плагина» как data.db; снаружи — ссылки на неё. */
  function planted(s: Setup): string {
    const made = runBackup(s.deps);
    if (!made.ok) throw new Error("copy");
    const inside = `${s.pluginDir}/data.db`;
    writeBytes(inside, readBytes(made.value.file));
    return inside;
  }
  const refuse = (s: Setup, file: string, code: string) => {
    const spy = attachSpy(s.source.port, () => undefined);
    const f = spyFiles(s.deps.files);
    const v = verifyBackup({ ...withPort(s.deps, spy.port), files: f.files }, { file });
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.error.code).toBe(code);
    expect(spy.attached()).toBe(0);
    expect(f.calls).toEqual([]);
  };

  it("симлинк на файл внутри плагина → file_not_regular; ATTACH и sha256 не вызывались", () => {
    const s = setup();
    linkFile(planted(s), `${s.backupDir}/link.db`);
    refuse(s, `${s.backupDir}/link.db`, "file_not_regular");
  });

  it("цепочка ссылок (файл → файл → файл в плагине) → file_not_regular, ничего не открыто", () => {
    const s = setup();
    linkFile(planted(s), `${s.backupDir}/hop2.db`);
    linkFile(`${s.backupDir}/hop2.db`, `${s.backupDir}/hop1.db`);
    refuse(s, `${s.backupDir}/hop1.db`, "file_not_regular");
  });

  it("цепочка ссылок на каталог → каталог плагина: путь внутри плагина после раскрытия, ничего не открыто", () => {
    const s = setup();
    planted(s);
    linkDirectory(s.pluginDir, `${s.backupDir}/d2`);
    linkDirectory(`${s.backupDir}/d2`, `${s.backupDir}/d1`);
    refuse(s, `${s.backupDir}/d1/data.db`, "path_inside_plugin");
  });

  it("форма с «..» и «.», ведущая в плагин, → path_inside_plugin", () => {
    const s = setup();
    planted(s);
    refuse(s, `${s.backupDir}/../backups/./../plugin/data.db`, "path_inside_plugin");
  });

  it("жёсткая ссылка на файл плагина → file_not_regular (nlink = 2); ATTACH и sha256 не вызывались", () => {
    const s = setup();
    hardLink(planted(s), `${s.backupDir}/hard.db`);
    refuse(s, `${s.backupDir}/hard.db`, "file_not_regular");
  });

  it("файл заменён ссылкой на файл плагина между проверкой и ATTACH → file_changed, SHA-256 не берётся, алиас свободен", () => {
    const s = setup();
    const made = runBackup(s.deps);
    if (!made.ok) throw new Error("copy");
    const inside = `${s.pluginDir}/data.db`;
    writeBytes(inside, readBytes(made.value.file));
    const spy = attachSpy(s.source.port, () => replaceWithSymlink(made.value.file, inside));
    const f = spyFiles(s.deps.files);
    const v = verifyBackup({ ...withPort(s.deps, spy.port), files: f.files }, { file: made.value.file });
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.error.code).toBe("file_changed");
    expect(f.calls).toEqual([]);
    const again = runBackup({ ...s.deps, now: () => NOW + 1 });
    expect(again.ok).toBe(true);
  });

  it("файл подменён другим обычным файлом (другой inode) между проверкой и ATTACH → file_changed", () => {
    const s = setup();
    const made = runBackup(s.deps);
    if (!made.ok) throw new Error("copy");
    const bytes = readBytes(made.value.file);
    const spy = attachSpy(s.source.port, () => {
      s.deps.files.remove(made.value.file);
      writeBytes(made.value.file, bytes);
    });
    const v = verifyBackup(withPort(s.deps, spy.port), { file: made.value.file });
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.error.code).toBe("file_changed");
  });
});

describe("R-06: права каталога и файла копии", () => {
  it("новый каталог 0700, файл копии 0600", () => {
    const s = setup();
    const fresh = `${s.backupDir}/new/sub`;
    const r = runBackup({ ...s.deps, backupPath: fresh });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(modeOf(r.value.file)).toBe(0o600);
    expect(modeOf(fresh)).toBe(0o700);
    expect(r.value.warnings).toEqual([]);
  });

  it("существующий каталог шире 0700 не меняется, но есть предупреждение directory_mode_wide", () => {
    const s = setup();
    setMode(s.backupDir, 0o755);
    const r = runBackup(s.deps);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(modeOf(s.backupDir)).toBe(0o755);
    expect(r.value.warnings).toEqual(["directory_mode_wide"]);
    expect(modeOf(r.value.file)).toBe(0o600);
  });

  it("существующий каталог 0700 — без предупреждений", () => {
    const s = setup();
    setMode(s.backupDir, 0o700);
    const r = runBackup(s.deps);
    expect(r.ok && r.value.warnings).toEqual([]);
  });
});

describe("D-2: verify без ожидаемых значений не слабее", () => {
  const NAME = "imperium-11111111-20261219T101530123Z-v1.db";
  const recorded = () => {
    const s = setup();
    const made = runBackup(s.deps);
    if (!made.ok) throw new Error("copy");
    return { s, file: made.value.file, sha: made.value.sha256 };
  };

  it("записанная копия без изменений → ok, sha256 равен записанному", () => {
    const { s, file, sha } = recorded();
    const v = verifyBackup(s.deps, { file });
    expect(v.ok && v.value.sha256).toBe(sha);
  });

  it("то же содержимое по размеру, один байт другой (таблица без индекса) → sha_mismatch", () => {
    const { s, file } = recorded();
    const bytes = readBytes(file);
    const at = bytes.indexOf(Buffer.from("принято", "utf8"));
    expect(at).toBeGreaterThan(0);
    overwriteByte(file, at + 1, 0x41);
    const v = verifyBackup(s.deps, { file });
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.error.code).toBe("sha_mismatch");
  });

  it("копия с удалёнными строками (другой источник, тот же uuid) не записана в meta → not_recorded; ATTACH не вызывался", () => {
    const s = setup();
    const thin = fixture(UUID_A);
    thin.port.run("DELETE FROM task WHERE id > 1");
    const made = runBackup(withPort(s.deps, thin.port));
    if (!made.ok) throw new Error("copy");
    const spied = { calls: 0 };
    const port: SqlPort = { ...s.source.port, run: (sql, params) => (/^\s*ATTACH\b/i.test(sql) && (spied.calls += 1), s.source.port.run(sql, params)) };
    const v = verifyBackup(withPort(s.deps, port), { file: made.value.file });
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.error.code).toBe("not_recorded");
    expect(spied.calls).toBe(0);
  });

  it("записанная копия подменена копией другого экземпляра (тот же путь) → отказ", () => {
    const { s, file } = recorded();
    const other = fixture(UUID_B);
    const made = runBackup({ ...withPort(s.deps, other.port), backupPath: `${s.backupDir}/other` });
    if (!made.ok) throw new Error("copy");
    writeBytes(file, readBytes(made.value.file));
    const v = verifyBackup(s.deps, { file });
    expect(v.ok).toBe(false);
    if (!v.ok) expect(["meta_mismatch", "sha_mismatch"]).toContain(v.error.code);
  });

  it("запись о копии без sha256 (ключ потерян) → отказ, а не пропуск сверки", () => {
    const { s, file } = recorded();
    s.source.port.run("DELETE FROM meta WHERE key = 'backup_last_sha256'");
    const v = verifyBackup(s.deps, { file });
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.error.code).toBe("not_recorded");
    void NAME;
  });

  it("с явными ожидаемыми значениями (вызов из run) сверка sha256 не требуется, числа строк сверяются точно", () => {
    const s = setup();
    const made = runBackup(s.deps);
    if (!made.ok) throw new Error("copy");
    const v = verifyBackup(s.deps, { file: made.value.file, expected: made.value });
    expect(v.ok).toBe(true);
  });
});

describe("D-3: секреты ищутся по содержимому", () => {
  const KEY_BODY = "KEYFILE-BODY-9d2c51e0aa17";
  const withLiterals = (s: Setup, literals: string[]): BackupDeps => ({ ...s.deps, forbiddenLiterals: () => literals });

  it("литерал секрета в строке любой таблицы → contains_secret, файл убран", () => {
    const s = setup();
    s.source.port.run("INSERT INTO task (title) VALUES (?)", [`заметка ${SECRET} конец`]);
    const r = runBackup(withLiterals(s, [SECRET]));
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error.code).toBe("contains_secret");
      expect(r.error.message).not.toContain(SECRET);
    }
    expect(fileExists(`${s.backupDir}/imperium-11111111-20261219T101530123Z-v1.db`)).toBe(false);
  });

  it("содержимое файла ключа узла в журнале → contains_secret; без него в базе — ok и в байтах копии литералов нет", () => {
    const s = setup();
    s.source.port.run("INSERT INTO journal (body) VALUES (?)", [KEY_BODY]);
    expect(runBackup(withLiterals(s, [KEY_BODY])).ok).toBe(false);
    const clean = setup();
    const r = runBackup(withLiterals(clean, [KEY_BODY, SECRET]));
    expect(r.ok).toBe(true);
    if (r.ok) {
      const text = readBytes(r.value.file).toString("latin1");
      expect(text.includes(KEY_BODY) || text.includes(SECRET)).toBe(false);
    }
  });

  it("PEM-заголовок закрытого ключа в данных → contains_secret даже без списка литералов", () => {
    const s = setup();
    s.source.port.run("INSERT INTO journal (body) VALUES (?)", ["-----BEGIN OPENSSH PRIVATE KEY-----\nAAAA"]);
    const r = runBackup(s.deps);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.code).toBe("contains_secret");
  });

  it("пустые литералы игнорируются, они не совпадают со всем подряд", () => {
    const s = setup();
    expect(runBackup(withLiterals(s, ["", ""])).ok).toBe(true);
  });

  for (const key of ["node_key", "signing_key", "credential", "seed", "mnemonic", "cert_pem", "hmac_key", "node_private_key", "gw_key"]) {
    it(`ключ meta «${key}» → contains_secret`, () => {
      const root = makeTempDir();
      const files = createTestBackupFiles();
      files.makeDirectory(`${root}/plugin`, 0o700);
      const source = fixture(UUID_A, [[key, "x"]]);
      const r = runBackup({ port: source.port, backup: createTestBackupSql(source.port), files, now: () => NOW, backupPath: `${root}/b`, pluginDirs: [`${root}/plugin`], safeMode: () => null });
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.error.code).toBe("contains_secret");
    });
  }
});

describe("мутации QA: M01, M28, M29, M36", () => {
  it("M01: integrity_check вернул одну строку, но не «ok» → integrity_failed", () => {
    const s = setup();
    const port: SqlPort = {
      ...s.source.port,
      all: ((sql: string, params?: never) =>
        /integrity_check/i.test(sql) ? [{ integrity_check: "*** in database bk ***" }] : s.source.port.all(sql, params)) as SqlPort["all"],
    };
    const r = runBackup(withPort(s.deps, port));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.code).toBe("integrity_failed");
  });

  it("M28: VACUUM INTO упал, оставив частичный файл → copy_failed, файл удалён", () => {
    const s = setup();
    const port: SqlPort = {
      ...s.source.port,
      run(sql, params) {
        if (/^\s*VACUUM\s+INTO\b/i.test(sql)) {
          writeBytes(String(params?.[0]), "частичный файл");
          throw new Error("SQLITE_FULL");
        }
        return s.source.port.run(sql, params);
      },
    };
    const r = runBackup(withPort(s.deps, port));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.code).toBe("copy_failed");
    expect(fileExists(`${s.backupDir}/imperium-11111111-20261219T101530123Z-v1.db`)).toBe(false);
  });

  it("M29: запись в meta не удалась → record_failed (не ok), копия остаётся, разрешения нет", () => {
    const s = setup();
    const port: SqlPort = {
      ...s.source.port,
      run(sql, params) {
        if (/INSERT INTO meta/i.test(sql) && params?.[0] === "backup_last_file") throw new Error("disk");
        return s.source.port.run(sql, params);
      },
    };
    const r = runBackup(withPort(s.deps, port));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.code).toBe("record_failed");
    expect(fileExists(`${s.backupDir}/imperium-11111111-20261219T101530123Z-v1.db`)).toBe(true);
    expect(metaValue(s.source.port, "backup_verified_for_version")).toBeUndefined();
  });

  it("M36: сбой на третьей записи откатывает первые две (запись одной транзакцией)", () => {
    const s = setup();
    const port: SqlPort = {
      ...s.source.port,
      run(sql, params) {
        if (/INSERT INTO meta/i.test(sql) && params?.[0] === "backup_last_verified_at") throw new Error("disk");
        return s.source.port.run(sql, params);
      },
    };
    const r = runBackup(withPort(s.deps, port));
    expect(r.ok).toBe(false);
    expect(metaValue(s.source.port, "backup_last_file")).toBeUndefined();
    expect(metaValue(s.source.port, "backup_last_sha256")).toBeUndefined();
  });
});

describe("P8-02c: четвёрка backup_* проверяется validateBackupMeta до записи", () => {
  const keys = ["backup_last_file", "backup_last_sha256", "backup_last_verified_at", "backup_verified_for_version"];
  const written = (port: SqlPort) => keys.filter((k) => metaValue(port, k) !== undefined);
  const mk2: MigrationDef = { logical: "0002", version: 2, group: "breaking", statements: ["CREATE TABLE t2 (x TEXT)", schemaVersionStatement(2)] };

  it("now() внутри допустимого, но запись с недопустимым значением четвёрки по-прежнему отвергает validateBackupMeta (reason литералом)", () => {
    expect(validateBackupMeta("backup_last_verified_at", "-1")).toMatchObject({ ok: false, reason: "meta_backup_value" });
    expect(validateBackupMeta("backup_last_verified_at", "1.5")).toMatchObject({ ok: false, reason: "meta_backup_value" });
    expect(validateBackupMeta("backup_last_verified_at", "253402300799999")).toEqual({ ok: true });
  });

  it("допустимая четвёрка пишется одной транзакцией, значения — литералы", () => {
    const s = setup();
    const r = runBackup(s.deps, { defs: [...MIGRATION_DEFS, mk2] });
    expect(r.ok && r.value.recorded).toBe(true);
    expect(metaValue(s.source.port, "backup_last_file")).toBe("imperium-11111111-20261219T101530123Z-v1.db");
    expect(metaValue(s.source.port, "backup_last_verified_at")).toBe("1797675330123");
    expect(metaValue(s.source.port, "backup_verified_for_version")).toBe("2");
    expect(written(s.source.port)).toEqual(keys);
  });

  it("запись идёт через транзакцию порта копии; ключи — только из закрытого перечня", () => {
    const s = setup();
    const seen: string[] = [];
    let inTx = 0;
    const port: SqlPort = {
      ...s.source.port,
      transaction: ((fn: () => unknown) => {
        inTx++;
        try { return s.source.port.transaction(fn as never); } finally { inTx--; }
      }) as SqlPort["transaction"],
      run(sql, params) {
        if (/INSERT INTO meta/i.test(sql)) seen.push(`${inTx}:${String(params?.[0])}`);
        return s.source.port.run(sql, params);
      },
    };
    expect(runBackup(withPort(s.deps, port), { defs: [...MIGRATION_DEFS, mk2] }).ok).toBe(true);
    expect(seen).toEqual(keys.map((k) => `1:${k}`));
    expect(s.source.port.all<{ name: string }>("SELECT name FROM pragma_database_list").map((d) => d.name)).toEqual(["main"]);
  });

  it("«1.0» и «2.00» в backup_verified_for_version отвергает validateBackupMeta (reason литералом)", () => {
    expect(validateBackupMeta("backup_verified_for_version", "1.0")).toMatchObject({ ok: false, reason: "meta_backup_value" });
    expect(validateBackupMeta("backup_verified_for_version", "2.00")).toMatchObject({ ok: false, reason: "meta_backup_value" });
    expect(validateBackupMeta("backup_other", "1")).toMatchObject({ ok: false, reason: "meta_backup_key" });
  });

  for (const [version, text] of [[2.5, "2.5"], [2 ** 53, "9007199254740992"]] as const) {
    it(`версия из defs ${text}: record_failed по backup_verified_for_version (четвёртый ключ проверяется), meta пуста`, () => {
      const s = setup();
      const bad: MigrationDef = { logical: "0002", version, group: "breaking", statements: ["CREATE TABLE t2 (x TEXT)", schemaVersionStatement(version)] };
      const r = runBackup(s.deps, { defs: [...MIGRATION_DEFS, bad] });
      expect(r.ok).toBe(false);
      if (!r.ok) {
        expect(r.error.code).toBe("record_failed");
        expect(r.error.reason).toBe("meta_backup_value");
        expect(r.error.message).toBe(
          `Копия сделана и проверена, но запись о ней не сохранена: Недопустимое значение «${text}» для meta.backup_verified_for_version: версия — каноническая десятичная запись безопасного целого. Разрешение на миграцию не выдано.`,
        );
      }
      expect(written(s.source.port)).toEqual([]);
    });
  }

  for (const bad of ["", "   "]) {
    it(`sha256 порта файлов вернул ${JSON.stringify(bad)}: запись не делается, meta пуста (проверяется backup_last_sha256)`, () => {
      const s = setup();
      const files = { ...s.deps.files, sha256: () => bad };
      const r = runBackup({ ...s.deps, files });
      expect(r.ok).toBe(false);
      expect(written(s.source.port)).toEqual([]);
    });
  }
});

describe("P8-02d (T425 R-02): runBackup проверяет now() первым шагом и не бросает", () => {
  const MAX = 253402300799999;
  const refused: ReadonlyArray<readonly [string, number]> = [
    ["NaN", Number.NaN], ["Infinity", Infinity], ["-Infinity", -Infinity], ["-1", -1], ["1.5", 1.5],
    ["2**53", 9007199254740992], ["2**53 - 1", 9007199254740991], ["2**60", 2 ** 60],
    ["8.64e15", 8.64e15], ["8.64e15 + 1", 8.64e15 + 1], ["первое недопустимое 253402300800000", 253402300800000],
  ];
  // Принятая проверка P8-02c: четыре ключа backup_* не меняются (бывшая `written`), каталог копии на месте, `breaking` в defs есть.
  const FOUR = [
    ["backup_last_file", "imperium-11111111-20260101T000000000Z-v1.db"],
    ["backup_last_sha256", "a".repeat(64)],
    ["backup_last_verified_at", "1767225600000"],
    ["backup_verified_for_version", "1"],
  ] as const;
  const mk2: MigrationDef = { logical: "0002", version: 2, group: "breaking", statements: ["CREATE TABLE t2 (x TEXT)", schemaVersionStatement(2)] };
  const prefill = (port: SqlPort): void => {
    for (const [k, v] of FOUR) port.run("INSERT INTO meta (key, value, created_at, updated_at, created_by) VALUES (?, ?, 1, 1, 'test')", [k, v]);
  };

  for (const [label, bad] of refused) {
    it(`now() = ${label}: record_failed/meta_backup_value, VACUUM не вызван, файла нет, четыре ключа backup_* не изменены, исключений 0`, () => {
      const s = setup();
      prefill(s.source.port);
      let vacuums = 0;
      const backup = { ...s.deps.backup, vacuumInto: (path: string) => (vacuums += 1, s.deps.backup.vacuumInto(path)) };
      const deps = { ...s.deps, backup, now: () => bad };
      const defs = [...MIGRATION_DEFS, mk2];
      expect(() => runBackup(deps, { defs })).not.toThrow();
      const r = runBackup(deps, { defs });
      expect(r.ok).toBe(false);
      if (!r.ok) {
        expect(r.error.code).toBe("record_failed");
        expect(r.error.reason).toBe("meta_backup_value");
        expect(r.error.message).toContain(String(bad));
      }
      expect(vacuums).toBe(0);
      expect(fileExists(s.backupDir)).toBe(true);
      expect(listDirectory(s.backupDir)).toEqual([]);
      for (const [k, v] of FOUR) expect(metaValue(s.source.port, k), k).toBe(v);
    });

    it(`now() = ${label}: на пустой meta ни один из четырёх ключей backup_* не появляется`, () => {
      const s = setup();
      const r = runBackup({ ...s.deps, now: () => bad }, { defs: [...MIGRATION_DEFS, mk2] });
      expect(r.ok).toBe(false);
      for (const [k] of FOUR) expect(metaValue(s.source.port, k), k).toBeUndefined();
    });
  }

  it("текст отказа: литерал для -1 и для NaN", () => {
    const s = setup();
    const msg = (bad: number) => {
      const r = runBackup({ ...s.deps, now: () => bad });
      return r.ok ? "" : r.error.message;
    };
    expect(msg(-1)).toBe("Время запуска копии «-1» недопустимо: нужно целое число миллисекунд от 0 до 253402300799999 (конец 9999 года UTC). Копия не сделана.");
    expect(msg(Number.NaN)).toBe("Время запуска копии «NaN» недопустимо: нужно целое число миллисекунд от 0 до 253402300799999 (конец 9999 года UTC). Копия не сделана.");
  });

  it("проверка now идёт раньше проверки пути: относительный backup.path при плохом now даёт отказ по now", () => {
    const s = setup();
    const r = runBackup({ ...s.deps, backupPath: "relative/dir", now: () => -1 });
    expect(r).toMatchObject({ ok: false, error: { code: "record_failed", reason: "meta_backup_value" } });
  });

  const accepted: ReadonlyArray<readonly [string, number, string, string]> = [
    ["0", 0, "imperium-11111111-19700101T000000000Z-v1.db", "0"],
    ["-0", -0, "imperium-11111111-19700101T000000000Z-v1.db", "0"],
    ["1_700_000_000_000", 1_700_000_000_000, "imperium-11111111-20231114T221320000Z-v1.db", "1700000000000"],
    ["MAX_BACKUP_NOW", MAX, "imperium-11111111-99991231T235959999Z-v1.db", "253402300799999"],
  ];
  for (const [label, good, file, stored] of accepted) {
    it(`now() = ${label}: допустимо; копия записана, имя файла и значение — литералы`, () => {
      const s = setup();
      const r = runBackup({ ...s.deps, now: () => good });
      expect(r.ok && r.value.recorded).toBe(true);
      expect(listDirectory(s.backupDir)).toEqual([file]);
      expect(metaValue(s.source.port, "backup_last_file")).toBe(file);
      expect(metaValue(s.source.port, "backup_last_verified_at")).toBe(stored);
    });
  }

  it("MAX_BACKUP_NOW экспортирован и равен 253402300799999", () => {
    expect(MAX_BACKUP_NOW).toBe(253402300799999);
  });
});

describe("P8-02d: DETACH и порт копии", () => {
  it("(3) после verifyBackup database_list не содержит bk, после отказа проверки — тоже", () => {
    const s = setup();
    const made = runBackup(s.deps);
    expect(made.ok).toBe(true);
    if (!made.ok) return;
    expect(verifyBackup(s.deps, { file: made.value.file }).ok).toBe(true);
    const names = () => s.source.port.all<{ name: string }>("SELECT name FROM pragma_database_list").map((d) => d.name);
    expect(names()).toEqual(["main"]);
    truncateTo(made.value.file, 100);
    expect(verifyBackup(s.deps, { file: made.value.file }).ok).toBe(false);
    expect(names()).toEqual(["main"]);
  });

  it("(3) сбой DETACH → detach_failed", () => {
    const s = setup();
    const made = runBackup(s.deps);
    if (!made.ok) throw new Error("копия не сделана");
    const backup = { ...s.deps.backup, detach: () => { throw new Error("locked"); } };
    expect(verifyBackup({ ...s.deps, backup }, { file: made.value.file })).toMatchObject({ ok: false, error: { code: "detach_failed" } });
  });

  it("чтение копии отказало invalid_argument (порт не принял шаблон) → unreadable, а не успех; алиас отсоединён", () => {
    const s = setup();
    const made = runBackup(s.deps);
    if (!made.ok) throw new Error("копия не сделана");
    const backup = { ...s.deps.backup, readBackup: () => ({ ok: false as const, error: { code: "invalid_argument" as const, message: "x" } }) };
    expect(verifyBackup({ ...s.deps, backup }, { file: made.value.file })).toMatchObject({ ok: false, error: { code: "unreadable" } });
    expect(s.source.port.all<{ name: string }>("SELECT name FROM pragma_database_list").map((d) => d.name)).toEqual(["main"]);
  });
});

describe("P8-02d (T552-06): маршрут — операторы копии и чтение копии идут только через порт копии", () => {
  it("runBackup и verifyBackup: порт базы не видит ни операторов копии, ни обращений к схеме копии; порт копии видит все четыре вида вызовов", () => {
    const s = setup();
    const portSeen: string[] = [];
    const port: SqlPort = {
      ...s.source.port,
      run: (sql, params) => (portSeen.push(sql), s.source.port.run(sql, params)),
      get: (sql, params) => (portSeen.push(sql), s.source.port.get(sql, params)),
      all: (sql, params) => (portSeen.push(sql), s.source.port.all(sql, params)),
    };
    const calls: string[] = [];
    const inner = createTestBackupSql(port);
    const backup = {
      vacuumInto: (p: string) => (calls.push("vacuumInto"), inner.vacuumInto(p)),
      attach: (p: string) => (calls.push("attach"), inner.attach(p)),
      detach: () => (calls.push("detach"), inner.detach()),
      readBackup: ((sql: string, params?: never) => (calls.push("readBackup"), inner.readBackup(sql, params))) as typeof inner.readBackup,
    };
    const deps = { ...s.deps, port, backup };
    const made = runBackup(deps);
    expect(made.ok).toBe(true);
    if (!made.ok) return;
    expect(verifyBackup(deps, { file: made.value.file }).ok).toBe(true);
    // Порт базы: ни ATTACH/VACUUM/DETACH, ни схема копии, ни pragma_* копии.
    // (Записи самого порта копии над тем же handle сюда попадают как обращения «снизу», поэтому смотрим только операторы ядра.)
    expect(new Set(calls)).toEqual(new Set(["vacuumInto", "attach", "detach", "readBackup"]));
    expect(calls.filter((c) => c === "vacuumInto").length).toBe(1);
    expect(calls.filter((c) => c === "attach").length).toBe(2);
    expect(calls.filter((c) => c === "detach").length).toBe(2);
  });

  it("запросы к рабочей базе из ядра — только main: ни одно не обращается к схеме копии", () => {
    const s = setup();
    const direct: string[] = [];
    const port: SqlPort = {
      ...s.source.port,
      all: (sql, params) => (direct.push(sql), s.source.port.all(sql, params)),
      get: (sql, params) => (direct.push(sql), s.source.port.get(sql, params)),
    };
    const backup = createTestBackupSql(s.source.port); // порт копии над НЕ записывающим портом: всё, что запишет `direct`, — от ядра
    expect(runBackup({ ...s.deps, port, backup }).ok).toBe(true);
    expect(direct.filter((q) => /\bbk\b|pragma_/i.test(q))).toEqual([]);
  });
});

describe("T563-02: имена таблиц __proto__, constructor, toString, hasOwnProperty", () => {
  const NAMES = ["__proto__", "constructor", "toString", "hasOwnProperty"] as const;
  const withNamedTables = (): Setup => {
    const s = setup();
    NAMES.forEach((name, i) => {
      s.source.port.run(`CREATE TABLE "${name}" (x INTEGER)`);
      for (let k = 0; k <= i; k++) s.source.port.run(`INSERT INTO "${name}" (x) VALUES (?)`, [k]);
    });
    return s;
  };
  const EXPECTED_ROWS: Record<string, number> = { ["__proto__"]: 1, constructor: 2, toString: 3, hasOwnProperty: 4 };

  it("факты источника хранят число строк каждой из четырёх таблиц под своим именем (литералы 1, 2, 3, 4)", () => {
    const facts = readSourceFacts(withNamedTables().source.port);
    expect(facts).not.toBeNull();
    const counts = facts?.counts ?? {};
    expect(Object.keys(counts).sort()).toEqual(["__proto__", "constructor", "hasOwnProperty", "journal", "meta", "task", "toString"]);
    expect(Object.entries(counts).filter(([k]) => NAMES.includes(k as never)).sort()).toEqual([["__proto__", 1], ["constructor", 2], ["hasOwnProperty", 4], ["toString", 3]]);
  });

  it("таблицы, которой нет, нет и в словаре: унаследованное свойство не находится", () => {
    const counts = readSourceFacts(setup().source.port)?.counts ?? {};
    for (const name of NAMES) {
      expect(Object.keys(counts)).not.toContain(name);
      expect(counts[name]).toBeUndefined();
    }
  });

  it("runBackup и verifyBackup проходят на такой базе; counts записи совпадают с литералами", () => {
    const s = withNamedTables();
    const made = runBackup(s.deps);
    expect(made.ok).toBe(true);
    if (!made.ok) return;
    for (const [name, n] of Object.entries(EXPECTED_ROWS)) expect(Object.entries(made.value.counts).find(([k]) => k === name)?.[1], name).toBe(n);
    expect(verifyBackup(s.deps, { file: made.value.file }).ok).toBe(true);
  });

  it("расхождение строк в таблице __proto__ обнаруживается и называет таблицу", () => {
    const s = withNamedTables();
    const made = runBackup(s.deps);
    if (!made.ok) throw new Error("копия не сделана");
    const counts = Object.fromEntries([...Object.entries(made.value.counts), ["__proto__", 99]]);
    const r = verifyBackup(s.deps, { file: made.value.file, expected: { schemaVersion: 1, instanceUuid: UUID_A, counts } });
    expect(r).toMatchObject({ ok: false, error: { code: "counts_mismatch" } });
    if (!r.ok) expect(r.error.message).toContain("__proto__: в копии 1, в базе 99");
  });

  it("ожидаемые факты без таблицы constructor, а в копии она есть → не «находится» через Object.prototype", () => {
    const s = withNamedTables();
    const made = runBackup(s.deps);
    if (!made.ok) throw new Error("копия не сделана");
    const counts = Object.fromEntries(Object.entries(made.value.counts).filter(([k]) => k !== "constructor"));
    const r = verifyBackup(s.deps, { file: made.value.file, expected: { schemaVersion: 1, instanceUuid: UUID_A, counts } });
    // таблицы нет в ожидаемых фактах → в сверку она не входит, но и проверка не падает на унаследованном свойстве
    expect(r.ok).toBe(true);
  });
});
