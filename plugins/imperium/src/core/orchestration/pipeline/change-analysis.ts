import { retireChangeQuestion, retireDamagedChoices } from "../../storage/change-alternatives.ts";
import type { QuestionContext } from "../../storage/questions.ts";
import { damagedChange } from "../../storage/applied-pipeline-change.ts";
import { CHANGE_WORK_PREFIX, type ChangeBasis } from "../../domain/pipeline-change.ts";
import { analysisImpact, changeTaskKey, nextChangeAnalysis } from "../../storage/pipeline-change-analysis.ts";
import { changePlanBasis, coveredRequirementPlan } from "../../storage/pipeline-requirement-plan.ts";
import { requirementsVersion } from "../../storage/pipeline-requirements.ts";
import type { SqlReader } from "../../storage/sql-port.ts";
import type { Tx } from "../../storage/unit-of-work.ts";
import { metaSet } from "../dispatch/meta-marks.ts";
import { requirementsRoute } from "./requirements.ts";
import { addCard, deadlineAfterWait, readRun, readVersion, patchRun, setRunState, touchRun, type Stamp } from "./store.ts";
import type { PipelineRun, PipelineVersion, WorkStage } from "./types.ts";

export function analysisAllowed(run: PipelineRun, now: number): boolean {
  const running = run.state === "running" || (run.state === "waiting_owner" && run.wait_reason === "result_ready");
  const deadline = deadlineAfterWait(run, now);
  return running && run.merging_head === null && (deadline === null || deadline > now);
}

function analysisStage(reader: SqlReader, run: PipelineRun, version: PipelineVersion): WorkStage | undefined {
  if (requirementsVersion(reader, run.campaign_id) !== 1) return undefined;
  const route = requirementsRoute(version);
  if (!route) return undefined;
  const plan = coveredRequirementPlan(reader, run.campaign_id);
  const choice = plan ? route.plan : route.analyst;
  return choice.kind === "owner" ? undefined : choice;
}

export function changeBasisOf(reader: SqlReader, runId: string): ChangeBasis {
  const contractRevisionId = reader.get<{ contract_rev_id: string | null }>("SELECT contract_rev_id FROM campaign WHERE id = ?", [runId])?.contract_rev_id ?? null;
  return { contractRevisionId, ...changePlanBasis(reader, runId) };
}

/** Вызывается из task.create в той же транзакции. При отказе задача не остаётся без карточки. */
export function bindAnalysisTask(tx: Tx, changeId: string, runId: string, taskId: string, by: Stamp): boolean {
  const run = readRun(tx, runId);
  if (!run?.version || !analysisAllowed(run, by.now)) return false;
  const revision = readVersion(tx, run.pipeline_id, run.version);
  const row = nextChangeAnalysis(tx, runId);
  if (!revision || row?.id !== changeId || row.state !== "received") return false;
  const impact = analysisImpact(row);
  const stage = analysisStage(tx, run, revision);
  if (!stage || !impact || !["proposal", "pending"].includes(impact.classification)) return false;
  const key = CHANGE_WORK_PREFIX + changeId;
  const round = tx.get<{ next: number }>("SELECT COALESCE(MAX(round),0)+1 AS next FROM pipeline_card WHERE campaign_id=? AND plan_key=?", [runId, key])!.next;
  addCard(tx, { task_id: taskId, campaign_id: runId, stage_key: stage.key, kind: "work", plan_key: key,
    subject_task_id: null, step: null, round, role: stage.roles[0]?.role ?? null, label: null, what: null, commands: null }, by);
  metaSet(tx, changeTaskKey(changeId), taskId, by.now, by.actor);
  const { creation: _retry, failure: _failure, ...started } = impact;
  tx.updateByRev({ table: "change_request", key: { column: "id", value: changeId }, rev: row.rev,
    set: { state: "analyzing", impact_json: JSON.stringify({ ...started, basis: changeBasisOf(tx, runId) }), updated_at: by.now } });
  return true;
}

export function analysisFailure(tx: Tx, row: NonNullable<ReturnType<typeof nextChangeAnalysis>>, code: string, context: QuestionContext,
  halted = false): void {
  const live = nextChangeAnalysis(tx, row.campaign_id);
  if (live?.id !== row.id || live.rev !== row.rev) return;
  const impact = analysisImpact(live);
  if (!impact || (!halted && impact.failure?.code === code)) return;
  retireChangeQuestion(tx, context, row.campaign_id, row.id, "change_analysis_failed");
  tx.updateByRev({ table: "change_request", key: { column: "id", value: row.id }, rev: row.rev,
    set: { ...(halted ? { state: "clarifying" } : {}), impact_json: JSON.stringify({ ...impact, failure: { code, retryable: true } }), updated_at: context.now } });
  touchRun(tx, row.campaign_id);
}

/** Три отказа создания, два отложенных повтора. Срок и номер переживают перезапуск. */
export function analysisCreateFailure(tx: Tx, row: NonNullable<ReturnType<typeof nextChangeAnalysis>>, code: string, context: QuestionContext): void {
  const { now } = context;
  const live = nextChangeAnalysis(tx, row.campaign_id);
  const impact = analysisImpact(row);
  if (!impact || live?.id !== row.id || live.rev !== row.rev || live.state !== "received") return;
  const attempts = (impact.creation?.attempts ?? 0) + 1;
  const after = attempts >= 3 ? null : now + 5_000 * 2 ** (attempts - 1);
  if (after === null) retireChangeQuestion(tx, context, row.campaign_id, row.id, "change_analysis_failed");
  tx.updateByRev({ table: "change_request", key: { column: "id", value: row.id }, rev: row.rev,
    set: { state: after === null ? "clarifying" : "received",
      impact_json: JSON.stringify({ ...impact, creation: { attempts, after }, failure: { code, retryable: true } }), updated_at: now } });
  touchRun(tx, row.campaign_id);
}

/** Повреждение не позволяет продолжать работу, но ветка и команда остановки остаются у владельца. */
export function holdDamagedChange(tx: Tx, runId: string, by: Stamp, events: { readonly nodeId: string; newId(): string }): void {
  const run = readRun(tx, runId);
  if (!run || !["running", "paused", "waiting_owner"].includes(run.state)) return;
  const damage = damagedChange(tx, runId);
  if (!damage) return;
  retireDamagedChoices(tx, runId, { now: by.now, actor: { kind: "system", id: by.actor }, originNodeId: events.nodeId,
    correlationId: damage.id, newId: () => events.newId() });
  if (run.wait_reason === "change_damaged") return;
  patchRun(tx, runId, { wait_reason: "change_damaged", wait_params: { id: damage.id, ...(damage.revNo === null ? {} : { revision: damage.revNo }) },
    wait_since: by.now, result_head: null }, by);
  if (run.state !== "waiting_owner") setRunState(tx, runId, "waiting_owner", by);
}
