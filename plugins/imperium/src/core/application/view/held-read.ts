// D1186: задачи удержанных намерений — по ним панель называет, что продолжится после снятия удержания. Только чтение.
import type { SqlReader } from "../../storage/sql-port.ts";

export interface HeldTask {
  readonly taskId: string;
  readonly title: string;
}

/** Намерение пуска несёт корреляцию своей отправки, а отправка — попытку задачи; у прочих намерений задачи нет. */
const TASK_OF = `SELECT task.id AS taskId, task.title AS title, task.project_id AS projectId FROM outbox
  JOIN remote_dispatch AS dispatch ON dispatch.correlation_id = outbox.correlation_id
  JOIN execution_attempt AS attempt ON attempt.id = dispatch.attempt_id
  JOIN task ON task.id = attempt.task_id
  WHERE outbox.id = ?`;

/** В порядке списка, каждая задача один раз; `allows` — вправе ли панель видеть задачи проекта. */
export function readHeldTasks(reader: SqlReader, ids: readonly string[], allows: (projectId: string) => boolean): HeldTask[] {
  const found = new Map<string, string>();
  for (const id of ids) {
    const row = reader.get<{ taskId: string; title: string; projectId: string }>(TASK_OF, [id]);
    if (row !== undefined && !found.has(row.taskId) && allows(row.projectId)) found.set(row.taskId, row.title);
  }
  return [...found].map(([taskId, title]) => ({ taskId, title }));
}
