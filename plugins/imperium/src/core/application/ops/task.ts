import type { RecordOutside } from "../outside-review.ts";
import { SPECIALIST_ROLE } from "../../domain/pipeline-specialist.ts";
import { readSource } from "../../storage/profiles.ts";
import { closeCardWaits } from "../../storage/pipeline-wait-events.ts";
import { boundChange, hasCurrentChangeProposal } from "../../storage/pipeline-change-analysis.ts";
// Операции задач (P3B-04, ADR-0006 §3): create, update, transition, assign, cancel, archive. Внешних эффектов нет:
// остановка попытки при отмене — намерение `request_stop` в outbox, исполняет диспетчер (P3D). Допустимость перехода решает чистое
// правило `transitionRule`, здесь — чтение фактов, проверка права приёмки и запись.
import { recordProviderSubmission } from "../../storage/provider-limits.ts";
import { lastTaskReport } from "../../storage/task-report.ts";
import { cancelReminders, manualAttention } from "../../storage/reminders.ts";
import type { AttemptProgressPort } from "../../ports/attempt-progress.ts";
import type { FreezeCheck, StopRules } from "../../ports/stop.ts";
import type { EventActor } from "../../storage/journal.ts";
import type { Tx } from "../../storage/unit-of-work.ts";
import type { RustCorePort } from "../../domain/dependencies.ts";
import type { ErrorParams } from "../result.ts";
import { proveScope, type TargetContext } from "./scope.ts";
import { isArchivedProfileRevision, isCurrentPublished, neverAttempted } from "../../storage/reassign.ts";
import { AuthorityBody, storedAuthority } from "../review-grant.ts";
import { readExecutionLinks } from "./execution-links.ts";
import { releaseDependents } from "./dependency.ts";
import { ownNodeOf } from "./roster.ts";
import { CheckCommands } from "../../domain/pipeline-commands.ts";
import { OperationError, operationError } from "../errors.ts";
import { commandStop } from "./stop.ts";
import { heldByRun, isPipeline, requireCardRound, requireManual, verdictOwed } from "../pipeline-gate.ts";
import { z } from "zod";
import { checkSingleOwner, LIVE_ASSIGNMENT_STATES, TASK_PHASES, transitionTask, type TaskPhase } from "../../domain/index.ts";
import type { GuardDecision } from "../execute.ts";
import type { PermissionAction } from "../permissions/vocab.ts";
import type { SqlReader } from "../../storage/sql-port.ts";
import type { CommandScope } from "../envelope.ts";
import type { AssignmentEvent, OperationContext, OperationHandler, OperationOutcome, TransitionPayload } from "../registry.ts";
import { reject, rejectTemporary } from "./codes.ts";
import type { PauseDeps } from "./pause.ts";
import { acceptRule, transitionRule } from "./rules.ts";
import { shownMark } from "../shown-mark.ts";
import { authorOf, loadTask, nonEmpty, parsePayload, readCampaign, readTask, type TaskRow } from "./shared.ts";
import { cleanerOf } from "../../storage/sanitizer.ts";

/** Проверка связи с целью (родителя), а не самой цели (P6A-12). */
export interface LinkedCheck { readonly linked: true }

/**
 * Закрепление постоянного исполнителя за созданной попыткой (P3D-11) в транзакции команды. Возвращает отказ, когда
 * закрепить не по чему; реализацию подаёт композиция.
 */
export type ExecutorPinPort = (
  tx: Tx,
  stamp: { readonly now: number; readonly actor: EventActor; readonly correlationId: string; newId(): string },
  link: { readonly taskId: string; readonly assignmentId: string; readonly attemptId: string },
) => { readonly reason?: string } | undefined;

export interface TaskOperationDeps extends PauseDeps {
  readonly recordOutside?: RecordOutside;
  readonly bindAnalysis?: BindAnalysis;
  /** Без порта возврат на доработку отклоняется: попытка без связи с исполнителем не создаётся. */
  readonly executorPin: ExecutorPinPort;
  /** Переходы попытки по принятой команде и при приёмке (D1047): обязательны по той же причине. */
  readonly attempts: AttemptProgressPort<Tx>;
  /** Сверка заморозки новых назначений (P3D-05b): разрешающего значения по умолчанию нет. */
  readonly freeze: FreezeCheck<Tx>;
  /** Остановка живого треда при возврате на доработку (T1552-r1); без порта такой возврат отклоняется. */
  readonly returnStop?: StopRules<Tx>["returnStop"];
  /** Ядро графа зависимостей (P3B-04g). Без него замена на новую цель — `core_unavailable`; снятие проходит. */
  readonly graphCore?: RustCorePort;
  /** К6: начальные критерии-команды задачи; без него `task.create` команд не принимает. */
  readonly commandCriteria?: CloseCommandCriteria;
  /** Снимок §0b.3 по текущей попытке и ревизии в этом Tx. Композиция использует C-QUALITY-1. */
  readonly acceptanceQuality?: (ctx: OperationContext, task: TaskRow) => {
    readonly review_complete: boolean;
    readonly evidence_complete: boolean;
    /** Проверять нечего: задачу без критерия принимает владелец по отчёту (D1184). */
    readonly without_check?: true;
    readonly previous_failures_reviewed?: true;
    /** Постоянный отказ качества со своим кодом; какой из причин быть первой, решает источник (D1000). */
    readonly refusal?: {
      readonly code: "acceptance_requires_criteria" | "acceptance_requires_evidence" | "acceptance_candidate_changed"
        | "acceptance_requires_review" | "acceptance_open_subtask";
      readonly params?: ErrorParams;
    };
  } | undefined;
  /** Запись приёмки (P7-06): строка и запуск, по которому принято; поля идут в событие. */
  readonly recordAcceptance?: (ctx: OperationContext, task: TaskRow) => object;
  /** Проверка права действия на ту же команду (guard тем же снимком): приёмка требует `acceptance.record`, а не права `task.update`. Без зависимости приёмка закрыта. */
  readonly authorize?: (ctx: OperationContext, action: PermissionAction, options?: LinkedCheck) => GuardDecision;
  /** Профиль субъекта команды (порт ревизий): записывается автору результата для проверки независимости. */
  readonly profileIdOf?: (ctx: OperationContext) => string | undefined;
}

const taskRef = (task: TaskRow, rev: number) => ({ type: "task", id: task.id, rev });

/** Перевод фазы одной условной записью; `expected_rev` команды сверяется до вызова. */
function movePhase(ctx: OperationContext, task: TaskRow, to: TaskPhase, set: Record<string, string | number | null> = {}, extra: Record<string, unknown> = {}): OperationOutcome {
  ctx.tx.updateByRev({ table: "task", key: { column: "id", value: task.id }, rev: task.rev, set: { phase: to, updated_at: ctx.now, ...set } });
  // Сдача автора отменяет неушедшее напоминание; у проверяющей работы сдача — не вердикт, её напоминание остаётся.
  if (to === "review" && ctx.tx.get("SELECT 1 AS x FROM pipeline_card WHERE task_id = ? AND kind = 'verify'", [task.id]) === undefined) {
    cancelReminders(ctx.tx, task.id, ctx.now);
    const result = lastTaskReport(ctx.tx, task.id)?.result;
    if (result !== undefined && result !== "fail" && result !== "blocked") recordProviderSubmission(ctx.tx, task.id, ctx.now);
  }
  return { entityRefs: [taskRef(task, task.rev + 1)], newRev: task.rev + 1, payload: { from: task.phase, to, ...extra } };
}

function stepOrReject(from: TaskPhase, to: TaskPhase): void {
  if (!transitionTask(from, to).ok) reject("transition_denied", { from, to });
}

/** Заголовок виден в интерфейсе и в выдаче агенту: класс «текст» (P7-08b). */
const cleanedTitle = (ctx: OperationContext, title: string): string => cleanerOf(ctx.tx)?.text(title) ?? title;

// ── create ─────────────────────────────────────────────────────────────────────────────────────

const CreatePayload = z.object({
  title: nonEmpty, project_id: nonEmpty.optional(), parent_id: nonEmpty.optional(), priority: z.number().int().optional(), commands: CheckCommands.optional(),
  change_analysis_id: nonEmpty.optional(),
}).strict();

type BindAnalysis = (tx: Tx, changeId: string, runId: string, taskId: string, by: { actor: string; now: number }) => boolean;

/** Начальные критерии-команды пишет модуль качества; приложение знает только этот вызов. */
export type CloseCommandCriteria = (tx: Tx, criteria: {
  readonly taskId: string; readonly commands: readonly string[]; readonly actorId: string; readonly originNodeId: string;
  readonly now: number; readonly correlationId: string; newId(): string;
}) => void;

export function taskCreate(close?: CloseCommandCriteria, bindAnalysis?: BindAnalysis): OperationHandler {
  return (ctx) => {
    const p = parsePayload(CreatePayload, ctx);
    // Команды карточки называет только шаг конвейера: от прочих поле — отказ, а не пропуск (К6, T1575).
    if (p.commands !== undefined && (!isPipeline(ctx.actor) || close === undefined)) throw new OperationError(operationError("permission_denied", { reason: "not_granted" }));
    if (p.change_analysis_id !== undefined && (!isPipeline(ctx.actor) || p.commands !== undefined || p.parent_id !== undefined)) {
      throw new OperationError(operationError("permission_denied", { reason: "not_granted" }));
    }
    const { campaign: campaignId, project: projectId } = proveScope(ctx, { kind: "create", body: p });
    const campaign = readCampaign(ctx.tx, campaignId);
    if (!campaign || projectId === undefined) return reject("scope_mismatch");
    if (campaign.state === "completed" || campaign.state === "cancelled") return reject("campaign_completed", { id: campaignId });
    const id = ctx.newId();
    const title = cleanedTitle(ctx, p.title);
    ctx.tx.run(
      "INSERT INTO task (id, campaign_id, project_id, parent_id, title, phase, availability, priority, created_at, updated_at, created_by) VALUES (?, ?, ?, ?, ?, 'inbox', 'runnable', ?, ?, ?, ?)",
      [id, campaignId, projectId, p.parent_id ?? null, title, p.priority ?? 0, ctx.now, ctx.now, ctx.actor.id],
    );
    if (p.change_analysis_id !== undefined && !bindAnalysis?.(ctx.tx, p.change_analysis_id, campaignId, id, { actor: ctx.actor.id, now: ctx.now })) {
      throw new OperationError(operationError("permission_denied", { reason: "not_granted" }));
    }
    if (p.commands !== undefined) {
      close!(ctx.tx, {
        taskId: id, commands: p.commands, actorId: ctx.actor.id, originNodeId: ownNodeOf(ctx), now: ctx.now,
        correlationId: ctx.envelope.correlation_id, newId: ctx.newId,
      });
    }
    return { entityRefs: [{ type: "task", id, rev: 1 }], newRev: 1, payload: { title, campaign_id: campaignId } };
  };
}

// ── update ─────────────────────────────────────────────────────────────────────────────────────

const UpdatePayload = z.object({ title: nonEmpty.optional(), priority: z.number().int().optional() }).strict();

export function taskUpdate(): OperationHandler {
  return (ctx) => {
    const p = parsePayload(UpdatePayload, ctx);
    if (p.title === undefined && p.priority === undefined) return reject("invalid_payload", { field: "payload" });
    const task = loadTask(ctx);
    ctx.checkRev(task.rev);
    if (task.phase === "archived" || task.phase === "cancelled") return reject("task_closed", { phase: task.phase });
    const set: Record<string, string | number> = { updated_at: ctx.now };
    if (p.title !== undefined) set.title = cleanedTitle(ctx, p.title);
    if (p.priority !== undefined) set.priority = p.priority;
    ctx.tx.updateByRev({ table: "task", key: { column: "id", value: task.id }, rev: task.rev, set });
    return { entityRefs: [taskRef(task, task.rev + 1)], newRev: task.rev + 1, payload: { fields: Object.keys(set).filter((k) => k !== "updated_at") } };
  };
}

// ── transition ─────────────────────────────────────────────────────────────────────────────────
// Защищённая операция (P3B-13): право по факту проверяет обёртка (`register.ts`), подготовка изменения только читает и
// возвращает закрытую форму, а пишет общий код ниже по снимку цели.

/** §0a.7 №5: применённый `change_request` той же кампании. */
function changeApplied(ctx: OperationContext, task: TaskRow, id: string | undefined): boolean {
  const row = id === undefined ? undefined : ctx.tx.get<{ state: string; campaign_id: string }>("SELECT state, campaign_id FROM change_request WHERE id = ?", [id]);
  return row !== undefined && row.state === "applied" && row.campaign_id === task.campaign_id;
}

/** Причины guard, не зависящие от решения (состояние прав не загружено): отказ временный, за `command_id` не сохраняется. */
const UNSTABLE_REASONS: readonly string[] = ["snapshot_unavailable", "env_mode_required", "guard_invalid"];

/** Новая попытка возврата на доработку — всё, кроме идентификатора и задачи: их ставит общий код. */
const NewAttempt = z.object({
  assignment_id: z.string(), node_id: z.string(), host_id: z.string().nullable(),
  fence_epoch: z.number().int(), fence_attempt: z.number().int(), attempt_no: z.number().int(),
  replace_assignment: z.literal(true).optional(),
}).strict();

/** Подготовленное изменение перехода — закрытая форма: лишнее поле есть ошибка протокола. */
const Prepared = z.object({
  change_request_id: z.string().optional(),
  author: z.object({ actor_id: z.string().optional(), profile_id: z.string().optional(), attempt_id: z.string().optional() }).strict().optional(),
  attempt: NewAttempt.optional(),
}).strict();
export type PreparedTransition = z.output<typeof Prepared>;

export interface PreparationInput {
  /** Контекст команды для портов: писателя в нём нет. */
  readonly ctx: OperationContext;
  readonly reader: SqlReader;
  /** Снимок цели до записи; неизменяем. */
  readonly task: Readonly<TaskRow>;
  readonly payload: Readonly<TransitionPayload>;
  checkRev(actual: number): void;
  /** Тот же проверяющий на названной области; `undefined` — проверяющего нет. */
  authorize(action: PermissionAction, scope: CommandScope, options?: LinkedCheck): GuardDecision | undefined;
}

export type TransitionPreparation = (input: PreparationInput) => PreparedTransition;

/** Приёмка: действие `acceptance.record` на фактах этого результата; независимость решает guard по идентичности (субъект, профиль, попытка). Возвращает выданное право для журнала. */
function requireAcceptance(ctx: OperationContext, deps: TaskOperationDeps, task: TaskRow): unknown {
  const scope = { task: task.id, project: task.project_id, campaign: task.campaign_id };
  const decision = deps.authorize?.({ ...ctx, envelope: { ...ctx.envelope, scope } }, "acceptance.record");
  if (decision === undefined) return reject("acceptance_not_permitted", { reason: "authorizer_missing" });
  if (decision.allowed) return verifiedAcceptance(ctx, deps, task, decision.permission);
  const code = typeof decision.code === "string" ? decision.code : "guard_invalid";
  if (code === "separation_violation") return reject("self_acceptance_denied", { task: ctx.envelope.scope.task ?? "" });
  if (UNSTABLE_REASONS.includes(code)) return rejectTemporary("acceptance_not_permitted", { reason: code });
  return reject("acceptance_not_permitted", { reason: code });
}

const unknownQuality = () => rejectTemporary("acceptance_not_permitted", { reason: "snapshot_unavailable" });

function verifiedAcceptance(ctx: OperationContext, deps: TaskOperationDeps, task: TaskRow, permission: unknown) {
  const quality = deps.acceptanceQuality?.(ctx, task);
  if (!quality || !permission || !deps.recordAcceptance) return unknownQuality();
  if (typeof quality.review_complete !== "boolean" || typeof quality.evidence_complete !== "boolean") return unknownQuality();
  if (quality.refusal !== undefined) return reject(quality.refusal.code, quality.refusal.params);
  // Неполнота без названной причины — не факт, а сломанный источник.
  const reviewedFailures = isPipeline(ctx.actor) && quality.previous_failures_reviewed === true;
  if (quality.without_check !== true && !reviewedFailures && (quality.review_complete !== true || quality.evidence_complete !== true)) return unknownQuality();
  return permission;
}

// ── accept ─────────────────────────────────────────────────────────────────────────────────────

/**
 * Всё, что `task.accept` проверяет по строкам базы до качества: тело, ревизия, полная область, фаза, показанное. Те же условия читает
 * предварительный допуск перед чтениями хоста.
 */
export function acceptTarget(ctx: TargetContext): TaskRow {
  const { shown_mark } = parsePayload(z.strictObject({ shown_mark: z.string().optional() }), ctx);
  if (ctx.envelope.expected_rev === undefined) reject("invalid_payload", { field: "expected_rev" });
  // Одной задачи в области мало: слой проекта приёмщика отвечает по проекту и кампании (D517).
  if (ctx.envelope.scope.project === undefined || ctx.envelope.scope.campaign === undefined) reject("scope_required");
  const task = loadTask(ctx);
  ctx.checkRev(task.rev);
  const decision = acceptRule(task.phase);
  if (!decision.ok) reject(decision.code, decision.params);
  requireSettledAttempt(ctx, task);
  requireCardRound(ctx.tx, ctx.actor, task.id);
  // Последним: старая ревизия и чужая фаза называют себя сами. Нет отпечатка — тоже не то, что показано (T1566); шагу
  // конвейера ничего не показывают.
  if (!isPipeline(ctx.actor) && shown_mark !== shownMark(ctx.tx, task.id)) reject("acceptance_shown_changed");
  return task;
}

/**
 * Тред этих попыток может появиться или ещё работает: приёмка не закрывает их молча и ждёт подтверждения (D1047, D1059).
 * `lost` сюда не входит: тред удалён или в архиве, держать место нечему (D1090).
 */
const UNSETTLED_ATTEMPT: readonly string[] = ["unknown", "stop_requested"];

/** `dispatching` без треда — пуск ещё в пути: закрытая попытка освободила бы место, а тред появился бы после приёмки. */
function requireSettledAttempt(ctx: TargetContext, task: TaskRow): void {
  const attempt = ctx.tx.get<{ execution_state: string; thread_id: string | null }>(
    "SELECT a.execution_state, a.thread_id FROM task t JOIN execution_attempt a ON a.id = t.current_attempt_id WHERE t.id = ?", [task.id]);
  if (attempt === undefined) return;
  const launching = attempt.execution_state === "dispatching" && attempt.thread_id === null;
  if (launching || UNSETTLED_ATTEMPT.includes(attempt.execution_state)) reject("attempt_still_open", { state: attempt.execution_state });
}

/** Приёмка — отдельная операция под `acceptance.record` (D410): `review → accepted`. Права править задачу не даёт. */
export function taskAccept(deps: TaskOperationDeps): OperationHandler {
  return (ctx) => {
    const task = acceptTarget(ctx);
    if (boundChange(ctx.tx, task.id) && (!isPipeline(ctx.actor) || !hasCurrentChangeProposal(ctx.tx, task.id))) {
      return reject("acceptance_not_permitted", { reason: "change_proposal_required" });
    }
    const acceptance = requireAcceptance(ctx, deps, task);
    // Запись приёмки читает попытку, пока она открыта.
    const recorded = deps.recordAcceptance!(ctx, task);
    deps.attempts.closeForAcceptance(ctx.tx, task.id, ctx.now);
    const outcome = movePhase(ctx, task, "accepted", {}, { acceptance, ...recorded });
    releaseDependents(ctx, task.id);
    return outcome;
  };
}

type ExecutionLinks = NonNullable<ReturnType<typeof readExecutionLinks>>;

function reviewLinks(ctx: OperationContext, task: TaskRow, to: TaskPhase): ExecutionLinks | undefined {
  if (task.phase !== "review" || to !== "work") return undefined;
  return returnLinks(ctx, task);
}

function returnLinks(ctx: OperationContext, task: TaskRow): ExecutionLinks {
  const links = readExecutionLinks(ctx.tx, task);
  if (!links) return reject("attempt_not_creatable", { task: task.id });
  const a = links.assignment;
  if (a && !LIVE_ASSIGNMENT_STATES.some((state) => state === a.state)) return reject("attempt_not_creatable", { task: task.id });
  return links;
}

function attemptBase(task: TaskRow, links: ExecutionLinks) {
  const { assignment: a, attempt: prev } = links;
  if (prev) return { ...prev, fence_attempt: prev.fence_attempt + 1 };
  if (!a) return reject("attempt_not_creatable", { task: task.id });
  return { assignment_id: a.id, node_id: a.assignee_node_id, host_id: a.assignee_host_id, fence_epoch: a.epoch, fence_attempt: 1 };
}

/** §0a.7 №6: возврат на доработку — новая попытка; прежняя остаётся (fencing). Создать нечего — отказ, фаза не меняется. */
function nextAttempt(ctx: OperationContext, task: TaskRow, links: ExecutionLinks): z.output<typeof NewAttempt> {
  const { assignment_id, node_id, host_id, fence_epoch, fence_attempt } = attemptBase(task, links);
  const no = (ctx.tx.get<{ n: number }>("SELECT MAX(attempt_no) AS n FROM execution_attempt WHERE task_id = ?", [task.id])?.n ?? 0) + 1;
  return { assignment_id, node_id, host_id, fence_epoch, fence_attempt, attempt_no: no };
}

/** Поля события перехода сверх `from` и `to`; автора пишет только сдача на проверку. */
function transitionFields(input: PreparationInput, deps: TaskOperationDeps): PreparedTransition {
  const { ctx, task, payload } = input;
  return {
    ...(payload.change_request_id === undefined ? {} : { change_request_id: payload.change_request_id }),
    ...(payload.to === "review" ? { author: authorOf(ctx, task, deps.profileIdOf?.(ctx)) } : {}),
  };
}

/** Подготовка изменения `task.transition`: писателя у неё нет, отмена и архив сюда не попадают (`transitionRule`). */
/**
 * Карточку заявки вручную не двигают (`requireManual`); на проверку её сдаёт исполнитель, а проверяющую работу — только
 * после вердикта. Шагу конвейера это уже сказал его допуск.
 */
function requireHands(ctx: OperationContext, taskId: string, toReview: boolean): void {
  requireManual(ctx, taskId, toReview);
  const owed = toReview && ctx.actor.kind === "agent" ? verdictOwed(ctx.tx, taskId) : undefined;
  if (owed !== undefined) reject("verdict_required", { task: owed });
}

export function transitionPreparation(deps: TaskOperationDeps): TransitionPreparation {
  return (input) => {
    const { ctx, task, payload } = input;
    requireHands(ctx, task.id, payload.to === "review");
    const links = reviewLinks(ctx, task, payload.to);
    input.checkRev(task.rev);
    const decision = transitionRule({
      from: task.phase, to: payload.to, changeApplied: payload.to === "analysis" && changeApplied(ctx, task, payload.change_request_id),
      previousAttempt: links?.attempt ?? null,
    });
    if (!decision.ok) return reject(decision.code, decision.params);
    return links ? { attempt: nextAttempt(ctx, task, links) } : transitionFields(input, deps);
  };
}

/** Автор — только у сдачи, новая попытка — только у возврата на доработку; приёмка переходом не идёт. */
function closedChange(ctx: OperationContext, task: TaskRow, to: TaskPhase, prepared: unknown): PreparedTransition {
  const parsed = Prepared.safeParse(prepared);
  if (!parsed.success) throw new Error("Переход: подготовленное изменение вне закрытой формы.");
  const change = parsed.data;
  const returning = task.phase === "review" && to === "work";
  const fits = to !== "accepted" && (change.author !== undefined) === (to === "review") && (change.attempt !== undefined) === returning;
  if (!fits) throw new Error("Переход: подготовленное изменение не отвечает цели.");
  if (change.attempt && ctx.tx.get("SELECT 1 AS x FROM assignment WHERE id = ? AND task_id = ?", [change.attempt.assignment_id, task.id]) === undefined) {
    throw new Error("Переход: новая попытка не по назначению этой задачи.");
  }
  return change;
}

/** Возврат на доработку: новая попытка этой задачи и перенос указателя на неё. */
function returnToWork(ctx: OperationContext, task: TaskRow, attempt: z.output<typeof NewAttempt>, pin: ExecutorPinPort | undefined): OperationOutcome {
  if (!pin) return reject("executor_unresolved");
  const id = ctx.newId();
  ctx.tx.run(
    "INSERT INTO execution_attempt (id, task_id, assignment_id, attempt_no, node_id, host_id, fence_epoch, fence_attempt, execution_state, created_at, updated_at, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'queued', ?, ?, ?)",
    [id, task.id, attempt.assignment_id, attempt.attempt_no, attempt.node_id, attempt.host_id, attempt.fence_epoch, attempt.fence_attempt, ctx.now, ctx.now, ctx.actor.id],
  );
  const refused = pin(
    ctx.tx, { now: ctx.now, actor: { ...ctx.actor }, correlationId: ctx.envelope.correlation_id, newId: ctx.newId },
    { taskId: task.id, assignmentId: attempt.assignment_id, attemptId: id },
  );
  if (refused) return reject("executor_unresolved", { ...refused });
  const changed = attempt.replace_assignment === true;
  const assignment: Record<string, string> = changed ? { current_assignment_id: attempt.assignment_id } : {};
  const moved = movePhase(ctx, task, "work", { ...assignment, current_attempt_id: id }, {
    previous_attempt_id: task.current_attempt_id, new_attempt_id: id,
    ...(changed ? { previous_assignment_id: task.current_assignment_id, assignment_id: attempt.assignment_id } : {}),
  });
  return changed ? { ...moved, assignmentEvents: [returnedAssignmentEvent(ctx, task, attempt.assignment_id)] } : moved;
}

function returnedAssignmentEvent(ctx: OperationContext, task: TaskRow, id: string): AssignmentEvent {
  const prior = ctx.tx.get<{ profile: string; node: string }>(
    "SELECT profile_revision_id AS profile, assignee_node_id AS node FROM assignment WHERE id = ?", [id],
  )!;
  return {
    entityRefs: [taskRef(task, task.rev + 1), { type: "assignment", id, rev: 1 }],
    payload: { assignment_id: id, profile_revision_id: prior.profile, assignee_node_id: prior.node, superseded_assignment_id: task.current_assignment_id },
  };
}

/** Единственная запись перехода — по снимку цели; после неё фаза и ревизия сверяются с требуемыми. */
export function applyTransition(ctx: OperationContext, task: TaskRow, to: TaskPhase, prepared: unknown, pin: ExecutorPinPort | undefined): OperationOutcome {
  const change = closedChange(ctx, task, to, prepared);
  const { attempt, ...fields } = change;
  const outcome = attempt ? returnToWork(ctx, task, attempt, pin) : movePhase(ctx, task, to, {}, fields);
  const written = ctx.tx.get<{ phase: string; rev: number }>("SELECT phase, rev FROM task WHERE id = ?", [task.id]);
  if (written?.phase !== to || written.rev !== task.rev + 1) throw new Error("Переход: записанное состояние не совпало с требуемым.");
  return outcome;
}

/**
 * `review.request` и `review.reject` (P7-06): те же правила перехода, что у `task.transition`, под своими именами —
 * история авторства читает их наравне с переходом.
 */
export function moveThroughReview(
  ctx: TargetContext, deps: TaskOperationDeps, from: "work" | "review", { comment, attempt_id, profile }: {
    readonly comment?: string; readonly attempt_id?: string; readonly profile?: string;
  } = {},
): OperationOutcome {
  const task = loadTask(ctx);
  // Возврат карточки заявки вручную не делается вовсе; передать на проверку вправе её исполнитель.
  requireHands(ctx, task.id, from === "work");
  if (attempt_id !== undefined) return returnUnreported(ctx, deps, task, attempt_id, comment);
  return reviewMove(ctx, deps, task, from, comment, profile);
}

function reviewMove(ctx: TargetContext, deps: TaskOperationDeps, task: TaskRow, from: "work" | "review", comment?: string, profile?: string): OperationOutcome {
  const to = from === "work" ? "review" : "work";
  const stopping = from === "review" && task.phase === "review" && closeReturned(ctx, deps, task);
  const links = reviewLinks(ctx, task, to);
  ctx.checkRev(task.rev);
  if (task.phase !== from) return reject("transition_denied", { from: task.phase, to });
  // Прежняя попытка, чью остановку только что записали, новой не мешает: пуск закрыт до подтверждения.
  const decision = transitionRule({ from, to, changeApplied: false, previousAttempt: stopping ? null : links?.attempt ?? null });
  if (!decision.ok) return reject(decision.code, decision.params);
  const reassigned = links && profile !== undefined ? returnAssignment(ctx, task, profile) : undefined;
  const change = links ? { attempt: attemptAfterReturn(ctx, task, links, reassigned) } : { author: authorOf(ctx, task, deps.profileIdOf?.(ctx)) };
  return withNote(ctx, applyTransition(ctx, task, to, change, deps.executorPin), comment);
}

function attemptAfterReturn(ctx: OperationContext, task: TaskRow, links: ExecutionLinks, assignment: string | undefined) {
  const prior = nextAttempt(ctx, task, links);
  return assignment === undefined ? prior : { ...prior, assignment_id: assignment, replace_assignment: true as const };
}

/** Замечание возврата ложится в событие: его читает поручение новой попытки (T1552). */
const withNote = (ctx: OperationContext, outcome: OperationOutcome, note: string | undefined): OperationOutcome =>
  note === undefined ? outcome : { ...outcome, payload: { ...(outcome.payload as object), comment: cleanedTitle(ctx, note) } };

/** У отдельной задачи без отчёта возврат оставляет фазу work. Старый тред гасится тем же способом, что после ревью. */
function returnUnreported(ctx: TargetContext, deps: TaskOperationDeps, task: TaskRow, attempt: string, comment?: string): OperationOutcome {
  ctx.checkRev(task.rev);
  if (task.current_attempt_id !== attempt) return reject("scope_mismatch", { field: "attempt_id" });
  if (ctx.actor.kind !== "user" || task.phase !== "work" || manualAttention(ctx.tx, attempt) === undefined) {
    return reject("transition_not_available", { from: task.phase, to: "work" });
  }
  const links = returnLinks(ctx, task);
  if (!closeReturned(ctx, deps, task)) return reject("attempt_still_open");
  cancelReminders(ctx.tx, task.id, ctx.now);
  return withNote(ctx, returnToWork(ctx, task, nextAttempt(ctx, task, links), deps.executorPin), comment);
}

/** Тред этих попыток жив либо может быть жив: возврат его останавливает (T1552-r1). Архивный ход идёт ещё полминуты. */
const LIVE_THREAD: readonly string[] = ["dispatching", "running", "awaiting_input", "lost"];

/**
 * Возвращают сданный результат (T1552). Неясную попытку и пуск в пути отклоняет то же правило, что приёмка. Живой тред
 * останавливается этой же операцией: место занято и новый пуск закрыт, пока остановка не подтверждена, — двух работающих
 * тредов у задачи не бывает. Без треда прежняя попытка просто закончена. `true` — остановка записана.
 */
function closeReturned(ctx: TargetContext, deps: TaskOperationDeps, task: TaskRow): boolean {
  ctx.checkRev(task.rev);
  requireSettledAttempt(ctx, task);
  const attempt = ctx.tx.get<{ id: string; execution_state: string; thread_id: string | null }>(
    "SELECT a.id, a.execution_state, a.thread_id FROM task t JOIN execution_attempt a ON a.id = t.current_attempt_id WHERE t.id = ?", [task.id]);
  if (attempt === undefined) return false;
  if (attempt.thread_id === null || !LIVE_THREAD.includes(attempt.execution_state)) {
    deps.attempts.closeReturned(ctx.tx, task.id, ctx.now);
    return false;
  }
  // Без порта остановки живой тред не закрывается молча: переход откажет `attempt_still_open`.
  return deps.returnStop?.(ctx.tx, attempt.id, commandStop(ctx)) ?? false;
}

// ── assign ─────────────────────────────────────────────────────────────────────────────────────

const AssignPayload = z.object({
  profile_revision_id: nonEmpty, assignee_node_id: nonEmpty, assignee_host_id: nonEmpty.optional(),
  authority: AuthorityBody.default({}), side_effecting: z.boolean().default(false), retry_on_absence: z.boolean().default(false),
}).strict();

/** R13: после завершения кампании новых назначений нет; приостановленная кампания их тоже не принимает. */
function checkCampaignOpen(ctx: OperationContext, task: TaskRow): void {
  const state = readCampaign(ctx.tx, task.campaign_id)?.state;
  if (state === undefined) reject("campaign_not_found", { id: task.campaign_id });
  if (state === "completed" || state === "cancelled") reject("campaign_completed", { id: task.campaign_id });
  if (state === "paused") reject("campaign_paused", { id: task.campaign_id });
}

/** После паузы задача не назначается; код соответствует причине паузы (§5б). */
function checkNotPaused(task: TaskRow): void {
  if (task.availability !== "paused") return;
  reject(task.block_reason === "paused_by_owner" ? "paused_by_owner" : "paused_unverified", { id: task.id });
}

type AssignmentInput = z.output<typeof AssignPayload>;
type Replacement = { readonly id: string; readonly rev: number };
type AssignmentStamp = { readonly state: "offered" | "accepted"; readonly epoch: number };

function insertAssignment(ctx: OperationContext, task: TaskRow, p: AssignmentInput, stamp?: AssignmentStamp): string {
  const id = ctx.newId();
  const epoch = stamp?.epoch ?? ctx.tx.get<{ epoch: number }>("SELECT epoch FROM cluster ORDER BY epoch DESC LIMIT 1")?.epoch ?? 0;
  // Права исполняются как записаны: значение в них не переписывается, а отклоняется (P7-08b).
  cleanerOf(ctx.tx)?.guard(p.authority);
  ctx.tx.run(
    "INSERT INTO assignment (id, task_id, profile_revision_id, assignee_node_id, assignee_host_id, authority_json, state, retry_on_absence, side_effecting, epoch, created_at, updated_at, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    [id, task.id, p.profile_revision_id, p.assignee_node_id, p.assignee_host_id ?? null, storedAuthority(p.authority.review_tasks, ctx.envelope.command_id), stamp?.state ?? "offered", p.retry_on_absence ? 1 : 0, p.side_effecting ? 1 : 0, epoch, ctx.now, ctx.now, ctx.actor.id],
  );
  return id;
}

/** Задачи поручения — того же проекта и кампании, и на каждую у назначающего есть `task.assign`. */
function checkReviewTasks(ctx: TargetContext, task: TaskRow, ids: readonly string[]): void {
  for (const id of ids) {
    const found = ctx.tx.get("SELECT 1 AS x FROM task WHERE id = ? AND project_id = ? AND campaign_id = ?", [id, task.project_id, task.campaign_id]);
    if (found === undefined) reject("invalid_payload", { field: "authority.review_tasks" });
    if (ctx.allowsTarget?.({ task: id, project: task.project_id, campaign: task.campaign_id }) !== true) reject("scope_mismatch");
  }
}

/**
 * Прежнее назначение, которое уступает место новому; `undefined` — задача свободна. Занятую задачу переназначает только
 * владелец и только на опубликованную ревизию, пока попыток не было (T1572); иначе — `task_has_owner`.
 */
function replacedOwner(ctx: OperationContext, task: TaskRow, revisionId: string): { id: string; rev: number } | undefined {
  const rows = ctx.tx.all<{ id: string; state: string; rev: number }>("SELECT id, state, rev FROM assignment WHERE task_id = ?", [task.id]);
  if (checkSingleOwner(rows).ok) return undefined;
  const allowed = ctx.actor.kind === "user" && neverAttempted(ctx.tx, task.id) && isCurrentPublished(ctx.tx, revisionId);
  if (!allowed) reject("task_has_owner", { id: task.id });
  return rows.find((row) => (LIVE_ASSIGNMENT_STATES as readonly string[]).includes(row.state));
}

function supersede(ctx: OperationContext, owner: { id: string; rev: number }): void {
  ctx.tx.updateByRev({ table: "assignment", key: { column: "id", value: owner.id }, rev: owner.rev, set: { state: "superseded", updated_at: ctx.now } });
}

function writeAssignment(ctx: OperationContext, task: TaskRow, p: AssignmentInput, replaced?: Replacement, stamp?: AssignmentStamp) {
  const reviewTasks = p.authority.review_tasks;
  // Живое назначение у задачи одно: прежнее снимается до записи нового.
  if (replaced !== undefined) supersede(ctx, replaced);
  const id = insertAssignment(ctx, task, p, stamp);
  ctx.tx.updateByRev({ table: "task", key: { column: "id", value: task.id }, rev: task.rev, set: { current_assignment_id: id, updated_at: ctx.now } });
  return {
    entityRefs: [taskRef(task, task.rev + 1), { type: "assignment", id, rev: 1 }], newRev: task.rev + 1,
    payload: {
      assignment_id: id, assignee_node_id: p.assignee_node_id, profile_revision_id: p.profile_revision_id,
      ...(reviewTasks === undefined ? {} : { review_tasks: reviewTasks }),
      ...(replaced === undefined ? {} : { superseded_assignment_id: replaced.id }),
    },
  };
}

type PriorPipelineAssignment = Replacement & {
  readonly assignee_node_id: string;
  readonly assignee_host_id: string | null;
  readonly retry_on_absence: number;
  readonly side_effecting: number;
  readonly epoch: number;
};

/** Возврат на новое назначение. Указатель задачи сменится одновременно с попыткой после её закрепления. */
function returnAssignment(ctx: OperationContext, task: TaskRow, profile: string): string {
  const prior = pipelineAssignment(ctx, task);
  supersede(ctx, prior);
  const next = pipelineAssignmentBody(prior, profile);
  const retry_on_absence = readSource(ctx.tx, profile)?.roleId !== SPECIALIST_ROLE.id && next.retry_on_absence;
  return insertAssignment(ctx, task, { ...next, retry_on_absence }, { epoch: prior.epoch, state: "accepted" });
}

function pipelineAssignment(ctx: OperationContext, task: TaskRow): PriorPipelineAssignment {
  return ctx.tx.get<PriorPipelineAssignment>(
    "SELECT id, rev, assignee_node_id, assignee_host_id, retry_on_absence, side_effecting, epoch FROM assignment WHERE id = ? AND task_id = ?",
    [task.current_assignment_id, task.id],
  ) ?? reject("card_not_waiting");
}

function pipelineAssignmentBody(prior: PriorPipelineAssignment, profile: string, review?: string[]): AssignmentInput {
  return {
    profile_revision_id: profile, assignee_node_id: prior.assignee_node_id,
    ...(prior.assignee_host_id === null ? {} : { assignee_host_id: prior.assignee_host_id }),
    authority: review === undefined ? {} : { review_tasks: review },
    retry_on_absence: prior.retry_on_absence === 1, side_effecting: prior.side_effecting === 1,
  };
}

/** Явная замена в команде владельца. Проверки карточки и допуска выполнены до записи назначения. */
export function replacePipelineAssignment(ctx: OperationContext, taskId: string, profileId: string, review?: string[]) {
  const task = readTask(ctx.tx, taskId) ?? reject("card_not_waiting");
  const prior = pipelineAssignment(ctx, task);
  return writeAssignment(ctx, task, pipelineAssignmentBody(prior, profileId, review), prior,
    { epoch: prior.epoch, state: task.current_attempt_id === null ? "offered" : "accepted" });
}

/** `report` получает факт «тело поручает приёмку» до любой записи: по нему обёртка решает, кто вправе поручать. */
export function taskAssign(deps: Pick<TaskOperationDeps, "freeze">, report: (grantsReview: boolean) => void): OperationHandler {
  return (ctx) => {
    const p = parsePayload(AssignPayload, ctx);
    const reviewTasks = p.authority.review_tasks;
    report(reviewTasks !== undefined);
    const task = loadTask(ctx, p.assignee_node_id);
    requireManual(ctx, task.id);
    ctx.checkRev(task.rev);
    checkCampaignOpen(ctx, task);
    if (task.phase === "accepted" || task.phase === "archived" || task.phase === "cancelled") reject("task_closed", { phase: task.phase });
    checkNotPaused(task);
    const replaced = replacedOwner(ctx, task, p.profile_revision_id);
    if (isArchivedProfileRevision(ctx.tx, p.profile_revision_id)) reject("profile_archived");
    // P3D-05b: в той же единице, что и запись назначения.
    if (deps.freeze.assignmentFrozen(ctx.tx, task.id, p.assignee_node_id)) reject("frozen", { id: task.id });
    checkReviewTasks(ctx, task, reviewTasks ?? []);
    return writeAssignment(ctx, task, p, replaced);
  };
}

// ── cancel, archive ────────────────────────────────────────────────────────────────────────────

export function taskCancel(): OperationHandler {
  return (ctx) => {
    const task = loadTask(ctx);
    ctx.checkRev(task.rev);
    stepOrReject(task.phase, "cancelled");
    const outcome = movePhase(ctx, task, "cancelled");
    closeCardWaits(ctx.tx, task.id, ctx.now);
    // Остановку исполняет диспетчер: здесь только намерение, повтор того же ключа строки не создаёт.
    const intent = {
      kind: "request_stop", effectClass: "idempotent" as const, dedupeKey: `request_stop:${task.id}`,
      payload: { task_id: task.id, attempt_id: task.current_attempt_id, assignment_id: task.current_assignment_id },
    };
    return { ...outcome, pending: [intent] };
  };
}

export function taskArchive(): OperationHandler {
  return (ctx) => {
    const task = loadTask(ctx);
    ctx.checkRev(task.rev);
    if (heldByRun(ctx.tx, task.id)) reject("pipeline_managed");
    stepOrReject(task.phase, "archived");
    return movePhase(ctx, task, "archived");
  };
}
