import { afterEach, describe, expect, it } from "vitest";
import {
  createTestBackupFiles, createTestBackupSql, hardLink, linkDirectory, makeTempDir, removeTempDirs, withPort,
} from "../../../../tests/support/backup-files.ts";
import { createTestStorage, type TestStorage } from "../../../../tests/support/sqlite-port.ts";
import { runBackup } from "./run.ts";
import { verifyBackup } from "./verify.ts";
import type { BackupDeps } from "./types.ts";

const UUID_A = "11111111-2222-4333-8444-555555555555";
const NOW = Date.UTC(2026, 11, 19, 10, 15, 30, 123);
const open: TestStorage[] = [];

function fixture(): TestStorage {
  const storage = createTestStorage();
  open.push(storage);
  const p = storage.port;
  p.run("CREATE TABLE meta (key TEXT NOT NULL PRIMARY KEY, value TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, created_by TEXT NOT NULL)");
  p.run("CREATE TABLE task (id INTEGER PRIMARY KEY, title TEXT NOT NULL)");
  for (const [k, v] of [["schema_version", "1"], ["instance_uuid", UUID_A]] as const) p.run("INSERT INTO meta (key, value, created_at, updated_at, created_by) VALUES (?, ?, 1, 1, 'test')", [k, v]);
  return storage;
}
function setup() {
  const source = fixture();
  const root = makeTempDir();
  const pluginDir = `${root}/plugin`;
  const backupDir = `${root}/backups`;
  const files = createTestBackupFiles();
  files.makeDirectory(pluginDir, 0o700);
  files.makeDirectory(backupDir, 0o700);
  const deps: BackupDeps = { port: source.port, backup: createTestBackupSql(source.port), files, now: () => NOW, backupPath: backupDir, pluginDirs: [pluginDir], safeMode: () => null };
  return { deps, root, pluginDir };
}
const code = (r: { ok: boolean; error?: { code: string } }) => (r.ok ? "ok" : r.error?.code);
afterEach(() => { for (const s of open.splice(0)) s.close(); removeTempDirs(); });

describe("P8-02e: границы копии", () => {
  function made() {
    const { deps, pluginDir } = setup();
    const r = runBackup(deps);
    if (!r.ok) throw new Error(r.error.code);
    return { deps, pluginDir, file: r.value.file };
  }

  it("V51: ошибка чтения записи → not_recorded", () => {
    const { deps, file } = made();
    const failing = withPort(deps, {
      ...deps.port,
      all(sql, params) {
        if (sql.includes("backup_last_file")) throw new Error("EIO");
        return deps.port.all(sql, params);
      },
    });
    let outcome: string | undefined;
    expect(() => { outcome = code(verifyBackup(failing, { file })); }).not.toThrow();
    expect(outcome).toBe("not_recorded");
  });

  it("V57: кавычка в имени удваивается в SQL и сохраняется в counts", () => {
    const { deps } = setup();
    deps.port.run('CREATE TABLE "we""ird" (id INTEGER)');
    const result = runBackup(deps);
    expect(code(result)).toBe("ok");
    if (result.ok) expect(Object.keys(result.value.counts).sort()).toEqual(["meta", "task", 'we"ird']);
  });

  it("V46: после ATTACH появилась вторая жёсткая ссылка", () => {
    const { deps, file } = made();
    const backup = {
      ...deps.backup,
      attach(path: string) {
        deps.backup.attach(path);
        hardLink(path, path + ".link");
      },
    };
    expect(code(verifyBackup({ ...deps, backup }, { file }))).toBe("file_changed");
  });

  it("V45: после ATTACH реальный путь ведёт внутрь плагина", () => {
    const { deps, pluginDir, file } = made();
    let attached = false;
    const backup = {
      ...deps.backup,
      attach(path: string) {
        deps.backup.attach(path);
        attached = true;
      },
    };
    const files = {
      ...deps.files,
      realFile: (path: string) => attached ? pluginDir + "/moved.db" : deps.files.realFile(path),
    };
    expect(code(verifyBackup({ ...deps, backup, files }, { file }))).toBe("file_changed");
  });

  it("F13: неизвестен абсолютный путь плагина", () => {
    const { deps } = setup();
    let outcome: string | undefined;
    expect(() => { outcome = code(runBackup({ ...deps, pluginDirs: ["relative/dir"] })); }).not.toThrow();
    expect(outcome).toBe("plugin_dir_unknown");
  });

  it("F05: регистр проверяется только на раскрытом пути плагина", () => {
    const { deps, pluginDir, root } = setup();
    const link = root + "/link";
    linkDirectory(pluginDir, link);
    const seen: string[] = [];
    const files = {
      ...deps.files,
      caseInsensitive(path: string) {
        seen.push(path);
        return false;
      },
    };
    expect(code(runBackup({ ...deps, files, pluginDirs: [link] }))).toBe("ok");
    expect([...new Set(seen)]).toEqual([pluginDir]);
  });
});
