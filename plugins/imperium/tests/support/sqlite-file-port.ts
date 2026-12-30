import Database from "better-sqlite3";
import { lstatSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import type { TestStorage } from "./sqlite-port.ts";
import { createHostSql } from "../../src/adapters/bb/storage.ts";
import { runPluginStorageMigrations } from "@get-bb/plugin-sdk/internal/host-policy";

const retained: unknown[] = [];

function migrateRetained(db: Database.Database, statements: string[]) {
  const handle = new Proxy(db, {
    get(target, property) {
      const method = Reflect.get(target, property, target);
      if (property === "prepare" || property === "transaction") {
        return (...args: unknown[]) => {
          const resource = Reflect.apply(method, target, args);
          retained.push(resource);
          return resource;
        };
      }
      return typeof method === "function" ? method.bind(target) : method;
    },
  });
  runPluginStorageMigrations(handle, statements);
}

function createDirectory() {
  const dir = mkdtempSync(join(tmpdir(), "imperium-sqlite-"));
  try {
    writeFileSync(join(dir, "graph.db"), "", { flag: "wx" });
    return dir;
  } catch (error) {
    rmSync(dir, { recursive: true, force: true });
    throw error;
  }
}

function checkedDirectory(dir: string) {
  const invalid = new Error("Ожидался каталог временной базы графа");
  if (!/^imperium-sqlite-[a-zA-Z0-9]{6}$/.test(basename(dir)) || join(tmpdir(), basename(dir)) !== dir) throw invalid;
  if (!lstatSync(dir, { throwIfNoEntry: false })?.isDirectory()) throw invalid;
  for (const name of ["graph.db", "graph.db-wal", "graph.db-shm", "graph.db-journal"]) {
    const file = lstatSync(join(dir, name), { throwIfNoEntry: false });
    if (!file && name !== "graph.db") continue;
    if (!file?.isFile() || file.nlink !== 1) throw invalid;
  }
  return dir;
}

function connection(dir: string) {
  const db = new Database(join(checkedDirectory(dir), "graph.db"));
  retained.push(db);
  const storage = createHostSql({ database: () => db, migrate: migrateRetained });
  retained.push(storage);
  const close = () => {
    try { return storage.release(); } finally { if (db.open) db.close(); }
  };
  try {
    storage.port.get("PRAGMA journal_mode = WAL");
    storage.port.get("PRAGMA busy_timeout = 1000");
    return { ...storage, close, dir };
  } catch (error) {
    close();
    throw error;
  }
}

type FileStorage = Omit<TestStorage, "image"> & { readonly dir: string };

export function withFileWriter(dir: string, fn: (storage: FileStorage) => void): void {
  const storage = connection(dir);
  try { fn(storage); } finally { storage.close(); }
}

export async function withFileRace(fn: (storage: FileStorage) => Promise<void>): Promise<void> {
  const dir = createDirectory();
  try {
    const storage = connection(dir);
    try { await fn(storage); } finally { storage.close(); }
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

export function withFileDatabases(fn: (first: FileStorage, second: FileStorage) => void): void {
  const dir = createDirectory();
  try {
    const first = connection(dir);
    try {
      const second = connection(dir);
      try { fn(first, second); } finally { second.close(); }
    } finally { first.close(); }
  } finally { rmSync(dir, { recursive: true, force: true }); }
}
