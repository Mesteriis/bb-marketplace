import { z } from "zod";

export const MAX_ESTIMATE_SECONDS = 31_536_000;
const Seconds = z.number().int().min(1).max(MAX_ESTIMATE_SECONDS);
const Triple = z.tuple([Seconds, Seconds, Seconds]).refine(([low, likely, high]) => low <= likely && likely <= high);
const Fields = z.object({ author: Triple, verify: z.unknown().optional(), finish: z.unknown().optional() });

export type EstimateTriple = readonly [number, number, number];
export interface PlanEstimate {
  readonly author: EstimateTriple;
  readonly verify: readonly EstimateTriple[] | null;
  readonly finish: EstimateTriple | null;
}

export type EstimateGap = "missing_estimate" | "invalid_estimate" | "missing_verify" | "invalid_verify"
  | "verify_count_mismatch" | "missing_finish" | "invalid_finish";

export interface PlanEstimateFields {
  readonly estimate?: PlanEstimate | null;
  readonly estimateGaps?: readonly EstimateGap[];
}

function readVerify(raw: unknown, count: number | undefined, gaps: EstimateGap[]): PlanEstimate["verify"] {
  if (raw === undefined) {
    if (count !== 0) gaps.push("missing_verify");
    return null;
  }
  if (Array.isArray(raw) && count !== undefined && raw.length !== count) {
    gaps.push("verify_count_mismatch");
    return null;
  }
  const parsed = z.array(Triple).safeParse(raw);
  if (!parsed.success) gaps.push("invalid_verify");
  return parsed.data ?? null;
}

/** Оценка необязательна для исполнения. Посторонние вложенные поля не сохраняются. */
export function normalizePlanEstimate(raw: unknown, verifyCount?: number): PlanEstimateFields {
  if (raw === undefined) return {};
  const fields = Fields.safeParse(raw);
  if (!fields.success) return { estimate: null, estimateGaps: ["invalid_estimate"] };
  const { author, verify, finish } = fields.data;
  const gaps: EstimateGap[] = [];
  const reviews = readVerify(verify, verifyCount, gaps);
  const ending = Triple.safeParse(finish);
  if (!ending.success) gaps.push(finish === undefined ? "missing_finish" : "invalid_finish");
  return { estimate: { author, verify: reviews, finish: ending.data ?? null }, estimateGaps: gaps };
}
