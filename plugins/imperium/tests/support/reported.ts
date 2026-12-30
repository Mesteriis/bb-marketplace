// Записи отчёта исполнителя, как их пишет `result.report`: у задачи без попытки заводится нынешняя.
import type { Tx } from "../../src/core/storage/unit-of-work.ts";

export function reported(tx: Tx, taskId: string, result: string, summary: string | null, seq: number): void {
  const attemptId = `att-${taskId}`;
  tx.run("INSERT OR IGNORE INTO execution_attempt (id, task_id, assignment_id, attempt_no, node_id, fence_epoch, fence_attempt, execution_state, created_at, updated_at, created_by) VALUES (?, ?, 'as', 1, 'n1', 0, 1, 'running', 1, 1, 'seed')", [attemptId, taskId]);
  tx.run("UPDATE task SET current_attempt_id = ? WHERE id = ?", [attemptId, taskId]);
  tx.run("INSERT INTO event (id, origin_node_id, origin_seq, source_ts, received_ts, confidence, action, entity_refs_json, result, payload_json, created_at, updated_at, created_by) VALUES (?, 'n1', ?, ?, ?, 'observed', 'result.report', '[]', 'ok', ?, ?, ?, 'seed')",
    [`r-${taskId}-${seq}`, 900_000 + seq, seq, seq, JSON.stringify({ task_id: taskId, attempt_id: attemptId, result, summary }), seq, seq]);
}
