// HumanStepStore on the plugin's SQLite database.
import type Database from "better-sqlite3";
import type { HumanStep } from "../../core/human-steps.ts";
import type { HumanStepStore } from "../../core/ports.ts";

type Row = { task_id: string; thread_id: string; instruction: string; state: string; note: string | null; requested_at: string; done_at: string | null; notified: number };

function toStep(row: Row): HumanStep {
  return { taskId: row.task_id, threadId: row.thread_id, instruction: row.instruction, state: row.state === "done" ? "done" : "waiting", note: row.note, requestedAtIso: row.requested_at, doneAtIso: row.done_at, notified: row.notified === 1 };
}

export function createHumanStepStore(db: Database.Database): HumanStepStore {
  const upsert = db.prepare("INSERT INTO human_steps (task_id, thread_id, instruction, state, note, requested_at, done_at, notified) VALUES (@taskId, @threadId, @instruction, @state, @note, @requestedAtIso, @doneAtIso, @notified) ON CONFLICT(task_id) DO NOTHING");
  const claim = db.prepare("UPDATE human_steps SET state = 'done', done_at = ?, note = ? WHERE task_id = ? AND state = 'waiting'");
  return {
    save(step) { upsert.run({ ...step, notified: step.notified ? 1 : 0 }); },
    get(taskId) { const row = db.prepare("SELECT * FROM human_steps WHERE task_id = ?").get(taskId) as Row | undefined; return row === undefined ? null : toStep(row); },
    countWaitingByThread(threadId) { return (db.prepare("SELECT COUNT(*) AS n FROM human_steps h JOIN tasks t ON t.id = h.task_id WHERE h.thread_id = ? AND h.state = 'waiting'").get(threadId) as { n: number }).n; },
    claimDone(taskId, atIso, note) { return claim.run(atIso, note, taskId).changes > 0; },
    setNotified(taskId) { db.prepare("UPDATE human_steps SET notified = 1 WHERE task_id = ?").run(taskId); },
  };
}
