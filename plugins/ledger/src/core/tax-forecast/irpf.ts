import { nonnegative, ratio, readMinor } from "./money.ts";
import type { DirectIrpf } from "./types.ts";

/** Gastos de difícil justificación of the simplified method on a positive net: 5 % up to EUR 2,000, 10 % up to EUR 3,000 in Q4 2026. */
export function simplifiedAllowance(net: bigint, year: number, quarter: number) {
  if (net <= 0n) return 0n;
  const enhanced = year === 2026 && quarter === 4;
  const cap = enhanced ? 300_000n : 200_000n;
  const calculated = ratio(net, enhanced ? 10n : 5n, 100n);
  return calculated > cap ? cap : calculated;
}

/** Model 130 of the direct method: 20 % of the net (art. 110 RIRPF); 19 % in 2027 by the turnover of 2025 (art. 101.11 LIRPF). */
export const advanceRatePercent = { general: 20n, reduced2027: 19n } as const;

export function directAdvance(input: DirectIrpf, year: number, quarter: number, issues: string[]) {
  if (input.activity === "other") {
    issues.push("unsupported-irpf-activity");
    return { status: "unsupported" } as const;
  }
  if (input.activity === "professional") {
    const share = input.withholdingShareBps;
    if (share === undefined) issues.push("withholdingShareBps");
    else if (!Number.isInteger(share) || share < 0 || share > 10_000) issues.push("invalid-withholdingShareBps");
    else if (share >= 7000) return { status: "exempt" } as const;
  }

  let rate: bigint = advanceRatePercent.general;
  if (year === 2027) {
    const comparison = input.comparison;
    if (!comparison && input.ownerRatePercent !== undefined) {
      rate = BigInt(input.ownerRatePercent);
    } else if (!comparison) {
      issues.push("comparison");
    } else if (comparison.year !== 2025) {
      issues.push("invalid-comparison.year");
    } else if ("noActivity" in comparison) {
      rate = advanceRatePercent.reduced2027;
    } else {
      const turnover = readMinor(comparison.annualizedTurnoverMinor, "comparison.annualizedTurnoverMinor", issues);
      if (turnover !== null && turnover < 25_000_000n) rate = advanceRatePercent.reduced2027;
      if (turnover !== null && turnover < 8_500_000n) {
        const differential = readMinor(comparison.differentialMinor, "comparison.differentialMinor", issues, true);
        if (differential !== null && differential < 0n) {
          const advances = readMinor(comparison.advancesMinor, "comparison.advancesMinor", issues);
          if (advances !== null && -differential >= advances) return { status: "exempt" } as const;
        }
      }
    }
  }

  const net = readMinor(input.netBeforeAllowanceMinor, "netBeforeAllowanceMinor", issues, true);
  const withholding = readMinor(input.withholdingYtdMinor, "withholdingYtdMinor", issues);
  const priorAdvances = quarter === 1 && input.priorAdvanceBeforeReductionMinor === undefined
    ? 0n
    : readMinor(input.priorAdvanceBeforeReductionMinor, "priorAdvanceBeforeReductionMinor", issues);
  if (quarter === 1 && priorAdvances !== null && priorAdvances !== 0n) {
    issues.push("invalid-priorAdvanceBeforeReductionMinor");
  }
  const previous = readMinor(input.previousNetIncomeMinor, "previousNetIncomeMinor", issues, true);

  let allowance = 0n;
  if (input.method === "simplified") {
    if (input.excludeSimplifiedAllowance === undefined) issues.push("excludeSimplifiedAllowance");
    if (input.excludeSimplifiedAllowance === false && net !== null) allowance = simplifiedAllowance(net, year, quarter);
  }

  if (net === null || withholding === null || priorAdvances === null || previous === null || issues.length) {
    return { status: "unknown" } as const;
  }
  // Art. 110.3(c) spans EUR 9,000–12,000 in four EUR 25 steps.
  const reduction = previous <= 900_000n ? 10_000n : previous <= 1_000_000n ? 7_500n
    : previous <= 1_100_000n ? 5_000n : previous <= 1_200_000n ? 2_500n : 0n;
  const unusedReduction = quarter > 1 && reduction > 0n
    ? readMinor(input.unusedSmallIncomeReductionMinor, "unusedSmallIncomeReductionMinor", issues)
    : 0n;
  if (unusedReduction === null) return { status: "unknown" } as const;
  if (unusedReduction > BigInt(quarter - 1) * reduction) {
    issues.push("invalid-unusedSmallIncomeReductionMinor");
    return { status: "unknown" } as const;
  }
  const amount = ratio(nonnegative(net - allowance), rate, 100n)
    - priorAdvances - withholding - reduction - unusedReduction;
  return { status: "estimated", amount: nonnegative(amount) } as const;
}
