// Адаптер резервной копии (P8-02, ADR-0002 §4): файловые операции над КОПИЕЙ и каталоги плагина для проверки «вне плагина».
// Здесь нет базы: копию делает и проверяет SQLite через порт хоста (`bb.storage.database()`), этот файл `data.db` не
// открывает, не копирует и не читает (память проекта; правило ADR-0007). Читается только файл копии — для SHA-256.
import { chmodSync, closeSync, constants, existsSync, fstatSync, lstatSync, mkdirSync, openSync, readSync, realpathSync, rmSync, statSync } from "node:fs";
import { dirname } from "node:path";
import type { ArtifactDirPort } from "../../core/ports/index.ts";
import type { BackupFilesPort, FileInfo } from "../../core/storage/backup/types.ts";
import { createHash } from "node:crypto";

const CHUNK = 1024 * 1024;

const identityOf = (st: { dev: number | bigint; ino: number | bigint }): string => `${st.dev}:${st.ino}`;

export function createBackupFiles(): BackupFilesPort {
  return {
    realDirectory(path) {
      try {
        return statSync(path).isDirectory() ? realpathSync.native(path) : null;
      } catch {
        return null;
      }
    },
    realFile(path) {
      try {
        return realpathSync.native(path);
      } catch {
        return null;
      }
    },
    inspect(path): FileInfo {
      try {
        const st = lstatSync(path);
        const kind = st.isSymbolicLink() ? "symlink" : st.isFile() ? "file" : st.isDirectory() ? "directory" : "other";
        return { kind, nlink: st.nlink, identity: identityOf(st) };
      } catch {
        return { kind: "missing", nlink: 0, identity: "" };
      }
    },
    caseInsensitive(path) {
      try {
        const st = statSync(path);
        const at = path.lastIndexOf("/") + 1;
        const name = path.slice(at);
        const swapped = name === name.toUpperCase() ? name.toLowerCase() : name.toUpperCase();
        if (swapped === name) return true;
        try {
          const other = statSync(path.slice(0, at) + swapped);
          return other.ino === st.ino && other.dev === st.dev;
        } catch {
          return false;
        }
      } catch {
        return true;
      }
    },
    scan(path, identity, needles) {
      const wanted = needles.map((n) => Buffer.from(n, "utf8"));
      const found = new Set<number>();
      const longest = Math.max(0, ...wanted.map((b) => b.length));
      const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
      try {
        const st = fstatSync(fd);
        if (!st.isFile() || st.nlink !== 1 || identityOf(st) !== identity) throw new Error("Файл копии подменён: поиск не выполняется.");
        // Хвост прошлого блока длиной (самая длинная игла − 1) приклеивается к следующему: иглы на стыке блоков находятся.
        let tail = Buffer.alloc(0);
        const buffer = Buffer.allocUnsafe(CHUNK);
        for (;;) {
          const n = readSync(fd, buffer, 0, CHUNK, null);
          if (n === 0) break;
          const window = Buffer.concat([tail, buffer.subarray(0, n)]);
          wanted.forEach((needle, index) => {
            if (needle.length > 0 && window.includes(needle)) found.add(index);
          });
          tail = longest > 1 ? window.subarray(Math.max(0, window.length - (longest - 1))) : Buffer.alloc(0);
        }
      } finally {
        closeSync(fd);
      }
      return [...found].sort((a, b) => a - b);
    },
    directoryMode(path) {
      try {
        const st = statSync(path);
        return st.isDirectory() ? st.mode & 0o777 : null;
      } catch {
        return null;
      }
    },
    makeDirectory: (path, mode) => void mkdirSync(path, { recursive: true, mode }),
    restrictFile: (path) => chmodSync(path, 0o600),
    exists: (path) => existsSync(path),
    size: (path) => statSync(path).size,
    sha256(path, identity) {
      const hash = createHash("sha256");
      const buffer = Buffer.allocUnsafe(CHUNK);
      // O_NOFOLLOW: ссылка по последнему компоненту не раскрывается; inode сверяется по уже открытому дескриптору.
      const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
      try {
        const st = fstatSync(fd);
        if (!st.isFile() || st.nlink !== 1 || identityOf(st) !== identity) throw new Error("Файл копии подменён: SHA-256 не берётся.");
        for (;;) {
          const n = readSync(fd, buffer, 0, CHUNK, null);
          if (n === 0) break;
          hash.update(buffer.subarray(0, n));
        }
      } finally {
        closeSync(fd);
      }
      return hash.digest("hex");
    },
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
