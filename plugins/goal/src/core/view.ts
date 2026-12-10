import { z } from "zod";
import { teamRunSchema } from "./team-run";
import { stageProgress } from "./stage-progress";
import { editionSchema } from "./brief";
import { reviewSchema } from "./brief-review";
export const decisionSchema = z.enum([
  "pending",
  "unverified",
  "cancelled",
  "stale",
  "interrupted",
]);
export const viewSchema = z.object({
  current: editionSchema.nullable(),
  shown: editionSchema.nullable(),
  previous: editionSchema.nullable(),
  review: reviewSchema.nullable(),
  progress: z.array(stageProgress).optional(),
  teamRun: teamRunSchema.nullish(),
  activeTeamRevision: z.number().int().positive().nullish(),
  execution: z.enum(["pending", "sent"]).nullish(),
  decision: decisionSchema.nullable(),
});
export type View = z.infer<typeof viewSchema>;
export const fieldLabels = {
  outcome: "Результат",
  scope: "Границы",
  assumptions: "Допущения",
  criteria: "Критерии",
  questions: "Вопросы",
  checks: "Проверки",
  adrs: "ADR",
  stages: "Этапы",
  team: "Модели команды",
  providerId: "Провайдер",
  model: "Модель",
} as const;
export function differences(view: View) {
  const before = view.previous?.brief,
    after = view.shown?.brief;
  if (!after || !before) return [];
  return (Object.keys(fieldLabels) as (keyof typeof fieldLabels)[])
    .filter((k) => JSON.stringify(before[k]) !== JSON.stringify(after[k]))
    .map((k) => ({
      field: fieldLabels[k],
      before: before[k],
      after: after[k],
    }));
}
