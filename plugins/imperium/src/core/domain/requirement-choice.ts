import { z } from "zod";
import { evidenceLevel } from "./live.ts";

/** Проверка и ожидание требования бывают длинными: предел тот же, что у замечания ревью. */
export const CHOICE_LINE = 1500;
const line = z.string().trim().min(1).max(CHOICE_LINE).refine((value) => !/[\r\n]/.test(value), "текст в одну строку");
/** Модель пишет номер и как 9, и как "R9": смысл один. */
const requirementId = z.preprocess(
  (value) => typeof value === "number" || (typeof value === "string" && /^[rR]?[1-9][0-9]*$/.test(value)) ? "R" + String(value).replace(/^[rR]/, "") : value,
  z.string().regex(/^R[1-9][0-9]*$/, "номер вида R9"));
const optionId = z.string().regex(/^[A-Za-z0-9_-]{1,48}$/);
const Patch = z.union([
  z.strictObject({ id: requirementId, title: line, check: line, expected: line, level: evidenceLevel.optional() }),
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
