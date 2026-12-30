// P4-04b (4), D1099: признаки доски из качества (P7-05b, P7-06). Слой `application` не знает `quality`, поэтому связывает
// композиция.
import { reviewedTasksIfReadable } from "../core/quality/acceptance.ts";
import { evidenceComplete } from "../core/quality/criteria.ts";
import { taskEvidenceViews } from "../core/quality/check-store.ts";
import type { SqlReader } from "../core/storage/sql-port.ts";

/** Для `BoardPorts.evidenceComplete`: по последнему запуску проверки текущей попытки; вида нет — задача не названа. */
export const boardEvidenceComplete = (reader: SqlReader) => (taskIds: readonly string[]): ReadonlySet<string> =>
  new Set([...taskEvidenceViews(reader, taskIds)].filter(([, view]) => evidenceComplete(view)).map(([taskId]) => taskId));

/** Для `BoardPorts.reviewComplete`: прочитать не удалось — `null`, доска покажет «неизвестно», а не «готов». */
export const boardReviewComplete = (reader: SqlReader) => (taskIds: readonly string[]): ReadonlySet<string> | null =>
  reviewedTasksIfReadable(reader, taskIds);
