// Art. 109.1 RIRPF: a professional pays no model 130 when at least 70 % of the activity's income of the year before was
// subject to withholding; at the start of the activity — the income of the quarter itself (AEAT, instructions of model 130).
import type { BookLine } from "../books/model.ts";

/** The share of the issued income with a retention, in basis points (floor: 69,999 % is not 70 %); `null` — no income. */
function shareOf(lines: readonly BookLine[], from: string, through: string): number | null {
  let total = 0n;
  let withheld = 0n;
  for (const line of lines) {
    if (line.book !== "issued" || !line.irpf || line.irpf.date < from || line.irpf.date > through) continue;
    total += BigInt(line.irpf.minor);
    if (line.irpf.withheldMinor && BigInt(line.irpf.withheldMinor) !== 0n) withheld += BigInt(line.irpf.minor);
  }
  return total > 0n ? Number((withheld * 10_000n) / total) : null;
}

export type WithholdingShare = { source: "books" | "owner"; bps: number } | { source: "start"; quarters: readonly (number | null)[] };

/**
 * The share of a year: from the issued book of the year before; without its income — the year the activity starts (by
 * quarter), or the owner's figure of «Решения года»; otherwise unknown.
 */
export function withholdingShare(lines: readonly BookLine[], year: number, startsOn: string | null, owner: number | undefined): WithholdingShare | undefined {
  const previous = shareOf(lines, `${year - 1}-01-01`, `${year - 1}-12-31`);
  if (previous !== null) return { source: "books", bps: previous };
  if (startsOn && Number(startsOn.slice(0, 4)) === year) {
    return { source: "start", quarters: [1, 2, 3, 4].map(quarter =>
      shareOf(lines, `${year}-${String(quarter * 3 - 2).padStart(2, "0")}-01`, `${year}-${String(quarter * 3).padStart(2, "0")}-31`)) };
  }
  return owner === undefined ? undefined : { source: "owner", bps: owner };
}

export const percentText = (bps: number) => `${Math.floor(bps / 100)},${String(bps % 100).padStart(2, "0")} %`;
