// T1572: задача держит ревизию профиля, на которую назначена. Пока у неё не было ни одной попытки, владелец вправе снять
// это назначение и взять текущую опубликованную ревизию. Эти чтения нужны и команде `task.assign`, и допуску пуска.
import type { SqlReader } from "./sql-port.ts";

/** Строка попытки пишется до запуска треда: нет строк — нет и пуска в пути. */
export const neverAttempted = (reader: SqlReader, taskId: string): boolean =>
  reader.get("SELECT 1 AS x FROM execution_attempt WHERE task_id = ?", [taskId]) === undefined;

export const isArchivedProfileRevision = (reader: SqlReader, revisionId: string): boolean => reader.get(
  "SELECT 1 FROM agent_profile_revision r JOIN agent_profile p ON p.id = r.profile_id WHERE r.id = ? AND p.archived = 1",
  [revisionId],
) !== undefined;

export const isCurrentPublished = (reader: SqlReader, revisionId: string): boolean => reader.get(
  `SELECT 1 AS x FROM agent_profile p JOIN agent_profile_revision r ON r.id = p.current_published_rev AND r.profile_id = p.id
    WHERE p.current_published_rev = ? AND p.archived = 0 AND r.state = 'published'`,
  [revisionId],
) !== undefined;
