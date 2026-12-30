// Файловый двойник для тестов резервной копии (P8-02): настоящие файлы во временном каталоге, свои для каждого теста.
// Рабочие каталоги BB и `data.db` не трогаются никогда. Здесь, а не в `src/core`: ядро не импортирует `node:*` (C-BND-1).
// Не импортирует адаптер `src/adapters/bb/backup.ts`: ядро проверяется независимой реализацией порта.
import { createHash } from "node:crypto";
import { copyFileSync, readdirSync, chmodSync, closeSync, existsSync, linkSync, lstatSync, openSync, unlinkSync, writeFileSync, writeSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, truncateSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { BackupDeps, BackupFilesPort, BackupSqlPort, FileInfo } from "../../src/core/storage/backup/types.ts";
import { storageOk, type RunResult, type SqlParams, type SqlPort } from "../../src/core/storage/sql-port.ts";

const created: string[] = [];

/** Новый пустой каталог под `$TMPDIR` (реальный путь, без симлинков). */
export function makeTempDir(prefix = "imperium-backup-"): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  created.push(dir);
  return dir;
}

export function removeTempDirs(): void {
  for (const dir of created.splice(0)) rmSync(dir, { recursive: true, force: true });
}

export const linkDirectory = (target: string, link: string): void => symlinkSync(target, link, "dir");
export const readBytes = (path: string): Buffer => readFileSync(path);
export const fileExists = (path: string): boolean => existsSync(path);
export const truncateTo = (path: string, bytes: number): void => truncateSync(path, bytes);
export function overwriteByte(path: string, offset: number, value: number): void {
  const fd = openSync(path, "r+");
  try {
    writeSync(fd, Buffer.from([value]), 0, 1, offset);
  } finally {
    closeSync(fd);
  }
}
export const writeBytes = (path: string, data: Buffer | string): void => writeFileSync(path, data);
export const linkFile = (target: string, link: string): void => symlinkSync(target, link, "file");
export const hardLink = (target: string, link: string): void => linkSync(target, link);
export const modeOf = (path: string): number => statSync(path).mode & 0o777;
export const setMode = (path: string, mode: number): void => chmodSync(path, mode);
/** Подмена файла ссылкой на другой путь (имитация гонки между проверкой и использованием). */
export function replaceWithSymlink(path: string, target: string): void {
  unlinkSync(path);
  symlinkSync(target, path, "file");
}
export const sha256OfFile = (path: string): string => createHash("sha256").update(readFileSync(path)).digest("hex");

const inspect = (path: string): FileInfo => {
  try {
    const st = lstatSync(path);
    const kind = st.isSymbolicLink() ? "symlink" : st.isFile() ? "file" : st.isDirectory() ? "directory" : "other";
    return { kind, nlink: st.nlink, identity: `${st.dev}:${st.ino}` };
  } catch {
    return { kind: "missing", nlink: 0, identity: "" };
  }
};

const realDirectory = (path: string): string | null => {
  try {
    return statSync(path).isDirectory() ? realpathSync.native(path) : null;
  } catch {
    return null;
  }
};

const realFile = (path: string): string | null => {
  try {
    return realpathSync.native(path);
  } catch {
    return null;
  }
};

const directoryMode = (path: string): number | null => {
  try {
    return statSync(path).mode & 0o777;
  } catch {
    return null;
  }
};

function scanFile(path: string, identity: string, needles: readonly string[]): number[] {
  if (inspect(path).identity !== identity) throw new Error("file changed");
  const bytes = readFileSync(path);
  return needles.flatMap((n, i) => (n.length > 0 && bytes.includes(Buffer.from(n, "utf8")) ? [i] : []));
}

export function createTestBackupFiles(): BackupFilesPort {
  return {
    realDirectory,
    realFile,
    inspect,
    caseInsensitive: (path) => {
      const at = path.lastIndexOf("/") + 1;
      const name = path.slice(at);
      const swapped = name === name.toUpperCase() ? name.toLowerCase() : name.toUpperCase();
      return swapped === name || existsSync(path.slice(0, at) + swapped);
    },
    scan: scanFile,
    directoryMode,
    makeDirectory: (path, mode) => void mkdirSync(path, { recursive: true, mode }),
    restrictFile: (path) => chmodSync(path, 0o600),
    exists: (path) => existsSync(path),
    size: (path) => statSync(path).size,
    sha256(path, identity) {
      if (inspect(path).identity !== identity) throw new Error("file changed");
      return sha256OfFile(path);
    },
    remove: (path) => rmSync(path, { force: true }),
  };
}

/** Журнал обращений к порту файлов: проверка «при отказе файл не открывался». */
export function spyFiles(files: BackupFilesPort): { files: BackupFilesPort; calls: string[] } {
  const calls: string[] = [];
  const wrapped = { ...files, sha256: (path: string, identity: string) => (calls.push("sha256"), files.sha256(path, identity)) };
  return { files: wrapped, calls };
}

/** Порт, который после `VACUUM INTO` портит файл копии: обрезает его до `keepBytes`. */
export function withTruncatingVacuum(port: SqlPort, keepBytes: number): SqlPort {
  return {
    get: (sql, params) => port.get(sql, params),
    all: (sql, params) => port.all(sql, params),
    transaction: (fn) => port.transaction(fn),
    run(sql: string, params?: SqlParams): RunResult {
      const result = port.run(sql, params);
      if (/^\s*VACUUM\s+INTO\b/i.test(sql)) truncateSync(String(params?.[0]), keepBytes);
      return result;
    },
  };
}

/** Двойник узкого порта копии: те же три шаблона над `port`, чтение — без проверки перечня (перечень проверяет адаптер, не ядро). */
export function createTestBackupSql(port: SqlPort): BackupSqlPort {
  return {
    vacuumInto: (path) => void port.run("VACUUM INTO ?", [path]),
    attach: (path) => void port.run("ATTACH DATABASE ? AS bk", [path]),
    detach: () => void port.run("DETACH DATABASE bk"),
    readBackup: <T>(sql: string, params?: SqlParams) => storageOk(port.all<T>(sql, params)),
  };
}

/** Зависимости копии с подменённым портом базы: порт копии строится над ним же, чтобы шпионы видели и операторы копии. */
export function withPort(deps: BackupDeps, port: SqlPort): BackupDeps {
  return { ...deps, port, backup: createTestBackupSql(port) };
}

/** Имена файлов в каталоге (порядок по алфавиту); каталога нет — пустой список. */
export function listDirectory(path: string): string[] {
  try {
    return readdirSync(path).sort();
  } catch {
    return [];
  }
}

export const copyFileTo = (from: string, to: string): void => copyFileSync(from, to);
export const fileSize = (path: string): number => statSync(path).size;
