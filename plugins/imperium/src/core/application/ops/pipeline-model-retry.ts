import type { OperationContext } from "../registry.ts";
import { replacePipelineAssignment } from "./task.ts";
import { retryOffer, retryTarget, sameModel } from "../pipeline-model-retry.ts";
import type { ModelBody } from "../view/pipeline-facts.ts";
import type { PipelineRunDeps } from "./pipeline-run.ts";
import { reject } from "./codes.ts";

type Target = NonNullable<ReturnType<typeof retryTarget>>;

function requiredOffer(ctx: OperationContext, services: NonNullable<PipelineRunDeps["modelRetry"]>, target: Target, model: ModelBody) {
  const offer = retryOffer(ctx.tx, target, services.catalog() ?? null);
  const params = { role: target.role, model: model.model_id };
  if ("refusal" in offer) reject(offer.refusal, params);
  if (!sameModel(model, offer.pair.model)) reject("profile_unavailable", params);
  return services.profile(ctx, offer.pair, target.assignee_host_id) ?? reject("profile_unavailable", params);
}

export function changeRetryModel(ctx: OperationContext, deps: PipelineRunDeps, campaign: string, card: string, model: ModelBody) {
  const target = retryTarget(ctx.tx, campaign, card) ?? reject("card_not_waiting");
  const services = deps.modelRetry ?? reject("profile_unavailable", { role: target.role, model: model.model_id });
  if (deps.rules.assignmentFrozen(ctx.tx, target.task_id, deps.nodeId)) reject("frozen");

  const profile = requiredOffer(ctx, services, target, model);
  const review = target.kind === "verify" && target.subject_task_id !== null ? [target.subject_task_id] : undefined;
  const assignmentEvent = replacePipelineAssignment(ctx, target.task_id, profile, review);
  const assignment = assignmentEvent.payload.assignment_id;
  if (target.attempt_id !== null && !services.requeue(ctx.tx, target.task_id, assignment, ctx.now)) reject("card_not_waiting");
  return {
    assignmentEvent,
    payload: { model_override: model, previous_model: { provider_id: target.provider_id, model_id: target.model_id },
      assignment_id: assignment, ...(review === undefined ? {} : { review_tasks: review }) },
  };
}
