// Одна и та же связь для свидетельства отмены, основания доработки и авторства.
import type { SqlReader } from "../../storage/sql-port.ts";

export const EXECUTION_JOINS = `
  LEFT JOIN assignment a ON a.id = task.current_assignment_id AND a.task_id = task.id
  LEFT JOIN execution_attempt e ON e.id = task.current_attempt_id AND e.task_id = task.id
  LEFT JOIN assignment owner ON owner.id = e.assignment_id AND owner.task_id = task.id`;

export const EXECUTION_VALID = `
  (task.current_assignment_id IS NULL OR a.id IS NOT NULL)
  AND (task.current_attempt_id IS NULL OR (owner.id IS NOT NULL
    AND (task.current_assignment_id IS NULL OR a.id = e.assignment_id)))`;

interface Pointers {
  id: string;
  current_assignment_id: string | null;
  current_attempt_id: string | null;
}

interface Links {
  assignment?: { id: string; assignee_node_id: string; assignee_host_id: string | null; epoch: number; state: string };
  attempt: { state: string; assignment_id: string; node_id: string; host_id: string | null; fence_epoch: number; fence_attempt: number } | null;
}

/**
 * P3B-04f, чтение для пересчёта при снятии паузы. Текущая попытка вправе принадлежать прежнему назначению той же задачи
 * (переназначение до новой попытки, data-schema §0a.7 №3 и №7). Разрыв — нет строки назначения или попытки либо она чужой задачи.
 */
export function readRecomputeLinks(reader: SqlReader, task: Pointers) {
  const row = reader.get<{ state: string | null; assignment_id: string | null; node_id: string | null }>(`
    SELECT e.execution_state AS state, e.assignment_id, e.node_id
    FROM (SELECT ? AS id, ? AS current_assignment_id, ? AS current_attempt_id) task
    ${EXECUTION_JOINS}
    WHERE (task.current_assignment_id IS NULL OR a.id IS NOT NULL)
      AND (task.current_attempt_id IS NULL OR owner.id IS NOT NULL)`, [task.id, task.current_assignment_id, task.current_attempt_id]);
  if (!row) return undefined;
  return { attempt: row.assignment_id === null ? null : { state: row.state, assignment_id: row.assignment_id, node_id: row.node_id } };
}

export function readExecutionLinks(reader: SqlReader, task: Pointers): Links | undefined {
  const row = reader.get<{ assignment: string | null; attempt: string | null }>(`
    SELECT CASE WHEN a.id IS NOT NULL THEN json_object('id', a.id, 'assignee_node_id', a.assignee_node_id,
      'assignee_host_id', a.assignee_host_id, 'epoch', a.epoch, 'state', a.state) END AS assignment,
      CASE WHEN e.id IS NOT NULL THEN json_object('state', e.execution_state, 'assignment_id', e.assignment_id,
        'node_id', e.node_id, 'host_id', e.host_id, 'fence_epoch', e.fence_epoch, 'fence_attempt', e.fence_attempt) END AS attempt
    FROM (SELECT ? AS id, ? AS current_assignment_id, ? AS current_attempt_id) task
    ${EXECUTION_JOINS} WHERE ${EXECUTION_VALID}`, [task.id, task.current_assignment_id, task.current_attempt_id]);
  if (!row) return undefined;
  return {
    assignment: row.assignment === null ? undefined : JSON.parse(row.assignment),
    attempt: row.attempt === null ? null : JSON.parse(row.attempt),
  };
}
