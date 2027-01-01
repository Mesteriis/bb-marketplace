import { cleanerOf } from "../../storage/sanitizer.ts";
import { currentSpecialist, recordSpecialist, type SpecialistPacket } from "../../storage/pipeline-specialist.ts";
// P7-06: `review.request`, `review.verify`, `review.reject`. Передача и возврат идут по тем же правилам, что переход задачи
// (`task.ts`); подтверждение фазу не меняет — оно называет запуск проверки, на который смотрел подтвердивший.
import { z } from "zod";
import type { SqlReader } from "../../storage/sql-port.ts";
import type { ReadTesterSubject } from "../../ports/test-requirements.ts";
import { REVIEW_VERIFY_PAYLOAD } from "../review-verify-payload.ts";
import { recordCardVerdict } from "../card-verdict.ts";
import { denial } from "../guard-denial.ts";
import { isPipeline } from "../pipeline-gate.ts";
import type { OperationContext, OperationHandler } from "../registry.ts";
import { reject, rejectTemporary } from "./codes.ts";
import type { TargetContext } from "./scope.ts";
import { loadTask, nonEmpty, parsePayload, type TaskRow } from "./shared.ts";
import { moveThroughReview, type TaskOperationDeps } from "./task.ts";
import { recordRoleSelfReport } from "./report.ts";

export interface CardReturned {
  readonly round: number;
  readonly cause: Readonly<Record<string, unknown>>;
  readonly specialist?: boolean;
}

export interface ReviewDeps extends TaskOperationDeps {
  readonly testerSubject?: ReadTesterSubject<SqlReader>;
  /** Ссылка подтверждения на запуск проверки; поля идут в событие. Без неё подтверждение не принимается. */
  readonly recordReview?: (ctx: OperationContext, task: TaskRow) => object;
  /** Круг и счёт возвратов карточки заявки, в транзакции перехода. `false` — круг уже другой; без неё возврат карточки отклоняется. */
  readonly specialistProfile?: (ctx: OperationContext, task: TaskRow, round: number, intent: SpecialistIntent, kind?: string) => string | undefined;
  readonly recordCardReturn?: (ctx: OperationContext, task: TaskRow, returned: CardReturned) => boolean;
}

const Requested = z.strictObject({});
const sha = z.string().regex(/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/);
const Specialist = z.strictObject({
  previous_attempt: nonEmpty, previous_assignment: nonEmpty,
  packet: z.strictObject({
    schema: z.literal(1), cause: nonEmpty, step: z.int().nonnegative().optional(),
    runHead: sha, base: sha, head: sha, facts: z.string().min(1).max(12000),
  }),
});
type SpecialistIntent = z.output<typeof Specialist>;

const Returned = z.strictObject({
  comment: nonEmpty.optional(),
  attempt_id: nonEmpty.optional(),
  pipeline_return: z.strictObject({
    round: z.int().positive(),
    specialist: Specialist.optional(),
    cause: z.strictObject({ reason: nonEmpty, step: z.int().nonnegative().optional(), kind: nonEmpty.optional(), files: z.array(nonEmpty).optional() }),
  }).optional(),
});

/** Передача на проверку — та же пара прав, что у `task.transition` (P3B-13): отдельное имя не даёт более слабого пути. */
export function reviewRequest(deps: ReviewDeps): OperationHandler {
  return (ctx: TargetContext) => {
    const decision = deps.authorize?.(ctx, "task.update");
    if (decision?.allowed !== true) throw denial(decision);
    parsePayload(Requested, ctx);
    return moveThroughReview(ctx, deps, "work");
  };
}

/** Возврат на доработку — новой попыткой, а не циклом. */
export function reviewReject(deps: ReviewDeps): OperationHandler {
  return (ctx: TargetContext) => {
    const { pipeline_return: returned, ...note } = parsePayload(Returned, ctx);
    if (returned !== undefined && !isPipeline(ctx.actor)) reject("invalid_payload", { field: "pipeline_return" });
    if (returned === undefined) return moveThroughReview(ctx, deps, "review", note);
    return pipelineReturn(ctx, deps, returned, note);
  };
}

type PipelineReturn = NonNullable<z.output<typeof Returned>["pipeline_return"]>;
type ReturnNote = Omit<z.output<typeof Returned>, "pipeline_return">;

function selectedProfile(ctx: TargetContext, deps: ReviewDeps, task: TaskRow, returned: PipelineReturn) {
  if (returned.specialist === undefined) {
    return returned.cause.reason === "owner" ? currentSpecialist(ctx.tx, task.id)?.previousProfile : undefined;
  }
  const matches = returned.cause.reason === returned.specialist.packet.cause && returned.cause.step === returned.specialist.packet.step;
  return (matches ? deps.specialistProfile?.(ctx, task, returned.round, returned.specialist, returned.cause.kind) : undefined) ??
    rejectTemporary("transition_denied", { from: "review", to: "work", reason: "specialist_basis_changed" });
}

function pipelineReturn(ctx: TargetContext, deps: ReviewDeps, returned: PipelineReturn, note: ReturnNote) {
  const prior = loadTask(ctx);
  const profile = selectedProfile(ctx, deps, prior, returned);
  const moved = moveThroughReview(ctx, deps, "review", { ...note, ...(profile === undefined ? {} : { profile }) });
  const task = loadTask(ctx);
  const { specialist, round, cause } = returned;
  if (deps.recordCardReturn?.(ctx, task, { round, cause, ...(specialist === undefined ? {} : { specialist: true }) }) !== true) {
    rejectTemporary("transition_denied", { from: "review", to: "work", reason: "card_round_changed" });
  }
  if (specialist !== undefined) registerSpecialist(ctx, prior, task, round, specialist.packet as SpecialistPacket);
  return { ...moved, payload: { ...(moved.payload as object), previous_round: round, ...(specialist === undefined ? {} : {
    specialist: true, assignment_id: task.current_assignment_id, original_cause: cause.reason,
  }) } };
}

function registerSpecialist(ctx: OperationContext, prior: TaskRow, task: TaskRow, round: number, packet: SpecialistPacket): void {
  const source = ctx.tx.get<{ profile: string }>("SELECT profile_revision_id AS profile FROM assignment WHERE id = ?", [prior.current_assignment_id])!;
  recordSpecialist(ctx.tx, {
    taskId: task.id, round: round + 1, attemptId: task.current_attempt_id!, assignmentId: task.current_assignment_id!,
    previousAttempt: prior.current_attempt_id!, previousAssignment: prior.current_assignment_id!, previousProfile: source.profile, packet,
  }, ctx.now);
}

export function reviewVerify(deps: ReviewDeps): OperationHandler {
  return (ctx) => {
    const payload = parsePayload(REVIEW_VERIFY_PAYLOAD, ctx);
    // Подтверждают увиденную редакцию: новый запуск проверки меняет ревизию задачи.
    if (ctx.envelope.expected_rev === undefined) reject("invalid_payload", { field: "expected_rev" });
    const task = loadTask(ctx);
    ctx.checkRev(task.rev);
    if (task.phase !== "review") return reject("transition_denied", { from: task.phase, to: "review" });
    const basis = deps.recordReview?.(ctx, task);
    if (basis === undefined) return rejectTemporary("acceptance_not_permitted", { reason: "snapshot_unavailable" });
    const work = recordCardVerdict(ctx, task.id, payload, deps.testerSubject);
    if (work !== undefined) deps.recordOutside?.(ctx, work, payload.outside);
    recordRoleSelfReport(ctx, payload.resources);
    const planAnswers = payload.planAnswers?.length ? (cleanerOf(ctx.tx)?.record(payload.planAnswers) ?? payload.planAnswers) : undefined;
    return { entityRefs: [{ type: "task", id: task.id, rev: task.rev }], payload: { task_id: task.id, result: payload.result, ...basis,
      ...(planAnswers ? { plan_answers: planAnswers } : {}) } };
  };
}
