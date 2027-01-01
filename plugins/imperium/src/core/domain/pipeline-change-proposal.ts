import { z } from "zod";
import { CheckCommands } from "./pipeline-commands.ts";
import { REQUIREMENT_ID, type RequirementItem } from "./pipeline-requirements.ts";
import { PLAN_CARD, type PlanCard } from "./pipeline-plan.ts";

const text = z.string().trim().min(1).max(5_000);
const keys = z.array(PLAN_CARD.shape.key).max(500);
const fields = { title: text, check: text, expected: text };
const id = z.string().regex(REQUIREMENT_ID);
const RequirementChange = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("add"), ...fields }),
  z.strictObject({ kind: z.literal("edit"), id, ...fields, reason: text }),
  z.strictObject({ kind: z.literal("withdraw"), id, reason: text, quote: text }),
]);
const PositionChange = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("add"), card: PLAN_CARD, reason: text }),
  z.strictObject({ kind: z.literal("replace"), key: PLAN_CARD.shape.key, card: PLAN_CARD, reason: text }),
  z.strictObject({ kind: z.literal("remove"), key: PLAN_CARD.shape.key, reason: text, compensation: PLAN_CARD.optional(),
    /** Новая карточка этого же предложения, в которую перешла работа. */
    into: PLAN_CARD.shape.key.optional() }),
  z.strictObject({ kind: z.literal("compatible"), key: PLAN_CARD.shape.key, reason: text, checks: CheckCommands }),
]);

export const ChangeProposal = z.strictObject({
  requirements: z.array(RequirementChange).max(500),
  positions: z.array(PositionChange).max(500),
  interfaces: z.array(z.strictObject({ key: text, path: text, before: text.nullable(), after: text.nullable(), producers: keys, consumers: keys })).max(500),
  scenarios: z.array(text).max(500),
});

export type ChangeProposal = z.output<typeof ChangeProposal>;
const Alternative = z.strictObject({ id: z.string().regex(/^[A-Za-z0-9_-]{1,48}$/), label: text, consequence: text });
const ChoiceDescription = {
  reasonKind: z.enum(["access", "deletion", "cost", "scenario"]), affectedR: z.array(id).min(1),
  recommendation: Alternative.shape.id, why: text,
};
export const ChangeAlternativesDraft = z.strictObject({
  disposition: z.literal("choice"), ...ChoiceDescription, alternatives: z.array(Alternative.extend({ proposal: ChangeProposal })).min(2).max(3),
});
export const ChangeAlternativesResult = z.strictObject({
  v: z.literal(2), kind: z.literal("alternatives"), ...ChoiceDescription,
  alternatives: z.array(Alternative.extend({ preview: z.json() })).min(2).max(3),
});
export const ChangeAlternativesView = ChangeAlternativesResult.extend({ questionId: z.string(), previewHash: z.string(), fingerprint: z.string() });
export type ChangeAlternativesView = z.output<typeof ChangeAlternativesView>;
export const SingleChangeSubmission = z.union([ChangeProposal, z.strictObject({ disposition: z.literal("discussion"), reason: text })]);
export const ChangeSubmission = z.union([SingleChangeSubmission, ChangeAlternativesDraft]);
export interface ImpactWork {
  readonly key: string;
  readonly taskId: string;
  readonly round: number;
  readonly attemptId: string | null;
  readonly merged: "included" | "absent" | "unknown";
  readonly checks: readonly string[];
  readonly conflicts: readonly string[];
  readonly bundles: readonly string[];
  readonly evidence: readonly string[];
}

export type Group = "keep" | "rework" | "add" | "remove";
export interface ImpactPosition {
  readonly key: string;
  readonly group: Group;
  readonly effect: "keep" | "retest" | "replace" | "correct" | "add" | "remove" | "compensate";
  readonly reason: string;
  readonly fact?: ImpactWork;
  readonly nextKey?: string;
  readonly checks?: readonly string[];
  readonly previous?: PlanCard;
  readonly replacement?: PlanCard;
}

export interface ChangeImpact {
  readonly requirements: readonly RequirementItem[];
  readonly changes: readonly { readonly before: RequirementItem | null; readonly after: RequirementItem | null; readonly reason?: string }[];
  readonly plan: readonly PlanCard[];
  readonly positions: readonly ImpactPosition[];
  readonly counts: Readonly<Record<Group, number>>;
  readonly interfaces: ChangeProposal["interfaces"];
  readonly scenarios: readonly string[];
}

const PreviewRequirement = z.object({ id: z.string(), title: z.string(), check: z.string().nullable(), expected: z.string().nullable() });
const PreviewCard = z.object({ commands: z.array(z.string()), covers: z.array(z.string()).optional() });
const PreviewPosition = z.object({
  key: z.string(), group: z.enum(["keep", "rework", "add", "remove"]), effect: z.string(), reason: z.string(),
  fact: z.object({ taskId: z.string() }).optional(), nextKey: z.string().optional(), checks: z.array(z.string()).optional(),
  previous: PreviewCard.optional(), replacement: PreviewCard.optional(),
});
const ForecastPosition = z.object({ status: z.string(), remainingMs: z.number().optional() });
const ForecastRead = z.object({ p50: ForecastPosition, p90: ForecastPosition,
  blockers: z.array(z.object({ code: z.string() })), gaps: z.array(z.object({ code: z.string() })),
  conditional: z.object({ p50: ForecastPosition, p90: ForecastPosition }).optional() });
const PreviewForecast = z.discriminatedUnion("status", [
  z.object({ status: z.literal("unknown"), reason: z.string() }),
  z.object({ status: z.literal("compared"), before: ForecastRead, after: ForecastRead,
    delta: z.object({ p50: z.number().nullable(), p90: z.number().nullable() }) }),
]);

export const ChangePreviewData = z.object({ v: z.literal(1), kind: z.enum(["plan", "requirements"]),
  changes: z.array(z.object({ before: PreviewRequirement.nullable(), after: PreviewRequirement.nullable(), reason: z.string().optional() })),
  positions: z.array(PreviewPosition).optional(), interfaces: ChangeProposal.shape.interfaces.optional(),
  preparations: z.array(z.object({ stageKey: z.string(), no: z.number().nullable() })).optional(),
  scenarios: z.array(z.string()), forecast: PreviewForecast,
});
export const ShownChangePreview = ChangePreviewData.extend({ previewHash: z.string() });
