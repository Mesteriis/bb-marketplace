import { damagedChange } from "../../storage/applied-pipeline-change.ts";
import { INTRODUCTION_BINDING_LOST } from "../../domain/introduction.ts";
import { requestedScopePaths } from "../../storage/pipeline-card-scope.ts";
import { currentSpecialist } from "../../storage/pipeline-specialist.ts";
// К11 (T1575, contract.md «Команды»): `pipeline.run.return` и `pipeline.run.repeat`. Что сделать с карточками, решает
// чистая функция за портом; здесь это делается командами ядра в одной транзакции: отмена и заведение задач. Треды
// отменённых останавливает ядро по намерениям команды. Прежние принятые результаты исследования остаются в архиве.
import { z } from "zod";
import { isSuccess, type TaskPhase } from "../../domain/vocab.ts";
import type { ControlAction, ControlTarget, RunStamp } from "../../ports/pipeline-runs.ts";
import { ownerProven, type AssignmentEvent, type OperationContext, type OperationHandler, type OperationOutcome, type PendingIntent } from "../registry.ts";
import { reject } from "./codes.ts";
import { changeRetryModel } from "./pipeline-model-retry.ts";
import type { ModelBody } from "../view/pipeline-facts.ts";
import type { PipelineRunDeps } from "./pipeline-run.ts";
import { proveScope } from "./scope.ts";
import { parsePayload } from "./shared.ts";
import { replacePipelineAssignment, taskCancel, taskCreate } from "./task.ts";
import { launchWaitHasThread } from "../../storage/uncertain-card-launch.ts";

/** Замечание уходит в поручение исполнителя: предел — чтобы поручение оставалось запускаемым. */
const MAX_NOTE = 4_000;
const filled = z.string().refine((value) => value.trim() !== "");
const note = filled.refine((value) => [...value].length <= MAX_NOTE);
export const RUN_RETURN_PAYLOAD = z.strictObject({ stage_key: filled, note });
/** Повтор стадии либо ответ на вопрос одной карточки — ровно одно из двух. */
export const RUN_REPEAT_PAYLOAD = z.strictObject({
  stage_key: filled.optional(), card_id: filled.optional(), note: note.optional(),
  model: z.strictObject({ provider_id: filled, model_id: filled }).optional(),
  show_as_is: z.literal(true).optional(),
  protected_action: z.enum(["allow", "return"]).optional(),
}).refine((body) => (body.stage_key === undefined) !== (body.card_id === undefined))
  .refine((body) => body.model === undefined || (body.card_id !== undefined && body.note === undefined))
  .refine((body) => !body.show_as_is || (body.card_id !== undefined && body.note === undefined && body.model === undefined))
  .refine((body) => body.protected_action === undefined ||
    (body.card_id !== undefined && body.note === undefined && body.model === undefined && body.show_as_is === undefined));

/** Название «Доработки» на доске. */
const EXTRA_TITLE = "Доработка по замечанию";
/** Остановленная и законченная заявки назад не идут; в бэклоге стадий ещё нет. */
const FROM: ReadonlySet<string> = new Set(["running", "paused", "waiting_owner"]);

export const CONTROL_STAGE_ERRORS = [
  "invalid_payload", "scope_required", "scope_mismatch", "campaign_not_found", "campaign_completed", "task_not_found", "transition_denied",
  "run_state_conflict", "stage_not_found", "stage_ahead", "card_not_found", "card_not_waiting", "attempt_still_open",
  "profile_unavailable", "verifier_same_model", "frozen", "host_unknown", "host_required", "rights_outside_template",
  "executor_not_attested", "catalog_unavailable", "validation_failed", "grant_mismatch", "model_unavailable", "owner_required", INTRODUCTION_BINDING_LOST,
] as const;

/**
 * Отмена карточки — той же операцией, что у владельца: задача закрывается, а намерение остановить её треды уходит в очередь и
 * разворачивается тактом остановок.
 */
function cancel(ctx: OperationContext, campaign: string, task: string): readonly PendingIntent[] {
  // Уже закрытую работу повторно не отменяют: перехода из неё нет, и откатилась бы вся команда.
  const { phase } = ctx.tx.get<{ phase: TaskPhase }>("SELECT phase FROM task WHERE id = ?", [task])!;
  if (phase === "cancelled" || phase === "archived" || isSuccess(phase)) return [];
  const outcome = taskCancel()({ ...ctx, checkRev: () => undefined, envelope: { ...ctx.envelope, scope: { campaign, task }, payload: {} } });
  return outcome.pending ?? [];
}

/** Задача новой карточки: название — прежней карточки, у «Доработки» своё. */
function create(ctx: OperationContext, deps: PipelineRunDeps, campaign: string, action: Extract<ControlAction, { kind: "renew" | "extra" }>, by: RunStamp): void {
  const title = action.kind === "extra" ? EXTRA_TITLE : ctx.tx.get<{ title: string }>("SELECT title FROM task WHERE id = ?", [action.of])!.title;
  const made = taskCreate()({ ...ctx, envelope: { ...ctx.envelope, scope: { campaign }, payload: { title } } });
  const taskId = made.entityRefs[0]!.id;
  const commands = deps.runs.addControlCard(ctx.tx, campaign, taskId, action, by);
  // Команды карточки — обязательные критерии задачи (стык 14): без них проверка командами не пройдёт никогда.
  if (commands.length === 0) return;
  deps.commandCriteria(ctx.tx, {
    taskId, commands, actorId: ctx.actor.id, originNodeId: deps.nodeId, now: ctx.now, correlationId: ctx.envelope.correlation_id, newId: ctx.newId,
  });
}

/** Новый пуск той же работы; нельзя (профиль изъят, попытка не закрывается) — вопрос всё равно снимается заменой работы. */
function relaunch(ctx: OperationContext, deps: PipelineRunDeps, campaign: string, taskId: string, assignments: AssignmentEvent[]): readonly PendingIntent[] {
  const mark = currentSpecialist(ctx.tx, taskId);
  if (mark !== undefined) {
    const assignment = replacePipelineAssignment(ctx, taskId, mark.previousProfile);
    if (!deps.supervision.relaunch(ctx.tx, taskId, ctx.now, assignment.payload.assignment_id)) reject("card_not_waiting");
    assignments.push(assignment);
    return [];
  }
  if (deps.supervision.relaunch(ctx.tx, taskId, ctx.now)) return [];
  if (ctx.tx.get(`SELECT 1 FROM task t JOIN remote_dispatch d ON d.attempt_id = t.current_attempt_id WHERE t.id = ? AND d.state = 'unknown'`, [taskId])) {
    reject("attempt_still_open");
  }
  return deps.runs.replacement(ctx.tx, campaign, taskId).flatMap((action) => apply(ctx, deps, campaign, action, assignments));
}

/** Старый принятый результат остаётся в истории заявки. */
function archive(ctx: OperationContext, task: string): void {
  const row = ctx.tx.get<{ phase: TaskPhase; rev: number }>("SELECT phase, rev FROM task WHERE id = ?", [task])!;
  if (isSuccess(row.phase)) ctx.tx.updateByRev({ table: "task", key: { column: "id", value: task }, rev: row.rev,
    set: { phase: "archived", updated_at: ctx.now } });
}

/** Ответ — намерения, которые команда оставляет очереди. */
function apply(ctx: OperationContext, deps: PipelineRunDeps, campaign: string, action: ControlAction, assignments: AssignmentEvent[]): readonly PendingIntent[] {
  const by: RunStamp = { actor: ctx.actor.id, now: ctx.now };
  if (action.kind === "cancel") return cancel(ctx, campaign, action.task_id);
  if (action.kind === "archive") archive(ctx, action.task_id);
  else if (action.kind === "renew" || action.kind === "extra") create(ctx, deps, campaign, action, by);
  else if (action.kind === "tell") deps.supervision.tell(ctx.tx, action.task_id, action.text, ctx.now);
  else if (action.kind === "relaunch") return relaunch(ctx, deps, campaign, action.task_id, assignments);
  else deps.runs.markCard(ctx.tx, action, by);
  return [];
}

interface Body {
  readonly stage_key?: string;
  readonly card_id?: string;
  readonly note?: string;
  readonly model?: ModelBody;
  readonly show_as_is?: true;
  readonly protected_action?: "allow" | "return";
}

/**
 * Ревизия ответа по карточке — ревизия её записи (`Card.rev`): она растёт и со сменой вопроса, так что старое нажатие не
 * отвечает на новый. Ревизия идущей заявки меняется каждым движением, задачи — от вопроса не меняется.
 */
function checkRevision(ctx: OperationContext, runRev: number, cardId: string | undefined): void {
  const card = cardId === undefined ? undefined : ctx.tx.get<{ rev: number }>("SELECT rev FROM pipeline_card WHERE task_id = ?", [cardId]);
  if (cardId === undefined) ctx.checkRev(runRev);
  else if (card !== undefined) ctx.checkRev(card.rev);
}

function retried(ctx: OperationContext, deps: PipelineRunDeps, campaign: string, stageKey: string): OperationOutcome {
  const refused = deps.runs.retried(ctx.tx, campaign, stageKey, { actor: ctx.actor.id, now: ctx.now });
  if (refused !== null) reject(refused, { stage_key: stageKey });
  const after = deps.runs.run(ctx.tx, campaign)!;
  return {
    entityRefs: [{ type: "pipeline_run", id: campaign, rev: after.rev }], newRev: after.rev,
    payload: { stage_key: stageKey, actions: [], to: after.state },
  };
}

function assertRelaunchable(ctx: OperationContext, actions: readonly ControlAction[]): void {
  if (actions.some(action => action.kind === "relaunch" && launchWaitHasThread(ctx.tx, action.task_id))) reject("attempt_still_open");
}

function replaceModel(ctx: OperationContext, deps: PipelineRunDeps, campaign: string, card: string, model: ModelBody): OperationOutcome {
  const plan = deps.runs.answer(ctx.tx, campaign, card, null);
  if (!plan.ok) reject(plan.code);
  assertRelaunchable(ctx, plan.actions);
  const { payload, assignmentEvent } = changeRetryModel(ctx, deps, campaign, card, model);
  const by = { actor: ctx.actor.id, now: ctx.now };
  deps.runs.markCard(ctx.tx, { kind: "unmark", task_id: card }, by);
  deps.runs.answered(ctx.tx, campaign, by);
  const after = deps.runs.run(ctx.tx, campaign)!;
  const { rev } = ctx.tx.get<{ rev: number }>("SELECT rev FROM task WHERE id = ?", [card])!;
  return {
    entityRefs: [{ type: "pipeline_run", id: campaign, rev: after.rev }, { type: "task", id: card, rev }], newRev: after.rev,
    payload: { ...payload, card_id: card, actions: ["unmark"], to: after.state },
    assignmentEvents: [assignmentEvent],
  };
}

function showAsIs(ctx: OperationContext, deps: PipelineRunDeps, campaign: string, card: string): OperationOutcome {
  if (ctx.actor.kind !== "user" || !ownerProven(ctx)) reject("owner_required");
  if (ctx.envelope.expected_rev === undefined) reject("invalid_payload");
  const by = { actor: ctx.actor.id, now: ctx.now };
  if (!deps.runs.showAsIs(ctx.tx, campaign, card, by)) reject("card_not_waiting");
  const after = deps.runs.run(ctx.tx, campaign)!;
  return {
    entityRefs: [{ type: "pipeline_run", id: campaign, rev: after.rev }], newRev: after.rev,
    payload: { card_id: card, show_as_is: true, to: after.state },
  };
}

function protectedWait(ctx: OperationContext, campaign: string, card: string) {
  return ctx.tx.get<{ head_commit: string; wait_params_json: string }>(`SELECT c.head_commit, c.wait_params_json
    FROM pipeline_card c JOIN task t ON t.id = c.task_id
    WHERE c.campaign_id = ? AND c.task_id = ? AND c.wait_reason = 'protected_paths' AND c.round = c.asked_round
      AND c.head_commit IS NOT NULL AND t.phase = 'review'`, [campaign, card]);
}

function answerProtected(ctx: OperationContext, deps: PipelineRunDeps, campaign: string, card: string, choice: "allow" | "return"): OperationOutcome {
  if (ctx.actor.kind !== "user" || !ownerProven(ctx)) reject("owner_required");
  if (ctx.envelope.expected_rev === undefined) reject("invalid_payload");
  const waiting = protectedWait(ctx, campaign, card) ?? reject("card_not_waiting");
  const params = JSON.parse(waiting.wait_params_json) as Record<string, unknown>;
  const by = { actor: ctx.actor.id, now: ctx.now };
  const allowed = choice === "allow" ? requestedScopePaths(params, waiting.head_commit) ?? reject("card_not_waiting") : null;
  const assignments: AssignmentEvent[] = [];
  let pending: readonly PendingIntent[] = [];
  if (allowed === null) {
    const files = typeof params.files === "string" && params.files.length < MAX_NOTE - 100 ? `: ${params.files}` : "";
    const plan = deps.runs.answer(ctx.tx, campaign, card, `Убери изменения защищённых файлов${files}.`);
    if (!plan.ok) reject(plan.code);
    pending = plan.actions.flatMap((action) => apply(ctx, deps, campaign, action, assignments));
  } else {
    deps.runs.allowProtectedPaths(ctx.tx, campaign, allowed, by);
  }
  deps.runs.answered(ctx.tx, campaign, by);
  const after = deps.runs.run(ctx.tx, campaign)!;
  return {
    entityRefs: [{ type: "pipeline_run", id: campaign, rev: after.rev }], newRev: after.rev,
    payload: { card_id: card, protected_action: choice, ...(allowed !== null ? { allowed_paths: allowed } : {}), to: after.state },
    pending, assignmentEvents: assignments,
  };
}

export const returnToStage = (deps: PipelineRunDeps, kind: ControlTarget["kind"]): OperationHandler => (ctx) => {
  const { campaign } = proveScope(ctx, { kind: "campaign" });
  const { stage_key, card_id, note: remark = null, model, show_as_is, protected_action } = parsePayload(kind === "return" ? RUN_RETURN_PAYLOAD : RUN_REPEAT_PAYLOAD, ctx) as Body;
  const run = deps.runs.run(ctx.tx, campaign) ?? reject("campaign_not_found");
  if (run.wait_reason === INTRODUCTION_BINDING_LOST) reject("introduction_binding_lost");
  checkRevision(ctx, run.rev, card_id);
  if (!FROM.has(run.state) || damagedChange(ctx.tx, campaign)) reject("run_state_conflict", { state: run.state });
  if (protected_action !== undefined) return answerProtected(ctx, deps, campaign, card_id!, protected_action);
  if (card_id !== undefined && protectedWait(ctx, campaign, card_id)) reject("card_not_waiting");
  if (show_as_is) return showAsIs(ctx, deps, campaign, card_id!);
  if (model !== undefined) return replaceModel(ctx, deps, campaign, card_id!, model);
  // Отказал шаг самой заявки (стык 15): повтор без замечания только снимает вопрос — стадию не переделывает.
  if (kind === "repeat" && card_id === undefined && remark === null && run.wait_reason === "step_refused") {
    return retried(ctx, deps, campaign, stage_key!);
  }
  const plan = card_id === undefined
    ? deps.runs.control(ctx.tx, campaign, { kind, stage_key: stage_key!, note: remark })
    : deps.runs.answer(ctx.tx, campaign, card_id, remark);
  if (!plan.ok) reject(plan.code, plan.code === "run_state_conflict" ? { state: run.state } : { ...(stage_key === undefined ? {} : { stage_key }) });
  assertRelaunchable(ctx, plan.actions);
  const assignmentEvents: AssignmentEvent[] = [];
  const pending = plan.actions.flatMap((action) => apply(ctx, deps, campaign, action, assignmentEvents));
  const by: RunStamp = { actor: ctx.actor.id, now: ctx.now };
  if (card_id === undefined) deps.runs.returned(ctx.tx, campaign, stage_key!, by);
  else deps.runs.answered(ctx.tx, campaign, by);
  const after = deps.runs.run(ctx.tx, campaign)!;
  return {
    entityRefs: [{ type: "pipeline_run", id: campaign, rev: after.rev }], newRev: after.rev,
    payload: { ...(card_id === undefined ? { stage_key } : { card_id }), actions: plan.actions.map((action) => action.kind), to: after.state },
    pending, assignmentEvents,
  };
};
