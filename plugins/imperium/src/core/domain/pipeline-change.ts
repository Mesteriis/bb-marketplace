import { z } from "zod";

export const CHANGE_REANALYSIS_LIMIT = 2;
export const CHANGE_REANALYSIS_EXHAUSTED = "change_reanalysis_exhausted";

export const MAX_CHANGE_TEXT = 20_000;
export const CHANGE_WORK_PREFIX = "change:";
export const isChangeWork = (card: { readonly plan_key: string | null }): boolean => card.plan_key?.startsWith(CHANGE_WORK_PREFIX) === true;
const id = z.string().min(1);

export const changeSource = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("panel"), actorId: id }),
  z.strictObject({ kind: z.literal("thread"), nodeId: id, threadId: id, requestId: id, seq: z.int().nonnegative() }),
]);

const planVersion = z.strictObject({ taskId: id, round: z.int().positive(), head: id });

export const changeBasis = z.strictObject({
  contractRevisionId: id.nullable(),
  requirements: planVersion.extend({ path: id, fileHash: id }).nullable(),
  plan: planVersion.nullable(),
});

/** Версия содержимого impact_json. Предложение И2 проверяется отдельно от исходного сообщения. */
export const changeImpactSchema = z.strictObject({
  v: z.literal(1),
  text: z.string().max(MAX_CHANGE_TEXT).refine((value) => value.trim() !== ""),
  sourceTs: z.int().nonnegative(),
  source: changeSource,
  basis: changeBasis,
  classification: z.enum(["pending", "discussion", "proposal", "unclear"]),
  proposal: z.json().optional(),
  reanalysis: z.strictObject({ count: z.int().min(0).max(CHANGE_REANALYSIS_LIMIT), reason: id }).optional(),
  creation: z.strictObject({ attempts: z.int().min(1).max(3), after: z.int().nonnegative().nullable() }).optional(),
  failure: z.strictObject({ code: id, retryable: z.boolean() }).optional(),
});

export type ChangeSource = z.output<typeof changeSource>;
export type ChangeBasis = z.output<typeof changeBasis>;
export type PipelineChangeImpact = z.output<typeof changeImpactSchema>;
export type PipelineChangeKind = "discussion" | "proposal" | "directive";
export type PipelineChangeState = "received" | "analyzing" | "awaiting_decision" | "applied" | "rejected" | "clarifying";

export interface PipelineChange {
  readonly id: string;
  readonly runId: string;
  readonly commandId: string | null;
  readonly kind: PipelineChangeKind;
  readonly state: PipelineChangeState;
  readonly rev: number;
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly decisionId: string | null;
  readonly appliedContractRevisionId: string | null;
  readonly impact: PipelineChangeImpact;
}
