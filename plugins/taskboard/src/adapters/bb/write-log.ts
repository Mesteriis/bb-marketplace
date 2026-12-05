// WriteLog on the plugin's SQLite database: append-only, hashes and lengths only.
import type Database from "better-sqlite3";
import type { WriteLog } from "../../core/ports.ts";
import { WRITE_KINDS, WRITE_OUTCOMES, WRITE_PATHS, type WriteLogEntry } from "../../core/write-approval.ts";

type Row = { id: string; at: string; task_id: string; kind: string; draft_id: string; content_hash: string; length: number; outcome: string; path: string; remote_id: string | null };

function toEntry(row: Row): WriteLogEntry {
  return {
    id: row.id, atIso: row.at, taskId: row.task_id,
    kind: WRITE_KINDS.find((kind) => kind === row.kind) ?? WRITE_KINDS[0],
    draftId: row.draft_id, contentHash: row.content_hash, length: row.length,
    outcome: WRITE_OUTCOMES.find((outcome) => outcome === row.outcome) ?? "unknown",
    path: WRITE_PATHS.find((path) => path === row.path) ?? "panel_or_rpc",
    remoteId: row.remote_id,
  };
}

export function createWriteLog(db: Database.Database): WriteLog {
  const insert = db.prepare("INSERT INTO write_log (id, at, task_id, kind, draft_id, content_hash, length, outcome, path, remote_id) VALUES (@id, @atIso, @taskId, @kind, @draftId, @contentHash, @length, @outcome, @path, @remoteId)");
  return {
    add(entry) { insert.run(entry); },
    listByTask(taskId) { return (db.prepare("SELECT * FROM write_log WHERE task_id = ? ORDER BY at, rowid").all(taskId) as Row[]).map(toEntry); },
  };
}
