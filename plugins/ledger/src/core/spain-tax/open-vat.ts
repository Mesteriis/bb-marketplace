// Model 303 obligations still open on a day: today's quarter (its estimate, as before) and the earlier quarters whose 303
// is not paid yet. A quarter stays open across the turn of the quarter and the year until the AEAT archive shows its
// payment or the filed result is zero or below (a compensar / a devolver); the filed result, when the owner entered it,
// is the obligation instead of Ledger's estimate.
import { filingDeadline, periodFor } from "../tax-forecast/calendar.ts";
import { dayText, euro, romanQuarter } from "./text.ts";

/**
 * How many quarters before today's one are looked at: an unpaid quarter does not leave by its age. Twenty quarters — the
 * four years of prescription after the filing period (art. 66 LGT) and a margin; the activity's start bounds it too.
 */
export const openVatLookback = 20;

export type VatQuarterFigure = {
  year: number; quarter: number;
  /** Ledger's line of the quarter (`envelopeVat`); `null` — the quarter has nothing of the autónomo. */
  estimate: { minor: string | null; label: string } | null;
  /** The result of the filed 303 (casilla 71), signed; `null` — not entered. */
  filedMinor: string | null;
  /** Its 303 is in the AEAT archive and counted by a provisional list: the filing is not recorded (review 4 of the K1 audit). */
  unconfirmed?: boolean;
};
export type OpenVat = {
  year: number; quarter: number; dueOn: string; current: boolean;
  /** The obligation; `null` — unknown (the estimate cannot be counted). */
  minor: string | null;
  label: string; filed: boolean;
};

/** The quarter of a day and the `count` quarters before it, oldest first. */
export function quartersUpTo(today: string, count = openVatLookback) {
  const year = Number(today.slice(0, 4));
  const quarter = Math.ceil(Number(today.slice(5, 7)) / 3);
  const result: { year: number; quarter: number }[] = [];
  for (let back = count; back >= 0; back--) {
    const index = year * 4 + quarter - 1 - back;
    result.push({ year: Math.floor(index / 4), quarter: index % 4 + 1 });
  }
  return result;
}

export const vatDueOn = (year: number, quarter: number) => filingDeadline(periodFor(year, quarter * 3, "quarterly"), "quarterly").dueOn;

/**
 * Today's quarter as Ledger estimates it, and every earlier quarter with something to pay: its filed result when entered,
 * else Ledger's estimate. What paid them is not decided here: the one distribution of tax payments (`settleTaxObligations`)
 * does it for every reader.
 */
export function openVat(input: { today: string; quarters: readonly VatQuarterFigure[] }): OpenVat[] {
  const now = quartersUpTo(input.today, 0)[0];
  const result: OpenVat[] = [];
  for (const row of input.quarters) {
    const current = row.year === now.year && row.quarter === now.quarter;
    const dueOn = vatDueOn(row.year, row.quarter);
    if (current) {
      if (row.estimate) result.push({ year: row.year, quarter: row.quarter, dueOn, current, minor: row.estimate.minor, label: row.estimate.label, filed: false });
      continue;
    }
    // A quarter counted by a provisional list says so wherever its figure is used (budget, reserve, forecast).
    const name = `IVA 303 · ${romanQuarter[row.quarter - 1]} квартал ${row.year}${row.unconfirmed ? " · в архиве есть декларация, подача не записана — подтвердите состав" : ""}`;
    if (row.filedMinor !== null) {
      if (BigInt(row.filedMinor) <= 0n) continue;
      result.push({ year: row.year, quarter: row.quarter, dueOn, current, minor: row.filedMinor, filed: true,
        label: `${name} · подано ${euro(row.filedMinor)}, срок ${dayText(dueOn)}` });
      continue;
    }
    if (!row.estimate || row.estimate.minor === "0") continue;
    result.push({ year: row.year, quarter: row.quarter, dueOn, current, minor: row.estimate.minor, filed: false,
      label: `${name} · ${row.estimate.minor === null ? row.estimate.label : "оценка"}, срок ${dayText(dueOn)}` });
  }
  return result;
}

/**
 * One line of «Налоги» from the quarters as settled: what is left of each one not paid. Today's quarter alone is exactly its
 * own line, as before.
 */
export function openVatLine(open: readonly (OpenVat & { status?: string })[]): { minor: string | null; label: string } | null {
  const left = open.filter(row => row.status !== "paid");
  if (!left.length) return null;
  if (left.length === 1 && left[0].current) return { minor: left[0].minor, label: left[0].label };
  // A quarter that cannot be counted does not hide the known debts beside it: they are summed, the label says what is not.
  const known = left.filter(row => row.minor !== null);
  const total = known.reduce((sum, row) => sum + BigInt(row.minor!), 0n);
  const label = (row: (typeof left)[number]) => row.status === "review" ? `${row.label} — требует сверки` : row.label;
  return { minor: known.length ? total.toString() : null, label: left.map(label).join(" + ") };
}
