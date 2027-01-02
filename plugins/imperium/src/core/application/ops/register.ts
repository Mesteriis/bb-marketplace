// Регистрация операций каталога: действие права берётся из таблицы `operation-actions.ts`, перечень кодов отказа сверяется с
// закрытым списком (T257 R-18). Брошенный обработчиком код вне объявленного перечня — программная ошибка, а не отказ домена.
import type { ServerPair } from "../../domain/role-resources.ts";
import { roleVersionOperations } from "./role-resources.ts";
import { z } from "zod";
import { hasResumeFacts } from "./recompute.ts";
import { loadTask, parsePayload, type TaskRow, witnessedAttempt } from "./shared.ts";
import { OperationError, operationError } from "../errors.ts";
import type { Guard } from "../execute.ts";
import { runningCommand } from "../handler-context.ts";
import { bindFactHandler, ownerProven, PROTECTED_OPERATIONS, type FactDeclaration, type OperationAdmit, type OperationContext, type OperationHandler, type OperationOutcome, type TransitionPayload } from "../registry.ts";
import { admitCardVerdict } from "../card-verdict.ts";
import { admitCardAssign, admitCardCreate, admitCardTransition, isPipeline } from "../pipeline-gate.ts";
import { denial } from "../guard-denial.ts";
import type { CommandScope } from "../envelope.ts";
import type { SqlParams, SqlReader } from "../../storage/sql-port.ts";
import type { Tx } from "../../storage/unit-of-work.ts";
import type { PermissionAction } from "../permissions/vocab.ts";
import { OPERATION_ERROR_CODES, type OperationErrorCode } from "./codes.ts";
import type { TargetContext } from "./scope.ts";
import { actionOf } from "./operation-actions.ts";
import { campaignCreate, campaignFinish, campaignPause, campaignResume, type CampaignCreateDeps } from "./campaign.ts";
import { taskDependencyAdd, taskDependencyReplace } from "./dependency.ts";
import { attemptStart, LAUNCH_ERRORS, type LaunchOpsDeps } from "./launch.ts";
import { effectsRelease, type EffectsReleaseDeps } from "./effects.ts";
import { nodeAdmitLocal, type NodeLocalDeps } from "./node-local.ts";
import { profileCreate, profileEdit, publishApply, publishCheck, roleCreate, type RosterDeps } from "./roster.ts";
import { profileArchive } from "./profile-archive.ts";
import type { RunUsingPair } from "./pipeline-profiles.ts";
import { contextRequest, resultReport } from "./report.ts";
import { viewFilter, viewHistory, viewSearch } from "./view.ts";
import { taskPause, taskResume } from "./pause.ts";
import { CHECK_RUN_ERRORS, CRITERIA_MODIFY_ERRORS, checkRun, criteriaModify, type CheckRunDeps } from "./checks.ts";
import { reviewReject, reviewRequest, reviewVerify, type ReviewDeps } from "./review.ts";
import {
  applyTransition, taskAccept, taskArchive, taskAssign, taskCancel, taskCreate, taskUpdate, transitionPreparation,
  type LinkedCheck, type PreparedTransition, type TaskOperationDeps, type TransitionPreparation,
} from "./task.ts";

export interface OperationDef {
  readonly name: string;
  readonly handler: OperationHandler;
  readonly immediate?: boolean;
  /** Коды отказа, которые операция вправе бросать. */
  readonly errors: readonly (OperationErrorCode | "unknown_operation" | "rev_unchecked" | "permission_denied")[];
  /** Допуск до проверки права (К5, T1575). */
  readonly admit?: OperationAdmit;
}

export interface OperationRegistrar {
  registerOperation(name: string, handler: OperationHandler, action: PermissionAction, immediate?: boolean, admit?: OperationAdmit): void;
}

/** Определение защищённой операции (P3B-13): декларация факта и подготовка изменения вместо обработчика с писателем. */
export interface ProtectedDef {
  readonly name: string;
  readonly declaration: FactDeclaration;
  /** Отказ после разбора тела и до чтения цели; в контексте вместо писателя — читатель. */
  readonly precheck?: (ctx: OperationContext, payload: TransitionPayload) => void;
  readonly prepare: TransitionPreparation;
  readonly immediate?: boolean;
  readonly errors: OperationDef["errors"];
  readonly admit?: OperationAdmit;
  readonly authorize?: TaskOperationDeps["authorize"];
  /** Закрепление исполнителя за попыткой, которую создаёт переход. */
  readonly executorPin?: TaskOperationDeps["executorPin"];
  /** Переход, принятый от исполнителя, доказывает, что его попытка работает. */
  readonly attempts?: TaskOperationDeps["attempts"];
}

const CLOSED: ReadonlySet<string> = new Set([...OPERATION_ERROR_CODES, "unknown_operation", "rev_unchecked", "permission_denied"]);

/** Ограничитель кодов: отказ домена вне перечня операции — ошибка программы. */
function restricted<T>(def: { readonly name: string; readonly errors: OperationDef["errors"] }, run: () => T): T {
  try {
    return run();
  } catch (error) {
    if (error instanceof OperationError && !(def.errors as readonly string[]).includes(error.body.code)) {
      throw new Error(`Операция «${def.name}» бросила код «${error.body.code}», которого нет в её перечне отказов.`);
    }
    throw error;
  }
}

/** Проверяющий на той же команде с названной областью. */
const authorizeOn = (def: ProtectedDef, ctx: OperationContext) => (action: PermissionAction, scope: CommandScope, options?: LinkedCheck) =>
  def.authorize?.({ ...ctx, envelope: { ...ctx.envelope, scope } }, action, options);

const READ = /^\s*(?:select|with)\b/i;
/** Проверке до чтения цели `WITH` не дан: одна выборка базу изменить не может, и счётчик строк вокруг неё не нужен. */
const SELECT = /^\s*select\b/i;

/** Читатель вместо писателя: только выборки; запись, спрятанную за `WITH` у подготовки, ловит счётчик изменённых строк. */
function readerOf(tx: Tx, allowed: RegExp): SqlReader {
  const read = (sql: string): string => {
    if (!allowed.test(sql)) throw new Error("Защищённая операция: определению доступно только чтение.");
    return sql;
  };
  return Object.freeze({
    get: <T>(sql: string, params?: SqlParams) => tx.get<T>(read(sql), params),
    all: <T>(sql: string, params?: SqlParams) => tx.all<T>(read(sql), params),
  });
}

/** (i), (ii): тело разбирается один раз, цель доказывается чтением. */
function provenTarget(def: ProtectedDef, action: PermissionAction, ctx: OperationContext) {
  const payload = Object.freeze(parsePayload(def.declaration.payload, ctx));
  def.precheck?.(Object.freeze({ ...ctx, tx: readerOf(ctx.tx, SELECT) as Tx }), payload);
  const authorize = authorizeOn(def, ctx);
  const scoped: TargetContext = {
    ...ctx,
    allowsTarget: (scope) => authorize(action, scope)?.allowed === true,
    allowsRelated: (scope) => authorize(action, scope, { linked: true })?.allowed === true,
  };
  return { payload, task: Object.freeze(loadTask(scoped)) };
}

/**
 * (iii), (iv): право по факту — тот же проверяющий на доказанной цели, с фактами доказательства команды. Отказ того же вида,
 * что первичный, и идёт мимо ограничителя кодов.
 */
function requireFacts(def: ProtectedDef, ctx: OperationContext, payload: TransitionPayload, task: TaskRow): void {
  const scope = { task: task.id, project: task.project_id, campaign: task.campaign_id };
  for (const action of def.declaration.requires(def.declaration.fact(payload))) {
    const decision = authorizeOn(def, ctx)(action, scope);
    if (decision?.allowed !== true) throw denial(decision);
  }
}

const changes = (tx: Tx): number => tx.get<{ n: number }>("SELECT total_changes() AS n")!.n;

/** Часть определения, которой дан только читатель: записей от неё не остаётся (`WITH … UPDATE` читателя проходит). */
function unwritten<T>(tx: Tx, part: string, run: () => T): T {
  const before = changes(tx);
  const result = run();
  if (changes(tx) !== before) throw new Error(`Защищённая операция: ${part} писала в базу.`);
  return result;
}

/** (v): подготовка получает читателя и снимок цели; записей от неё не остаётся. */
function preparedChange(def: ProtectedDef, ctx: OperationContext, payload: TransitionPayload, task: TaskRow): PreparedTransition {
  const reader = readerOf(ctx.tx, READ);
  return unwritten(ctx.tx, "подготовка изменения", () => def.prepare({
    ctx: Object.freeze({ ...ctx, tx: reader as Tx }), reader, task, payload,
    checkRev: ctx.checkRev, authorize: authorizeOn(def, ctx),
  }));
}

/** Переход: цель доказывается чтением, право по факту — на ней. */
function transitionBody(def: ProtectedDef, action: PermissionAction): OperationHandler {
  return (ctx) => {
    const { payload, task } = restricted(def, () => provenTarget(def, action, ctx));
    requireFacts(def, ctx, payload, task);
    const change = restricted(def, () => preparedChange(def, ctx, payload, task));
    const outcome = applyTransition(ctx, task, payload.to, change, def.executorPin);
    const working = witnessedAttempt(ctx);
    if (working !== undefined) def.attempts?.executorActed(ctx.tx, working, ctx.now);
    return outcome;
  };
}

/** Обёртка фактов защищённой операции; помнит, для какого имени, декларации и действия собрана. */
export function factHandler(source: ProtectedDef | CheckedDef, action: PermissionAction): OperationHandler {
  // Реестр сверяет декларацию один раз, поэтому обёртка работает с замороженной копией: правка после регистрации права не снимает.
  const { declaration: declared, ...rest } = source;
  const def = Object.freeze({ ...rest, declaration: Object.freeze({ ...declared }) }) as ProtectedDef | CheckedDef;
  const form = "check" in def ? "checked" : "transition";
  if (Object.hasOwn(PROTECTED_OPERATIONS, def.name) && PROTECTED_OPERATIONS[def.name]!.form !== form) {
    throw new Error(`Операция «${def.name}»: защищённой операции задана чужая форма тела.`);
  }
  const handler = "check" in def ? checkedBody(def) : transitionBody(def, action);
  return bindFactHandler(handler, { name: def.name, action, declaration: declared });
}

/** Защищённая операция не перехода (P6A-10b): проверки таблицы по читателю, затем право по факту, затем записи. */
export interface CheckedDef<P = any, Plan = any> {
  readonly name: string;
  readonly declaration: FactDeclaration<P>;
  check(ctx: OperationContext, payload: P): Plan;
  apply(ctx: OperationContext, plan: Plan): OperationOutcome;
  readonly immediate?: boolean;
  readonly errors: OperationDef["errors"];
  readonly authorize?: TaskOperationDeps["authorize"];
}

/** Проверки не пишут; право по факту проверяет тот же проверяющий той же команды; затем записи. */
function checkedBody(def: CheckedDef): OperationHandler {
  return (ctx) => {
    const payload = Object.freeze(parsePayload(def.declaration.payload, ctx));
    const plan = restricted(def, () => unwritten(ctx.tx, "проверка",
      () => def.check(Object.freeze({ ...ctx, tx: readerOf(ctx.tx, READ) as Tx }), payload)));
    for (const required of def.declaration.requires(def.declaration.fact(payload))) {
      const decision = def.authorize?.(ctx, required);
      if (decision?.allowed !== true) throw denial(decision);
    }
    return restricted(def, () => def.apply(ctx, plan));
  };
}

const handlerOf = (def: OperationDef | ProtectedDef | CheckedDef, action: PermissionAction): OperationHandler =>
  "handler" in def ? (ctx) => restricted(def, () => def.handler(ctx)) : factHandler(def, action);

// Пуск знакомства делегирован из команды привязки установленному конвейеру.
const INTRODUCTION_START_ERRORS = [
  "inventory_too_large", "introduction_unavailable", "scheme_already_running", "profile_unavailable", "catalog_unavailable", "executor_not_attested",
  "host_unknown", "host_required", "role_not_found", "rights_outside_template", "profile_not_found",
  "profile_archived", "revision_not_draft", "revision_mismatch", "model_unavailable", "validation_failed",
  "grant_expand_required", "grant_mismatch",
] as const satisfies readonly OperationErrorCode[];

/** Регистрирует операции; ошибка перечня или отсутствие действия в таблице — отказ регистрации (исключение). */
export function registerCatalogOperations(registry: OperationRegistrar, defs: readonly (OperationDef | ProtectedDef | CheckedDef)[]): void {
  for (const operation of defs) {
    const def = operation.name === "project.introduce"
      ? { ...operation, errors: [...operation.errors, ...INTRODUCTION_START_ERRORS] } : operation;
    for (const code of def.errors) {
      if (!CLOSED.has(code)) throw new Error(`Операция «${def.name}»: код отказа «${code}» вне закрытого перечня каталога.`);
    }
    const action = actionOf(def.name);
    registry.registerOperation(def.name, handlerOf(def, action), action, def.immediate, "admit" in def ? def.admit : undefined);
  }
}

const CAMPAIGN = ["scope_required", "scope_mismatch", "campaign_not_found"] as const;
const COMMON = ["scope_required", "scope_mismatch", "invalid_payload", "task_not_found"] as const;

function resumeChecked(permission: unknown) {
  return typeof permission === "object" && permission !== null
    && "resumeChecked" in permission && permission.resumeChecked === true;
}

/**
 * `task.assign`: факт тела «есть перечень поручения» сообщает обработчик после разбора и до записи, правило — здесь
 * (P6A-12, механизм P3B-13). Поручить приёмщику вправе владелец с доказательством; сеанс координатора добавит P3B-11.
 */
function assignHandler(deps: TaskOperationDeps): OperationHandler {
  return (ctx) => {
    let reported = false;
    const outcome = taskAssign(deps, (grantsReview) => {
      reported = true;
      // Поручение шага конвейера уже сверено с предметом его проверяющей работы (`admitCardAssign`).
      if (grantsReview && !(ctx.actor.kind === "user" && ownerProven(ctx)) && !isPipeline(ctx.actor)) {
        throw new OperationError(operationError("permission_denied", { reason: "not_granted" }));
      }
    })(ctx);
    if (!reported) throw new Error("task.assign: обработчик не сообщил факт перечня поручения.");
    return outcome;
  };
}

/** execute проверил субъект и слои. Только после проверки формы можно читать источник паузы. */
function checkedResume(deps: TaskOperationDeps, handler: OperationHandler): OperationHandler {
  return (ctx) => {
    parsePayload(z.object({}).strict(), ctx);
    const decision = deps.authorize?.(ctx, "task.resume");
    if (decision?.allowed === true && resumeChecked(decision.permission)) return handler(ctx);
    const reason = decision?.allowed === false ? decision.code : "snapshot_unavailable";
    throw new OperationError(operationError("permission_denied", { reason }, { retryable: reason === "snapshot_unavailable" }));
  };
}

/** Защищённая операция перехода: прямой вызов её обработчика собирается этой же парой с `factHandler`. */
export function transitionDefinition(deps: TaskOperationDeps): ProtectedDef {
  return {
    name: "task.transition", admit: admitCardTransition, declaration: PROTECTED_OPERATIONS["task.transition"]!,
    prepare: transitionPreparation(deps), authorize: deps.authorize, executorPin: deps.executorPin, attempts: deps.attempts,
    errors: [
      ...COMMON, "transition_denied", "transition_not_available", "change_request_required", "attempt_still_open", "attempt_not_creatable",
      "attempt_mismatch", "executor_unresolved", "pipeline_managed", "verdict_required",
    ],
  };
}

/** P5-09: создание кампании — отдельный набор, ему нужны свой узел и порт переходов контракта. */
export const createCampaignCreation = (deps: CampaignCreateDeps): OperationDef[] => [{
  name: "campaign.create", handler: campaignCreate(deps),
  errors: [
    "invalid_payload", "scope_required", "scope_mismatch", "project_not_bound", "campaign_not_found", "campaign_completed",
    "campaign_state_invalid", "campaign_paused", "owner_required", "draft_exists", "change_request_required", "immutable_revision",
    "requirement_conflict", "history_invalid",
  ],
}];

const PROFILE_REF = ["invalid_payload", "scope_mismatch"] as const;

/** Роли и агенты (P6A-10b). */
export function createRosterOperations(deps: RosterDeps & {
  readonly authorize: NonNullable<TaskOperationDeps["authorize"]>;
  readonly runUsingPair: RunUsingPair;
  readonly allowedRoleServers: () => readonly ServerPair[];
}): (OperationDef | CheckedDef)[] {
  return [
    { name: "role.create", handler: roleCreate(deps), errors: [...PROFILE_REF, "role_name_taken", "rights_outside_template"] },
    ...roleVersionOperations(deps, deps.allowedRoleServers),
    { name: "profile.create", handler: profileCreate(deps), errors: [...PROFILE_REF, "role_not_found", "host_unknown", "host_required", "rights_outside_template"] },
    {
      name: "profile.edit", handler: profileEdit(deps),
      errors: [...PROFILE_REF, "role_not_found", "profile_not_found", "profile_archived", "department_change_denied", "source_required", "host_unknown", "host_required", "rights_outside_template"],
    },
    {
      name: "profile.publish", declaration: PROTECTED_OPERATIONS["profile.publish"]!, check: publishCheck(deps), apply: publishApply, authorize: deps.authorize,
      errors: [...PROFILE_REF, "profile_not_found", "profile_archived", "rights_outside_template", "revision_not_draft", "revision_mismatch",
        "catalog_unavailable", "model_unavailable", "validation_failed", "grant_expand_required", "grant_mismatch"],
    },
    {
      name: "profile.archive", handler: profileArchive(deps.runUsingPair),
      errors: [...PROFILE_REF, "profile_not_found", "profile_busy", "profile_assigned", "profile_pipeline_required", "profile_run_required"],
    },
  ];
}

/** Локальный допуск собственного узла (P31-05b). */
export function createNodeLocalOperations(deps: NodeLocalDeps): OperationDef[] {
  return [{
    name: "node.admit_local", handler: nodeAdmitLocal(deps),
    errors: [
      "invalid_payload", "scope_mismatch", "not_standalone", "node_identity_pending", "node_key_missing", "node_state_conflict",
      "fingerprint_mismatch", "already_admitted",
    ],
  }];
}

/** Ручная выдача одной попытки (P3D-10). Цель в области доказывает тот же проверяющий, что и у `execute`. */
export function createLaunchOperations(deps: LaunchOpsDeps & { readonly authorize: NonNullable<TaskOperationDeps["authorize"]> }): OperationDef[] {
  const handler = attemptStart(deps);
  return [{
    name: "attempt.start", errors: [...LAUNCH_ERRORS, "pipeline_managed"],
    handler: (ctx) => {
      const scoped: TargetContext = {
        ...ctx, allowsTarget: (scope) => deps.authorize({ ...ctx, envelope: { ...ctx.envelope, scope } }, "attempt.start")?.allowed === true,
      };
      return handler(scoped);
    },
  }];
}

/** Снятие удержания эффектов командой владельца (P3D-01d). */
export function createEffectsOperations(deps: EffectsReleaseDeps): OperationDef[] {
  return [{
    name: "effects.release", handler: effectsRelease(deps),
    errors: [
      "invalid_payload", "scope_mismatch", "boot_changed", "not_ready", "node_not_admitted", "journal_down", "already_released",
      "pending_changed",
    ],
  }];
}

/** Критерий проверки и её запуск (P7-14). Цель в области доказывает тот же проверяющий, что и у `execute`. */
export function createCheckOperations(deps: CheckRunDeps & { readonly authorize: NonNullable<TaskOperationDeps["authorize"]> }): OperationDef[] {
  const scoped = (handler: OperationHandler, action: PermissionAction): OperationHandler => (ctx) => handler({
    ...ctx, allowsTarget: (scope) => deps.authorize({ ...ctx, envelope: { ...ctx.envelope, scope } }, action)?.allowed === true,
  } as TargetContext);
  return [
    { name: "criteria.modify", handler: scoped(criteriaModify(deps), "criteria.modify"), errors: CRITERIA_MODIFY_ERRORS },
    { name: "check.run", handler: scoped(checkRun(deps), "check.run"), errors: CHECK_RUN_ERRORS },
  ];
}

/** Передача на проверку, подтверждение и возврат (P7-06). Цель в области доказывает тот же проверяющий, что и у `execute`. */
export function createReviewOperations(deps: ReviewDeps): OperationDef[] {
  const move = [...COMMON, "transition_denied", "transition_not_available", "attempt_still_open", "attempt_not_creatable"] as const;
  const scoped = (handler: OperationHandler, action: PermissionAction): OperationHandler => (ctx) => handler({
    ...ctx, allowsTarget: (scope) => deps.authorize?.({ ...ctx, envelope: { ...ctx.envelope, scope } }, action)?.allowed === true,
  } as TargetContext);
  return [
    { name: "review.request", handler: scoped(reviewRequest(deps), "review.request"), admit: admitCardTransition, errors: [...move, "attempt_mismatch", "permission_denied", "pipeline_managed", "verdict_required"] },
    { name: "review.verify", handler: scoped(reviewVerify(deps), "review.verify"), admit: admitCardVerdict, errors: [...COMMON, "transition_denied", "acceptance_not_permitted"] },
    { name: "review.reject", handler: scoped(reviewReject(deps), "review.verify"), errors: [...move, "executor_unresolved", "pipeline_managed"] },
  ];
}

/** Операции задач и кампаний P3B-04: набор определений для `registerCatalogOperations`. */
export function createTaskCampaignOperations(deps: TaskOperationDeps): (OperationDef | ProtectedDef)[] {
  const defs: (OperationDef | ProtectedDef)[] = [
    { name: "task.create", admit: admitCardCreate, handler: taskCreate(deps.commandCriteria, deps.bindAnalysis), errors: ["permission_denied", ...COMMON, "campaign_not_found", "campaign_completed"] },
    { name: "task.update", handler: taskUpdate(), errors: [...COMMON, "task_closed"] },
    transitionDefinition(deps),
    { name: "task.accept", handler: taskAccept(deps), errors: [...COMMON, "acceptance_shown_changed", "transition_denied", "acceptance_not_permitted", "self_acceptance_denied", "acceptance_requires_criteria",
      "acceptance_requires_evidence", "acceptance_candidate_changed", "acceptance_requires_review", "acceptance_open_subtask", "attempt_still_open", "pipeline_managed"] },
    { name: "task.assign", admit: admitCardAssign, handler: assignHandler(deps), errors: [...COMMON, "pipeline_managed", "permission_denied", "campaign_not_found", "campaign_completed", "campaign_paused", "task_closed", "paused_by_owner", "paused_unverified", "profile_archived", "task_has_owner", "frozen"] },
    { name: "task.cancel", handler: taskCancel(), errors: [...COMMON, "transition_denied"] },
    { name: "task.archive", handler: taskArchive(), errors: [...COMMON, "transition_denied", "pipeline_managed"] },
    { name: "task.pause", handler: taskPause(), errors: [...COMMON, "task_closed"] },
    // К6 (T1575): связь карточек заявки, только политике `pipeline`.
    {
      name: "task.dependency_add", immediate: true, handler: taskDependencyAdd(deps.graphCore),
      errors: [...COMMON, "permission_denied", "task_closed", "dependency_target_invalid", "dependency_cycle", "task_graph_corrupt", "limit_exceeded", "core_unavailable"],
    },
    { name: "campaign.pause", handler: campaignPause(), errors: [...CAMPAIGN, "campaign_state_invalid"] },
    { name: "campaign.finish", handler: campaignFinish(), errors: [...CAMPAIGN, "campaign_state_invalid"] },
    { name: "view.filter", handler: viewFilter(), errors: ["rev_unchecked", "scope_required", "scope_mismatch", "invalid_payload"] },
    { name: "view.search", handler: viewSearch(), errors: ["rev_unchecked", "scope_required", "scope_mismatch", "invalid_payload"] },
    { name: "view.history", handler: viewHistory(), errors: ["rev_unchecked", ...COMMON] },
    { name: "context.request", handler: contextRequest(), errors: [...COMMON] },
    { name: "result.report", handler: resultReport(deps), errors: [...COMMON, "attempt_mismatch"] },
  ];
  if (hasResumeFacts(deps.resumeFacts)) {
    const errors = ["permission_denied", "pause_thread_mismatch", "invalid_payload"] as const;
    defs.push(
      { name: "task.resume", handler: checkedResume(deps, taskResume(deps)), errors: [...COMMON, ...errors, "task_not_paused", "pause_origin_missing"] },
      { name: "campaign.resume", handler: checkedResume(deps, campaignResume(deps)), errors: [...CAMPAIGN, ...errors, "campaign_state_invalid"] },
      // P3B-04g: причина задачи после замены пересчитывается по тому же полному снимку.
      {
        name: "task.dependency_replace", immediate: true, handler: taskDependencyReplace(deps.graphCore, deps.resumeFacts!),
        errors: [
          ...COMMON, "task_closed", "dependency_not_found", "dependency_replace_not_allowed", "dependency_target_invalid",
          "dependency_cycle", "task_graph_corrupt", "limit_exceeded", "core_unavailable", "permission_denied",
        ],
      },
    );
  }
  return defs.map((def) => "declaration" in def ? def : ({
    ...def,
    handler(ctx) {
      const check = (scope: CommandScope, options?: LinkedCheck) =>
        deps.authorize?.({ ...ctx, envelope: { ...ctx.envelope, scope } }, actionOf(def.name), options).allowed === true;
      const scoped: TargetContext = { ...ctx, allowsTarget: (scope) => check(scope), allowsRelated: (scope) => check(scope, { linked: true }) };
      return def.handler(scoped);
    },
  }));
}

/** Проверка права произвольного действия на ту же команду (тот же guard и снимок, что у `execute`): для вложенных проверок операций. */
export const authorizeWithGuard = (guard: Guard): NonNullable<TaskOperationDeps["authorize"]> =>
  (ctx: OperationContext, action, options) => {
    // Вложенная проверка той же команды идёт по исходным значениям; из контекста обработчика берётся только область цели.
    const command = runningCommand(ctx.tx);
    const source = command ?? ctx;
    const request = {
      action, name: source.envelope.name, actor: source.actor, scope: ctx.envelope.scope,
      attemptId: source.attemptId, now: source.now, reader: ctx.tx,
      // Без фактов приёмка внутри операции получила бы A0; вне обработчика их нет.
      ...(command?.facts === undefined ? {} : { facts: command.facts }),
      ...(action === "task.resume" ? { resumeAfterPayload: true } : {}),
      // Читает загрузчик снимка: у связи слой задачи не требует разрешения.
      ...(options?.linked === true ? { linked: true } : {}),
    };
    return guard(request);
  };
