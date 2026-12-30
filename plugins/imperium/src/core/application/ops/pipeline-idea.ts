// К8 (T1575, «Бэклог»): идея — заявка в `backlog`. Пока она там, владелец правит название, текст и конвейер либо убирает
// её; после «Отдать в работу» этих команд нет. Убранная идея — остановленная, ни разу не пущенная заявка с отменённой
// кампанией: записи и журнал остаются, в списках её нет.
import { z } from "zod";
import { ideasPipelines } from "../projects/ideas.ts";
import { dismissReviewIdea, isReviewIdea } from "../../storage/review-ideas.ts";
import { ownerRewrote } from "../chat-idea.ts";
import type { OperationContext, OperationHandler } from "../registry.ts";
import { reject } from "./codes.ts";
import { livePipeline, loadRun, MAX_TEXT, MAX_TITLE, requireIdeasPipeline, stamp, type PipelineRunDeps } from "./pipeline-run.ts";
import { parsePayload } from "./shared.ts";
import type { TargetContext } from "./scope.ts";
import { stopProductQuestions } from "./requirement-choice.ts";

const filled = z.string().refine((value) => value.trim() !== "");
export const RUN_UPDATE_PAYLOAD = z.strictObject({
  title: filled.refine((value) => [...value].length <= MAX_TITLE).optional(), text: filled.optional(), pipeline_id: filled.optional(),
}).refine((body) => Object.values(body).some((value) => value !== undefined));
export const RUN_DELETE_PAYLOAD = z.strictObject({});
export const REVIEW_IDEAS_DELETE_PAYLOAD = z.strictObject({
  items: z.array(z.strictObject({ campaign: z.string().min(1).max(128), rev: z.int().positive() })).min(1).max(1000)
    .refine(items => new Set(items.map(item => item.campaign)).size === items.length),
});

const ERRORS = ["invalid_payload", "scope_required", "scope_mismatch", "campaign_not_found", "run_state_conflict"] as const;

function backlogRun<S extends z.ZodType>(ctx: OperationContext, deps: PipelineRunDeps, schema: S) {
  const target = loadRun(ctx, deps, schema);
  if (target.run.state !== "backlog") reject("run_state_conflict", { state: target.run.state });
  return target;
}

function done(ctx: OperationContext, deps: PipelineRunDeps, id: string, payload: Record<string, unknown>) {
  const after = deps.runs.run(ctx.tx, id)!;
  return { entityRefs: [{ type: "pipeline_run", id, rev: after.rev }], newRev: after.rev, payload };
}

const update = (deps: PipelineRunDeps): OperationHandler => (ctx) => {
  const { id, payload } = backlogRun(ctx, deps, RUN_UPDATE_PAYLOAD);
  const pipeline = payload.pipeline_id;
  if (pipeline !== undefined) {
    livePipeline(ctx, deps, pipeline);
    requireIdeasPipeline(ctx, id, () => ideasPipelines(ctx.tx).includes(pipeline));
  }
  if (payload.text !== undefined && [...payload.text].length > MAX_TEXT) reject("text_too_large", { max: MAX_TEXT });
  const was = ctx.tx.get<{ title: string; goal: string | null }>("SELECT title, goal FROM campaign WHERE id = ?", [id])!;
  deps.reword(ctx.tx, id, { title: payload.title ?? was.title, goal: payload.text ?? was.goal ?? "" }, { ...stamp(ctx), newId: ctx.newId });
  deps.runs.revise(ctx.tx, id, payload.pipeline_id, stamp(ctx));
  if (payload.text !== undefined && payload.text !== was.goal) ownerRewrote(ctx.tx, id, ctx.now);
  return done(ctx, deps, id, { fields: Object.keys(payload) });
};

function removeIdea(ctx: OperationContext, deps: PipelineRunDeps, id: string): void {
  dismissReviewIdea(ctx.tx, id, ctx.now, ctx.actor.id);
  stopProductQuestions(ctx, deps.nodeId, id);
  deps.runs.stop(ctx.tx, id, stamp(ctx));
  const campaign = ctx.tx.get<{ rev: number }>("SELECT rev FROM campaign WHERE id = ?", [id])!;
  ctx.tx.updateByRev({ table: "campaign", key: { column: "id", value: id }, rev: campaign.rev, set: { state: "cancelled", updated_at: ctx.now } });
}

const remove = (deps: PipelineRunDeps): OperationHandler => (ctx) => {
  const { id } = backlogRun(ctx, deps, RUN_DELETE_PAYLOAD);
  removeIdea(ctx, deps, id);
  return done(ctx, deps, id, {});
};

const removeSelected = (deps: PipelineRunDeps): OperationHandler => (ctx: TargetContext) => {
  if (ctx.actor.kind !== "user" || !ctx.facts?.ownerProof) return reject("owner_required");
  if (Object.keys(ctx.envelope.scope).length !== 0) return reject("scope_mismatch");
  if (ctx.envelope.expected_rev !== undefined) return reject("invalid_payload", { field: "expected_rev" });
  const { items } = parsePayload(REVIEW_IDEAS_DELETE_PAYLOAD, ctx);
  for (const { campaign, rev } of items) {
    const row = ctx.tx.get<{ project: string | null }>("SELECT project_id AS project FROM campaign WHERE id = ?", [campaign]);
    if (row === undefined || row.project === null || ctx.allowsTarget?.({ campaign, project: row.project }) !== true)
      return reject("review_selection_changed");
    const run = deps.runs.run(ctx.tx, campaign);
    if (run?.state !== "backlog" || run.rev !== rev || !isReviewIdea(ctx.tx, campaign)) return reject("review_selection_changed");
  }
  for (const { campaign } of items) removeIdea(ctx, deps, campaign);
  return {
    entityRefs: items.map(({ campaign }) => ({ type: "pipeline_run", id: campaign, rev: deps.runs.run(ctx.tx, campaign)!.rev })),
    payload: { removed: items.length },
  };
};

export const ideaOperations = (deps: PipelineRunDeps) => [
  { name: "pipeline.run.update", handler: update(deps), errors: [...ERRORS, "text_too_large", "pipeline_not_found", "pipeline_archived", "project_not_bound"] as const },
  { name: "pipeline.run.delete", handler: remove(deps), errors: ERRORS },
  { name: "pipeline.run.delete.selected", handler: removeSelected(deps),
    errors: ["owner_required", "scope_mismatch", "invalid_payload", "review_selection_changed"] as const },
];
