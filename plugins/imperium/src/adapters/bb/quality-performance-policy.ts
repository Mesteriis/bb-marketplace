import { z } from "zod";
import type { QualityChangedPath } from "../../core/ports/quality-measure.ts";
import { policyReason, qualityProfile, type QualityPolicyFile } from "./quality-policy-file.ts";

export const PERFORMANCE_BUDGET_MS = 300_000;
export const PERFORMANCE_RETRY_MS = 15_000;
export const PERFORMANCE_STDOUT_BYTES = 8192;
const bounded = (max: number) => z.number().int().positive().max(max);
const path = z.string().min(1).max(320).refine((value) =>
  !/[\p{C}\\*?]/u.test(value) && value.split("/").every((part) => part !== "" && part !== "." && part !== ".."));
export const performanceScopeSchema = z.enum(["card", "final"]);
export const scenarioId = z.string().min(1).max(80).refine((name) => name.trim() === name && !/[\p{C}]/u.test(name));
const scenario = z.strictObject({
  id: scenarioId,
  command: z.string().min(1).max(2000).refine((value) => !/[\p{C}]/u.test(value)),
  metric: z.enum(["time", "stdout"]),
  paths: z.array(path).min(1).max(32),
  files: z.array(path).max(32).default([]),
  iterations: z.number().int().min(2).max(500).default(30),
  warmup: z.number().int().min(0).max(50).default(1).transform(value => Math.max(1, value)),
  timeoutMs: z.number().int().min(1000).max(120_000).default(30_000),
  scenarioVersion: z.string().min(1).max(80).default("1"),
  minSamples: bounded(500).default(20),
  maxP95Ms: z.number().positive().min(0.001).max(1_000_000),
  maxRegressionPercent: z.number().min(0).max(100_000).default(25),
  minRegressionMs: z.number().nonnegative().max(1_000_000).default(50),
  maxErrorRate: z.number().min(0).max(1).default(0.01),
  maxNoiseCv: z.number().min(0.001).max(10).default(0.3),
  network: z.enum(["open", "closed"]).default("closed"),
});
const section = z.strictObject({
  scenarios: z.array(scenario).min(1).max(3).refine((scenarios) => new Set(scenarios.map(({ id }) => id)).size === scenarios.length),
  onEachCard: z.boolean().default(false),
  budgetMs: bounded(PERFORMANCE_BUDGET_MS).default(PERFORMANCE_BUDGET_MS),
});
export type PerformanceScenario = z.infer<typeof scenario>;
export type PerformancePolicy = z.infer<typeof section>;

export function readPerformancePolicy(policy: QualityPolicyFile) {
  const file = qualityProfile(policy, "performance");
  if (file.reason !== undefined) return { kind: "invalid" as const, reason: file.reason };
  if (file.section === undefined) return { kind: "missing" as const };
  const parsed = section.safeParse(file.section);
  return parsed.success ? { kind: "enabled" as const, value: parsed.data } : { kind: "invalid" as const, reason: policyReason(parsed.error) };
}

export function matchesPerformancePaths(scenario: PerformanceScenario, changes: readonly QualityChangedPath[]): boolean {
  const relevant = (name: string) => scenario.files.includes(name) || scenario.paths.some((path) => name === path || name.startsWith(path + "/"));
  return changes.some(({ path, previous }) => relevant(path) || (previous !== null && relevant(previous)));
}
