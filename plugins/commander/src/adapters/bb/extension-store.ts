import type Database from "better-sqlite3";
import { lstatSync, mkdirSync, mkdtempSync, renameSync, rmdirSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { CommanderError } from "../../core/errors.ts";
import { negotiateApi } from "../../core/extension/api-version.ts";
import { ExtensionManifest } from "../../core/extension/manifest.ts";
import { ExtensionSource, type InstalledExtension } from "../../core/wire/rpc.ts";
import type { CallOptions, ExtensionHost, ExtensionRef } from "./extension-host.ts";
import { inspectExtensionPackage, stageExtensionPackage } from "./extension-install.ts";
import { extensionFailed } from "./extension-process.ts";

type StoredState = Exclude<InstalledExtension["state"], "crashed">;
type Row = {
  id: string;
  version: string;
  dir: string;
  source: string;
  sha256_manifest: string;
  state: StoredState;
  installed_at: string;
  active: 0 | 1;
  previous_version: string | null;
  manifest_json: string;
};

type Inspection = ReturnType<typeof inspectExtensionPackage>;
type FileRow = { path: string; sha256: string; kind: "file" | "symlink"; executable: 0 | 1 };

function missing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException).code === "ENOENT";
}

function directory(path: string, create = false): boolean {
  try {
    if (create) mkdirSync(path, { mode: 0o700 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
  const entry = lstatSync(path, { throwIfNoEntry: false });
  if (!entry) return false;
  if (!entry.isDirectory()) throw new CommanderError("invalid_path", "Extension storage path is not a directory");
  return true;
}

function removeEmpty(path: string) {
  try { rmdirSync(path); }
  catch (error) {
    if (!missing(error) && (error as NodeJS.ErrnoException).code !== "ENOTEMPTY") throw error;
  }
}

/** Back up the plugin data directory to include data.db and all installed versions under extensions/. */
export function createExtensionStore({ db, dataDir, host }: {
  db: Database.Database;
  dataDir: string | null;
  host: ExtensionHost;
}) {
  const root = dataDir === null ? null : resolve(dataDir, "extensions");
  const lifecycle = new AbortController();
  let queue = Promise.resolve();
  const leases = new Map<string, Set<() => void>>();
  const drains = new Map<string, Promise<void>>();

  const installedRows = db.prepare<[], Row>("SELECT * FROM extensions ORDER BY id, active DESC, installed_at DESC, version");
  const rowsById = db.prepare<[string], Row>("SELECT * FROM extensions WHERE id = ?");
  const activeRow = db.prepare<[string], Row>("SELECT * FROM extensions WHERE id = ? AND active = 1");
  const versionRow = db.prepare<[string, string], Row>("SELECT * FROM extensions WHERE id = ? AND version = ?");
  const fileRows = db.prepare<[string, string], FileRow>("SELECT path, kind, sha256, executable FROM extension_files WHERE id = ? AND version = ?");
  const insertFile = db.prepare("INSERT INTO extension_files (id, version, path, kind, sha256, executable) VALUES (?, ?, ?, ?, ?, ?)");
  const clearFiles = db.prepare("DELETE FROM extension_files WHERE id = ? AND version = ?");
  const setState = db.prepare("UPDATE extensions SET state = ? WHERE id = ? AND version = ?");
  const deactivate = db.prepare("UPDATE extensions SET active = 0 WHERE id = ? AND version = ?");
  const activate = db.prepare("UPDATE extensions SET active = 1, state = ?, previous_version = ? WHERE id = ? AND version = ?");
  const insert = db.prepare(`INSERT INTO extensions
    (id, version, dir, source, sha256_manifest, state, installed_at, active, previous_version, manifest_json)
    VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`);

  function packageRoot() {
    if (!root) throw new CommanderError("unsupported", "Extension data directory is unavailable");
    return root;
  }

  function versionDir(id: string, version: string) {
    return join(packageRoot(), id, version);
  }

  function required(id: string): Row {
    const row = activeRow.get(id);
    if (!row) throw new CommanderError("not_found", "Extension is not installed");
    return row;
  }

  function view(row: Row): InstalledExtension {
    const runtime = host.state(row.id, row.version);
    const state = row.state === "enabled" && (runtime === "crashed" || runtime === "incompatible") ? runtime : row.state;
    return {
      id: row.id, version: row.version, dir: versionDir(row.id, row.version),
      source: ExtensionSource.parse(JSON.parse(row.source)), sha256Manifest: row.sha256_manifest,
      state,
      installedAt: row.installed_at, active: row.active === 1,
      manifest: ExtensionManifest.parse(JSON.parse(row.manifest_json)),
    };
  }

  function mutate<T>(operation: () => T | Promise<T>): Promise<T> {
    const next = queue.then(() => {
      lifecycle.signal.throwIfAborted();
      return operation();
    });
    queue = next.then(() => {}, () => {});
    return next;
  }

  const key = (row: Pick<Row, "id" | "version">) => row.id + "@" + row.version;

  function drain(row: Row): Promise<void> {
    const slot = key(row);
    const pending = drains.get(slot);
    if (pending) return pending;
    const closing = host.drain(row.id, row.version);
    drains.set(slot, closing);
    return closing;
  }

  function retire(row: Row) {
    if (!leases.has(key(row))) void drain(row);
  }

  function pendingReset(row: Row): Promise<void> | undefined {
    const runtime = host.state(row.id, row.version);
    return drains.get(key(row)) ?? (runtime === "crashed" || runtime === "incompatible" ? drain(row) : undefined);
  }

  function resetClosed(row: Row) {
    if (!host.reset(row.id, row.version)) throw extensionFailed("disabled");
    drains.delete(key(row));
  }

  function inspect(row: Row): Inspection {
    if (!directory(packageRoot()) || !directory(join(packageRoot(), row.id))) {
      throw extensionFailed("modified");
    }
    const inspected = inspectExtensionPackage(versionDir(row.id, row.version));
    if (inspected.manifest.id !== row.id || inspected.manifest.version !== row.version) {
      throw new CommanderError("invalid_name", "Installed extension id and version must stay the same");
    }
    return inspected;
  }

  function matches(row: Row): boolean {
    try {
      const { hashes, manifestSha256 } = inspect(row);
      if (row.sha256_manifest !== manifestSha256) return false;
      const saved = fileRows.all(row.id, row.version);
      return saved.length === hashes.size && saved.every((entry) => {
        const digest = hashes.get(entry.path);
        return !!digest && digest.sha256 === entry.sha256 && digest.kind === entry.kind && digest.executable === !!entry.executable;
      });
    } catch {
      return false;
    }
  }

  function verifyRow(row: Row): "ok" | "modified" {
    if (row.state === "modified") return "modified";
    if (matches(row)) return "ok";
    setState.run("modified", row.id, row.version);
    void drain(row);
    return "modified";
  }

  function ensureCallable(row: Row) {
    if (lifecycle.signal.aborted) throw extensionFailed("disabled");
    if (verifyRow(row) === "modified") throw extensionFailed("modified");
    if (row.state !== "enabled") throw extensionFailed(row.state);
  }

  function assertProviderKinds(manifest: Inspection["manifest"]) {
    const kinds = new Set(manifest.contributes.providers?.map(({ kind }) => kind));
    if (!kinds.size) return;
    // Inactive versions reserve their kinds too, so rollback cannot create a collision.
    for (const row of installedRows.all()) {
      if (row.id === manifest.id) continue;
      const installed = view(row);
      for (const { kind } of installed.manifest.contributes.providers ?? []) {
        if (kinds.has(kind)) throw new CommanderError("already_exists", `Provider kind "${kind}" is already declared by ${row.id}`);
      }
    }
  }

  function saveHashes(id: string, version: string, hashes: Inspection["hashes"]) {
    for (const [path, { kind, sha256, executable }] of hashes) {
      insertFile.run(id, version, path, kind, sha256, Number(executable));
    }
  }

  async function publish(source: ExtensionSource, signal: AbortSignal, updateId?: string) {
    const storage = packageRoot();
    const abort = AbortSignal.any([signal, lifecycle.signal]);
    abort.throwIfAborted();
    const staging = mkdtempSync(join(resolve(storage, ".."), ".extensions-stage-"));
    try {
      const staged = await stageExtensionPackage(source, staging, abort);
      const { manifest, hashes, manifestSha256 } = staged;
      const { id, version } = manifest;
      const previous = updateId === undefined ? undefined : required(updateId);
      if (updateId !== undefined && updateId !== id) throw new CommanderError("invalid_name", "Update package id differs from installed extension");
      if (previous ? versionRow.get(id, version) : activeRow.get(id)) {
        throw new CommanderError("already_exists", `Extension ${id} is already installed`);
      }
      assertProviderKinds(manifest);
      const state = !negotiateApi(manifest.api).ok ? "incompatible"
        : previous && verifyRow(previous) === "ok" && previous.state === "enabled" ? "enabled" : "disabled";
      abort.throwIfAborted();

      const dest = versionDir(id, version);
      const family = join(storage, id);
      let promoted = false;
      try {
        directory(storage, true);
        directory(family, true);
        db.transaction(() => {
          if (lstatSync(dest, { throwIfNoEntry: false })) {
            throw new CommanderError("already_exists", `Extension ${id} version directory already exists`);
          }
          renameSync(staged.dir, dest);
          promoted = true;
          if (previous) deactivate.run(id, previous.version);
          insert.run(id, version, dest, JSON.stringify(source), manifestSha256, state,
            new Date().toISOString(), previous?.version ?? null, JSON.stringify(manifest));
          saveHashes(id, version, hashes);
        }).immediate();
      } catch (error) {
        if (promoted) rmSync(dest, { recursive: true, force: true });
        removeEmpty(family);
        removeEmpty(storage);
        throw error;
      }
      if (previous) retire(previous);
      return view(required(id));
    } finally {
      rmSync(staging, { recursive: true, force: true });
    }
  }

  const install = (source: ExtensionSource, signal: AbortSignal) => mutate(() => publish(source, signal));
  const update = (id: string, source: ExtensionSource, signal = lifecycle.signal) => mutate(() => {
    required(id);
    return publish(source, signal, id);
  });

  function enable(id: string) {
    return mutate(async () => {
      const row = required(id);
      if (verifyRow(row) === "modified") throw extensionFailed("modified");
      if (row.state === "incompatible") throw extensionFailed("incompatible");
      const closing = pendingReset(row);
      if (closing) {
        await closing;
        if (verifyRow(required(id)) === "modified") throw extensionFailed("modified");
        resetClosed(row);
      }
      setState.run("enabled", id, row.version);
      return view(required(id));
    });
  }

  async function disableVersions(id: string) {
    const rows = rowsById.all(id);
    db.prepare("UPDATE extensions SET state = 'disabled' WHERE id = ? AND state = 'enabled'").run(id);
    await Promise.all(rows.map(drain));
    return rows;
  }

  function disable(id: string) {
    return mutate(async () => {
      required(id);
      await disableVersions(id);
      return view(required(id));
    });
  }

  function remove(id: string) {
    return mutate(async () => {
      required(id);
      const rows = await disableVersions(id);
      const storage = packageRoot();
      const family = join(storage, id);
      const staging = mkdtempSync(join(resolve(storage, ".."), ".extensions-remove-"));
      const removed = join(staging, "package");
      let moved = false;
      try {
        db.transaction(() => {
          if (directory(storage) && lstatSync(family, { throwIfNoEntry: false })) {
            renameSync(family, removed);
            moved = true;
          }
          db.prepare("DELETE FROM extension_files WHERE id = ?").run(id);
          db.prepare("DELETE FROM extensions WHERE id = ?").run(id);
        }).immediate();
      } catch (error) {
        if (moved) renameSync(removed, family);
        rmSync(staging, { recursive: true, force: true });
        throw error;
      }
      for (const row of rows) {
        const slot = key(row);
        const group = leases.get(slot);
        for (const release of group ?? []) release();
        group?.clear();
        leases.delete(slot);
        if (host.reset(row.id, row.version)) drains.delete(slot);
      }
      rmSync(staging, { recursive: true, force: true });
    });
  }

  function rollback(id: string) {
    return mutate(async () => {
      const current = required(id);
      const previous = current.previous_version && versionRow.get(id, current.previous_version);
      if (!previous) throw new CommanderError("not_found", "Extension has no previous version");
      if (previous.state === "enabled") {
        const closing = pendingReset(previous);
        if (closing) {
          await closing;
          resetClosed(previous);
        }
      }
      const state = verifyRow(versionRow.get(id, previous.version)!) === "modified" ? "modified"
        : previous.state === "enabled" && required(id).state !== "enabled" ? "disabled" : previous.state;
      db.transaction(() => {
        deactivate.run(id, current.version);
        activate.run(state, current.version, id, previous.version);
      }).immediate();
      retire(current);
      return view(required(id));
    });
  }

  function confirmModified(id: string) {
    return mutate(async () => {
      const row = required(id);
      if (verifyRow(row) !== "modified") return view(row);
      await drain(row);
      const inspected = inspect(row);
      assertProviderKinds(inspected.manifest);
      const state = negotiateApi(inspected.manifest.api).ok ? "disabled" : "incompatible";
      db.transaction(() => {
        clearFiles.run(id, row.version);
        saveHashes(id, row.version, inspected.hashes);
        db.prepare("UPDATE extensions SET sha256_manifest = ?, manifest_json = ?, state = ? WHERE id = ? AND version = ?")
          .run(inspected.manifestSha256, JSON.stringify(inspected.manifest), state, id, row.version);
      }).immediate();
      return view(required(id));
    });
  }

  async function callVersion(id: string, version: string, method: string, params: unknown, signal: AbortSignal, options?: CallOptions) {
    const row = versionRow.get(id, version);
    if (!row) throw extensionFailed("disabled");
    ensureCallable(row);
    const ref: ExtensionRef = view(row);
    return host.call(ref, method, params, signal, options);
  }

  /** Hold a version for a multi-call viewer or job. All calls still check integrity and enablement. */
  function acquire(id: string) {
    const row = required(id);
    ensureCallable(row);
    const slot = key(row);
    const releaseIdle = host.retain(id, row.version);
    const group = leases.get(slot) ?? new Set<() => void>();
    group.add(releaseIdle);
    leases.set(slot, group);
    return {
      async call(method: string, params: unknown, signal: AbortSignal, options?: CallOptions) {
        if (!group.has(releaseIdle)) throw extensionFailed("disabled");
        return callVersion(id, row.version, method, params, signal, options);
      },
      async release() {
        if (!group.delete(releaseIdle)) return;
        releaseIdle();
        if (!group.size) {
          leases.delete(slot);
          if (!lifecycle.signal.aborted && activeRow.get(id)?.version !== row.version) await drain(row);
        }
      },
    };
  }

  return {
    install, enable, disable, remove, update, rollback, confirmModified, acquire,
    list: () => installedRows.all().map(view),
    verify: (id: string) => verifyRow(required(id)),
    active: (id: string) => {
      const row = activeRow.get(id);
      return row ? view(row) : null;
    },
    async call(id: string, method: string, params: unknown, signal: AbortSignal, options?: CallOptions) {
      return callVersion(id, required(id).version, method, params, signal, options);
    },
    async shutdown() {
      lifecycle.abort();
      await queue;
    },
  };
}

export type ExtensionStore = ReturnType<typeof createExtensionStore>;
