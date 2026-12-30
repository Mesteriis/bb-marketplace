// T606 (по мутационной проверке T553): тесты на выжившие мутации ядра копии. Ожидания — литералы карточки P8-02/P8-02d.
import { afterEach, describe, expect, it } from "vitest";
import {
  copyFileTo, createTestBackupFiles, listDirectory, createTestBackupSql, fileSize, makeTempDir, removeTempDirs, setMode, spyFiles,
} from "../../../../tests/support/backup-files.ts";
import { createTestStorage, type TestStorage } from "../../../../tests/support/sqlite-port.ts";
import type { SqlPort } from "../sql-port.ts";
import { backupFileName, runBackup } from "./run.ts";
import { verifyBackup } from "./verify.ts";
import type { BackupDeps } from "./types.ts";

const UUID_A = "11111111-2222-4333-8444-555555555555";
const NOW = Date.UTC(2026, 11, 19, 10, 15, 30, 123);
const open: TestStorage[] = [];

function fixture(extra: ReadonlyArray<readonly [string, string]> = [], schema = "1"): TestStorage {
  const storage = createTestStorage();
  open.push(storage);
  const p = storage.port;
  p.run("CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, created_by TEXT NOT NULL)");
  p.run("CREATE TABLE task (id INTEGER PRIMARY KEY, title TEXT NOT NULL)");
  p.run("CREATE TABLE journal (seq INTEGER PRIMARY KEY, body TEXT NOT NULL)");
  for (const [k, v] of [["schema_version", schema], ["instance_uuid", UUID_A], ...extra]) p.run("INSERT INTO meta (key, value, created_at, updated_at, created_by) VALUES (?, ?, 1, 1, 'test')", [k as string, v as string]);
  p.run("INSERT INTO task (title) VALUES ('a')");
  return storage;
}
function setup(source = fixture()) {
  const root = makeTempDir();
  const pluginDir = `${root}/plugin`;
  const backupDir = `${root}/backups`;
  const files = createTestBackupFiles();
  files.makeDirectory(pluginDir, 0o700);
  files.makeDirectory(backupDir, 0o700);
  const deps: BackupDeps = { port: source.port, backup: createTestBackupSql(source.port), files, now: () => NOW, backupPath: backupDir, pluginDirs: [pluginDir], safeMode: () => null };
  return { source, deps, pluginDir, backupDir };
}
const metaRow = (port: SqlPort, key: string) => port.get<{ value: string; created_at: number; updated_at: number; created_by: string }>("SELECT value, created_at, updated_at, created_by FROM meta WHERE key = ?", [key]);
const code = (r: { ok: boolean; error?: { code: string } }) => (r.ok ? "ok" : r.error?.code);

afterEach(() => {
  for (const s of open.splice(0)) s.close();
  removeTempDirs();
});

describe("T606 runBackup: убийцы", () => {
  it("R28: backupFileName при uuid без букв и цифр → «node»", () => {
    expect(backupFileName("---", 2, 0)).toBe("imperium-node-19700101T000000000Z-v2.db");
  });
  it("C06: существующий каталог 0750 → directory_mode_wide", () => {
    const s = setup();
    setMode(s.backupDir, 0o750);
    const r = runBackup(s.deps);
    expect(r.ok && r.value.warnings).toEqual(["directory_mode_wide"]);
  });
  it("U10: size в записи равен размеру файла копии", () => {
    const s = setup();
    const r = runBackup(s.deps);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.value.size).toBe(fileSize(r.value.file));
  });
  it("W17/W18/W19: created_at, updated_at и created_by записи; повторная копия обновляет value и updated_at", () => {
    const s = setup();
    expect(runBackup({ ...s.deps, now: () => 1_700_000_000_000 }).ok).toBe(true);
    const first = metaRow(s.source.port, "backup_last_file");
    expect(first).toMatchObject({ created_at: 1_700_000_000_000, updated_at: 1_700_000_000_000, created_by: "backup" });
    expect(runBackup({ ...s.deps, now: () => 1_700_000_001_000 }).ok).toBe(true);
    expect(metaRow(s.source.port, "backup_last_file")).toMatchObject({ value: "imperium-11111111-20231114T221321000Z-v1.db", created_at: 1_700_000_000_000, updated_at: 1_700_000_001_000 });
    expect(metaRow(s.source.port, "backup_last_verified_at")?.value).toBe("1700000001000");
  });
  it("R20: backupPath «/» → файл «/imperium-…», без двойного слэша", () => {
    const s = setup();
    let seen = "";
    const backup = { ...s.deps.backup, vacuumInto: (p: string) => { seen = p; throw new Error("stop"); } };
    const files = { ...s.deps.files, makeDirectory: () => undefined, directoryMode: () => 0o700, exists: () => false, remove: () => undefined };
    const r = runBackup({ ...s.deps, backup, files, backupPath: "/" });
    expect(code(r)).toBe("copy_failed");
    expect(seen).toBe("/imperium-11111111-20261219T101530123Z-v1.db");
  });
  it("V40: источник без таблицы meta → source_unreadable, исключения нет", () => {
    const storage = createTestStorage();
    open.push(storage);
    const s = setup(storage);
    expect(() => runBackup(s.deps)).not.toThrow();
    expect(code(runBackup(s.deps))).toBe("source_unreadable");
  });
  it("V38: schema_version источника «abc» → source_unreadable", () => {
    const s = setup(fixture([], "abc"));
    expect(code(runBackup(s.deps))).toBe("source_unreadable");
  });
  it("V39: sqlite_sequence не попадает в counts", () => {
    const storage = fixture();
    storage.port.run("CREATE TABLE seqd (id INTEGER PRIMARY KEY AUTOINCREMENT, x TEXT)");
    storage.port.run("INSERT INTO seqd (x) VALUES ('1')");
    const s = setup(storage);
    const r = runBackup(s.deps);
    expect(r.ok && Object.keys(r.value.counts).sort()).toEqual(["journal", "meta", "seqd", "task"]);
  });
  it("V23: ключ meta «auth_token» → contains_secret", () => {
    const s = setup(fixture([["auth_token", "x"]]));
    expect(code(runBackup(s.deps))).toBe("contains_secret");
  });
  it("V31: PGP-маркер «PRIVATE KEY BLOCK-----» в данных → contains_secret", () => {
    const s = setup();
    s.source.port.run("INSERT INTO journal (body) VALUES (?)", ["-----BEGIN PGP PRIVATE KEY BLOCK-----"]);
    expect(code(runBackup(s.deps))).toBe("contains_secret");
  });
  it("V35: scan бросает → file_changed, копия не принята, файл убран", () => {
    const s = setup();
    const files = { ...s.deps.files, scan: () => { throw new Error("io"); } };
    expect(code(runBackup({ ...s.deps, files }))).toBe("file_changed");
    expect(listDirectory(s.backupDir)).toEqual([]);
  });
  it("V34: sha256 бросает → file_changed", () => {
    const s = setup();
    const files = { ...s.deps.files, sha256: () => { throw new Error("io"); } };
    expect(code(runBackup({ ...s.deps, files }))).toBe("file_changed");
  });
  it("T09: spyFiles записывает вызов sha256 при успешной проверке (положительный контроль)", () => {
    const s = setup();
    const spy = spyFiles(s.deps.files);
    expect(runBackup({ ...s.deps, files: spy.files }).ok).toBe(true);
    expect(spy.calls).toEqual(["sha256"]);
  });
});

describe("T606 verifyBackup: убийцы", () => {
  const recorded = () => {
    const s = setup();
    const made = runBackup(s.deps);
    if (!made.ok) throw new Error("copy");
    return { s, file: made.value.file, made: made.value };
  };
  it("V06: байт-в-байт копия под другим именем, в meta записано первое → not_recorded", () => {
    const { s, file } = recorded();
    const other = `${s.backupDir}/imperium-11111111-20261219T999999999Z-v1.db`;
    copyFileTo(file, other);
    expect(code(verifyBackup(s.deps, { file: other }))).toBe("not_recorded");
  });
  it("V05: realFile → null при существующем lstat → file_missing, не TypeError", () => {
    const { s, file } = recorded();
    const files = { ...s.deps.files, realFile: () => null };
    expect(() => verifyBackup({ ...s.deps, files }, { file })).not.toThrow();
    expect(code(verifyBackup({ ...s.deps, files }, { file }))).toBe("file_missing");
  });
  it("V36: size отчёта равен размеру файла", () => {
    const { s, file } = recorded();
    const v = verifyBackup(s.deps, { file });
    expect(v.ok && v.value.size).toBe(fileSize(file));
  });
  it("V44: запись есть, а в источнике пропал instance_uuid → source_unreadable без исключения", () => {
    const { s, file } = recorded();
    s.source.port.run("DELETE FROM meta WHERE key = 'instance_uuid'");
    expect(() => verifyBackup(s.deps, { file })).not.toThrow();
    expect(code(verifyBackup(s.deps, { file }))).toBe("source_unreadable");
  });
  it("V28: в копии строк больше, чем в ожидаемых фактах → counts_mismatch", () => {
    const { s, file } = recorded();
    const r = verifyBackup(s.deps, { file, expected: { schemaVersion: 1, instanceUuid: UUID_A, counts: { journal: 0, meta: 2, task: 0 } } });
    expect(code(r)).toBe("counts_mismatch");
  });
  it("V25: в копии нет таблицы, которая есть в ожидаемых фактах → отказ (не ok)", () => {
    const { s, file } = recorded();
    const r = verifyBackup(s.deps, { file, expected: { schemaVersion: 1, instanceUuid: UUID_A, counts: { journal: 0, meta: 2, task: 1, ghost: 0 } } });
    expect(r.ok).toBe(false);
  });
  it("V13: копия не прошла проверку (число строк) и одновременно подменена после подключения — причина проверки не затирается подменой", () => {
    const { s, file } = recorded();
    let attached = false;
    const backup = { ...s.deps.backup, attach: (path: string) => { s.deps.backup.attach(path); attached = true; } };
    const real = s.deps.files.inspect;
    const files = { ...s.deps.files, inspect: (path: string) => (attached ? { ...real(path), identity: "подмена" } : real(path)) };
    const wrong = { schemaVersion: 1, instanceUuid: UUID_A, counts: { journal: 0, meta: 2, task: 99 } };
    expect(code(verifyBackup({ ...s.deps, backup, files }, { file, expected: wrong }))).toBe("counts_mismatch");
    // контроль: та же подмена при исправной проверке — file_changed
    attached = false;
    const right = { schemaVersion: 1, instanceUuid: UUID_A, counts: { journal: 0, meta: 2, task: 1 } };
    expect(code(verifyBackup({ ...s.deps, backup, files }, { file, expected: right }))).toBe("file_changed");
  });
});

import { parseAbsolute } from "./paths.ts";
describe("T606 paths: убийцы P09, P10", () => {
  it("P09: путь с NUL-байтом не абсолютный", () => {
    expect(parseAbsolute("/a\0b")).toBeNull();
  });
  it("P10: обратный слэш — разделитель: «/a\\b/c» → [a, b, c]", () => {
    expect(parseAbsolute("/a\\b/c")).toEqual({ root: "/", parts: ["a", "b", "c"] });
  });
});
