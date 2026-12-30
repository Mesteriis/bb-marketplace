import { damagedChange } from "./applied-pipeline-change.ts";
import { z } from "zod";
import { CHANGE_REANALYSIS_EXHAUSTED, CHANGE_REANALYSIS_LIMIT, changeImpactSchema, type ChangeBasis, type PipelineChangeImpact } from "../domain/pipeline-change.ts";
import { canonicalJson, sha256Hex } from "./hash-chain.ts";
import { touchRun } from "./pipeline-seq.ts";
import { nextPipelineChange, readPipelineChanges } from "./pipeline-changes.ts";
import { changePlanBasis } from "./pipeline-requirement-plan.ts";
import { retireChangeQuestion } from "./change-alternatives.ts";
import type { QuestionContext } from "./questions.ts";
import type { SqlReader } from "./sql-port.ts";
import type { Tx } from "./unit-of-work.ts";

export const changeTaskKey = (id: string) => `pipeline:change-task:${id}`;

const Received = z.strictObject({
  version: z.literal(1), kind: z.literal("submitted"), taskId: z.string(), attemptId: z.string(), digest: z.string(), body: z.json(),
});
export const submittedChangeProposal = (body: unknown) => Received.safeParse(body).data;

export interface AnalysisRow {
  readonly id: string;
  readonly campaign_id: string;
  readonly state: string;
  readonly rev: number;
  readonly impact_json: string;
}

export function nextChangeAnalysis(reader: SqlReader, runId: string): AnalysisRow | undefined {
  const active = readPipelineChanges(reader, runId).find(change => change.state === "analyzing" || change.state === "awaiting_decision");
  const change = active ?? nextPipelineChange(reader, runId);
  return change && { id: change.id, campaign_id: change.runId, state: change.state, rev: change.rev, impact_json: JSON.stringify(change.impact) };
}

export function changeBasisCurrent(reader: SqlReader, runId: string, basis: ChangeBasis): boolean {
  const contract = reader.get<{ contract_rev_id: string | null }>("SELECT contract_rev_id FROM campaign WHERE id = ?", [runId]);
  if (!contract || contract.contract_rev_id !== basis.contractRevisionId) return false;
  return canonicalJson(changePlanBasis(reader, runId)) === canonicalJson({ requirements: basis.requirements, plan: basis.plan });
}

export function analysisImpact(row: AnalysisRow) {
  try { return changeImpactSchema.safeParse(JSON.parse(row.impact_json)).data; }
  catch { return undefined; }
}

export function boundChange(reader: SqlReader, taskId: string): AnalysisRow | undefined {
  return reader.get<AnalysisRow>(`SELECT r.id, r.campaign_id, r.state, r.rev, r.impact_json
    FROM pipeline_card c JOIN change_request r ON c.plan_key = 'change:' || r.id AND c.campaign_id = r.campaign_id
    JOIN meta m ON m.key = 'pipeline:change-task:' || r.id AND m.value = c.task_id
    WHERE c.task_id = ? AND c.kind = 'work'`, [taskId]);
}

export function changeAfterResult(reader: SqlReader, runId: string | undefined, taskId?: string): boolean {
  if (!runId || damagedChange(reader, runId) || reader.get("SELECT 1 FROM pipeline_run WHERE campaign_id = ? AND state = 'waiting_owner' AND wait_reason = 'result_ready' AND merging_head IS NULL",
    [runId]) === undefined) return false;
  return taskId === undefined ? nextChangeAnalysis(reader, runId)?.state === "received" : boundChange(reader, taskId)?.state === "analyzing";
}

/** Служебная сдача принадлежит текущей попытке. Действительность её основы проверяет И2 перед подготовкой предложения. */
export function hasCurrentChangeProposal(reader: SqlReader, taskId: string): boolean {
  const row = boundChange(reader, taskId);
  const impact = row && analysisImpact(row);
  const proposal = submittedChangeProposal(impact?.proposal);
  return row?.state === "analyzing" && impact !== undefined && proposal !== undefined
    && activeAttempt(reader, row, taskId, proposal.attemptId);
}

function activeAttempt(reader: SqlReader, row: AnalysisRow, taskId: string, attempt: string) {
  return reader.get(`SELECT 1 FROM task t JOIN execution_attempt a ON a.id = t.current_attempt_id
    JOIN pipeline_run r ON r.campaign_id = t.campaign_id
    WHERE t.id = ? AND a.id = ? AND a.task_id = t.id AND t.campaign_id = ?
      AND t.phase IN ('work','review') AND a.execution_state IN ('dispatching','running','awaiting_input')
      AND (r.state = 'running' OR (r.state = 'waiting_owner' AND r.wait_reason = 'result_ready'))`, [taskId, attempt, row.campaign_id]) !== undefined;
}

export function saveChangeProposal(tx: Tx, taskId: string, attemptId: string, body: z.output<ReturnType<typeof z.json>>, by: { id: string; now: number }) {
  const row = boundChange(tx, taskId);
  if (!row || row.state !== "analyzing" || !activeAttempt(tx, row, taskId, attemptId)) return undefined;
  const impact = analysisImpact(row);
  if (!impact) return undefined;
  const digest = sha256Hex(canonicalJson(body));
  const previous = submittedChangeProposal(impact.proposal);
  if (previous?.attemptId === attemptId && previous.digest === digest) return { id: row.id, rev: row.rev, digest };
  const proposal = { version: 1, kind: "submitted", taskId, attemptId, digest, body };
  tx.updateByRev({ table: "change_request", key: { column: "id", value: row.id }, rev: row.rev,
    set: { impact_json: JSON.stringify({ ...impact, proposal }), updated_at: by.now } });
  return { id: row.id, rev: row.rev + 1, digest };
}

export function queueChangeReanalysis(tx: Tx, change: Pick<AnalysisRow, "id" | "campaign_id" | "rev">, impact: PipelineChangeImpact,
  reason: string, context: QuestionContext, manual = false): number {
  const count = impact.reanalysis?.count ?? 0;
  const exhausted = !manual && count >= CHANGE_REANALYSIS_LIMIT;
  const { proposal: _old, failure: _failure, creation: _creation, ...kept } = impact;
  const classification = !manual && impact.classification === "pending" ? "pending" : "proposal";
  const next = exhausted
    ? { ...impact, reanalysis: { count, reason }, failure: { code: CHANGE_REANALYSIS_EXHAUSTED, retryable: false } }
    : { ...kept, classification, reanalysis: { count: manual ? 0 : count + 1, reason } };
  const hadPreview = impact.proposal !== undefined && !submittedChangeProposal(impact.proposal);
  const state = !exhausted ? "received" : hadPreview ? "awaiting_decision" : "clarifying";
  retireChangeQuestion(tx, context, change.campaign_id, change.id, "change_reanalysis");
  tx.updateByRev({ table: "change_request", key: { column: "id", value: change.id }, rev: change.rev,
    set: { kind: classification === "pending" ? "discussion" : "proposal", state, impact_json: JSON.stringify(next), updated_at: context.now } });
  touchRun(tx, change.campaign_id);
  return change.rev + 1;
}
