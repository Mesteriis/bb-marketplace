// CommentDraftStore on the plugin's SQLite database.
import type Database from "better-sqlite3";
import { COMMENT_DRAFT_STATES, type CommentDraft } from "../../core/jira-comments.ts";
import { commentContentHash } from "../../core/write-approval.ts";
import type { CommentDraftStore } from "../../core/ports.ts";

type DraftRow = { id: string; task_id: string; body: string; state: string; remote_id: string | null; created_at: string; submitted_at: string | null; hash: string; thread_id: string | null };

function toDraft(row: DraftRow): CommentDraft {
  const state = COMMENT_DRAFT_STATES.find((candidate) => candidate === row.state) ?? "unknown";
  return { id: row.id, taskId: row.task_id, body: row.body, state, remoteId: row.remote_id, createdAtIso: row.created_at, submittedAtIso: row.submitted_at, hash: row.hash === "" ? commentContentHash(row.task_id, row.body) : row.hash, threadId: row.thread_id };
}

export function createCommentDraftStore(db: Database.Database): CommentDraftStore {
  const upsert = db.prepare("INSERT INTO comment_drafts (id, task_id, body, state, remote_id, created_at, submitted_at, hash, thread_id) VALUES (@id, @taskId, @body, @state, @remoteId, @createdAtIso, @submittedAtIso, @hash, @threadId) ON CONFLICT(id) DO UPDATE SET state = excluded.state, remote_id = excluded.remote_id, submitted_at = excluded.submitted_at");
  const claim = db.prepare("UPDATE comment_drafts SET state = 'submitting' WHERE id = ? AND state IN ('pending', 'failed')");
  const finishSubmitted = db.prepare("UPDATE comment_drafts SET state = 'submitted', remote_id = ?, submitted_at = ? WHERE id = ?");
  const finishOther = db.prepare("UPDATE comment_drafts SET state = ? WHERE id = ?");
  return {
    saveDraft(draft) { upsert.run(draft); },
    getDraft(id) { const row = db.prepare("SELECT * FROM comment_drafts WHERE id = ?").get(id) as DraftRow | undefined; return row === undefined ? null : toDraft(row); },
    listDraftsByTask(taskId) { return (db.prepare("SELECT * FROM comment_drafts WHERE task_id = ? ORDER BY created_at, rowid").all(taskId) as DraftRow[]).map(toDraft); },
    claimDraft(id) { return claim.run(id).changes > 0; },
    finishDraft(id, state, remoteId, atIso) {
      if (state === "submitted") finishSubmitted.run(remoteId, atIso, id);
      else finishOther.run(state, id);
    },
    deleteDraft(id) { db.prepare("DELETE FROM comment_drafts WHERE id = ?").run(id); },
    recoverSubmittingDrafts() { return db.prepare("UPDATE comment_drafts SET state = 'unknown' WHERE state = 'submitting'").run().changes; },
  };
}
