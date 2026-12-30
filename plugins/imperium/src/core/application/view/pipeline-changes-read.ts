// К8 (T1575, contract.md «Живое обновление»): `view.changes` — что изменилось после номера `since`. Сигнал может
// потеряться, номер — нет.
import { DELETION_SEQ, LATEST_PIPELINE_SEQ } from "../../storage/pipeline-seq.ts";
import type { SqlReader } from "../../storage/sql-port.ts";

export interface Changes {
  readonly seq: number;
  readonly runs: readonly string[];
  readonly pipelines: boolean;
  readonly list: boolean;
}

/** Номер последней записи конвейеров и заявок; ноль — записей не было. */
export const latestChange = (reader: SqlReader): number => reader.get<{ seq: number }>(
  `SELECT ${LATEST_PIPELINE_SEQ} AS seq`,
)!.seq;

export function readChanges(reader: SqlReader, since: number | null, allowed: (projectId: string) => boolean): Changes {
  const seq = latestChange(reader);
  const from = since ?? -1;
  const runs = reader.all<{ id: string; project_id: string }>(
    "SELECT r.campaign_id AS id, c.project_id FROM pipeline_run r JOIN campaign c ON c.id = r.campaign_id WHERE r.seq > ? ORDER BY r.seq", [from],
  ).filter((run) => allowed(run.project_id)).map((run) => run.id);
  const pipelines = reader.get("SELECT 1 AS x FROM pipeline WHERE seq > ?", [from]) !== undefined;
  const deleted = reader.get<{ seq: number }>(`SELECT ${DELETION_SEQ} AS seq`)!.seq > from;
  return { seq, runs, pipelines, list: since === null || deleted || runs.length > 0 };
}
