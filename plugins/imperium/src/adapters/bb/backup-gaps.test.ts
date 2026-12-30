// T606 (по мутационной проверке T553): тесты на выжившие мутации файлового адаптера копии.
import { readdirSync, mkdirSync, chmodSync, writeFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { makeTempDir, removeTempDirs } from "../../../tests/support/backup-files.ts";
import { runBackup } from "../../core/storage/backup/run.ts";
import { verifyBackup } from "../../core/storage/backup/verify.ts";
import { createTestStorage } from "../../../tests/support/sqlite-port.ts";
import { createBackupFiles, createBackupSql } from "./backup.ts";

afterEach(removeTempDirs);
const CHUNK = 1024 * 1024;
const fds = (): number => readdirSync("/dev/fd").length;

describe("T606 адаптер: убийцы A04, A05, A07, A12", () => {
  it("A07: иглa почти целиком в первом блоке, один байт — во втором → найдена", () => {
    const dir = makeTempDir();
    const files = createBackupFiles();
    const needle = "PRIVATE KEY-----"; // 16 байт
    writeFileSync(`${dir}/f`, Buffer.concat([Buffer.alloc(CHUNK - 15), Buffer.from(needle), Buffer.alloc(10)]));
    const id = files.inspect(`${dir}/f`).identity;
    expect(files.scan(`${dir}/f`, id, [needle])).toEqual([0]);
  });
  it("A12: directoryMode каталога 0750 → 0o750", () => {
    const dir = makeTempDir();
    const files = createBackupFiles();
    mkdirSync(`${dir}/d`, { mode: 0o700 });
    chmodSync(`${dir}/d`, 0o750);
    expect(files.directoryMode(`${dir}/d`)).toBe(0o750);
  });
  it("A05: успешные sha256 и scan не оставляют открытых дескрипторов", () => {
    const dir = makeTempDir();
    const files = createBackupFiles();
    writeFileSync(`${dir}/f`, "abc");
    const id = files.inspect(`${dir}/f`).identity;
    files.sha256(`${dir}/f`, id);
    const before = fds();
    for (let i = 0; i < 40; i += 1) { files.sha256(`${dir}/f`, id); files.scan(`${dir}/f`, id, ["x"]); }
    expect(fds()).toBe(before);
  });
  it("A04: sha256 с чужой identity бросает и не оставляет открытого дескриптора", () => {
    const dir = makeTempDir();
    const files = createBackupFiles();
    writeFileSync(`${dir}/f`, "abc");
    const before = fds();
    for (let i = 0; i < 40; i += 1) expect(() => files.sha256(`${dir}/f`, "1:1")).toThrow();
    expect(fds()).toBe(before);
  });
});


describe("T646: таблицы с особыми именами копируются и проверяются как на базе 4d0872fdf", () => {
  const NAMES = ["item?", "a\"\"b", "a.b", "a b", "a  b", "таблица_é", "__proto__", "constructor"];
  const make = (renamedBlank: boolean) => {
    const root = makeTempDir();
    const files = createBackupFiles();
    files.makeDirectory(`${root}/plugin`, 0o700);
    const storage = createTestStorage();
    const p = storage.port;
    p.run("CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, created_by TEXT NOT NULL)");
    p.run("INSERT INTO meta VALUES ('schema_version','1',1,1,'t'),('instance_uuid','aaaaaaaa-0000-4000-8000-000000000000',1,1,'t')");
    NAMES.forEach((name, i) => {
      p.run(`CREATE TABLE "${name.replace(/"/g, '""')}" (x INTEGER)`);
      for (let k = 0; k <= i; k++) p.run(`INSERT INTO "${name.replace(/"/g, '""')}" (x) VALUES (?)`, [k]);
    });
    if (renamedBlank) {
      p.run('CREATE TABLE tmp_blank (x INTEGER)');
      p.run("INSERT INTO tmp_blank (x) VALUES (1)");
      p.run('ALTER TABLE tmp_blank RENAME TO ""');
    }
    const deps = { port: p, backup: createBackupSql(p), files, now: () => Date.UTC(2026, 11, 19), backupPath: `${root}/backups`, pluginDirs: [`${root}/plugin`], safeMode: () => null };
    return { deps, storage };
  };

  it("runBackup и verifyBackup успешны; счётчики — литералы по числу вставленных строк", () => {
    const { deps, storage } = make(false);
    const made = runBackup(deps);
    expect(made.ok).toBe(true);
    if (!made.ok) return;
    const got = Object.fromEntries(Object.entries(made.value.counts));
    expect(got).toEqual({ meta: 2, "item?": 1, 'a""b': 2, "a.b": 3, "a b": 4, "a  b": 5, "таблица_é": 6, ["__proto__"]: 7, constructor: 8 });
    expect(verifyBackup(deps, { file: made.value.file }).ok).toBe(true);
    storage.close();
  });

  it("таблица с пустым именем: успех и счётчик 1, как в базе", () => {
    const { deps, storage } = make(true);
    const made = runBackup(deps);
    expect(made.ok).toBe(true);
    if (made.ok) expect(Object.entries(made.value.counts).find(([k]) => k === "")?.[1]).toBe(1);
    storage.close();
  });

  it("запрос с NUL внутри имени отвергается до обращения к нижнему порту", () => {
    const storage = createTestStorage();
    const seen: string[] = [];
    const port = { ...storage.port, all: ((sql: string) => (seen.push(sql), [])) as typeof storage.port.all };
    expect(createBackupSql(port).readBackup('SELECT COUNT(*) AS n FROM bk."a\0b"')).toMatchObject({ ok: false, error: { code: "invalid_argument" } });
    expect(seen).toEqual([]);
    storage.close();
  });
});
