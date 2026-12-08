import { z } from "zod";

export const stageReport = z.object({
  revision: z.number().int().positive(),
  stage: z.number().int().positive(),
  attempt: z.number().int().positive(),
  verdict: z.enum(["approve", "rework", "escalate"]),
  evidence: z.string().trim().min(1).max(4000),
}).strict();

export const stageProgress = stageReport.omit({ revision: true }).extend({
  name: z.string(),
  verdict: stageReport.shape.verdict.nullable(),
  attempt: z.number().int().nonnegative(),
  evidence: z.string(),
});
