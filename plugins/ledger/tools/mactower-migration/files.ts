import { createHash } from "node:crypto";
import { chmodSync, closeSync, constants, copyFileSync, lstatSync, openSync, readSync } from "node:fs";

export class MigrationError extends Error {}

export function fileHash(path: string) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const hash = createHash("sha256");
    const buffer = Buffer.alloc(1024 * 1024);
    let bytes: number;
    while ((bytes = readSync(fd, buffer)) !== 0) hash.update(buffer.subarray(0, bytes));
    return hash.digest("hex");
  } finally {
    closeSync(fd);
  }
}

export function exists(path: string) {
  return lstatSync(path, { throwIfNoEntry: false }) !== undefined;
}

export function requireStandalone(path: string) {
  if (!lstatSync(path, { throwIfNoEntry: false })?.isFile()
    || ["-wal", "-shm", "-journal"].some(suffix => exists(path + suffix))) {
    throw new MigrationError("Входной файл должен быть обычным файлом без WAL, SHM и журнала SQLite.");
  }
}

export function copyInput(path: string, staged: string) {
  requireStandalone(path);
  copyFileSync(path, staged, constants.COPYFILE_EXCL);
  chmodSync(staged, 0o600);
  const digest = fileHash(staged);
  requireStandalone(path);
  if (fileHash(path) !== digest) throw new MigrationError("Входной файл изменился во время копирования.");
  return digest;
}
