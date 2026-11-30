import { createHash, randomBytes } from "node:crypto";
import type Database from "better-sqlite3";
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmdirSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { CommanderError } from "../../core/errors.ts";
import { isPackageVersion, negotiateApi } from "../../core/extension/api-version.ts";
import { ExtensionManifest } from "../../core/extension/manifest.ts";
import { ExtensionModified, InstalledExtensionSource, type ExtensionInspection, type ExtensionSource, type InstalledExtension } from "../../core/wire/rpc.ts";
import type { CallOptions, ExtensionHost, ExtensionRef } from "./extension-host.ts";
import { auditExtensionFiles, extensionFileStamps, ExtensionPlatformUnavailable, inspectExtensionPackage, stageExtensionPackage } from "./extension-install.ts";
import { extensionFailed } from "./extension-process.ts";
import { createExtensionRecovery } from "./extension-recovery.ts";
import { describeFileChanges, stagingDigest, type ExtensionFileRow } from "./extension-integrity.ts";

/** Time from successful inspection to the last moment an owner may claim its staged package. */
const INSPECTION_TTL_MS = 10 * 60 * 1000;
/** Bound the number of packages preparing or awaiting the owner. */
const INSPECTION_LIMIT = 4;
const INSPECTION_PREFIX = ".extensions-stage-inspect-";

type InstallInput = ExtensionSource | { token: string };
type StagingLease = { dir: string; pid: number; expires_at: number | null };
type InspectedLease = StagingLease & { expires_at: number; package_hash: string; source_json: string };

function tokenHash(token: string) {
  return createHash("sha256").update(token).digest("hex");
}

function inspectionDetails(manifest: ExtensionManifest, available: boolean) {
  return {
    manifest,
    permissions: manifest.permissions,
    contributes: manifest.contributes,
    platform: { platform: process.platform, arch: process.arch, available },
    apiCompatible: negotiateApi(manifest.api).ok,
  };
}

function processIsAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM means the process exists; an uncertain check must preserve its stage.
    return (error as NodeJS.ErrnoException).code !== "ESRCH";
  }
}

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
  modified_json: string | null;
};

type Inspection = ReturnType<typeof inspectExtensionPackage>;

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
export function createExtensionStore({ db, dataDir, host, recoveryClock, onRecoveryFailure, now = Date.now }: {
  db: Database.Database;
  now?: () => number;
  dataDir: string | null;
  host: ExtensionHost;
  recoveryClock?: Parameters<typeof createExtensionRecovery>[1];
  onRecoveryFailure?: Parameters<typeof createExtensionRecovery>[2];
}) {
  const root = dataDir === null ? null : resolve(dataDir, "extensions");
  const lifecycle = new AbortController();
  let expiryTimer: ReturnType<typeof setTimeout> | undefined;
  let queue = Promise.resolve();
  const pendingInspections = new Set<Promise<ExtensionInspection>>();
  const modifiedStamps = new Map<string, { json: string; stamps: Map<string, string> }>();
  const leases = new Map<string, Set<() => void>>();
  const drains = new Map<string, Promise<void>>();
  const invalidations = new Map<string, AbortController>();

  const installedRows = db.prepare<[], Row>("SELECT * FROM extensions ORDER BY id, active DESC, installed_at DESC, version");
  const providerRow = db.prepare<[string], Row>(`
    SELECT extensions.* FROM extensions, json_each(extensions.manifest_json, '$.contributes.providers') AS item
    WHERE active = 1 AND json_extract(item.value, '$.kind') = ?
  `);
  const rowsById = db.prepare<[string], Row>("SELECT * FROM extensions WHERE id = ?");
  const activeRow = db.prepare<[string], Row>("SELECT * FROM extensions WHERE id = ? AND active = 1");
  const versionRow = db.prepare<[string, string], Row>("SELECT * FROM extensions WHERE id = ? AND version = ?");
  const fileRows = db.prepare<[string, string], ExtensionFileRow>("SELECT path, kind, sha256, executable, stamp FROM extension_files WHERE id = ? AND version = ?");
  const insertFile = db.prepare("INSERT INTO extension_files (id, version, path, kind, sha256, executable, stamp) VALUES (?, ?, ?, ?, ?, ?, ?)");
  const clearFiles = db.prepare("DELETE FROM extension_files WHERE id = ? AND version = ?");
  const setState = db.prepare("UPDATE extensions SET state = ? WHERE id = ? AND version = ?");
  const saveModified = db.prepare("UPDATE extensions SET state = 'modified', modified_json = ? WHERE id = ? AND version = ?");
  const deactivate = db.prepare("UPDATE extensions SET active = 0 WHERE id = ? AND version = ?");
  const activate = db.prepare("UPDATE extensions SET active = 1, state = ?, previous_version = ? WHERE id = ? AND version = ?");
  const insert = db.prepare(`INSERT INTO extensions
    (id, version, dir, source, sha256_manifest, state, installed_at, active, previous_version, manifest_json)
    VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`);

  const stagingRows = db.prepare<[], StagingLease>("SELECT dir, pid, expires_at FROM extension_staging");
  const nextExpiry = db.prepare<[], { expires_at: number | null }>("SELECT MIN(expires_at) AS expires_at FROM extension_staging");
  const registerStaging = db.prepare("INSERT INTO extension_staging (dir, pid, started_at) VALUES (?, ?, ?)");
  const saveInspection = db.prepare(`UPDATE extension_staging SET expires_at = ?, token_hash = ?, package_hash = ?, source_json = ?
    WHERE dir = ?`);
  // A stage is preparing if it has the inspection prefix and no package hash.
  // A ready stage has a token. Claiming clears the token but retains the hash until cleanup.
  const unclaimedInspections = db.prepare<[string], StagingLease>(`SELECT dir, pid, expires_at FROM extension_staging
    WHERE token_hash IS NOT NULL OR (dir GLOB ? AND package_hash IS NULL) ORDER BY expires_at, rowid`);
  const inspectionByToken = db.prepare<[string], InspectedLease>("SELECT * FROM extension_staging WHERE token_hash = ?");
  const claimInspection = db.prepare(`UPDATE extension_staging SET pid = ?, started_at = ?, expires_at = NULL, token_hash = NULL,
    source_json = NULL WHERE dir = ?`);
  const forgetStaging = db.prepare("DELETE FROM extension_staging WHERE dir = ?");

  // The shared SQLite write reservation covers filesystem decisions as well as the catalog.
  // Reserve it before observing directories, so another process cannot promote an uncommitted version.
  const sweep = db.transaction(recoverPackageDirectories);
  const recovery = createExtensionRecovery(root ? () => {
    // This synchronous attempt must not wait inside SQLite on the server event loop.
    const timeout = db.pragma("busy_timeout", { simple: true }) as number;
    db.pragma("busy_timeout = 0");
    try {
      sweep.immediate(root);
      scheduleExpiry();
    } finally {
      db.pragma(`busy_timeout = ${timeout}`);
    }
  } : null, recoveryClock, onRecoveryFailure);

  function scheduleExpiry() {
    clearTimeout(expiryTimer);
    const expires = nextExpiry.get()!.expires_at;
    if (expires === null || lifecycle.signal.aborted) return;
    expiryTimer = setTimeout(() => recovery.refresh(), Math.max(0, expires - now()));
    expiryTimer.unref();
  }

  const createStaging = db.transaction((storage: string, prefix: ".extensions-stage-" | ".extensions-remove-" | typeof INSPECTION_PREFIX) => {
    const staging = mkdtempSync(join(realpathSync(dirname(storage)), prefix));
    try {
      registerStaging.run(basename(staging), process.pid, new Date(now()).toISOString());
      return staging;
    } catch (error) {
      rmSync(staging, { recursive: true, force: true });
      throw error;
    }
  });

  const cleanStaging = db.transaction((staging: string) => {
    rmSync(staging, { recursive: true, force: true });
    forgetStaging.run(basename(staging));
  });

  const reserveInspection = db.transaction((storage: string) => {
    const parent = realpathSync(dirname(storage));
    const time = now();
    const live: StagingLease[] = [];
    for (const lease of unclaimedInspections.all(INSPECTION_PREFIX + "*")) {
      const valid = lease.expires_at === null ? processIsAlive(lease.pid) : lease.expires_at > time;
      if (valid) live.push(lease);
      else cleanStaging(join(parent, lease.dir));
    }
    let count = live.length;
    for (const lease of live) {
      if (count < INSPECTION_LIMIT) break;
      if (lease.expires_at === null) continue;
      cleanStaging(join(parent, lease.dir));
      count--;
    }
    return count < INSPECTION_LIMIT ? createStaging(storage, INSPECTION_PREFIX) : null;
  });

  const retainInspection = db.transaction((staging: string, token: string, staged: Awaited<ReturnType<typeof stageExtensionPackage>>) => {
    assertProviderKinds(staged.manifest);
    if (versionRow.get(staged.manifest.id, staged.manifest.version)) {
      throw new CommanderError("already_exists", "Extension version is already installed");
    }
    saveInspection.run(now() + INSPECTION_TTL_MS, tokenHash(token), stagingDigest(staged.hashes),
      JSON.stringify(staged.source), basename(staging));
  });

  // The owner is a single principal per Commander store. Only the owner RPC can reach this claim.
  // Clear the lookup under the same SQLite write reservation used by recovery, before promotion.
  const takeInspection = db.transaction((storage: string, token: string) => {
    const lease = inspectionByToken.get(tokenHash(token));
    if (!lease) return null;
    const staging = join(realpathSync(dirname(storage)), lease.dir);
    if (lease.expires_at <= now()) {
      cleanStaging(staging);
      return null;
    }
    claimInspection.run(process.pid, new Date(now()).toISOString(), lease.dir);
    return { staging, lease };
  });

  function recoverPackageDirectories(storage: string) {
    const parent = realpathSync(dirname(storage));
    const live = new Set<string>();
    const time = now();
    for (const { dir, pid, expires_at } of stagingRows.all()) {
      // Unclaimed previews are valid until expiry. An in-flight stage is protected by its writer PID.
      if (expires_at === null ? processIsAlive(pid) : expires_at > time) live.add(dir);
      else forgetStaging.run(dir);
    }
    for (const name of readdirSync(parent)) {
      const staging = join(parent, name);
      if (live.has(name)) continue;
      if (name.startsWith(".extensions-stage-")) {
        rmSync(staging, { recursive: true, force: true });
      } else if (name.startsWith(".extensions-remove-")) {
        if (!lstatSync(staging, { throwIfNoEntry: false })?.isDirectory()) {
          rmSync(staging, { force: true });
          continue;
        }
        const marker = join(staging, "id");
        const stat = lstatSync(marker, { throwIfNoEntry: false });
        const saved = join(staging, "package");
        if (stat?.isFile() && stat.size <= 128 && lstatSync(saved, { throwIfNoEntry: false })?.isDirectory()) {
          const parsed = ExtensionManifest.shape.id.safeParse(readFileSync(marker, "utf8"));
          if (parsed.success && activeRow.get(parsed.data)) {
            const family = join(storage, parsed.data);
            if (directory(storage, true) && !lstatSync(family, { throwIfNoEntry: false })) renameSync(saved, family);
          }
        } else if (lstatSync(saved, { throwIfNoEntry: false })) {
          // Preserve a legacy quarantine without a marker for manual recovery.
          continue;
        }
        rmSync(staging, { recursive: true, force: true });
      }
    }
    if (!directory(storage)) return;
    for (const family of readdirSync(storage, { withFileTypes: true })) {
      if (!family.isDirectory() || !ExtensionManifest.shape.id.safeParse(family.name).success) continue;
      const path = join(storage, family.name);
      for (const version of readdirSync(path)) {
        if (isPackageVersion(version) && !versionRow.get(family.name, version)) {
          rmSync(join(path, version), { recursive: true, force: true });
        }
      }
      removeEmpty(path);
    }
  }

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

  function view(row: Row, checked = true): InstalledExtension {
    const runtime = checked ? host.state(row.id, row.version) : "stopped";
    const state = row.state === "enabled" && (runtime === "crashed" || runtime === "incompatible") ? runtime : row.state;
    const modified = state === "modified" && row.modified_json !== null
      ? ExtensionModified.safeParse(JSON.parse(row.modified_json)) : undefined;
    return {
      id: row.id, version: row.version, dir: versionDir(row.id, row.version),
      source: InstalledExtensionSource.parse(JSON.parse(row.source)), sha256Manifest: row.sha256_manifest,
      state,
      installedAt: row.installed_at, active: row.active === 1,
      manifest: ExtensionManifest.parse(JSON.parse(row.manifest_json)),
      ...(modified?.success && { modified: modified.data }),
    };
  }

  function mutate<T>(operation: () => T | Promise<T>): Promise<T> {
    const next = queue.then(() => {
      lifecycle.signal.throwIfAborted();
      recovery.requireReady();
      return operation();
    });
    queue = next.then(() => {}, () => {});
    return next;
  }

  const key = (row: Pick<Row, "id" | "version">) => row.id + "@" + row.version;

  function providerRevision(row: Row) {
    const hashes = fileRows.all(row.id, row.version).map(({ path, sha256, kind, executable }) => [path, sha256, kind, executable]);
    hashes.sort(([a], [b]) => String(a).localeCompare(String(b), "en"));
    return `${row.id}:${row.version}:${createHash("sha256").update(JSON.stringify(hashes)).digest("hex")}`;
  }

  function invalidate(row: Row) {
    const slot = key(row);
    invalidations.get(slot)?.abort();
    invalidations.delete(slot);
    const group = leases.get(slot);
    for (const release of group ?? []) release();
    group?.clear();
    leases.delete(slot);
  }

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

  function checkedVersionDir(row: Row): string {
    if (!directory(packageRoot()) || !directory(join(packageRoot(), row.id))) {
      throw new CommanderError("not_found", "Extension package directory is missing");
    }
    return versionDir(row.id, row.version);
  }

  function inspectInstalled(row: Row): Inspection {
    const inspected = inspectExtensionPackage(checkedVersionDir(row));
    if (inspected.manifest.id !== row.id || inspected.manifest.version !== row.version) {
      throw new CommanderError("invalid_name", "Installed extension id and version must stay the same");
    }
    return inspected;
  }

  const refreshStamps = db.transaction((row: Row, hashes: Inspection["hashes"], saved: ExtensionFileRow[]) => {
    const update = db.prepare("UPDATE extension_files SET stamp = ? WHERE id = ? AND version = ? AND path = ?");
    for (const entry of saved) {
      const stamp = hashes.get(entry.path)!.stamp;
      if (entry.stamp !== stamp) update.run(stamp, row.id, row.version, entry.path);
    }
  });

  function verifyRow(row: Row, full = true): "ok" | "modified" {
    const saved = fileRows.all(row.id, row.version);
    const slot = key(row);
    const previous = modifiedStamps.get(slot);
    if (!full) {
      try {
        const stamps = extensionFileStamps(checkedVersionDir(row));
        if (row.state === "modified") {
          if (previous?.json === row.modified_json && previous.stamps.size === stamps.size
            && [...previous.stamps].every(([path, stamp]) => stamp === stamps.get(path))) return "modified";
        } else if (saved.length === stamps.size && saved.every(({ path, stamp }) => stamp === stamps.get(path))) {
          modifiedStamps.delete(slot);
          return "ok";
        }
      } catch {
        // The full scan distinguishes a missing package from an incomplete check.
      }
    }
    let hashes: Inspection["hashes"] | undefined;
    let report: ExtensionModified;
    try {
      const dir = checkedVersionDir(row);
      hashes = directory(dir) ? auditExtensionFiles(dir) : new Map();
      report = describeFileChanges(row.id, row.version, saved, hashes);
    } catch (error) {
      if (error instanceof CommanderError && error.code === "not_found") {
        hashes = new Map();
        report = describeFileChanges(row.id, row.version, saved, hashes);
      } else {
        report = {
          status: "incomplete", reason: error instanceof CommanderError ? "unsafe_package" : "read_failed",
          files: [], remaining: 0,
        };
      }
    }

    if (report.status === "matches_after_change") {
      if (row.sha256_manifest !== hashes!.get("commander-extension.json")?.sha256) {
        report = { status: "incomplete", reason: "unsafe_package", files: [], remaining: 0 };
      } else if (row.state !== "modified") {
        refreshStamps(row, hashes!, saved);
        modifiedStamps.delete(slot);
        return "ok";
      }
    }
    persistReport(row, report, hashes);
    if (row.state !== "modified") {
      const affected = row.active ? rowsById.all(row.id) : [row];
      for (const version of affected) {
        invalidate(version);
        void drain(version);
      }
    }
    return "modified";
  }

  function persistReport(row: Row, report: ExtensionModified, hashes?: Inspection["hashes"]) {
    const json = JSON.stringify(report);
    if (row.modified_json !== json) saveModified.run(json, row.id, row.version);
    const slot = key(row);
    if (report.status !== "incomplete" && hashes) {
      modifiedStamps.set(slot, { json, stamps: new Map([...hashes].map(([path, { stamp }]) => [path, stamp])) });
    } else {
      modifiedStamps.delete(slot);
    }
  }

  function ensureCallable(row: Row, full = false) {
    recovery.requireReady();
    if (lifecycle.signal.aborted) throw extensionFailed("disabled");
    const active = !row.active ? activeRow.get(row.id) : row;
    if (active && !row.active && verifyRow(active, false) === "modified") throw extensionFailed("modified");
    if (verifyRow(row, full) === "modified") throw extensionFailed("modified");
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
    for (const [path, { kind, sha256, executable, stamp }] of hashes) {
      insertFile.run(id, version, path, kind, sha256, Number(executable), stamp);
    }
  }

  function inspect(source: ExtensionSource, signal: AbortSignal) {
    const pending = Promise.resolve().then(async (): Promise<ExtensionInspection> => {
      lifecycle.signal.throwIfAborted();
      recovery.requireReady();
      const storage = packageRoot();
      const abort = AbortSignal.any([signal, lifecycle.signal]);
      abort.throwIfAborted();
      let staging: string | undefined;
      let keep = false;
      let details: ReturnType<typeof inspectionDetails> | undefined;
      try {
        const reserved = reserveInspection.immediate(storage);
        if (!reserved) {
          throw new CommanderError("limit_exceeded",
            "Уже готовятся четыре проверки расширений. Повторите после завершения одной из них.",
            true, "too_many_extension_inspections");
        }
        staging = reserved;
        const staged = await stageExtensionPackage(source, staging, abort);
        abort.throwIfAborted();
        details = inspectionDetails(staged.manifest, true);
        const token = randomBytes(32).toString("hex");
        retainInspection.immediate(staging, token, staged);
        scheduleExpiry();
        keep = true;
        return { status: "ready", ...details, token };
      } catch (error) {
        abort.throwIfAborted();
        if (error instanceof ExtensionPlatformUnavailable) details = inspectionDetails(error.manifest, false);
        const refusal = error instanceof CommanderError ? error
          : missing(error) ? new CommanderError("not_found", "Extension package source was not found")
          : new CommanderError("internal", "Extension package could not be inspected");
        return { status: "refused", ...details, refusal: refusal.toShape() };
      } finally {
        if (staging && !keep) cleanStaging.immediate(staging);
      }
    });
    pendingInspections.add(pending);
    const settled = () => { pendingInspections.delete(pending); };
    void pending.then(settled, settled);
    return pending;
  }

  function readClaimedPackage(staging: string, lease: InspectedLease, signal: AbortSignal) {
    const dir = join(staging, "package");
    let inspected: Inspection;
    try {
      if (!directory(staging)) throw extensionFailed("modified");
      inspected = inspectExtensionPackage(dir, signal);
    } catch {
      signal.throwIfAborted();
      throw extensionFailed("modified");
    }
    if (stagingDigest(inspected.hashes) !== lease.package_hash) throw extensionFailed("modified");
    return { dir, source: InstalledExtensionSource.parse(JSON.parse(lease.source_json)), ...inspected };
  }

  async function publish(input: InstallInput, signal: AbortSignal, updateId?: string) {
    const storage = packageRoot();
    const abort = AbortSignal.any([signal, lifecycle.signal]);
    abort.throwIfAborted();
    const claimed = "token" in input ? takeInspection.immediate(storage, input.token) : null;
    if ("token" in input && !claimed) throw new CommanderError("not_found", "Extension inspection is expired or unavailable");
    const staging = claimed?.staging ?? createStaging.immediate(storage, ".extensions-stage-");
    try {
      const fromSource = "token" in input ? null : await stageExtensionPackage(input, staging, abort);
      const published = db.transaction(() => {
        abort.throwIfAborted();
        const staged = claimed ? readClaimedPackage(staging, claimed.lease, abort) : fromSource!;
        const { manifest, hashes, manifestSha256 } = staged;
        const { id, version } = manifest;
        const dest = versionDir(id, version);
        const family = join(storage, id);
        const previous = updateId === undefined ? undefined : required(updateId);
        if (updateId !== undefined && updateId !== id) {
          throw new CommanderError("invalid_name", "Update package id differs from installed extension");
        }
        if (previous ? versionRow.get(id, version) : activeRow.get(id)) {
          throw new CommanderError("already_exists", `Extension ${id} is already installed`);
        }
        assertProviderKinds(manifest);
        const previousIntegrity = previous && verifyRow(previous);
        const state = !negotiateApi(manifest.api).ok ? "incompatible"
          : previousIntegrity === "ok" && previous?.state === "enabled" ? "enabled" : "disabled";

        let promoted = false;
        try {
          directory(storage, true);
          directory(family, true);
          if (lstatSync(dest, { throwIfNoEntry: false })) {
            throw new CommanderError("already_exists", `Extension ${id} version directory already exists`);
          }
          renameSync(staged.dir, dest);
          promoted = true;
          if (previous) deactivate.run(id, previous.version);
          insert.run(id, version, dest, JSON.stringify(staged.source), manifestSha256, state,
            new Date().toISOString(), previous?.version ?? null, JSON.stringify(manifest));
          saveHashes(id, version, hashes);
          return { previous, installed: view(required(id)) };
        } catch (error) {
          if (promoted) rmSync(dest, { recursive: true, force: true });
          removeEmpty(family);
          removeEmpty(storage);
          throw error;
        }
      }).immediate();
      if (published.previous) retire(published.previous);
      return published.installed;
    } finally {
      cleanStaging.immediate(staging);
    }
  }

  const install = (input: InstallInput, signal: AbortSignal) => mutate(() => publish(input, signal));
  const update = (id: string, input: InstallInput, signal = lifecycle.signal) => mutate(() => {
    required(id);
    return publish(input, signal, id);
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
    for (const row of rows) invalidate(row);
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
      const staging = createStaging.immediate(storage, ".extensions-remove-");
      const removed = join(staging, "package");
      try {
        writeFileSync(join(staging, "id"), id, { flag: "wx", mode: 0o600 });
        db.transaction(() => {
          let moved = false;
          try {
            if (directory(storage) && lstatSync(family, { throwIfNoEntry: false })) {
              renameSync(family, removed);
              moved = true;
            }
            db.prepare("DELETE FROM extension_files WHERE id = ?").run(id);
            db.prepare("DELETE FROM extensions WHERE id = ?").run(id);
          } catch (error) {
            if (moved) renameSync(removed, family);
            throw error;
          }
        }).immediate();
      } catch (error) {
        // Keep a quarantine if the filesystem move cannot be restored under the lock.
        if (!lstatSync(removed, { throwIfNoEntry: false })) cleanStaging.immediate(staging);
        throw error;
      }
      for (const row of rows) {
        const slot = key(row);
        modifiedStamps.delete(slot);
        if (host.reset(row.id, row.version)) drains.delete(slot);
      }
      cleanStaging.immediate(staging);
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

  function confirmModified(id: string, reviewDigest: string) {
    return mutate(async () => {
      const changed = () => extensionFailed("modified", "Пакет изменился после показа");
      const row = required(id);
      if (row.state !== "modified" && verifyRow(row) !== "modified") throw changed();
      await drain(row);
      const result = db.transaction(() => {
        const current = required(id);
        if (current.version !== row.version || current.state !== "modified") return null;
        verifyRow(current);
        const checked = required(id);
        const matchesReview = (row: Row) => {
          const report = ExtensionModified.parse(JSON.parse(row.modified_json!));
          return report.status !== "incomplete" && report.reviewDigest === reviewDigest;
        };
        if (!matchesReview(checked)) return null;

        let inspected: Inspection;
        try {
          inspected = inspectInstalled(current);
        } catch (error) {
          // Persist a check of the current files even if strict package validation fails.
          verifyRow(checked);
          return matchesReview(required(id)) ? { error } : null;
        }
        // Use the hashes from strict validation when replacing the baseline.
        const checkedPackage = describeFileChanges(id, current.version, fileRows.all(id, current.version), inspected.hashes);
        if (checkedPackage.reviewDigest !== reviewDigest) {
          persistReport(checked, checkedPackage, inspected.hashes);
          return null;
        }

        assertProviderKinds(inspected.manifest);
        const state = negotiateApi(inspected.manifest.api).ok ? "disabled" : "incompatible";
        clearFiles.run(id, current.version);
        saveHashes(id, current.version, inspected.hashes);
        db.prepare("UPDATE extensions SET sha256_manifest = ?, manifest_json = ?, state = ?, modified_json = NULL WHERE id = ? AND version = ?")
          .run(inspected.manifestSha256, JSON.stringify(inspected.manifest), state, id, current.version);
        modifiedStamps.delete(key(current));
        return { installed: view(required(id)) };
      }).immediate();
      if (!result) throw changed();
      if ("error" in result) throw result.error;
      return result.installed;
    });
  }

  async function callVersion(id: string, version: string, method: string, params: unknown, signal: AbortSignal, options?: CallOptions, authorize?: () => Row) {
    const current = () => {
      if (authorize) return authorize();
      const row = versionRow.get(id, version);
      if (!row || !row.active) throw extensionFailed("disabled");
      ensureCallable(row);
      return row;
    };
    const row = current();
    const slot = key(row);
    let invalidation = invalidations.get(slot);
    if (!invalidation) {
      invalidation = new AbortController();
      invalidations.set(slot, invalidation);
    }
    const ref: ExtensionRef = {
      ...view(row), providerRevision: providerRevision(row),
      verifyBeforeSpawn() { ensureCallable(current(), true); },
    };
    const serve = options?.serve;
    const secret = serve?.secret;
    const guarded = secret ? { ...options, serve: { ...serve, async secret(...args: Parameters<typeof secret>) {
      current();
      const bytes = await secret(...args);
      try { current(); return bytes; }
      catch (error) { bytes.fill(0); throw error; }
    } } } : options;
    try {
      const result = await host.call(ref, method, params, AbortSignal.any([signal, invalidation.signal]), guarded);
      current();
      return result;
    } catch (error) {
      current();
      throw error;
    }
  }

  /** Hold a version for a multi-call viewer or job. All calls still check integrity and enablement. */
  function acquire(id: string, expectedRevision?: string, lifetime?: "call" | "job") {
    recovery.requireReady();
    const row = required(id);
    ensureCallable(row);
    if (expectedRevision !== undefined && providerRevision(row) !== expectedRevision) throw extensionFailed("disabled");
    const slot = key(row);
    const releaseIdle = host.retain(id, row.version, lifetime === "call"
      ? { callRevision: expectedRevision ?? providerRevision(row) } : undefined);
    const group = leases.get(slot) ?? new Set<() => void>();
    group.add(releaseIdle);
    leases.set(slot, group);
    return {
      async call(method: string, params: unknown, signal: AbortSignal, options?: CallOptions) {
        const authorize = () => {
          const current = versionRow.get(id, row.version);
          if (!current) throw extensionFailed("disabled");
          ensureCallable(current);
          if (!group.has(releaseIdle)) throw extensionFailed("disabled");
          if (expectedRevision !== undefined && providerRevision(current) !== expectedRevision) throw extensionFailed("disabled");
          return current;
        };
        return callVersion(id, row.version, method, params, signal, options, authorize);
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
    inspect, install, enable, disable, remove, update, rollback, confirmModified, acquire, callVersion,
    provider(kind: string) {
      const row = providerRow.get(kind);
      if (!row || recovery.status().status !== "ready") return null;
      const current = verifyRow(row, false) === "modified" ? versionRow.get(row.id, row.version) ?? row : row;
      return { ...view(current), providerRevision: providerRevision(current) };
    },
    list() {
      const checked = recovery.status().status === "ready";
      return installedRows.all().flatMap((row) => {
        const modified = checked && verifyRow(row, false) === "modified";
        const current = modified ? versionRow.get(row.id, row.version) : row;
        return current ? [view(current, checked)] : [];
      });
    },
    recoveryStatus: recovery.status,
    retryRecovery: recovery.retry,
    verify(id: string) {
      recovery.requireReady();
      return verifyRow(required(id));
    },
    active: (id: string) => {
      const row = activeRow.get(id);
      return row ? view(row) : null;
    },
    async call(id: string, method: string, params: unknown, signal: AbortSignal, options?: CallOptions) {
      recovery.requireReady();
      return callVersion(id, required(id).version, method, params, signal, options);
    },
    async shutdown() {
      lifecycle.abort();
      recovery.stop();
      clearTimeout(expiryTimer);
      await Promise.all([queue, Promise.allSettled(pendingInspections)]);
    },
  };
}

export type ExtensionStore = ReturnType<typeof createExtensionStore>;
