import type { SqlReader } from "./sql-port.ts";

/** Есть попытка, даже если у задачи сменилось текущее назначение или попытка уже закрыта. */
export const AUTHOR_STARTED = "c.continues_started = 1 OR EXISTS (SELECT 1 FROM execution_attempt a0 WHERE a0.task_id = c.task_id)";

/** Служебная карточка наследует допуск предмета, в том числе проверка карточки конфликта. */
export function belongsToStartedWork(reader: SqlReader, taskId: string, requireDependencies = false): boolean {
  return reader.get(`WITH RECURSIVE subject(task_id, kind, subject_task_id, continues_started) AS (
    SELECT task_id, kind, subject_task_id, continues_started FROM pipeline_card WHERE task_id = ?
    UNION
    SELECT c.task_id, c.kind, c.subject_task_id, c.continues_started FROM pipeline_card c JOIN subject s ON c.task_id = s.subject_task_id
    WHERE s.kind IN ('verify', 'conflict')
  ) SELECT 1 FROM subject c WHERE kind = 'work' AND (${AUTHOR_STARTED})
    AND (? = 0 OR NOT EXISTS (
      SELECT 1 FROM task_dependency d LEFT JOIN task t ON t.id = d.depends_on_task_id
      WHERE d.task_id = c.task_id AND d.kind IS NOT 'discovered_from' AND t.phase IS NOT 'accepted'
    )) LIMIT 1`, [taskId, requireDependencies ? 1 : 0]) !== undefined;
}
