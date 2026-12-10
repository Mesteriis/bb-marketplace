import { z } from "zod";
import { key, type Brief } from "./brief";

const number = z.number().int().positive();
export const commitSha = z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/, "Нужен полный Git SHA.");
export const evidence = z.string().trim().min(1).max(2000);
const assignment = z.object({ assignment: key, revision: number, stage: number, attempt: number });
// Keep the top-level tool parameters an object for provider tool schemas.
export const workerStep = assignment
  .extend({
    status: z.enum(["ready", "blocked"]),
    commit: commitSha.optional(),
    branch: key.regex(/^[^\s\x00-\x1f]+$/).optional(),
    evidence,
  })
  .strict()
  .refine((step) => step.status !== "ready" || (step.commit && step.branch), {
    message: "Для сдачи шага нужны ветка и полный SHA коммита.",
  });
export const reviewerStep = assignment
  .extend({
    verdict: z.enum(["next", "approve", "rework", "escalate"]),
    commit: commitSha,
    evidence,
  })
  .strict();
export const finalReport = z
  .object({
    revision: number,
    verdict: z.enum(["accepted", "escalated"]),
    commit: commitSha.optional(),
    evidence,
  })
  .strict()
  .refine((report) => report.verdict !== "accepted" || report.commit, {
    message: "Для приёмки нужен полный SHA интеграции.",
  });

export function workerReport(commit: string, branch: string, result: string) {
  return `Git ${commit} · ${branch}\n${result}`;
}
export function reportedCommit(report: string | null) {
  const match = report?.match(/^Git ([a-f0-9]+) · /);
  return match && commitSha.safeParse(match[1]).success ? match[1]! : null;
}

// A changed shared requirement invalidates every stage. A changed predecessor
// also invalidates its dependants, even when their own text is unchanged.
export function reusableStages(previous: Brief, next: Brief, approved: Set<number>) {
  const {
    stages: before,
    team: _oldRoles,
    providerId: _oldProvider,
    model: _oldModel,
    ...oldRequirements
  } = previous;
  const {
    stages: after,
    team: _newRoles,
    providerId: _newProvider,
    model: _newModel,
    ...newRequirements
  } = next;
  if (JSON.stringify(oldRequirements) !== JSON.stringify(newRequirements)) return [];
  const reuse = new Set<number>();
  for (const [index, stage] of after.entries()) {
    if (
      approved.has(index + 1) &&
      JSON.stringify(before[index]) === JSON.stringify(stage) &&
      (stage.dependsOn ?? []).every((n) => reuse.has(n))
    )
      reuse.add(index + 1);
  }
  return [...reuse];
}
