// Двойник хоста для хранилища (P3C-04): `bb.storage` и секретные настройки.
// Поведение миграций — настоящая функция хоста `runPluginStorageMigrations` из SDK 0.6.255 (`internal/host-policy`):
// таблица `_bb_migrations`, sha256 оператора, ошибка «does not match the recorded statement», одна транзакция.
// База — better-sqlite3 в памяти через ворота `openRetained` (ADR-0002 §5а: двойник базу не закрывает, объекты живут до конца воркера);
// рабочий файл `data.db` BB не открывается. Драйвер здесь не импортируется (tests/sqlite-port-guard.test.ts).
// Отличия от настоящего хоста (живая проверка — P3C-07, ADR4:M-1/M-2/D-1/S-1): драйвер — из node_modules плагина (13.0.3, как
// у сервера BB, но своя копия); база в памяти, не WAL-файл; kv без общей базы `bb.db`.
import { chmodSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { KV_VALUE_MAX_BYTES, runPluginStorageMigrations } from "@get-bb/plugin-sdk/internal/host-policy";
import type { PluginKvStorage, PluginSettingValue, PluginStorage } from "@get-bb/plugin-sdk";
import { openRetained } from "./sqlite-port.ts";

export type FakeStorage = Omit<PluginStorage, "experimental_directory"> & { experimental_directory?: PluginStorage["experimental_directory"] };

export interface FakeSettingsHandle {
  get(): Promise<Readonly<Record<string, PluginSettingValue | undefined>>>;
  experimental_set(values: Readonly<Record<string, PluginSettingValue | null>>): Promise<unknown>;
  onChange(listener: (next: Readonly<Record<string, PluginSettingValue | undefined>>) => void): void;
}

export interface StorageHost {
  readonly storage: FakeStorage;
  readonly settings: FakeSettingsHandle;
  /** Каталог `files/` двойника (если API каталога включено). */
  readonly filesDir: string | undefined;
  dispose(): void;
}

/** Всё, что нельзя отдавать сборщику мусора до конца воркера: хосты и адаптеры со своими выражениями. */
const retained: unknown[] = [];
export function retainForWorker(value: unknown): void {
  retained.push(value);
}

const live: StorageHost[] = [];

/** Число удержанных нативных объектов двойника (выражения и функции транзакций). */
let retainedCount = 0;
export const retainedNativeCount = (): number => retainedCount;

type Handle = ReturnType<typeof openRetained>;

/** Единственное место, где двойник готовит выражение: удерживает его до конца воркера (ADR-0002 §5а; tests/storage-host-guard.test.ts). */
function retainStatement(db: Handle, sql: string): ReturnType<Handle["prepare"]> {
  const statement = db.prepare(sql);
  retained.push(statement);
  retainedCount += 1;
  return statement;
}

/** Единственное место, где двойник создаёт функцию транзакции: она готовит выражения внутри, поэтому тоже удерживается. */
function retainTransaction<F extends (...args: never[]) => unknown>(db: Handle, fn: F): ReturnType<Handle["transaction"]> {
  const transaction = db.transaction(fn);
  retained.push(transaction);
  retainedCount += 1;
  return transaction;
}

/**
 * Хэндл для `bb.storage.database()`: всё, что хэндл готовит (`prepare`, `transaction`, `pragma`), проходит через ворота выше,
 * поэтому настоящая функция миграций хоста и сам адаптер не отдают нативные объекты сборщику мусора.
 */
type BeforeWrite = (sql: string, args: readonly unknown[]) => void;

function watchedWrite(statement: ReturnType<Handle["prepare"]>, sql: string, cut: BeforeWrite) {
  return new Proxy(statement, {
    get(target, property) {
      if (property === "run") return (...args: unknown[]) => {
        cut(sql, args);
        return Reflect.apply(target.run, target, args);
      };
      const value = Reflect.get(target, property, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

function retainingHandle(db: Handle, cut?: BeforeWrite): Handle {
  return new Proxy(db, {
    get(target, property) {
      if (property === "prepare") return (sql: string) => {
        const stmt = retainStatement(target, sql);
        return cut === undefined ? stmt : watchedWrite(stmt, sql, cut);
      };
      if (property === "transaction") return (fn: (...args: never[]) => unknown) => retainTransaction(target, fn);
      // Прагма с результатом читается через `all`, присваивающая (`x = y`) не возвращает данных и идёт через `run` (R2-M6).
      if (property === "pragma") {
        return (source: string) => {
          const statement = retainStatement(target, `PRAGMA ${source}`);
          return statement.reader ? statement.all([]) : statement.run([]);
        };
      }
      const value = Reflect.get(target, property, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

export interface StorageHostOptions {
  readonly settings?: Record<string, PluginSettingValue>;
  /** `false` — как SDK 0.6.132: `experimental_directory` отсутствует. */
  readonly directory?: boolean;
  readonly beforeWrite?: BeforeWrite;
}

export function createStorageHost(options: StorageHostOptions = {}): StorageHost {
  const db = retainingHandle(openRetained(), options.beforeWrite);
  const kvMap = new Map<string, string>();
  const kv = {
    get: async <T>(key: string): Promise<T | undefined> => {
      const raw = kvMap.get(key);
      return raw === undefined ? undefined : (JSON.parse(raw) as T);
    },
    set: async (key: string, value: unknown) => {
      const raw = JSON.stringify(value);
      const bytes = Buffer.byteLength(raw, "utf8");
      if (bytes > KV_VALUE_MAX_BYTES) throw new Error(`kv value for "${key}" is ${bytes} bytes; the limit is ${KV_VALUE_MAX_BYTES} (256KB).`);
      kvMap.set(key, raw);
    },
    delete: async (key: string) => void kvMap.delete(key),
    list: async (prefix = "") => [...kvMap.keys()].filter((k) => k.startsWith(prefix)),
  } satisfies PluginKvStorage;

  const root = options.directory === false ? undefined : mkdtempSync(join(tmpdir(), "imperium-files-"));
  const filesDir = root === undefined ? undefined : join(root, "files");
  const storage: FakeStorage = {
    kv,
    database: () => db,
    migrate: (handle, statements) => runPluginStorageMigrations(handle, statements),
    ...(filesDir === undefined
      ? {}
      : {
          experimental_directory: () => {
            mkdirSync(filesDir, { recursive: true, mode: 0o700 });
            chmodSync(filesDir, 0o700);
            return filesDir;
          },
        }),
  };

  const values: Record<string, PluginSettingValue | undefined> = { ...options.settings };
  const listeners: ((next: Record<string, PluginSettingValue | undefined>) => void)[] = [];
  const settings: FakeSettingsHandle = {
    onChange: (listener) => void listeners.push(listener),
    get: async () => ({ ...values }),
    experimental_set: async (next) => {
      for (const [k, v] of Object.entries(next)) {
        if (v === null) delete values[k];
        else values[k] = v;
      }
      for (const listener of listeners) listener({ ...values });
      return { ...values };
    },
  };

  const host: StorageHost = {
    storage,
    settings,
    filesDir,
    dispose: () => {
      if (root !== undefined) rmSync(root, { recursive: true, force: true });
    },
  };
  retained.push(host, db);
  live.push(host);
  return host;
}

/** Для `afterAll`: удаляет временные каталоги всех созданных хостов. */
export function disposeStorageHosts(): void {
  for (const h of live.splice(0)) h.dispose();
}
