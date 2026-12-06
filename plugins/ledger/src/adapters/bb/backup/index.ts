import { randomUUID } from "node:crypto";
import type { BackupPreview, BackupStatus } from "../../../core/backup/model.ts";
import { id, type Actor } from "../../../core/registry/model.ts";
import { BackupVaultError, createBackupVault } from "../backup-vault/index.ts";
import type { ImportDatabase } from "../import.ts";
import { capture, decode, preview, restore, SnapshotSizeError } from "./snapshot.ts";

type Destination = {
  // The trusted host binds this capability to the explicitly configured, verified private destination.
  send(snapshotId: string, commit: string, signal: AbortSignal): Promise<void>;
};

function requireOwner(actor: Actor | null) {
  if (actor?.role !== "owner" || !id.safeParse(actor.id).success) {
    throw new Error("Для резервирования Ledger нужны права владельца.");
  }
}

export function createLedgerBackup({
  db,
  gitDir,
  maxPackageBytes = 64 * 1024 * 1024,
  readKey,
  privateDestination,
}: {
  db: ImportDatabase;
  gitDir: string;
  maxPackageBytes?: number;
  readKey(): Uint8Array | null | Promise<Uint8Array | null>;
  privateDestination?(): Promise<Destination | null>;
}) {
  const vault = createBackupVault({ gitDir, maxPackageBytes });
  const lifetime = new AbortController();
  const { signal } = lifetime;
  let status: BackupStatus = { state: "idle" };
  let timer: ReturnType<typeof setInterval> | undefined;
  let pending: { snapshotId: string; bytes: Buffer; notes?: string[] } | undefined;
  let busy: Promise<BackupStatus> | undefined;

  function clearPending() {
    pending?.bytes.fill(0);
    pending = undefined;
  }

  async function key() {
    const value = await readKey();
    signal.throwIfAborted();
    if (!(value instanceof Uint8Array) || value.length !== 32) throw new Error("Недоступен ключ резервной копии Ledger.");
    return Buffer.from(value);
  }

  async function write(snapshotId: string): Promise<BackupStatus> {
    let code: Extract<BackupStatus, { state: "failed" }>["code"] = "snapshot";
    let secret: Buffer | undefined;
    try {
      const left: string[] = [];
      pending ??= { snapshotId, bytes: capture(db, new Date().toISOString(), maxPackageBytes, note => left.push(note)), notes: left };
      code = "key";
      secret = await key();
      code = "vault";
      const commit = await vault.write(snapshotId, pending.bytes, secret, signal);
      const notes = pending.notes ?? [];
      clearPending();
      return status = { state: "saved", snapshotId, commit, ...notes.length ? { notes } : {} };
    } catch (error) {
      if (error instanceof SnapshotSizeError || (error instanceof BackupVaultError && error.code === "size")) code = "size";
      if (signal.aborted || code === "size" || (error instanceof BackupVaultError && error.code === "conflict")) clearPending();
      return status = { state: "failed", snapshotId, code, retry: pending !== undefined };
    } finally {
      secret?.fill(0);
    }
  }

  function run(retry: boolean) {
    signal.throwIfAborted();
    if (busy) return busy;
    if (retry && !pending) throw new Error("Нет снимка для повтора.");
    if (!retry && pending) return Promise.resolve(status);
    const snapshotId = pending?.snapshotId ?? randomUUID();
    status = { state: "running", snapshotId };
    busy = write(snapshotId).finally(() => { busy = undefined; });
    return busy;
  }

  async function read<T>(snapshotId: string, use: (snapshot: ReturnType<typeof decode>, size: number) => T) {
    signal.throwIfAborted();
    const secret = await key();
    try {
      const bytes = await vault.restore(snapshotId, secret, signal);
      try {
        signal.throwIfAborted();
        return use(decode(bytes), bytes.byteLength);
      } finally {
        bytes.fill(0);
      }
    } finally {
      secret.fill(0);
    }
  }

  return {
    status(actor: Actor | null): BackupStatus {
      requireOwner(actor);
      return { ...status };
    },
    async save(actor: Actor | null) {
      requireOwner(actor);
      return { ...await run(false) };
    },
    async retry(actor: Actor | null) {
      requireOwner(actor);
      return { ...await run(true) };
    },
    /** The owning BB lifecycle reapplies the persisted interval and calls close on unload. */
    schedule(actor: Actor | null, intervalMs: number | null) {
      requireOwner(actor);
      signal.throwIfAborted();
      if (intervalMs !== null && (!Number.isSafeInteger(intervalMs) || intervalMs < 60_000 || intervalMs > 2_147_483_647)) {
        throw new Error("Интервал резервирования должен быть от одной минуты до 24,8 суток.");
      }
      clearInterval(timer);
      timer = intervalMs === null ? undefined : setInterval(() => {
        void run(pending !== undefined).catch(() => { /* The owning lifecycle may already be closing. */ });
      }, intervalMs).unref();
    },
    async preview(actor: Actor | null, snapshotId: string): Promise<BackupPreview> {
      requireOwner(actor);
      return read(snapshotId, (snapshot, bytes) =>
        ({ snapshotId, capturedAt: snapshot.capturedAt, bytes, counts: preview(db, snapshot) }));
    },
    async restore(actor: Actor | null, snapshotId: string): Promise<void> {
      requireOwner(actor);
      await read(snapshotId, snapshot => restore(db, snapshot));
    },
    async sync(actor: Actor | null, snapshotId: string) {
      requireOwner(actor);
      signal.throwIfAborted();
      if (status.state !== "saved" || status.snapshotId !== snapshotId) {
        throw new Error("Для синхронизации нужен завершённый локальный снимок Ledger.");
      }
      const { commit } = status;
      const destination = await privateDestination?.();
      signal.throwIfAborted();
      if (!destination) throw new Error("Приватное назначение резервной копии не подтверждено.");
      await destination.send(snapshotId, commit, signal);
    },
    close() {
      lifetime.abort();
      clearInterval(timer);
      clearPending();
    },
  };
}
