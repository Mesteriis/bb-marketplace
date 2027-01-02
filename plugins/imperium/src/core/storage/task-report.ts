// Последний отчёт по текущей попытке задачи.
import type { SqlReader } from "./sql-port.ts";

export interface Diagnosis {
  readonly reproduced?: boolean;
  readonly cause?: string;
  readonly fix?: string;
  readonly regression?: string;
  readonly performance?: { readonly conditions?: string; readonly unit?: string; readonly before?: number; readonly after?: number };
}

export interface Report {
  readonly result: string;
  /** Слова исполнителя; `null` — не написал. */
  readonly summary: string | null;
  readonly diagnosis?: Diagnosis;
  readonly architectureReason?: string;
}

const LAST = "SELECT e.payload_json AS payload FROM event e JOIN task t ON t.id = ? WHERE e.action = 'result.report' AND e.result = 'ok' " +
  "AND json_extract(e.payload_json, '$.task_id') = t.id AND json_extract(e.payload_json, '$.attempt_id') = t.current_attempt_id ORDER BY e.rowid DESC LIMIT 1";

export function lastTaskReport(reader: SqlReader, taskId: string): Report | undefined {
  const row = reader.get<{ payload: string }>(LAST, [taskId]);
  if (row === undefined) return undefined;
  return parseStoredReport(row.payload);
}

export function parseStoredReport(payload: string): Report {
  const { result, summary, diagnosis, architectureReason } = JSON.parse(payload) as Report;
  return { result, summary: summary ?? null, ...(diagnosis === undefined ? {} : { diagnosis }),
    ...(typeof architectureReason === "string" ? { architectureReason } : {}) };
}
