import { changePreview } from "../../core/storage/applied-pipeline-change.ts";
import { z } from "zod";
import type { ChangeAlternativesDraft, ChangeProposal } from "../../core/domain/pipeline-change-proposal.ts";
import { canonicalJson } from "../../core/storage/hash-chain.ts";

type Draft = z.output<typeof ChangeAlternativesDraft>;
type Proposal = z.output<typeof ChangeProposal>;
type Reviewed = { readonly ok: true; readonly proposal: unknown } | { readonly ok: false; readonly code: string };
const INVALID = { ok: false, code: "invalid_proposal" } as const;

const normalized = (text: string) => text.toLowerCase().replace(/\s+/gu, " ").trim();
const EditKeys = z.object({ before: z.object({ id: z.string() }).nullable(), after: z.object({ id: z.string() }).nullable() });

function independent({ alternatives, recommendation, affectedR }: Draft): boolean {
  const ids = new Set(alternatives.map(({ id }) => id));
  const affected = new Set(affectedR);
  const labels = new Set(alternatives.map(({ label }) => normalized(label)));
  const consequences = new Set(alternatives.map(({ consequence }) => normalized(consequence)));
  return ids.size === alternatives.length && labels.size === ids.size && consequences.size === ids.size
    && ids.has(recommendation) && affected.size === affectedR.length
    && alternatives.every(({ proposal }) => proposal.requirements.length > 0);
}

function changedRequirements(preview: NonNullable<ReturnType<typeof changePreview>>, affected: readonly string[], known: Set<string>) {
  for (const { id } of preview.requirements) known.add(id);
  for (const raw of preview.changes) {
    const before = EditKeys.safeParse(raw).data?.before;
    if (before) known.add(before.id);
  }
  return canonicalJson(preview.requirements.filter(({ id }) => affected.includes(id))
    .map(({ id, title, check, expected }) => [id, normalized(title), normalized(check ?? ""), normalized(expected ?? "")]));
}

export async function reviewAlternatives(draft: Draft,
  review: (body: Proposal) => Promise<Reviewed>): Promise<Reviewed> {
  if (!independent(draft)) return INVALID;
  const { disposition: _, alternatives, ...choice } = draft;
  const compared = [];
  const outcomes = new Set<string>();
  const known = new Set<string>();
  for (const { proposal, ...option } of alternatives) {
    const result = await review(proposal);
    if (!result.ok) return result;
    const preview = changePreview(result.proposal);
    if (!preview) return INVALID;
    if (!affectsChoice(proposal, preview, choice.affectedR)) return INVALID;
    outcomes.add(changedRequirements(preview, choice.affectedR, known));
    compared.push({ ...option, preview: result.proposal });
  }
  if (outcomes.size !== alternatives.length || !choice.affectedR.every(id => known.has(id))) return INVALID;
  return { ok: true, proposal: { v: 2, kind: "alternatives", ...choice, alternatives: compared } };
}

function affectsChoice(proposal: Proposal, preview: NonNullable<ReturnType<typeof changePreview>>, affected: readonly string[]): boolean {
  const edited = proposal.requirements.some(row => row.kind !== "add" && affected.includes(row.id));
  return edited || preview.changes.some((raw) => {
    const change = EditKeys.safeParse(raw).data;
    return change?.before === null && !!change.after && affected.includes(change.after.id);
  });
}
