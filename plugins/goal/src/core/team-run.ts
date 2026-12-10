import { z } from "zod";

export const teamStageSchema = z.object({
  stage: z.number().int().positive(),
  name: z.string(),
  state: z.enum(["waiting", "working", "reviewing", "rework", "approved", "escalated"]),
  attempt: z.number().int().nonnegative(),
  evidence: z.string(),
  sourceRevision: z.number().int().positive().nullish(),
  workerThreadId: z.string().nullable(),
  reviewerThreadId: z.string().nullable(),
});

export const teamRunSchema = z.object({
  stages: z.array(teamStageSchema),
  final: z.enum(["waiting", "ready", "accepted", "escalated"]),
  evidence: z.string(),
  issue: z.string().nullable(),
  active: z.boolean().optional(),
});

export type TeamRun = z.infer<typeof teamRunSchema>;
export type TeamStage = z.infer<typeof teamStageSchema>;
export type TeamVerdict = "approve" | "rework" | "escalate" | "next";
export type TeamRole = "worker" | "reviewer";
