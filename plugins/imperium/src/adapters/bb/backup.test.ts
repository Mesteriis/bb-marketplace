// P8-02: адаптер резервной копии. Настоящие файлы только во временном каталоге; база — в памяти (tests/support).
import { existsSync, linkSync, readFileSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { linkDirectory, makeTempDir, removeTempDirs } from "../../../tests/support/backup-files.ts";
import { createTestStorage } from "../../../tests/support/sqlite-port.ts";
import type { ArtifactDirPort } from "../../core/ports/index.ts";
import { runBackup } from "../../core/storage/backup/run.ts";
import { verifyBackup } from "../../core/storage/backup/verify.ts";
import type { SqlParams, SqlPort } from "../../core/storage/sql-port.ts";
import { createBackupFiles, createBackupSql, resolvePluginDirs } from "./backup.ts";

afterEach(removeTempDirs);

describe("createBackupFiles", () => {
  it("sha256: известный вектор «abc» и файл больше одного блока чтения (2 МиБ + 1 нулевой байт)", () => {
    const dir = makeTempDir();
    const files = createBackupFiles();
    writeFileSync(`${dir}/abc`, "abc");
    const id = (f: string) => files.inspect(f).identity;
    expect(files.sha256(`${dir}/abc`, id(`${dir}/abc`))).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    writeFileSync(`${dir}/empty`, "");
    expect(files.sha256(`${dir}/empty`, id(`${dir}/empty`))).toBe("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
    writeFileSync(`${dir}/big`, Buffer.alloc(2 * 1024 * 1024 + 1));
    expect(files.sha256(`${dir}/big`, id(`${dir}/big`))).toMatch(/^[0-9a-f]{64}$/);
    expect(files.size(`${dir}/big`)).toBe(2_097_153);
  });

  it("M40: SHA-256 берётся от всего файла: 2 МиБ + 1 нулевой байт и файлы с общим первым блоком", () => {
    const dir = makeTempDir();
    const files = createBackupFiles();
    const id = (f: string) => files.inspect(f).identity;
    writeFileSync(`${dir}/big`, Buffer.alloc(2 * 1024 * 1024 + 1));
    expect(files.sha256(`${dir}/big`, id(`${dir}/big`))).toBe("e9a099c75ef837c28bc91683bee127e463fa0ee10c11fd816f8d2d428c0d610e");
    writeFileSync(`${dir}/a`, Buffer.concat([Buffer.alloc(1024 * 1024), Buffer.from("AAAAA")]));
    writeFileSync(`${dir}/b`, Buffer.concat([Buffer.alloc(1024 * 1024), Buffer.from("BBBBB")]));
    expect(files.sha256(`${dir}/a`, id(`${dir}/a`))).toBe("4e85ad04e7ce85bac59d10dd376ab6a58221a4f5ef84ca19b34d13572d51091f");
    expect(files.sha256(`${dir}/b`, id(`${dir}/b`))).toBe("5d20b5eb414a314d60ca291c0fa640cc0a0eb790200d67d599b0384febfb9405");
  });

  it("scan: находит литерал в середине, на стыке блоков чтения и в конце; не находит отсутствующий; пустую иглу игнорирует", () => {
    const dir = makeTempDir();
    const files = createBackupFiles();
    const body = Buffer.concat([Buffer.alloc(1024 * 1024 - 3), Buffer.from("СЕКРЕТ-стык"), Buffer.alloc(100), Buffer.from("tail-needle")]);
    writeFileSync(`${dir}/f`, body);
    const id = files.inspect(`${dir}/f`).identity;
    expect(files.scan(`${dir}/f`, id, ["СЕКРЕТ-стык", "нет-такого", "tail-needle", ""])).toEqual([0, 2]);
    expect(() => files.scan(`${dir}/f`, "1:1", ["x"])).toThrow();
  });

  it("caseInsensitive: чужой регистр того же каталога — по факту файловой системы; отсутствующий каталог — осторожно true", () => {
    const dir = makeTempDir();
    const files = createBackupFiles();
    files.makeDirectory(`${dir}/MixedCase`, 0o700);
    const swapped = existsSync(`${dir}/mixedcase`);
    expect(files.caseInsensitive(`${dir}/MixedCase`)).toBe(swapped);
    expect(files.caseInsensitive(`${dir}/нет-такого`)).toBe(true);
  });

  it("realDirectory отдаёт канонический регистр (realpath.native)", () => {
    const dir = makeTempDir();
    const files = createBackupFiles();
    files.makeDirectory(`${dir}/MixedCase`, 0o700);
    if (existsSync(`${dir}/mixedcase`)) expect(files.realDirectory(`${dir}/mixedcase`)).toBe(`${dir}/MixedCase`);
  });

  it("inspect: файл, ссылка, жёсткая ссылка (nlink 2), каталог, отсутствующий путь", () => {
    const dir = makeTempDir();
    const files = createBackupFiles();
    writeFileSync(`${dir}/f`, "x");
    symlinkSync(`${dir}/f`, `${dir}/s`);
    linkSync(`${dir}/f`, `${dir}/h`);
    expect(files.inspect(`${dir}/s`).kind).toBe("symlink");
    expect(files.inspect(`${dir}/f`)).toMatchObject({ kind: "file", nlink: 2 });
    expect(files.inspect(dir).kind).toBe("directory");
    expect(files.inspect(`${dir}/none`)).toEqual({ kind: "missing", nlink: 0, identity: "" });
    expect(files.realFile(`${dir}/s`)).toBe(`${dir}/f`);
  });

  it("sha256 отказывает: ссылка по последнему компоненту (O_NOFOLLOW), чужая identity, жёсткая ссылка", () => {
    const dir = makeTempDir();
    const files = createBackupFiles();
    writeFileSync(`${dir}/f`, "abc");
    writeFileSync(`${dir}/g`, "abc");
    symlinkSync(`${dir}/f`, `${dir}/s`);
    expect(() => files.sha256(`${dir}/s`, files.inspect(`${dir}/f`).identity)).toThrow();
    expect(() => files.sha256(`${dir}/g`, files.inspect(`${dir}/f`).identity)).toThrow();
    linkSync(`${dir}/g`, `${dir}/g2`);
    expect(() => files.sha256(`${dir}/g`, files.inspect(`${dir}/g`).identity)).toThrow();
  });

  it("права: makeDirectory(…, 0o700) и restrictFile → 0600; directoryMode читает права", () => {
    const dir = makeTempDir();
    const files = createBackupFiles();
    files.makeDirectory(`${dir}/a/b`, 0o700);
    expect(files.directoryMode(`${dir}/a/b`)).toBe(0o700);
    writeFileSync(`${dir}/f`, "x", { mode: 0o644 });
    files.restrictFile(`${dir}/f`);
    expect(statSync(`${dir}/f`).mode & 0o777).toBe(0o600);
    expect(files.directoryMode(`${dir}/none`)).toBeNull();
    expect(files.directoryMode(`${dir}/f`)).toBeNull();
  });

  it("realDirectory раскрывает симлинк; файл и отсутствующий путь — null", () => {
    const dir = makeTempDir();
    const files = createBackupFiles();
    files.makeDirectory(`${dir}/real/sub`, 0o700);
    linkDirectory(`${dir}/real`, `${dir}/link`);
    expect(files.realDirectory(`${dir}/link`)).toBe(`${dir}/real`);
    writeFileSync(`${dir}/file`, "x");
    expect(files.realDirectory(`${dir}/file`)).toBeNull();
    expect(files.realDirectory(`${dir}/none`)).toBeNull();
  });

  it("exists/remove: повторное удаление и удаление отсутствующего файла не падают", () => {
    const dir = makeTempDir();
    const files = createBackupFiles();
    writeFileSync(`${dir}/f`, "x");
    expect(files.exists(`${dir}/f`)).toBe(true);
    files.remove(`${dir}/f`);
    files.remove(`${dir}/f`);
    expect(files.exists(`${dir}/f`)).toBe(false);
  });
});

describe("resolvePluginDirs", () => {
  const port = (value: string | null): ArtifactDirPort => ({
    directory: () =>
      value === null
        ? { ok: false, error: { code: "AdapterUnavailable", message: "нет", reason: "artifact_store_unavailable" } as never }
        : { ok: true, value },
  });
  it("каталог файлов и его родитель", () => {
    expect(resolvePluginDirs(port("/x/plugin/files"))).toEqual(["/x/plugin/files", "/x/plugin"]);
  });
  it("хост каталог не дал — пустой список (ядро откажет plugin_dir_unknown)", () => {
    expect(resolvePluginDirs(port(null))).toEqual([]);
  });
});

describe("полный круг через адаптер", () => {
  it("run → файл в backup.path → verify; файл с настоящими байтами SQLite", () => {
    const root = makeTempDir();
    const files = createBackupFiles();
    files.makeDirectory(`${root}/plugin/files`, 0o700);
    const storage = createTestStorage();
    storage.port.run("CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, created_by TEXT NOT NULL)");
    storage.port.run("INSERT INTO meta VALUES ('schema_version','1',1,1,'t'),('instance_uuid','aaaaaaaa-0000-4000-8000-000000000000',1,1,'t')");
    const pluginDirs = resolvePluginDirs({ directory: () => ({ ok: true, value: `${root}/plugin/files` }) });
    const deps = { port: storage.port, backup: createBackupSql(storage.port), files, now: () => Date.UTC(2026, 11, 19), backupPath: `${root}/off-plugin`, pluginDirs, safeMode: () => null };
    const made = runBackup(deps);
    expect(made.ok).toBe(true);
    if (!made.ok) return;
    expect(readFileSync(made.value.file).subarray(0, 15).toString("latin1")).toBe("SQLite format 3");
    expect(verifyBackup(deps, { file: made.value.file }).ok).toBe(true);
    // Каталог внутри плагина (даже вложенный в files/) отвергается.
    expect(runBackup({ ...deps, backupPath: `${root}/plugin/files/backups` })).toMatchObject({ ok: false, error: { code: "path_inside_plugin" } });
    storage.close();
  });

  it("адаптер не обращается к data.db и не импортирует драйвер SQLite", () => {
    const code = readFileSync(new URL("./backup.ts", import.meta.url), "utf8").split("\n").filter((l) => !l.trimStart().startsWith("//") && !l.trimStart().startsWith("*") && !l.trimStart().startsWith("/*")).join("\n");
    expect(code).not.toMatch(/better-sqlite3|node:sqlite|copyFile|data\.db/);
  });
});

/** Порт, записывающий каждый оператор, который дошёл до базы. */
function recording(port: SqlPort): { port: SqlPort; seen: { sql: string; params: SqlParams | undefined }[] } {
  const seen: { sql: string; params: SqlParams | undefined }[] = [];
  const note = (sql: string, params: SqlParams | undefined): void => void seen.push({ sql, params });
  return {
    seen,
    port: {
      run: (sql, params) => (note(sql, params), port.run(sql, params)),
      get: (sql, params) => (note(sql, params), port.get(sql, params)),
      all: (sql, params) => (note(sql, params), port.all(sql, params)),
      transaction: (fn) => port.transaction(fn),
    },
  };
}

describe("createBackupSql (P8-02d): узкий порт копии", () => {
  it("(1) vacuumInto, attach, detach выполняют ровно свои шаблоны, путь — параметром", () => {
    const dir = makeTempDir();
    const storage = createTestStorage();
    storage.port.run("CREATE TABLE meta (key TEXT, value TEXT)");
    const r = recording(storage.port);
    const sql = createBackupSql(r.port);
    sql.vacuumInto(`${dir}/c.db`);
    sql.attach(`${dir}/c.db`);
    sql.detach();
    expect(r.seen).toEqual([
      { sql: "VACUUM INTO ?", params: [`${dir}/c.db`] },
      { sql: "ATTACH DATABASE ? AS bk", params: [`${dir}/c.db`] },
      { sql: "DETACH DATABASE bk", params: undefined },
    ]);
  });

  it("(1) путь с кавычкой и точкой с запятой остаётся значением параметра, а не оператором", () => {
    const dir = makeTempDir();
    const storage = createTestStorage();
    const r = recording(storage.port);
    createBackupSql(r.port).vacuumInto(`${dir}/it's; DROP TABLE x.db`);
    expect(r.seen).toEqual([{ sql: "VACUUM INTO ?", params: [`${dir}/it's; DROP TABLE x.db`] }]);
    expect(existsSync(`${dir}/it's; DROP TABLE x.db`)).toBe(true);
  });

  const bad = [
    "DROP TABLE x",
    "ATTACH DATABASE ? AS other",
    "VACUUM",
    "INSERT INTO meta (key, value) VALUES ('a', 'b')",
    "SELECT load_extension('x')",
    "SELECT load_extension('x') FROM bk.meta",
    "SELECT key FROM main.meta",
    "SELECT key FROM bk.meta; DROP TABLE meta",
    "SELECT key FROM bk.meta -- x",
    "SELECT key FROM bk.meta JOIN main.meta",
    "SELECT key FROM bk.meta WHERE key IN (SELECT key FROM main.meta)",
    "SELECT key FROM bk.meta UNION SELECT key FROM main.meta",
    "SELECT key FROM bk.meta WHERE random() = 1",
    "SELECT * FROM pragma_integrity_check(NULL, 'main')",
    "SELECT * FROM pragma_integrity_check",
    "PRAGMA bk.integrity_check",
    "",
    "   ",
    // T551-F02 / T552-01: хвост проверяется целиком, имя функции в кавычках не проходит.
    "SELECT key FROM bk.meta ORDER",
    "SELECT key FROM bk.meta ORDER BY",
    "SELECT key FROM bk.meta ORDER BY key LIMIT 1",
    "SELECT key FROM bk.meta LIMIT 1",
    "SELECT \"load_extension\"('x') FROM bk.meta",
    "SELECT key FROM bk.meta WHERE \"load_extension\"('x') = 1",
    "SELECT [load_extension]('x') FROM bk.meta",
    "SELECT key FROM bk.meta WHERE key = 'a' OR 1 = 1",
    "SELECT key FROM bk.meta WHERE key = ? AND value = ?",
    "SELECT key FROM bk.meta;",
    "SELECT key FROM bk.meta; SELECT 1",
    "SELECT key FROM bk.meta /* x */",
    "SELECT key FROM bk.meta --",
    "SELECT key FROM bk.meta UNION ALL SELECT value FROM bk.meta",
    "SELECT (SELECT 1) FROM bk.meta",
    "SELECT key FROM bk.\"meta",
    "SELECT key FROM bk.",
    "SELECT key FROM",
    "SELECT COUNT(*) AS n FROM bk.meta WHERE 1 = 1",
    "SELECT COUNT(*) AS n FROM bk.meta, main.meta",
    "SELECT integrity_check FROM pragma_integrity_check(NULL, 'bk') LIMIT 1",
    "SELECT * FROM pragma_table_info('meta')",
    "PRAGMA writable_schema = 1",
  ];
  for (const text of bad) {
    it(`(2) оператор ${JSON.stringify(text)} → invalid_argument, до базы не дошёл`, () => {
      const storage = createTestStorage();
      const r = recording(storage.port);
      const result = createBackupSql(r.port).readBackup(text);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.code).toBe("invalid_argument");
        expect(result.error.message).not.toContain("load_extension");
      }
      expect(r.seen).toEqual([]);
    });
  }

  it("(2) разрешённые шаблоны чтения проходят: SELECT … FROM bk.<таблица> и pragma_*", () => {
    const dir = makeTempDir();
    const storage = createTestStorage();
    storage.port.run("CREATE TABLE meta (key TEXT, value TEXT)");
    storage.port.run("INSERT INTO meta (key, value) VALUES ('schema_version', '1')");
    storage.port.run("CREATE TABLE \"we\"\"ird\" (x TEXT)");
    const sql = createBackupSql(storage.port);
    sql.vacuumInto(`${dir}/c.db`);
    sql.attach(`${dir}/c.db`);
    expect(sql.readBackup("SELECT key, value FROM bk.meta WHERE key IN ('schema_version', 'instance_uuid')")).toEqual({
      ok: true,
      value: [{ key: "schema_version", value: "1" }],
    });
    expect(sql.readBackup("SELECT COUNT(*) AS n FROM bk.meta")).toEqual({ ok: true, value: [{ n: 1 }] });
    expect(sql.readBackup("SELECT COUNT(*) AS n FROM bk.\"we\"\"ird\"")).toEqual({ ok: true, value: [{ n: 0 }] });
    expect(sql.readBackup("SELECT name FROM bk.sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\' ORDER BY name")).toEqual({
      ok: true,
      value: [{ name: "meta" }, { name: 'we"ird' }],
    });
    expect(sql.readBackup("SELECT integrity_check FROM pragma_integrity_check(NULL, 'bk')")).toEqual({ ok: true, value: [{ integrity_check: "ok" }] });
    expect(sql.readBackup("SELECT key FROM bk.meta WHERE key = ?", ["schema_version"])).toEqual({ ok: true, value: [{ key: "schema_version" }] });
    sql.detach();
  });

  it("(2) число параметров обязано совпадать с числом `?` в шаблоне: иначе invalid_argument, до базы не дошло", () => {
    const storage = createTestStorage();
    const r = recording(storage.port);
    const sql = createBackupSql(r.port);
    expect(sql.readBackup("SELECT key FROM bk.meta WHERE key = ?", [])).toMatchObject({ ok: false, error: { code: "invalid_argument" } });
    expect(sql.readBackup("SELECT key FROM bk.meta WHERE key = ?", ["a", "b"])).toMatchObject({ ok: false, error: { code: "invalid_argument" } });
    expect(sql.readBackup("SELECT key FROM bk.meta", ["a"])).toMatchObject({ ok: false, error: { code: "invalid_argument" } });
    expect(r.seen).toEqual([]);
  });

  it("(2) пробелы нормализуются: до базы доходит ровно шаблон из перечня", () => {
    const storage = createTestStorage();
    const r = recording(storage.port);
    // Копия не подключена: база отвечает ошибкой, но видно, какой текст до неё дошёл.
    expect(() => createBackupSql(r.port).readBackup("  SELECT\n  key\tFROM   bk.meta  ")).toThrow();
    expect(r.seen.map((x) => x.sql)).toEqual(["SELECT key FROM bk.meta"]);
  });

  it("(3) сбой базы при чтении не прячется под invalid_argument: исключение уходит наверх", () => {
    const storage = createTestStorage();
    expect(() => createBackupSql(storage.port).readBackup("SELECT key FROM bk.meta")).toThrow();
  });
});
