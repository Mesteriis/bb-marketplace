// Версии оценки задачи (P3B-07; таблица `task_estimate`, миграция 0097) и выбор ревизии по ADR-0015 §2.1. Только пополнение:
// новая оценка — новая строка с `rev` из общего ряда задачи. Правила прав и значений — в `application/forecast`.
import type { SqlReader } from "./sql-port.ts";
import type { Tx } from "./unit-of-work.ts";

export type Stage = readonly [name: string, round: number];

export interface TaskEstimate {
  readonly task_id: string;
  readonly rev: number;
  readonly min_s: number;
  readonly likely_s: number;
  readonly max_s: number;
  readonly given_by_kind: "owner" | "executor";
  readonly given_by_actor: string;
  /** Время возникновения и время регистрации, мс UTC. */
  readonly given_at: number;
  readonly received_at: number;
  readonly plan_rev: number;
  readonly attempt_id: string | null;
  readonly work_type: string | null;
  readonly stages: readonly Stage[];
  readonly hard_bounds: boolean;
  readonly note: string | null;
}

const COLUMNS = "task_id, rev, min_s, likely_s, max_s, given_by_kind, given_by_actor, given_at, received_at, plan_rev, attempt_id, work_type, stages_json, hard_bounds, note";

type Row = Omit<TaskEstimate, "stages" | "hard_bounds"> & { readonly stages_json: string; readonly hard_bounds: number };

const fromRow = ({ stages_json, hard_bounds, ...row }: Row): TaskEstimate => ({ ...row, stages: JSON.parse(stages_json), hard_bounds: hard_bounds === 1 });

export function insertEstimate(tx: Tx, estimate: TaskEstimate): void {
  tx.run(
    `INSERT INTO task_estimate (${COLUMNS}, created_at, updated_at, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      estimate.task_id, estimate.rev, estimate.min_s, estimate.likely_s, estimate.max_s, estimate.given_by_kind, estimate.given_by_actor,
      estimate.given_at, estimate.received_at, estimate.plan_rev, estimate.attempt_id, estimate.work_type, JSON.stringify(estimate.stages),
      estimate.hard_bounds ? 1 : 0, estimate.note, estimate.received_at, estimate.received_at, estimate.given_by_actor,
    ],
  );
}

/** Последняя ревизия задачи; 0 — оценок нет. Ряд общий для всех ключей замещения. */
export const lastEstimateRev = (reader: SqlReader, taskId: string): number =>
  reader.get<{ rev: number }>("SELECT COALESCE(MAX(rev), 0) AS rev FROM task_estimate WHERE task_id = ?", [taskId])!.rev;

/** Указанная версия, без `rev` — последняя. */
export function readEstimate(reader: SqlReader, taskId: string, rev?: number): TaskEstimate | undefined {
  const row = reader.get<Row>(`SELECT ${COLUMNS} FROM task_estimate WHERE task_id = ? AND rev = ?`, [taskId, rev ?? lastEstimateRev(reader, taskId)]);
  return row === undefined ? undefined : fromRow(row);
}

/** Все версии задачи по возрастанию `rev`. */
export const readEstimates = (reader: SqlReader, taskId: string): TaskEstimate[] =>
  reader.all<Row>(`SELECT ${COLUMNS} FROM task_estimate WHERE task_id = ? ORDER BY rev`, [taskId]).map(fromRow);

/** Ключ замещения: версия плана и упорядоченный список стадий. */
export interface EstimateKey {
  readonly plan_rev: number;
  readonly stages: readonly Stage[];
}

/** Первый доказанный старт работы этой версии плана: время источника и время регистрации в журнале. */
export interface ProvenStart {
  readonly source_ts: number;
  readonly received_ts: number;
}

const sameKey = (estimate: TaskEstimate, key: EstimateKey): boolean =>
  estimate.plan_rev === key.plan_rev && JSON.stringify(estimate.stages) === JSON.stringify(key.stages);

/** Оба времени строго раньше старта, регистрация — раньше его позиции в журнале. Равенство исключает. */
const precedes = (estimate: TaskEstimate, start: ProvenStart): boolean =>
  estimate.given_at < start.source_ts && estimate.received_at < start.source_ts && estimate.received_at < start.received_ts;

const latest = (estimates: readonly TaskEstimate[]): number | null =>
  estimates.length === 0 ? null : Math.max(...estimates.map((e) => e.rev));

/** Текущая и исходная ревизия ключа на срезе `cut`. Пока старт на срезе не доказан, исходной нет. */
export function selectRevisions(estimates: readonly TaskEstimate[], key: EstimateKey, cut: number, start?: ProvenStart) {
  const visible = estimates.filter((e) => e.given_at <= cut && e.received_at <= cut && sameKey(e, key));
  const proven = start !== undefined && start.source_ts <= cut && start.received_ts <= cut ? start : undefined;
  return {
    current_rev: latest(visible),
    original_rev: proven === undefined ? null : latest(visible.filter((e) => precedes(e, proven))),
  };
}
