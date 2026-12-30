// P3B-07: оценка задачи «минимум / вероятно / максимум» (ADR-0015 §2.1, §7; решения D112, D160). `task.estimate.set` — новая
// версия и событие `task.estimated` в той же единице работы; `task.estimate.get` — чтение указанной или последней версии.
// Задают владелец (A2 с проверенным OwnerProof) и исполнитель своего текущего назначения (A1 attested). Доверенный контекст
// исполнителя, метки задачи и маршрут стадий приходят узкими портами. Без контекста исполнителю отказ, без маршрута принимается
// только одна стадия, без меток словарь и вид работы пусты (ADR-0015 §7 В1).
// Через `execute` исполнитель проходит только со своей текущей попыткой: агента без `attempt_id` guard понижает до A0. Проверка
// вне попытки (§7 В3) уже здесь; путь к ней открывает P3B-07b (T1215).
import { z } from "zod";
import { appendEvent } from "../../storage/journal.ts";
import type { SqlReader } from "../../storage/sql-port.ts";
import { insertEstimate, lastEstimateRev, readEstimate, type Stage, type TaskEstimate } from "../../storage/task-estimates.ts";
import type { CommandActor } from "../envelope.ts";
import { OperationError, operationError } from "../errors.ts";
import { ownerProven, type OperationContext, type OperationHandler } from "../registry.ts";
import { reject } from "../ops/codes.ts";
import { actionOf } from "../ops/operation-actions.ts";
import type { OperationDef } from "../ops/register.ts";
import type { TargetContext } from "../ops/scope.ts";
import { loadTask, parsePayload, type TaskRow } from "../ops/shared.ts";
import type { LinkedCheck, TaskOperationDeps } from "../ops/task.ts";
import type { CommandScope } from "../envelope.ts";
import { cleanerOf } from "../../storage/sanitizer.ts";
import type { Tx } from "../../storage/unit-of-work.ts";

export interface TaskLabels {
  /** Согласованный справочник видов работ проекта; `null` — справочника нет. */
  readonly dictionary: { readonly version: number; readonly values: readonly string[] } | null;
  readonly labels: readonly string[];
}

/** Доверенный контекст исполнителя, прочитанный транспортом до команды; в Tx сверяется с базой. */
export interface ExecutorBinding {
  readonly assignment_id: string;
  readonly assignment_rev: number;
  readonly epoch: number;
  readonly task_rev: number;
  readonly plan_rev: number;
  /** Fence текущей попытки; `null` — вне попытки. */
  readonly fence: { readonly epoch: number; readonly attempt: number } | null;
}

export interface EstimateDeps {
  readonly originNodeId: string;
  readonly authorize: NonNullable<TaskOperationDeps["authorize"]>;
  readonly labels?: (reader: SqlReader, task: TaskRow) => TaskLabels;
  /** Подтверждённая привязка субъекта к назначению задачи; без порта исполнитель получает отказ. */
  readonly executorBinding?: (reader: SqlReader, actor: CommandActor, taskId: string) => ExecutorBinding | undefined;
  /** Линейный цикл стадий версии плана; без порта принимается только одна стадия. */
  readonly route?: (reader: SqlReader, taskId: string, planRev: number) => readonly Stage[] | undefined;
}

const MAX_SECONDS = 31_536_000;
// Таблица только пополняется. Документы пределов примечания и раунда не задают: значения ждут подтверждения (T1214-r1).
const MAX_NOTE_CHARS = 4096;
const MAX_ROUND = 100;
const STAGE_NAMES: readonly unknown[] = ["author", "review", "qa", "rework", "integration", "verify"];
const CLOSED: readonly TaskRow["phase"][] = ["accepted", "cancelled", "archived"];
const ENDED: readonly string[] = ["stopped", "finished", "failed_agent", "failed_infra", "superseded"];
const RUNNING: readonly string[] = ["queued", "dispatching", "running", "awaiting_input"];

// Значения проверяются не схемой: негодное или пропущенное число — `invalid_estimate`, а не `invalid_payload`.
const value = z.unknown().optional();
const setSchema = z.strictObject({
  plan_rev: value, min_s: value, likely_s: value, max_s: value, stages: value, hard_bounds: value, note: z.string().optional(),
});
const getSchema = z.strictObject({ rev: z.number().int().positive().optional() });
type Body = z.infer<typeof setSchema>;

const seconds = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= 1 && (v as number) <= MAX_SECONDS;

function badTriple({ min_s, likely_s, max_s }: Body): string | undefined {
  const wrong = Object.entries({ min_s, likely_s, max_s }).find(([, value]) => !seconds(value));
  if (wrong) return wrong[0];
  if ((min_s as number) > (likely_s as number)) return "likely_s";
  return (likely_s as number) > (max_s as number) ? "max_s" : undefined;
}

const isStage = (s: unknown): s is Stage =>
  Array.isArray(s) && s.length === 2 && STAGE_NAMES.includes(s[0]) && Number.isInteger(s[1]) && s[1] >= 1 && s[1] <= MAX_ROUND;

const isStageList = (stages: unknown): stages is Stage[] =>
  Array.isArray(stages) && stages.length > 0 && stages.every(isStage) && new Set(stages.map((s) => JSON.stringify(s))).size === stages.length;

/** Одна стадия либо весь линейный цикл маршрута; без повторов. Без маршрута цикл не доказать — это названо в отказе. */
function stageProblem(stages: unknown, route?: readonly Stage[]): Refusal | undefined {
  if (!isStageList(stages)) return { field: "stages" };
  if (stages.length === 1) return undefined;
  if (route === undefined) return { field: "stages", reason: "route_unavailable" };
  return JSON.stringify(stages) === JSON.stringify(route) ? undefined : { field: "stages" };
}

function badFields(body: Body, planRev: number) {
  const triple = badTriple(body);
  if (triple) return triple;
  if (typeof body.hard_bounds !== "boolean") return "hard_bounds";
  if ((body.note?.length ?? 0) > MAX_NOTE_CHARS) return "note";
  return body.plan_rev === planRev ? undefined : "plan_rev";
}

/** Параметры отказа `invalid_estimate`: неверное поле и, если дело не во вводе, причина. */
type Refusal = Readonly<Record<string, string>>;
type Values = Pick<TaskEstimate, "min_s" | "likely_s" | "max_s" | "stages" | "hard_bounds" | "note">;

export function checkEstimate(body: Body, planRev: number, route?: readonly Stage[]): { ok: false; params: Refusal } | { ok: true; value: Values } {
  const stages = body.stages === undefined ? [["author", 1]] : body.stages;
  const field = badFields(body, planRev);
  const problem = field === undefined ? stageProblem(stages, route) : { field };
  if (problem) return { ok: false, params: problem };
  const { min_s, likely_s, max_s, hard_bounds, note } = body as { min_s: number; likely_s: number; max_s: number; hard_bounds: boolean; note?: string };
  return { ok: true, value: { min_s, likely_s, max_s, stages: stages as Stage[], hard_bounds, note: note ?? null } };
}

/** Версия словаря и единственная совпавшая метка; иначе метки нет (ADR-0015 §7). */
function labelSnapshot({ dictionary, labels }: TaskLabels) {
  if (!dictionary) return { dictionary: null, work_type: null };
  const matched = dictionary.values.filter((value) => labels.includes(value));
  return { dictionary: dictionary.version, work_type: matched.length === 1 ? matched[0]! : null };
}

interface Author {
  readonly kind: TaskEstimate["given_by_kind"];
  readonly attempt_id: string | null;
  readonly assignment: { readonly id: string; readonly rev: number; readonly epoch: number } | null;
}

function denied(reason: string, retryable = false): never {
  throw new OperationError(operationError("permission_denied", { reason }, { retryable }));
}
const notExecutor = () => denied("not_granted");
const staleContext = () => denied("snapshot_unavailable", true);

interface Assignment {
  readonly id: string;
  readonly rev: number;
  readonly epoch: number;
  readonly state: string;
}

function liveAssignment(reader: SqlReader, task: TaskRow): Assignment {
  const row = reader.get<Assignment>("SELECT id, rev, epoch, state FROM assignment WHERE id = ? AND task_id = ?", [task.current_assignment_id, task.id]);
  return row?.state === "accepted" || row?.state === "active" ? row : notExecutor();
}

function trustedBinding(ctx: OperationContext, task: TaskRow, planRev: number, deps: EstimateDeps, assignment: Assignment): ExecutorBinding {
  if (typeof deps.executorBinding !== "function") return staleContext();
  const binding = deps.executorBinding(ctx.tx, ctx.actor, task.id);
  if (binding?.assignment_id !== assignment.id) return notExecutor();
  const unchanged = binding.assignment_rev === assignment.rev && binding.epoch === assignment.epoch
    && binding.task_rev === task.rev && binding.plan_rev === planRev;
  return unchanged ? binding : staleContext();
}

interface Attempt {
  readonly id: string;
  readonly assignment_id: string;
  readonly state: string;
  readonly thread_node_id: string | null;
  readonly thread_id: string | null;
  readonly fence_epoch: number;
  readonly fence_attempt: number;
}

interface Executing {
  readonly actor: CommandActor;
  readonly attempts: readonly Attempt[];
  readonly assignment: Assignment;
  readonly binding: ExecutorBinding;
}

const sameThread = (actor: CommandActor, attempt: Attempt) =>
  actor.thread_ref?.nodeId === attempt.thread_node_id && actor.thread_ref?.localId === attempt.thread_id;

/** У попытки без треда (ещё не запущена) тред субъекта не должен принадлежать другой попытке задачи. */
const ownThread = ({ actor, attempts }: Executing, current: Attempt) =>
  current.thread_id === null ? !attempts.some((a) => sameThread(actor, a)) : sameThread(actor, current);

function inAttempt(run: Executing, current: Attempt): string {
  const rivals = run.attempts.some((a) => a !== current && !ENDED.includes(a.state));
  const own = current.id === run.actor.attempt_id && current.assignment_id === run.assignment.id && ownThread(run, current);
  if (rivals || !own || current.fence_epoch !== run.assignment.epoch) return notExecutor();
  const { fence } = run.binding;
  if (fence?.epoch !== current.fence_epoch || fence.attempt !== current.fence_attempt) return staleContext();
  return current.id;
}

/** До первой попытки и между попытками: ни живой, ни неопределённой попытки, и тред не из прежних. */
function betweenAttempts({ actor, attempts, binding }: Executing): null {
  // Названная субъектом завершившаяся или посторонняя попытка новую оценку не удостоверяет.
  if (actor.attempt_id !== undefined || attempts.some((a) => !ENDED.includes(a.state) || sameThread(actor, a))) return notExecutor();
  return binding.fence === null ? null : staleContext();
}

function executor(ctx: OperationContext, task: TaskRow, planRev: number, deps: EstimateDeps): Author {
  const assignment = liveAssignment(ctx.tx, task);
  const binding = trustedBinding(ctx, task, planRev, deps, assignment);
  if (ctx.actor.thread_ref === undefined) return notExecutor();
  const attempts = ctx.tx.all<Attempt>(`SELECT id, assignment_id, execution_state AS state, thread_node_id, thread_id, fence_epoch, fence_attempt
    FROM execution_attempt WHERE task_id = ?`, [task.id]);
  const current = attempts.find((a) => a.id === task.current_attempt_id);
  if (task.current_attempt_id !== null && !current) return notExecutor();
  const run = { actor: ctx.actor, attempts, assignment, binding };
  const attempt_id = current && RUNNING.includes(current.state) ? inAttempt(run, current) : betweenAttempts(run);
  return { kind: "executor", attempt_id, assignment: { id: assignment.id, rev: assignment.rev, epoch: assignment.epoch } };
}

function owner(ctx: OperationContext): Author {
  if (ctx.actor.assurance !== "A2" || !ownerProven(ctx)) return denied("assurance_too_low");
  return { kind: "owner", attempt_id: null, assignment: null };
}

function estimator(ctx: OperationContext, task: TaskRow, planRev: number, deps: EstimateDeps): Author {
  if (ctx.actor.kind === "user") return owner(ctx);
  if (ctx.actor.kind === "agent" && ctx.actor.assurance === "A1attested") return executor(ctx, task, planRev, deps);
  return denied("unknown_action_for_subject");
}

function recordEstimated(ctx: OperationContext, originNodeId: string, task: TaskRow, estimate: TaskEstimate, author: Author, dictionary: number | null) {
  const { task_id, rev, plan_rev, stages, min_s, likely_s, max_s, hard_bounds, given_by_kind, attempt_id, work_type } = estimate;
  appendEvent(ctx.tx, {
    id: ctx.newId(), originNodeId, sourceTs: ctx.now, receivedTs: ctx.now, confidence: "observed", actor: { ...ctx.actor },
    // С событием команды связывает только correlation_id, как у `executor.assigned`; `command_id` принадлежит тому событию.
    action: "task.estimated", result: "ok", correlationId: ctx.envelope.correlation_id,
    entityRefs: [{ type: "task", id: task.id, rev: task.rev }, { type: "task_estimate", id: task.id, rev }],
    payload: {
      task_id, rev, plan_rev, stages, min_s, likely_s, max_s, hard_bounds, given_by_kind, attempt_id,
      assignment: author.assignment, dictionary, work_type,
    },
  });
}

/** Примечание — свободный текст от агента: класс «текст» (P7-08b). Имена стадий — из закрытого перечня. */
function cleanedNote<T extends { readonly note: string | null }>(tx: Tx, value: T): T {
  const clean = cleanerOf(tx);
  return clean === undefined ? value : { ...value, note: clean.text(value.note) };
}

function estimateSet(deps: EstimateDeps): OperationHandler {
  return (ctx) => {
    const body = parsePayload(setSchema, ctx);
    const task = loadTask(ctx);
    const { plan_rev } = ctx.tx.get<{ plan_rev: number }>("SELECT plan_rev FROM task WHERE id = ?", [task.id])!;
    const author = estimator(ctx, task, plan_rev, deps);
    if (CLOSED.includes(task.phase)) return reject("task_closed", { phase: task.phase });
    if (ctx.envelope.expected_rev === undefined) return reject("invalid_payload", { field: "expected_rev" });
    const last = lastEstimateRev(ctx.tx, task.id);
    ctx.checkRev(last);
    const checked = checkEstimate(body, plan_rev, deps.route?.(ctx.tx, task.id, plan_rev));
    if (!checked.ok) return reject("invalid_estimate", checked.params);
    const label = labelSnapshot(deps.labels?.(ctx.tx, task) ?? { dictionary: null, labels: [] });
    const estimate: TaskEstimate = {
      ...cleanedNote(ctx.tx, checked.value), task_id: task.id, rev: last + 1, plan_rev, given_by_kind: author.kind, given_by_actor: ctx.actor.id,
      given_at: ctx.now, received_at: ctx.now, attempt_id: author.attempt_id, work_type: label.work_type,
    };
    insertEstimate(ctx.tx, estimate);
    recordEstimated(ctx, deps.originNodeId, task, estimate, author, label.dictionary);
    const entityRefs = [{ type: "task", id: task.id, rev: task.rev }, { type: "task_estimate", id: task.id, rev: estimate.rev }];
    return { entityRefs, newRev: estimate.rev };
  };
}

/** Право и область проверены до чтения; содержимое версии читатель берёт из хранилища по возвращённой ссылке. */
const estimateGet = (): OperationHandler => (ctx) => {
  const { rev } = parsePayload(getSchema, ctx);
  const task = loadTask(ctx);
  const found = readEstimate(ctx.tx, task.id, rev);
  if (!found) return { entityRefs: [] };
  return { entityRefs: [{ type: "task_estimate", id: task.id, rev: found.rev }], newRev: found.rev };
};

/** Доказательство области (D148) сверяет право операции со всеми выведенными из базы измерениями. */
function scoped(def: OperationDef, authorize: EstimateDeps["authorize"]): OperationDef {
  return {
    ...def,
    handler(ctx) {
      const check = (scope: CommandScope, options?: LinkedCheck) =>
        authorize({ ...ctx, envelope: { ...ctx.envelope, scope } }, actionOf(def.name), options).allowed === true;
      const target: TargetContext = { ...ctx, allowsTarget: (scope) => check(scope), allowsRelated: (scope) => check(scope, { linked: true }) };
      return def.handler(target);
    },
  };
}

/** Набор определений для `registerCatalogOperations`. */
export function createEstimateOperations(deps: EstimateDeps): OperationDef[] {
  const errors = ["scope_required", "scope_mismatch", "invalid_payload", "task_not_found"] as const;
  const defs: OperationDef[] = [
    { name: "task.estimate.set", handler: estimateSet(deps), errors: [...errors, "task_closed", "invalid_estimate", "permission_denied"] },
    { name: "task.estimate.get", handler: estimateGet(), errors: [...errors] },
  ];
  return defs.map((def) => scoped(def, deps.authorize));
}
