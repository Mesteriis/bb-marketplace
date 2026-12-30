import { damagedChange } from "../../storage/applied-pipeline-change.ts";
import { z } from "zod";
import { CHOICES, type Choice } from "../../domain/project-choice.ts";
import type { RunAuthor } from "../../ports/pipeline-runs.ts";
import type { SqlReader, SqlPort } from "../../storage/sql-port.ts";
import { cleanerOf } from "../../storage/sanitizer.ts";
import { OperationError } from "../errors.ts";
import { bindProductProject } from "../projects/project-ops.ts";
import type { RepoFacts } from "../projects/repo-facts.ts";
import type { OperationContext, OperationHandler, OperationOutcome } from "../registry.ts";
import { reject, rejectTemporary } from "./codes.ts";
import { loadRun, stamp, type PipelineRunDeps } from "./pipeline-run.ts";
import type { TargetContext } from "./scope.ts";


export const RUN_CHOICE_PAYLOAD = z.strictObject({
  choice: z.enum(CHOICES), shown_head: z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/),
  note: z.string().refine((text) => [...text].length <= 4000).optional(),
  source: z.string().optional(), integrate: z.boolean().optional(),
});
export type { Choice } from "../../domain/project-choice.ts";
export type ChoiceDecision = { readonly choice: Choice["choice"]; readonly note: string | null };
export const needsDevelopment = ({ choice, integrate }: Choice): boolean => choice !== "decline" && (choice !== "use" || integrate === true);

export function choiceTarget(ctx: TargetContext, deps: Pick<PipelineRunDeps, "runs">) {
  const found = loadRun(ctx, deps, RUN_CHOICE_PAYLOAD);
  const { id, run, payload } = found;
  if (!deps.runs.requiresProjectChoice(ctx.tx, id)) reject("choice_not_expected");
  if (damagedChange(ctx.tx, id) || run.state !== "waiting_owner" || run.wait_reason !== "result_ready") reject("run_not_ready", { state: run.state });
  const shown = ctx.tx.get<{ result_head: string | null }>("SELECT result_head FROM pipeline_run WHERE campaign_id = ?", [id]);
  if (shown?.result_head == null) reject("result_shown_changed");
  validateChoice(payload);
  if (needsDevelopment(payload)) {
    const development = deps.runs.pipelineState(ctx.tx, "development") ?? reject("pipeline_not_found");
    if (development === "archived") reject("pipeline_archived");
  }
  return found;
}

function sourceLimit({ choice }: Choice): number {
  return choice === "fork" ? 4096 : 500;
}

function validateChoice(payload: Choice): void {
  const { choice, source, integrate, note } = payload;
  if (choice !== "use" && integrate !== undefined) reject("invalid_payload", { field: "integrate" });
  if (choice === "decline" && !note?.trim()) reject("note_required");
  if (choice === "fork" && !source?.trim()) reject("source_required");
  if (source !== undefined && [...source].length > sourceLimit(payload)) reject("invalid_payload", { field: "source" });
}

type Links = { readonly parent: string | null; readonly child: string | null };
const LINK = "run-link:";
const DECISION = "run-decision:";
export const choiceWriteKey = (id: string) => `run-choice-write:${id}`;

export function readRunMeta<T>(reader: SqlReader, key: string): T | undefined {
  const row = reader.get<{ value: string }>("SELECT value FROM meta WHERE key = ?", [key]);
  return row === undefined ? undefined : JSON.parse(row.value) as T;
}

export function recordRunMeta(writer: Pick<SqlPort, "run">, key: string, value: unknown, now: number, actor: string): void {
  writer.run(
    "INSERT INTO meta (key, value, created_at, updated_at, created_by) VALUES (?, ?, ?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
    [key, JSON.stringify(value), now, now, actor],
  );
}

export function choiceOf(reader: SqlReader, id: string) {
  const links = readRunMeta<Links>(reader, LINK + id);
  const decision = readRunMeta<ChoiceDecision>(reader, DECISION + id);
  return { links: { parentRunId: links?.parent ?? null, childRunId: links?.child ?? null }, decision: decision ?? null };
}

export interface ChoiceObservation {
  readonly shownHead: string;
  readonly product?: { readonly name: string; readonly facts: RepoFacts; readonly text: string; readonly author: RunAuthor };
}

type Child = (ctx: OperationContext, project: string, input: NonNullable<ChoiceObservation["product"]>) => string;

function finishChoice(ctx: OperationContext, deps: PipelineRunDeps, id: string, payload: Choice, child: string | null): OperationOutcome {
  const { tx, now, actor } = ctx;
  const note = payload.note?.trim() || null;
  tx.run("DELETE FROM meta WHERE key = ?", [choiceWriteKey(id)]);
  recordRunMeta(tx, DECISION + id, { choice: payload.choice, note: note === null ? null : cleanerOf(tx)?.text(note) ?? note }, now, actor.id);
  recordRunMeta(tx, LINK + id, { parent: null, child }, now, actor.id);
  if (child !== null) recordRunMeta(tx, LINK + child, { parent: id, child: null }, now, actor.id);
  deps.runs.finish(tx, id, "branch_kept", stamp(ctx), payload.shown_head);
  const run = deps.runs.run(tx, id)!;
  return { entityRefs: [{ type: "pipeline_run", id, rev: run.rev }], newRev: run.rev, payload: { choice: payload.choice, child_run_id: child } };
}

function handoffStep<T>(step: "binding" | "development", work: () => T): T {
  try {
    return work();
  } catch (error) {
    if (!(error instanceof OperationError) || error.body.code === "permission_denied") throw error;
    return rejectTemporary("handoff_failed", { step, reason: error.body.code });
  }
}

function createChild(ctx: OperationContext, deps: PipelineRunDeps, child: Child, product: NonNullable<ChoiceObservation["product"]>) {
  const project = handoffStep("binding", () => bindProductProject(ctx, deps.nodeId, product.name, product.facts));
  return handoffStep("development", () => child(ctx, project, product));
}

export const chooseProject = (deps: PipelineRunDeps, child: Child): OperationHandler => (ctx) => {
  const { id, payload } = choiceTarget(ctx, deps);
  const snapshot = deps.choice?.(ctx.envelope.command_id) ?? rejectTemporary("handoff_failed", { step: "result" });
  if (snapshot.shownHead !== payload.shown_head) reject("result_shown_changed");
  const product = snapshot.product;
  if (needsDevelopment(payload) && product === undefined) rejectTemporary("handoff_failed", { step: "binding" });
  const childId = product === undefined ? null : createChild(ctx, deps, child, product);
  return finishChoice(ctx, deps, id, payload, childId);
};
