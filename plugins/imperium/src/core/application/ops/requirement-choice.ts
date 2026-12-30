import { z } from "zod";
import { answerRequirementChoice, openRequirementChoiceView, retireRequirementChoice } from "../../storage/requirement-choice.ts";
import { retireChangeQuestion } from "../../storage/change-alternatives.ts";
import { productQuestionKind } from "../../storage/product-question-read.ts";
import { readQuestion } from "../../storage/questions.ts";
import { ownerProven, type OperationContext } from "../registry.ts";
import type { OperationDef } from "./register.ts";
import { proveScope } from "./scope.ts";
import { parsePayload } from "./shared.ts";
import { reject } from "./codes.ts";
import type { TaskOperationDeps } from "./task.ts";

export const REQUIREMENT_CHOICE_ANSWER = z.strictObject({
  question_id: z.string().min(1).max(400),
  shown_head: z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/),
  selections: z.array(z.string().regex(/^[A-Za-z0-9_-]{1,48}$/)).min(1),
});

export function requirementChoiceAnswer(
  nodeId: string, authorize: NonNullable<TaskOperationDeps["authorize"]>,
): OperationDef {
  return {
    name: "question.answer",
    errors: ["scope_required", "scope_mismatch", "campaign_not_found", "owner_required", "invalid_payload", "result_shown_changed"],
    handler(ctx) {
      if (ctx.actor.kind !== "user" || ctx.actor.via !== "ui" || !ownerProven(ctx)) return reject("owner_required");
      const { campaign } = proveScope({
        ...ctx, allowsTarget: (scope) => authorize({ ...ctx, envelope: { ...ctx.envelope, scope } }, "question.answer").allowed,
      }, { kind: "campaign" });
      const { question_id: id, shown_head: head, selections } = parsePayload(REQUIREMENT_CHOICE_ANSWER, ctx);
      const rev = ctx.envelope.expected_rev ?? reject("invalid_payload", { field: "expected_rev" });
      const open = openRequirementChoiceView(ctx.tx, campaign, false);
      if (open?.id !== id) return rejectMissingChoice(ctx, campaign, id);
      if (open.head !== head || open.rev !== rev) return staleChoice();
      ctx.checkRev(open.rev);
      const result = answerRequirementChoice(ctx.tx, {
        now: ctx.now, actor: { ...ctx.actor }, originNodeId: nodeId, newId: ctx.newId,
        correlationId: ctx.envelope.correlation_id,
      }, campaign, { id, head, rev, selections });
      if (!result.ok) {
        if (result.code === "question_closed" || result.code === "result_shown_changed") return staleChoice();
        return reject(result.code);
      }
      if (result.outcome !== "answered") return staleChoice();
      return {
        entityRefs: [{ type: "question", id, rev: result.question.rev }, { type: "decision", id: result.decision_id, rev: 1 }],
        newRev: result.question.rev,
        payload: { question_id: id, decision_id: result.decision_id },
      };
    },
  };
}

const staleChoice = () => reject("result_shown_changed", { productChoice: 1 });

function rejectMissingChoice(ctx: OperationContext, campaign: string, id: string): never {
  const known = readQuestion(ctx.tx, id);
  if (known?.campaign_id === campaign && productQuestionKind(known) === "requirements") return staleChoice();
  return reject("scope_mismatch");
}

export function stopProductQuestions(ctx: OperationContext, nodeId: string, runId: string): void {
  const context = { now: ctx.now, actor: { ...ctx.actor }, originNodeId: nodeId, newId: ctx.newId,
    correlationId: ctx.envelope.correlation_id };
  retireRequirementChoice(ctx.tx, context, runId, "run_stopped");
  for (const { id } of ctx.tx.all<{ id: string }>("SELECT id FROM change_request WHERE campaign_id=? AND state IN ('analyzing','awaiting_decision','received')", [runId])) {
    retireChangeQuestion(ctx.tx, context, runId, id, "run_stopped");
  }
}
