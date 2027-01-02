import { preparedSpecialistProfile } from "../core/orchestration/pipeline/specialist.ts";
// P7-06: источник качества приёмки (ADR-0007 п. 9): только связывание. Полнота и подтверждение — из `quality`, ключи
// свежего наблюдения сверяет то же сравнение, что у `check.run`; наблюдение — ячейка подготовки P7-14.
import { preparedObservation } from "../core/application/ops/checks.ts";
import { isPipeline } from "../core/application/pipeline-gate.ts";
import type { ReviewDeps } from "../core/application/ops/review.ts";
import type { CheckObservation } from "../core/ports/file-check.ts";
import { recordCardReturn } from "../core/orchestration/pipeline/store.ts";
import { acceptanceFacts, recordAcceptance, recordReview } from "../core/quality/acceptance.ts";
import { checkPrepare, checkStore } from "./checks.ts";

export const acceptanceDeps = (observation: () => CheckObservation | undefined) => ({
  acceptanceQuality: (ctx, task) => acceptanceFacts(ctx.tx, {
    taskId: task.id, observation: preparedObservation(ctx.tx, checkStore, observation(), ctx.envelope.command_id, task.id),
    byOwner: ctx.actor.kind === "user", byPipeline: isPipeline(ctx.actor),
  }),
  recordAcceptance: (ctx, task) => recordAcceptance(ctx.tx, { id: ctx.newId(), taskId: task.id, now: ctx.now, by: ctx.actor.id, byPipeline: isPipeline(ctx.actor) }),
  recordReview: (ctx, task) => recordReview(ctx.tx, { commandId: ctx.envelope.command_id, taskId: task.id, now: ctx.now, by: ctx.actor.id }),
  specialistProfile: (ctx, task, round, intent, kind) => preparedSpecialistProfile(ctx.tx, task.id, round, intent, ctx.now, kind),
  recordCardReturn: (ctx, task, returned) => recordCardReturn(ctx.tx, task.id, returned, { actor: ctx.actor.id, now: ctx.now }),
} satisfies Pick<ReviewDeps, "acceptanceQuality" | "recordAcceptance" | "recordReview" | "recordCardReturn" | "specialistProfile">);

/** Рабочая сборка: наблюдение команды — то, что подготовил адаптер перед `execute`. */
export const contextQuality = acceptanceDeps(checkPrepare.observation);
