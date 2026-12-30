import { z } from "zod";

const line = z.string().trim().min(1).max(500).refine((value) => !/[\r\n]/.test(value));
const requirementId = z.string().regex(/^R[1-9][0-9]*$/);
const optionId = z.string().regex(/^[A-Za-z0-9_-]{1,48}$/);
const Patch = z.union([
  z.strictObject({ id: requirementId, title: line, check: line, expected: line }),
  z.strictObject({ id: requirementId, kind: z.literal("remove") }),
]);
const Alternative = z.strictObject({ id: optionId, label: line, consequence: line, patch: z.array(Patch).min(1) });
export const RequirementChoice = z.strictObject({
  reasonKind: z.enum(["access", "deletion", "cost", "scenario"]),
  affectedR: z.array(requirementId).min(1),
  alternatives: z.array(Alternative).min(2).max(3),
  recommendation: optionId,
  why: line,
});
export type RequirementChoice = z.output<typeof RequirementChoice>;
export type RequirementPatch = z.output<typeof Patch>;

export function selectedPatches(groups: readonly RequirementChoice[], selections: readonly string[]): RequirementPatch[] | undefined {
  if (groups.length !== selections.length) return undefined;
  const picked = groups.map((group, i) => group.alternatives.find(({ id }) => id === selections[i]));
  if (picked.some((option) => option === undefined)) return undefined;
  return picked.flatMap((option) => option!.patch);
}
