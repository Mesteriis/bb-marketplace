import type { PlanWorkOrigin, RequirementsRevision } from "../domain/pipeline-requirements.ts";
import type { PreviousRequirementFailure, RunRequirements } from "../domain/requirement-proof.ts";
import { canonicalJson } from "./hash-chain.ts";
import type { SqlReader } from "./sql-port.ts";
import type { Tx } from "./unit-of-work.ts";

type Available = Extract<RunRequirements, { status: "available" }>;

export interface RequirementSnapshot {
  readonly runId: string;
  readonly summaryTaskId: string;
  readonly round: number;
  readonly checkedHead: string | null;
  readonly resultHead: string;
  readonly basis: string;
  readonly view: Available;
}

const snapKey = (runId: string, taskId: string, round: number, head: string) =>
  `pipeline:requirement-snapshot:${JSON.stringify([runId, taskId, round, head])}`;
const originKey = (taskId: string) => `pipeline:requirement-plan-work:${taskId}`;
const acceptedKey = (runId: string) => `pipeline:requirement-accepted:${runId}`;
const claimKey = (runId: string) => `pipeline:requirement-claim:${runId}`;

const rawOf = (reader: SqlReader, key: string) => reader.get<{ value: string }>("SELECT value FROM meta WHERE key = ?", [key])?.value;

function read<T>(reader: SqlReader, key: string): T | undefined {
  const raw = rawOf(reader, key);
  if (raw === undefined) return undefined;
  try { return JSON.parse(raw) as T; }
  catch { return undefined; }
}

function insertOnce(tx: Tx, key: string, data: unknown, now: number): boolean {
  const value = canonicalJson(data);
  tx.run("INSERT INTO meta (key,value,created_at,updated_at,created_by) VALUES (?,?,?,?,'pipeline') ON CONFLICT(key) DO NOTHING",
    [key, value, now, now]);
  return rawOf(tx, key) === value;
}

export const readPlanWorkOrigin = (reader: SqlReader, taskId: string): PlanWorkOrigin | undefined => read(reader, originKey(taskId));
export const savePlanWorkOrigin = (tx: Tx, taskId: string, origin: PlanWorkOrigin, now: number): boolean =>
  insertOnce(tx, originKey(taskId), origin, now);

export function readRequirementSnapshot(reader: SqlReader, runId: string, taskId: string, round: number, head: string): RequirementSnapshot | undefined {
  const result = read<RequirementSnapshot>(reader, snapKey(runId, taskId, round, head));
  if (result?.view?.mode === "snapshot" && result.view.resultHead === head && result.view.checkedHead === result.checkedHead) return result;
}

export const saveRequirementSnapshot = (tx: Tx, snapshot: RequirementSnapshot, now: number): boolean =>
  insertOnce(tx, snapKey(snapshot.runId, snapshot.summaryTaskId, snapshot.round, snapshot.resultHead), snapshot, now);

type Summary = { readonly taskId: string; readonly round: number };
type Accepted = Summary & { readonly head: string; readonly commandId: string };
const askedSummary = (reader: SqlReader, runId: string) => reader.get<Summary>(
  `SELECT task_id AS taskId,round FROM pipeline_card WHERE campaign_id = ? AND kind = 'summary' AND asked_round = round ORDER BY no DESC LIMIT 1`, [runId],
);

/** После принятия берётся точная привязка. Пока итог предложен, его указывает текущая карточка «Итог». */
export function offeredRequirementSnapshot(reader: SqlReader, runId: string, head: string | null, done = false): RequirementSnapshot | undefined {
  if (!head) return undefined;
  const accepted = done ? read<Accepted>(reader, acceptedKey(runId)) : undefined;
  if (done && accepted?.head !== head) return undefined;
  const summary = accepted ?? askedSummary(reader, runId);
  return summary && readRequirementSnapshot(reader, runId, summary.taskId, summary.round, head);
}

/** Тот же вызов после сверки потерянного ответа можно записать, не обращаясь к Git заново. */
export function acceptedRequirementCommand(reader: SqlReader, runId: string, head: string | null, commandId: string): boolean {
  const saved = read<Accepted>(reader, acceptedKey(runId));
  return saved?.head === head && saved.commandId === commandId
    && readRequirementSnapshot(reader, runId, saved.taskId, saved.round, saved.head) !== undefined;
}

export function markRequirementClaim(tx: Tx, runId: string, head: string, commandId: string, now: number): void {
  const value = JSON.stringify({ head, commandId });
  tx.run(`INSERT INTO meta (key,value,created_at,updated_at,created_by) VALUES (?,?,?,?,'pipeline')
    ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`, [claimKey(runId), value, now, now]);
}

export function bindAcceptedRequirementSnapshot(tx: Tx, runId: string, head: string | null, now: number, commandId?: string): boolean {
  const snapshot = offeredRequirementSnapshot(tx, runId, head);
  const claim = read<Pick<Accepted, "head" | "commandId">>(tx, claimKey(runId));
  const id = commandId ?? (claim?.head === head ? claim?.commandId : undefined);
  if (!snapshot || !id) return false;
  return insertOnce(tx, acceptedKey(runId), { taskId: snapshot.summaryTaskId, round: snapshot.round, head, commandId: id }, now);
}

type Failures = Record<string, { readonly basis: string; readonly failure: PreviousRequirementFailure }>;

const failuresKey = (runId: string, revision: RequirementsRevision) =>
  `pipeline:requirement-failures:${canonicalJson([runId, revision])}`;

export function readRequirementFailures(reader: SqlReader, runId: string, basis: string, revision: RequirementsRevision):
  Readonly<Partial<Record<string, PreviousRequirementFailure>>> {
  const saved = read<Failures>(reader, failuresKey(runId, revision)) ?? {};
  return Object.fromEntries(Object.entries(saved).flatMap(([id, entry]) => entry.basis === basis ? [] : [[id, entry.failure] as const]));
}

/** Последний явный провал номера остаётся видимым рядом со следующим кругом. */
export function rememberRequirementFailures(tx: Tx, runId: string, basis: string, view: Available, now: number): void {
  const key = failuresKey(runId, view.revision);
  const failures = view.rows.flatMap(({ id, state, reason, observation, cardIds, evidence }) => {
    if (state !== "failed" || (reason !== "candidate_failed" && reason !== "negative_verdict" && reason !== "work_stopped")) return [];
    const source = reason === "negative_verdict" ? "verdict" : "whole_check";
    const head = evidence.find(({ kind }) => kind === source)?.sha ?? view.checkedHead;
    return [[id, { basis, failure: { head, reason, observation, cardIds } }] as const];
  });
  if (!failures.length) return;
  const previous = read<Failures>(tx, key) ?? {};
  const value = canonicalJson({ ...previous, ...Object.fromEntries(failures) });
  if (value === canonicalJson(previous)) return;
  tx.run(`INSERT INTO meta (key,value,created_at,updated_at,created_by) VALUES (?,?,?,?,'pipeline')
    ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`, [key, value, now, now]);
}
