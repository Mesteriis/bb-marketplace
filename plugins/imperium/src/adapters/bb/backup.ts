// Адаптер резервной копии (P8-02, ADR-0002 §4): файловые операции над КОПИЕЙ и каталоги плагина для проверки «вне плагина».
// Здесь нет базы: копию делает и проверяет SQLite через порт хоста (`bb.storage.database()`), этот файл `data.db` не
// открывает, не копирует и не читает (память проекта; правило ADR-0007). Читается только файл копии — для SHA-256.
import { chmodSync, closeSync, constants, existsSync, fstatSync, lstatSync, mkdirSync, openSync, readSync, realpathSync, rmSync, statSync } from "node:fs";
import { dirname } from "node:path";
import type { ArtifactDirPort } from "../../core/ports/index.ts";
import { BACKUP_ALIAS, type BackupFilesPort, type BackupSqlPort, type FileInfo } from "../../core/storage/backup/types.ts";
import { storageFail, storageOk, type SqlPort } from "../../core/storage/sql-port.ts";
import { readTemplate } from "./backup-read-sql.ts";
import { createHash } from "node:crypto";

const CHUNK = 1024 * 1024;

const identityOf = (st: { dev: number | bigint; ino: number | bigint }): string => `${st.dev}:${st.ino}`;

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

function inspect(path: string): FileInfo {
  try {
    const st = lstatSync(path);
    const kind = st.isSymbolicLink() ? "symlink" : st.isFile() ? "file" : st.isDirectory() ? "directory" : "other";
    return { kind, nlink: st.nlink, identity: identityOf(st) };
  } catch {
    return { kind: "missing", nlink: 0, identity: "" };
  }
}

/** Та же ли запись каталога под именем с другим регистром (`st` — первое наблюдение исходного пути; ошибка второго — «нет»). */
function sameEntryUnderOtherCase(st: { ino: number; dev: number }, otherPath: string): boolean {
  try {
    const other = statSync(otherPath);
    return other.ino === st.ino && other.dev === st.dev;
  } catch {
    return false;
  }
}

function caseInsensitive(path: string): boolean {
  let st: ReturnType<typeof statSync>;
  try {
    st = statSync(path);
  } catch {
    return true;
  }
  const at = path.lastIndexOf("/") + 1;
  const name = path.slice(at);
  const swapped = name === name.toUpperCase() ? name.toLowerCase() : name.toUpperCase();
  return swapped === name || sameEntryUnderOtherCase(st, path.slice(0, at) + swapped);
}

/**
 * Открывает файл копии на чтение: O_NOFOLLOW (ссылка по последнему компоненту не раскрывается); обычный файл с одной
 * ссылкой и тем же inode проверяется по уже открытому дескриптору, иначе дескриптор закрывается и бросается `message`.
 */
function openVerified(path: string, identity: string, message: string): number {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const st = fstatSync(fd);
    if (!st.isFile() || st.nlink !== 1 || identityOf(st) !== identity) throw new Error(message);
  } catch (error) {
    closeSync(fd);
    throw error;
  }
  return fd;
}

/** Читает файл блоками по `CHUNK`, передавая каждый блок `onBlock`; дескриптор закрывается всегда. */
function readBlocks(fd: number, onBlock: (block: Buffer) => void): void {
  try {
    const buffer = Buffer.allocUnsafe(CHUNK);
    for (let n = readSync(fd, buffer, 0, CHUNK, null); n > 0; n = readSync(fd, buffer, 0, CHUNK, null)) onBlock(buffer.subarray(0, n));
  } finally {
    closeSync(fd);
  }
}

function scan(path: string, identity: string, needles: readonly string[]): number[] {
  const wanted = needles.map((n) => Buffer.from(n, "utf8"));
  const found = new Set<number>();
  const longest = Math.max(0, ...wanted.map((b) => b.length));
  // Хвост прошлого блока длиной (самая длинная игла − 1) приклеивается к следующему: иглы на стыке блоков находятся.
  let tail = Buffer.alloc(0);
  readBlocks(openVerified(path, identity, "Файл копии подменён: поиск не выполняется."), (block) => {
    const window = Buffer.concat([tail, block]);
    wanted.forEach((needle, index) => {
      if (needle.length > 0 && window.includes(needle)) found.add(index);
    });
    tail = longest > 1 ? Buffer.from(window.subarray(Math.max(0, window.length - (longest - 1)))) : Buffer.alloc(0);
  });
  return [...found].sort((a, b) => a - b);
}

function sha256(path: string, identity: string): string {
  const hash = createHash("sha256");
  readBlocks(openVerified(path, identity, "Файл копии подменён: SHA-256 не берётся."), (block) => void hash.update(block));
  return hash.digest("hex");
}

function directoryMode(path: string): number | null {
  try {
    const st = statSync(path);
    return st.isDirectory() ? st.mode & 0o777 : null;
  } catch {
    return null;
  }
}

export function createBackupFiles(): BackupFilesPort {
  return {
    realDirectory,
    realFile,
    inspect,
    caseInsensitive,
    scan,
    directoryMode,
    makeDirectory: (path, mode) => void mkdirSync(path, { recursive: true, mode }),
    reserve: (path) => closeSync(openSync(path, "wx", 0o600)),
    restrictFile: (path) => chmodSync(path, 0o600),
    exists: (path) => existsSync(path),
    size: (path) => statSync(path).size,
    sha256,
    remove: (path) => rmSync(path, { force: true }),
  };
}

/**
 * Каталоги плагина: каталог файлов, который дал хост, и его родитель (там лежат `data.db` и `secrets/`).
 * Хост каталог не дал — пустой список, и ядро откажет `plugin_dir_unknown`, а не примет путь вслепую.
 */
export function resolvePluginDirs(artifacts: ArtifactDirPort): string[] {
  const dir = artifacts.directory();
  return dir.ok ? [dir.value, dirname(dir.value)] : [];
}

/**
 * Узкий порт копии над handle хоста (P8-02d): три фиксированных оператора с путём параметром и чтение подключённой копии
 * по закрытому перечню шаблонов. Другого пути к этим операторам у ядра нет.
 */
export function createBackupSql(port: SqlPort): BackupSqlPort {
  return {
    vacuumInto: (path) => void port.run("VACUUM INTO ?", [path]),
    attach: (path) => void port.run(`ATTACH DATABASE ? AS ${BACKUP_ALIAS}`, [path]),
    detach: () => void port.run(`DETACH DATABASE ${BACKUP_ALIAS}`),
    readBackup<T>(sql: string, params?: readonly (string | number | null)[]) {
      const template = readTemplate(sql, params?.length ?? 0);
      if (template === null) {
        return storageFail("invalid_argument", "Оператор не входит в закрытый перечень порта резервной копии: разрешены только шаблоны чтения подключённой копии с точным числом параметров.");
      }
      return storageOk(port.all<T>(template, params));
    },
  };
}
