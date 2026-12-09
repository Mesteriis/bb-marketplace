import { restore } from "../backup/snapshot.ts";
import type { ImportDatabase } from "../import.ts";

export type BackupTarget = {
  /** Stable opaque UUID and a public display label assigned by the trusted host. */
  id: string;
  label: string;
  db: ImportDatabase;
  /** A host readiness hint. The restore transaction checks the Ledger tables again. */
  occupied: boolean;
};

export interface BackupTargets {
  /** Resolve the separately selected target from host policy.
   * Each physical database has one stable profile ID. Return its open, initialized connection.
   */
  selected(): Promise<BackupTarget | null>;
  /** Look up the exact opaque UUID within the host's available targets. */
  find(id: string): Promise<BackupTarget | null>;
}

export function restoredSnapshot(db: ImportDatabase, id: string): unknown {
  if (!db.prepare("SELECT 1 FROM main.sqlite_schema WHERE type = 'table' AND name = 'ledger_backup_restore_receipt'").get()) {
    return null;
  }
  return db.prepare("SELECT snapshot_id FROM main.ledger_backup_restore_receipt WHERE profile_id = ?").get(id)?.snapshot_id ?? null;
}

/**
 * Restores a copy into a separate profile with its receipt. The receipt is inserted once, with the data (the restore's first
 * transaction); its later transactions (the first labels, the journal's move) commit as they are. A profile whose receipt
 * names another copy refuses. A failure is the owner's — unless this call wrote no receipt and the profile's receipt names
 * this very copy: a parallel restore of it completed, and this one is its success.
 */
export async function restoreWithReceipt(target: BackupTarget, snapshotId: string, snapshot: Parameters<typeof restore>[1]) {
  const { db, id } = target;
  let wrote = false;
  try {
    await restore({
      prepare: sql => db.prepare(sql),
      exec(sql) {
        // The accepted restore primitive owns the write transaction. Commit the receipt with the data, once.
        if (sql === "COMMIT" && !wrote) {
          db.exec(`CREATE TABLE IF NOT EXISTS main.ledger_backup_restore_receipt (
            singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
            profile_id TEXT NOT NULL, snapshot_id TEXT NOT NULL
          )`);
          const receipt = restoredSnapshot(db, id);
          if (receipt !== null && receipt !== snapshotId) throw new Error("Для восстановления нужен пустой профиль Ledger.");
          if (receipt === null) db.prepare("INSERT INTO main.ledger_backup_restore_receipt VALUES (1, ?, ?)").run(id, snapshotId);
          wrote = true;
        }
        return db.exec(sql);
      },
    }, snapshot);
  } catch (error) {
    if (!wrote && restoredSnapshot(db, id) === snapshotId) return;
    throw error;
  }
}
