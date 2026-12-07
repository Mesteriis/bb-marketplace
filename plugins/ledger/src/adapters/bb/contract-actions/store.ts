// Persistence of the quick actions: runs are rewritten whole; a package is a version and is never rewritten; the
// reviewer's verdicts are kept per item of a package.
import {
  packageRun, packageVerdict, storedPackage, type PackageRun, type PackageVerdict, type StoredPackage,
} from "../../../core/contract-review/package-run.ts";
import type { ImportDatabase } from "../import.ts";
import { actionJournalTable, actionPackagesTable, actionRunsTable, actionVerdictsTable, contractActionTablesDdl } from "./schema.ts";

function parsed<T>(schema: { safeParse(value: unknown): { success: true; data: T } | { success: false } }, body: unknown): T | null {
  try {
    const result = schema.safeParse(JSON.parse(String(body)));
    return result.success ? result.data : null;
  } catch {
    return null;
  }
}

export const openActionStatuses: ReadonlySet<PackageRun["status"]> = new Set(["queued", "preparing", "reviewing"]);
const open = [...openActionStatuses].map(status => `'${status}'`).join(", ");

export function openContractActionStore(db: ImportDatabase) {
  db.exec(contractActionTablesDdl);
  const now = () => new Date().toISOString();
  const runs = (sql: string, ...args: (string | number)[]) => db.prepare(sql).all(...args).flatMap(row => parsed(packageRun, row.body) ?? []);
  return {
    run(id: string): PackageRun | null {
      const row = db.prepare(`SELECT body FROM ${actionRunsTable} WHERE id=?`).get(id);
      return row ? parsed(packageRun, row.body) : null;
    },
    runs: (contractId: string, limit = 20) =>
      runs(`SELECT body FROM ${actionRunsTable} WHERE contract_id=? ORDER BY queued_at DESC, rowid DESC LIMIT ?`, contractId, limit),
    /** Runs not finished, oldest first. */
    open: () => runs(`SELECT body FROM ${actionRunsTable} WHERE json_extract(body, '$.status') IN (${open}) ORDER BY queued_at, rowid`),
    /** The latest package of each contract and action (a newer one replaces the older), its deadline today or ahead: the
     * reminders. */
    withDeadline: (from: string) => runs(`SELECT r.body FROM ${actionRunsTable} r
      WHERE json_extract(r.body, '$.status') IN ('reviewing', 'done') AND json_extract(r.body, '$.packageId') IS NOT NULL
        AND r.rowid = (SELECT l.rowid FROM ${actionRunsTable} l WHERE l.contract_id = r.contract_id
          AND json_extract(l.body, '$.form.kind') = json_extract(r.body, '$.form.kind')
          AND json_extract(l.body, '$.status') IN ('reviewing', 'done') AND json_extract(l.body, '$.packageId') IS NOT NULL
          ORDER BY l.queued_at DESC, l.rowid DESC LIMIT 1)
        AND json_extract(r.body, '$.deadlines.lastSendDay') >= ?
      ORDER BY json_extract(r.body, '$.deadlines.lastSendDay')`, from),
    /** The latest run with these inputs. */
    lastOfKey(key: string): PackageRun | null {
      const row = db.prepare(`SELECT body FROM ${actionRunsTable} WHERE key=? ORDER BY queued_at DESC, rowid DESC LIMIT 1`).get(key);
      return row ? parsed(packageRun, row.body) : null;
    },
    putRun(value: PackageRun) {
      db.prepare(`INSERT INTO ${actionRunsTable} (id, contract_id, key, queued_at, body) VALUES (?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET body=excluded.body`)
        .run(value.id, value.contractId, value.key, value.queuedAt, JSON.stringify(packageRun.parse(value)));
    },
    package(id: string): StoredPackage | null {
      const row = db.prepare(`SELECT body FROM ${actionPackagesTable} WHERE id=?`).get(id);
      return row ? parsed(storedPackage, row.body) : null;
    },
    nextVersion(contractId: string, kind: StoredPackage["kind"]) {
      return Number(db.prepare(`SELECT coalesce(max(version), 0) AS version FROM ${actionPackagesTable} WHERE contract_id=? AND kind=?`)
        .get(contractId, kind)?.version ?? 0) + 1;
    },
    putPackage(value: StoredPackage) {
      db.prepare(`INSERT INTO ${actionPackagesTable} (id, run_id, contract_id, kind, version, created_at, body) VALUES (?, ?, ?, ?, ?, ?, ?)`)
        .run(value.id, value.runId, value.contractId, value.kind, value.version, value.createdAt, JSON.stringify(storedPackage.parse(value)));
    },
    verdicts(packageId: string): PackageVerdict[] {
      return db.prepare(`SELECT body FROM ${actionVerdictsTable} WHERE package_id=? ORDER BY rowid`).all(packageId)
        .flatMap(row => parsed(packageVerdict, row.body) ?? []);
    },
    putVerdict(packageId: string, value: PackageVerdict) {
      db.prepare(`INSERT INTO ${actionVerdictsTable} (package_id, item_id, body) VALUES (?, ?, ?)
        ON CONFLICT(package_id, item_id) DO UPDATE SET body=excluded.body`).run(packageId, value.itemId, JSON.stringify(packageVerdict.parse(value)));
    },
    /** Actions with identifiers and counts only. */
    record(actor: string, action: string, detail: Record<string, string | number | boolean | null>) {
      db.prepare(`INSERT INTO ${actionJournalTable} (actor_id, at, action, detail) VALUES (?, ?, ?, ?)`).run(actor, now(), action, JSON.stringify(detail));
    },
    journal(): { action: string; detail: unknown }[] {
      return db.prepare(`SELECT action, detail FROM ${actionJournalTable} ORDER BY sequence`).all()
        .map(row => ({ action: String(row.action), detail: JSON.parse(String(row.detail)) as unknown }));
    },
  };
}

export type ContractActionStore = ReturnType<typeof openContractActionStore>;
