// НДФЛ rules by year: the progressive scale of ст. 224 п. 1 НК РФ (2025+) and the non-resident rates. Sources in
// README.md; every figure waits for the lawyers.

/** A bracket from its lower bound in kopecks, at `rateBps` basis points. */
export type Bracket = { fromMinor: bigint; rateBps: bigint };
const bracket = (rubles: number, percent: number): Bracket => ({ fromMinor: BigInt(rubles) * 100n, rateBps: BigInt(percent * 100) });

const scale2025 = [bracket(0, 13), bracket(2_400_000, 15), bracket(5_000_000, 18), bracket(20_000_000, 20), bracket(50_000_000, 22)];

export type NdflRules = { year: number; resident: readonly Bracket[]; remoteNonresident: readonly Bracket[]; otherNonresidentBps: bigint;
  sources: readonly string[] };

export function ndflRules(year: number): NdflRules | null {
  if (year !== 2025 && year !== 2026) return null;
  return { year, resident: scale2025, remoteNonresident: scale2025, otherNonresidentBps: 3000n, sources: [
    "НК РФ ст. 224 п. 1 (в ред. Федерального закона от 12.07.2024 № 176-ФЗ, с 01.01.2025): 13/15/18/20/22 %",
    "НК РФ ст. 208 п. 1 пп. 6.2: доход от дистанционной работы по трудовому договору с российской организацией — от источников в РФ",
    "НК РФ ст. 224 п. 3.1: для таких доходов нерезидента — та же шкала; ст. 224 п. 3 — прочие доходы нерезидента 30 %",
    "НК РФ ст. 52 п. 6: налог в полных рублях",
  ] };
}

/** The scale on the year's base in kopecks, in whole rubles (ст. 52 п. 6: 50 kopecks and more — up). */
export function progressiveTax(scale: readonly Bracket[], base: bigint) {
  let exact = 0n;
  scale.forEach((row, index) => {
    const next = scale[index + 1]?.fromMinor;
    if (base <= row.fromMinor) return;
    const top = next !== undefined && base > next ? next : base;
    exact += (top - row.fromMinor) * row.rateBps;
  });
  return wholeRubles(exact);
}

/** Exact kopecks × 10 000 to whole rubles in kopecks. */
export const wholeRubles = (exact: bigint) => (exact + 500_000n) / 1_000_000n * 100n;
