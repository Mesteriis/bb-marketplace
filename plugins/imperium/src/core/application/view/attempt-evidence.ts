// T1564: отчёт и проверка принадлежат попытке. Прежней попытки — не то, по чему принимают нынешнюю: чтение задачи их
// помечает, а действующей проверкой не называет.
import type { SqlReader } from "../../storage/sql-port.ts";

export interface AttemptOwner {
  readonly id: string;
  readonly current_attempt_id: string | null;
}

export interface Authored {
  readonly id: string;
  readonly thread_id: string | null;
}

/** Запуски проверки называют свою попытку; записи проверок без запуска ничьими не считаются. */
export function earlierChecks(reader: SqlReader, task: AttemptOwner): ReadonlySet<string> {
  return new Set(reader.all<{ id: string }>(
    `SELECT DISTINCT x.evidence_id AS id FROM check_result x JOIN check_run r ON r.run_id = x.run_id
      WHERE r.task_id = ? AND r.attempt_id IS NOT ?`, [task.id, task.current_attempt_id]).map((row) => row.id));
}

/**
 * Чей отчёт: попытку называет его событие; не читается — тред, из которого он пришёл. Ни того, ни другого — не нынешней.
 * `authors` — попытка по записи доказательства из событий `result.report`.
 */
export function earlierReport(reader: SqlReader, task: AttemptOwner, authors: ReadonlyMap<string, string>): (report: Authored) => boolean {
  if (task.current_attempt_id === null) return () => false;
  const thread = reader.get<{ thread_id: string | null }>("SELECT thread_id FROM execution_attempt WHERE id = ?", [task.current_attempt_id])?.thread_id ?? null;
  return (report) => {
    const author = authors.get(report.id);
    return author === undefined ? thread === null || report.thread_id !== thread : author !== task.current_attempt_id;
  };
}
