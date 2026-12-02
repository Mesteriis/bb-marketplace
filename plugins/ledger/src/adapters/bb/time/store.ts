import { z } from "zod";
import type { ImportDatabase } from "../import.ts";
import { registryTransaction } from "../registry/migration.ts";
import { migrateMeetingTables } from "../meetings/store.ts";
import { entry, target } from "../../../core/time/contract.ts";
import type { Entry, Target, Window } from "../../../core/time/contract.ts";

const importedRow = z.object({
  instance: z.string(), remote_id: z.string(), issue_key: z.string().nullable(),
  day: z.iso.date().nullable(), seconds: z.number().int().positive().nullable(),
  started_at: z.number().nullable(), updated_at: z.number(), deleted: z.number(),
});

export function migrateTimeAssignments(db: ImportDatabase) {
  const columns = db.prepare("SELECT name FROM pragma_table_info('ledger_time_assignments', 'main')").all();
  if (columns.length && !columns.some(row => row.name === "contract_id")) {
    db.exec("ALTER TABLE main.ledger_time_assignments ADD COLUMN contract_id TEXT");
  }
}

export function createTimeStore(db: ImportDatabase) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS ledger_time_entries (
      id TEXT PRIMARY KEY NOT NULL, state TEXT NOT NULL, meeting_id TEXT UNIQUE,
      instance TEXT, remote_id TEXT, payload TEXT NOT NULL, UNIQUE(instance, remote_id)
    ) STRICT;
    CREATE UNIQUE INDEX IF NOT EXISTS ledger_time_running ON ledger_time_entries(state) WHERE state='running';
    CREATE TABLE IF NOT EXISTS ledger_time_assignments (
      instance TEXT NOT NULL, remote_id TEXT NOT NULL, task_id TEXT NOT NULL, project_id TEXT NOT NULL,
      PRIMARY KEY (instance, remote_id)
    ) STRICT;
  `);
  registryTransaction(db, () => migrateTimeAssignments(db));
  migrateMeetingTables(db);
  const select = db.prepare("SELECT payload FROM ledger_time_entries WHERE id=?");
  const selectMeeting = db.prepare("SELECT payload FROM ledger_time_entries WHERE meeting_id=?");
  const selectRemote = db.prepare("SELECT payload FROM ledger_time_entries WHERE instance=? AND remote_id=?");
  const all = db.prepare("SELECT payload FROM ledger_time_entries");
  const running = db.prepare("SELECT id FROM ledger_time_entries WHERE state='running'");
  const insert = db.prepare("INSERT INTO ledger_time_entries VALUES (?, ?, ?, ?, ?, ?)");
  const update = db.prepare("UPDATE ledger_time_entries SET state=?, remote_id=?, payload=? WHERE id=? AND state=? RETURNING id");
  const importedTable = db.prepare("SELECT 1 FROM sqlite_schema WHERE name='imported_worklogs' AND type='table'");
  const getAssignment = db.prepare("SELECT task_id, project_id, contract_id FROM ledger_time_assignments WHERE instance=? AND remote_id=?");
  const assign = db.prepare(`
    INSERT INTO ledger_time_assignments (instance, remote_id, task_id, project_id, contract_id) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(instance, remote_id) DO UPDATE SET
      task_id=excluded.task_id, project_id=excluded.project_id, contract_id=excluded.contract_id
  `);
  const read = (row: Record<string, unknown> | undefined) => row ? entry.parse(JSON.parse(String(row.payload))) : undefined;

  return {
    get: (id: string) => read(select.get(id)),
    meeting: (id: string) => read(selectMeeting.get(id)),
    remote: (instance: string, remoteId: string) => read(selectRemote.get(instance, remoteId)),
    all: () => all.all().map(row => entry.parse(JSON.parse(String(row.payload)))),
    running: () => Boolean(running.get()),
    insert(value: Entry) {
      insert.run(value.id, value.state, value.sourceId, value.target.jira?.instance ?? null, value.remoteId, JSON.stringify(value));
    },
    update(value: Entry, previous: Entry["state"]) {
      return Boolean(update.get(value.state, value.remoteId, JSON.stringify(value), value.id, previous));
    },
    imported({ from, through }: Window) {
      if (!importedTable.get()) return [];
      return db.prepare(`
        SELECT instance, remote_id, issue_key, day, seconds, started_at, updated_at, deleted
        FROM imported_worklogs
        WHERE deleted=1 OR day BETWEEN date(?, '-1 day') AND date(?, '+1 day')
      `).all(from, through).map(row => importedRow.parse(row));
    },
    assignment(instance: string, remoteId: string) {
      const row = getAssignment.get(instance, remoteId);
      return row && {
        taskId: target.shape.taskId.parse(row.task_id),
        projectId: target.shape.projectId.parse(row.project_id),
        contractId: target.shape.contractId.nullable().parse(row.contract_id),
      };
    },
    assign(instance: string, remoteId: string, value: Target) {
      assign.run(instance, remoteId, value.taskId, value.projectId, value.contractId);
    },
  };
}

export type TimeStore = ReturnType<typeof createTimeStore>;
