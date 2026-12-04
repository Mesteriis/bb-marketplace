// The IRPF scales of the general base for 2026: the State's (art. 63 LIRPF) and Catalonia's (art. 611-1 of book six of
// the Codi tributari de Catalunya as worded by Decret-llei 5/2025), and the personal minimum (art. 57 LIRPF). Sources
// in README.md. Other years have no scales here: the annual estimate says so instead of guessing.

/** A bracket: from its lower bound (cents) up, at `rateBps` basis points. */
export type Bracket = { fromMinor: bigint; rateBps: bigint };
export type Scale = readonly Bracket[];

const bracket = (euros: number, rate: number): Bracket => ({ fromMinor: BigInt(euros) * 100n, rateBps: BigInt(Math.round(rate * 100)) });

export const scales2026 = {
  state: [bracket(0, 9.5), bracket(12_450, 12), bracket(20_200, 15), bracket(35_200, 18.5), bracket(60_000, 22.5), bracket(300_000, 24.5)],
  catalonia: [bracket(0, 9.5), bracket(12_500, 12.5), bracket(22_000, 16), bracket(33_000, 19), bracket(53_000, 21.5), bracket(90_000, 23.5),
    bracket(120_000, 24.5), bracket(175_000, 25.5)],
} as const satisfies Record<string, Scale>;

/** The personal minimum of the taxpayer (art. 57 LIRPF), cents. */
export const personalMinimum2026 = 555_000n;

export function scalesFor(year: number) {
  return year === 2026 ? { ...scales2026, minimumMinor: personalMinimum2026 } : null;
}

/** The scale on an amount in cents × 10 000 (exact, before rounding). */
function exact(scale: Scale, amount: bigint) {
  let total = 0n;
  scale.forEach((row, index) => {
    const next = scale[index + 1]?.fromMinor;
    if (amount <= row.fromMinor) return;
    const top = next !== undefined && amount > next ? next : amount;
    total += (top - row.fromMinor) * row.rateBps;
  });
  return total;
}

/** Half a cent up: the amounts are never negative. */
const round = (exactValue: bigint) => (exactValue + 5_000n) / 10_000n;

/** The scale applied to an amount in cents, rounded to the cent. */
export function cuotaOf(scale: Scale, amount: bigint) {
  return round(exact(scale, amount));
}

/** Art. 63/74 LIRPF: the scale on the base less the scale on the minimum, never below zero. */
export function cuotaIntegra(scale: Scale, base: bigint, minimum: bigint) {
  const difference = exact(scale, base) - exact(scale, minimum < base ? minimum : base);
  return round(difference);
}
