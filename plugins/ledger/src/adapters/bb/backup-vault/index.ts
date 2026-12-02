import { createSecretKey } from "node:crypto";
import { isAbsolute } from "node:path";
import { CONTAINER_OVERHEAD, seal, unseal } from "./container.ts";
import { BackupVaultError } from "./errors.ts";
import { localGit } from "./local-git.ts";

export { BackupVaultError } from "./errors.ts";

const MAX_PACKAGE_BYTES = 64 * 1024 * 1024;
const SNAPSHOT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

type SnapshotPackage = Uint8Array | AsyncIterable<Uint8Array>;

export interface BackupVault {
  /**
   * Retry with the same UUID v4 and package bytes after interrupted publication.
   * For async input, pass the same signal to the producer to interrupt a pending read.
   */
  write(snapshotId: string, snapshot: SnapshotPackage, key: Uint8Array, signal?: AbortSignal): Promise<string>;
  /** Returns a complete authenticated package. No plaintext is emitted during authentication. */
  restore(snapshotId: string, key: Uint8Array, signal?: AbortSignal): Promise<Uint8Array>;
}

function snapshotRef(id: string): string {
  if (id.length !== 36 || !SNAPSHOT_ID.test(id)) {
    throw new BackupVaultError("invalid-id", "Expected a lowercase UUID v4 backup ID");
  }
  return `refs/ledger-backups/${id}`;
}

function secretKey(bytes: Uint8Array) {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength !== 32) {
    throw new BackupVaultError("invalid-key", "Expected a 32-byte backup key");
  }
  return createSecretKey(bytes);
}

async function collect(snapshot: SnapshotPackage, max: number, signal?: AbortSignal): Promise<Buffer> {
  signal?.throwIfAborted();
  if (snapshot instanceof Uint8Array) {
    checkSize(snapshot.byteLength, max);
    return Buffer.from(snapshot);
  }

  let buffer = Buffer.alloc(0);
  let size = 0;
  try {
    for await (const chunk of snapshot) {
      signal?.throwIfAborted();
      if (!(chunk instanceof Uint8Array)) {
        throw new BackupVaultError("format", "Expected binary backup data");
      }
      const nextSize = size + chunk.byteLength;
      checkSize(nextSize, max);
      if (nextSize > buffer.length) {
        const grown = Buffer.alloc(Math.min(max, Math.max(4096, buffer.length * 2, nextSize)));
        buffer.copy(grown, 0, 0, size);
        buffer.fill(0);
        buffer = grown;
      }
      buffer.set(chunk, size);
      size = nextSize;
    }
    signal?.throwIfAborted();
    return buffer.subarray(0, size);
  } catch (error) {
    buffer.fill(0);
    throw error;
  }
}

function checkSize(size: number, max: number): void {
  if (size > max) {
    throw new BackupVaultError("size", "Backup package exceeds the configured size limit");
  }
}

/** Opens an existing bare repository. Snapshot refs can be transferred by ordinary local Git. */
export function createBackupVault({
  gitDir,
  maxPackageBytes = MAX_PACKAGE_BYTES,
}: {
  gitDir: string;
  maxPackageBytes?: number;
}): BackupVault {
  if (!isAbsolute(gitDir) || !Number.isSafeInteger(maxPackageBytes) ||
      maxPackageBytes < 1 || maxPackageBytes > MAX_PACKAGE_BYTES) {
    throw new BackupVaultError("configuration", "Expected an absolute Git path and a backup limit between 1 byte and 64 MiB");
  }
  const maxContainer = maxPackageBytes + CONTAINER_OVERHEAD;

  return {
    async write(id, snapshot, keyBytes, signal) {
      const ref = snapshotRef(id);
      const key = secretKey(keyBytes);
      const git = localGit(gitDir, signal);
      const bytes = await collect(snapshot, maxPackageBytes, signal);
      try {
        await git.checkBare();
        const matchExisting = async (commit: string) => {
          const existing = unseal(await git.readContainer(commit, maxContainer), key, id);
          try {
            if (!existing.equals(bytes)) {
              throw new BackupVaultError("conflict", "Backup ID already holds a different package");
            }
            return commit;
          } finally {
            existing.fill(0);
          }
        };
        const existing = await git.readRef(ref);
        if (existing) return await matchExisting(existing);

        const commit = await git.createCommit(seal(bytes, key, id));
        try {
          await git.publish(ref, commit);
          return commit;
        } catch (error) {
          signal?.throwIfAborted();
          const winner = await git.readRef(ref);
          if (!winner) throw error;
          return await matchExisting(winner);
        }
      } finally {
        bytes.fill(0);
      }
    },
    async restore(id, keyBytes, signal) {
      const ref = snapshotRef(id);
      const key = secretKey(keyBytes);
      const git = localGit(gitDir, signal);
      await git.checkBare();
      const commit = await git.readRef(ref);
      if (!commit) throw new BackupVaultError("not-found", "Backup was not found");
      return unseal(await git.readContainer(commit, maxContainer), key, id);
    },
  };
}
