import { sealAppliedChange } from "../../storage/applied-change-record.ts";
import { ChangeAlternativesView } from "../../domain/pipeline-change-proposal.ts";
import { changeAlternativesFingerprint, changeQuestionId, resolveChangeAlternative } from "../../storage/change-alternatives.ts";
import { closeByDecision, readQuestion } from "../../storage/questions.ts";
import { replaceTaskDependency } from "../rust-task-graph.ts";
import { z } from "zod";
import { damagedChange, pendingChangeRevision, changePreview, changeWorkFingerprint, mergeKey, replacedPreparationKey, reviewKey, type ChangePreview } from "../../storage/applied-pipeline-change.ts";
import { changePlanBasis, readJson } from "../../storage/pipeline-requirement-plan.ts";
import { readPipelineChange } from "../../storage/pipeline-changes.ts";
import { canonicalJson } from "../../storage/hash-chain.ts";
import { touchRun } from "../../storage/pipeline-seq.ts";
import { ownerProven, type OperationContext, type PendingIntent } from "../registry.ts";
import { reject } from "./codes.ts";
import type { OperationDef } from "./register.ts";
import type { Tx } from "../../storage/unit-of-work.ts";
import type { PipelineRunsPort } from "../../ports/pipeline-runs.ts";
import { proveScope, type TargetContext } from "./scope.ts";
import { parsePayload } from "./shared.ts";
import { taskCancel } from "./task.ts";
import type { TaskOperationDeps } from "./task.ts";

export const CHANGE_DECIDE_PAYLOAD = z.strictObject({
  id: z.string().min(1), previewHash: z.string().regex(/^[a-f0-9]{64}$/), optionId: z.enum(["apply", "reject"]),
  alternativeId: z.string().regex(/^[A-Za-z0-9_-]{1,48}$/).optional(),
});

function replaceTasks(ctx: TargetContext, campaign: string, preview: ChangePreview): readonly PendingIntent[] {
  const roots = preview.kind === "requirements" ? preview.preparations?.map(row => row.taskId) ?? []
    : preview.positions.filter(row => ["replace", "remove", "correct", "compensate"].includes(row.effect)).flatMap(row => row.fact?.taskId ?? []);
  if (preview.kind === "requirements") for (const id of roots) {
    ctx.tx.run(`INSERT INTO meta (key,value,created_at,updated_at,created_by) SELECT ?,?,?,?,?
      WHERE EXISTS (SELECT 1 FROM pipeline_card WHERE task_id = ? AND campaign_id = ?)
      ON CONFLICT(key) DO NOTHING`, [replacedPreparationKey(id), campaign, ctx.now, ctx.now, ctx.actor.id, id, campaign]);
  }
  const tasks = ctx.tx.all<{ id: string }>(`WITH RECURSIVE affected(id) AS (
    SELECT value FROM json_each(?) UNION SELECT c.task_id FROM pipeline_card c JOIN affected a ON c.subject_task_id = a.id
    WHERE c.campaign_id = ?)
    SELECT t.id FROM affected JOIN task t USING (id) WHERE t.campaign_id = ? AND t.phase NOT IN ('accepted','archived','cancelled')`,
  [JSON.stringify(roots), campaign, campaign]);
  return tasks.flatMap(({ id }) => taskCancel()({ ...ctx, checkRev: () => undefined,
    envelope: { ...ctx.envelope, name: "task.cancel", scope: { campaign, task: id }, payload: {} } }).pending ?? []);
}

const metaGet = (tx: Tx, key: string) => tx.get<{ value: string }>("SELECT value FROM meta WHERE key = ?", [key])?.value;

/** У ещё не начатой работы старое ребро снимается до обычной записи связей нового плана. */
function retargetDependencies(ctx: OperationContext, campaignId: string, preview: ChangePreview): void {
  if (preview.kind !== "plan") return;
  const kept = JSON.stringify(preview.plan.map(card => card.key));
  const rows = ctx.tx.all<{ task: string; from: string; started: number; phase: string }>(`SELECT d.task_id AS task,
      d.depends_on_task_id AS "from", EXISTS (SELECT 1 FROM execution_attempt a WHERE a.task_id = d.task_id) AS started, t.phase
    FROM task_dependency d JOIN pipeline_card c ON c.task_id = d.task_id JOIN task t ON t.id = c.task_id
    JOIN task b ON b.id = d.depends_on_task_id JOIN pipeline_card p ON p.task_id = b.id
    WHERE c.campaign_id = ? AND p.campaign_id = c.campaign_id AND d.kind = 'blocks' AND b.phase = 'cancelled'
      AND p.plan_key NOT IN (SELECT value FROM json_each(?))
      AND c.plan_key IN (SELECT value FROM json_each(?)) AND t.phase IN ('inbox','analysis','ready','work','review')`,
  [campaignId, kept, kept]);
  for (const { task, from, started, phase } of rows) {
    if (started || !["inbox", "analysis", "ready"].includes(phase)) reject("change_stale");
    const moved = replaceTaskDependency(ctx.tx, { campaignId, task, from, to: null }, { now: ctx.now, createdBy: ctx.actor.id });
    if (!moved.ok) reject("change_stale");
  }
}

function checkedPreview(ctx: OperationContext, runId: string, id: string, preview: ChangePreview, fingerprintChecked = false): void {
  if (preview.kind === "requirements" && !preview.preparations?.length) return;
  const snapshot = readJson(metaGet(ctx.tx, reviewKey(id))) as { fingerprint?: string } | undefined;
  if (!fingerprintChecked && snapshot?.fingerprint !== changeWorkFingerprint(ctx.tx, runId, preview)) reject("change_stale");
  if (preview.kind === "requirements") {
    if (preview.preparations?.some(row => metaGet(ctx.tx, mergeKey(row.taskId)))) reject("change_stale");
    return;
  }
  for (const position of preview.positions) {
    if (position.effect === "keep" || position.effect === "add" || !position.fact) continue;
    if (position.fact.merged === "unknown" || [position.fact.taskId, ...position.fact.conflicts].some(task => metaGet(ctx.tx, mergeKey(task)))) {
      reject("change_stale");
    }
  }
}

type DecisionBody = z.output<typeof CHANGE_DECIDE_PAYLOAD>;

function shownPreview(value: unknown, body: DecisionBody) {
  const form = ChangeAlternativesView.safeParse(value).data;
  if (form) {
    if (form.previewHash !== body.previewHash) return undefined;
    const picked = resolveChangeAlternative(value, body.alternativeId, body.optionId === "apply");
    if (!picked) return undefined;
    return {
      preview: { ...picked.preview, previewHash: form.previewHash }, form, chosen: picked.selected,
      applied: { ...(picked.raw as object), previewHash: form.previewHash, chosenAlternative: picked.selected },
    };
  }
  const plain = changePreview(value);
  const stored = value as { chosenAlternative?: string } | undefined;
  if (plain?.previewHash !== body.previewHash || stored?.chosenAlternative !== body.alternativeId) return undefined;
  return { preview: plain, form: undefined };
}

function decide(ctx: TargetContext, runId: string, deps: ChangeDecisionPort) {
  const body = parsePayload(CHANGE_DECIDE_PAYLOAD, ctx);
  const damage = damagedChange(ctx.tx, runId);
  if (damage) return reject("change_damaged", { id: damage.id });
  const { id, optionId } = body;
  const change = readPipelineChange(ctx.tx, runId, id);
  const shown = shownPreview(change?.impact.proposal, body);
  if (!change || !shown) return reject("change_stale");
  const { preview } = shown;
  const state = optionId === "apply" ? "applied" : "rejected";
  if (ctx.envelope.expected_rev === undefined) return reject("invalid_payload");
  if (ctx.envelope.expected_rev !== (change.state === state ? change.rev - 1 : change.rev)) return reject("change_stale");
  ctx.checkRev(ctx.envelope.expected_rev);
  if (change.state === state && change.decisionId) {
    return { entityRefs: [{ type: "change_request", id, rev: change.rev }], newRev: change.rev,
      payload: { state, decision_id: change.decisionId } };
  }
  const run = deps.run(ctx.tx, runId);
  if (!run || ctx.tx.get("SELECT 1 FROM pipeline_run WHERE campaign_id = ? AND merging_head IS NOT NULL", [runId]) !== undefined || !["running", "paused", "waiting_owner"].includes(run.state)) return reject("run_state_conflict");
  if (change.state !== "awaiting_decision") return reject("change_stale");
  const basis = change.impact.basis;
  const campaign = ctx.tx.get<{ contractRevisionId: string | null }>("SELECT contract_rev_id AS contractRevisionId FROM campaign WHERE id = ?", [runId]);
  if (state === "applied" && (change.impact.failure || pendingChangeRevision(ctx.tx, runId) !== undefined)) return reject("change_stale");
  if (state === "applied" && canonicalJson({ ...campaign, ...changePlanBasis(ctx.tx, runId) }) !== canonicalJson(basis)) return reject("change_stale");
  if (state === "applied") checkShown(ctx, runId, id, shown);
  return save(ctx, deps, { id, runId, rev: change.rev, state, preview, shown, impact: change.impact, resetResult: run.wait_reason === "result_ready" });
}

type Shown = NonNullable<ReturnType<typeof shownPreview>>;

function checkShown(ctx: OperationContext, runId: string, id: string, shown: Shown): void {
  if (!shown.form) return checkedPreview(ctx, runId, id, shown.preview);
  if (shown.form.fingerprint !== changeAlternativesFingerprint(ctx.tx, runId, shown.form)) reject("change_stale");
  // Объединённый отпечаток уже проверен; проверка захватов относится только к выбранному варианту.
  checkedPreview(ctx, runId, id, shown.preview, true);
}

function closeChoice(ctx: TargetContext, nodeId: string, runId: string, id: string, shown: Shown, decision: string, applied: boolean): void {
  // При повторном разборе развилка могла исчезнуть. Её вопрос всё равно закрывает это же решение.
  const questionId = shown.form?.questionId ?? changeQuestionId(ctx.tx, runId, id);
  if ((!shown.form || !applied) && readQuestion(ctx.tx, questionId)?.status !== "open") return;
  if (!closeByDecision(ctx.tx, { now: ctx.now, actor: { ...ctx.actor }, originNodeId: nodeId,
    correlationId: ctx.envelope.correlation_id, newId: ctx.newId }, runId, questionId, decision)) reject("change_stale");
}

function save(ctx: TargetContext, deps: ChangeDecisionPort, input: { id: string; runId: string; rev: number; state: "applied" | "rejected"; preview: ChangePreview; shown: Shown; impact: unknown; resetResult: boolean }) {
  const { id, runId, rev, state, preview, shown, impact, resetResult } = input;
  const by = { actor: ctx.actor.id, now: ctx.now, newId: ctx.newId };
  const applied = state === "applied";
  const basis = shown.form && applied ? canonicalJson([preview.previewHash, shown.chosen]) : preview.previewHash;
  const decision = deps.recordDecision(ctx.tx, runId, id, applied ? "change_apply" : "change_reject", basis, by);
  closeChoice(ctx, deps.nodeId, runId, id, shown, decision, applied);
  const contract = applied ? deps.reviseAcceptedContract(ctx.tx, runId, { changeId: id, decision, preview }, by) : null;
  if (applied && !contract) return reject("history_invalid");
  if (contract && preview.kind === "plan") {
    const facts = preview.positions.flatMap(row => row.effect !== "keep" && row.fact ? [row.fact] : []);
    if (!deps.invalidate(ctx, { runId, after: contract, bundleIds: facts.flatMap(row => row.bundles),
      evidenceIds: facts.flatMap(row => row.evidence) })) return reject("change_stale");
  }
  const pending = applied ? replaceTasks(ctx, runId, preview) : [];
  if (applied) retargetDependencies(ctx, runId, preview);
  ctx.tx.updateByRev({ table: "change_request", key: { column: "id", value: id }, rev,
    set: { state, decision_id: decision, applied_contract_rev_id: contract ?? null, updated_at: ctx.now,
      ...(applied && shown.applied ? { impact_json: JSON.stringify({ ...(impact as object), proposal: shown.applied }) } : {}) } });
  if (applied && !sealAppliedChange(ctx.tx, runId, id, by)) return reject("history_invalid");
  if (applied && resetResult) deps.resetResult(ctx.tx, runId, by);
  touchRun(ctx.tx, runId);
  return { entityRefs: [{ type: "change_request", id, rev: rev + 1 }], newRev: rev + 1,
    payload: { state, decision_id: decision }, pending };
}

type Stamp = { actor: string; now: number; newId: () => string };
export interface ChangeDecisionPort {
  readonly nodeId: string;
  run: PipelineRunsPort<Tx>["run"];
  recordDecision(tx: Tx, runId: string, changeId: string, kind: string, basis: string, by: Stamp): string;
  reviseAcceptedContract(tx: Tx, runId: string, edit: { changeId: string; decision: string; preview: ChangePreview }, by: Stamp): string | undefined;
  resetResult(tx: Tx, runId: string, by: Stamp): void;
  invalidate(ctx: OperationContext, input: { runId: string; after: string; bundleIds: readonly string[]; evidenceIds: readonly string[] }): boolean;
}

export function changeDecideOperation(authorize: NonNullable<TaskOperationDeps["authorize"]>, deps: ChangeDecisionPort): OperationDef {
  return {
    name: "change.decide", immediate: true,
    errors: ["invalid_payload", "scope_required", "scope_mismatch", "campaign_not_found", "run_state_conflict", "permission_denied",
      "owner_required", "change_stale", "change_damaged", "history_invalid", "task_not_found", "transition_denied", "task_closed"],
    handler(ctx) {
      if (ctx.actor.kind !== "user" || ctx.actor.via !== "ui" || !ownerProven(ctx)) return reject("owner_required");
      const { campaign } = proveScope({
        ...ctx, allowsTarget: (scope) => authorize({ ...ctx, envelope: { ...ctx.envelope, scope } }, "change.decide")?.allowed === true,
      }, { kind: "campaign" });
      return decide({
        ...ctx, allowsTarget: (scope) => authorize({ ...ctx, envelope: { ...ctx.envelope, scope } }, "task.cancel")?.allowed === true,
        allowsRelated: (scope) => authorize({ ...ctx, envelope: { ...ctx.envelope, scope } }, "task.cancel", { linked: true })?.allowed === true,
      }, campaign, deps);
    },
  };
}
