// Model 303 obligations still open on a day: today's quarter (its estimate, as before) and the earlier quarters whose 303
// is not paid yet. A quarter stays open across the turn of the quarter and the year until the AEAT archive shows its
// payment or the filed result is zero or below (a compensar / a devolver); the filed result, when the owner entered it,
// is the obligation instead of Ledger's estimate.
import { filingDeadline, periodFor } from "../tax-forecast/calendar.ts";
import { dayText, euro, romanQuarter } from "./text.ts";

/** How many quarters before today's one are still looked at: a year of possible debts. */
export const openVatLookback = 4;

export type VatQuarterFigure = {
  year: number; quarter: number;
  /** Ledger's line of the quarter (`envelopeVat`); `null` — the quarter has nothing of the autónomo. */
  estimate: { minor: string | null; label: string } | null;
  /** The result of the filed 303 (casilla 71), signed; `null` — not entered. */
  filedMinor: string | null;
};
export type OpenVat = {
  year: number; quarter: number; dueOn: string; current: boolean;
  /** The obligation; `null` — unknown (the estimate cannot be counted). */
  minor: string | null;
  /** What the AEAT archive paid of a filed result already. */
  paidMinor?: string;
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
 * Today's quarter as Ledger estimates it, and every earlier quarter with something to pay that the archive has no payment
 * for. A payment of the archive for the quarter closes it here (how much it covers is the settling's business).
 */
export function openVat(input: { today: string; quarters: readonly VatQuarterFigure[];
  paid: readonly { model: string; year: number; quarter: number | null; minor: string }[] }): OpenVat[] {
  const now = quartersUpTo(input.today, 0)[0];
  const result: OpenVat[] = [];
  for (const row of input.quarters) {
    const current = row.year === now.year && row.quarter === now.quarter;
    const dueOn = vatDueOn(row.year, row.quarter);
    if (current) {
      if (row.estimate) result.push({ year: row.year, quarter: row.quarter, dueOn, current, minor: row.estimate.minor, label: row.estimate.label, filed: false });
      continue;
    }
    const payments = input.paid.filter(item => item.model === "303" && item.year === row.year && item.quarter === row.quarter);
    const paidMinor = payments.reduce((sum, item) => sum + BigInt(item.minor), 0n);
    const name = `IVA 303 · ${romanQuarter[row.quarter - 1]} квартал ${row.year}`;
    // The filed result is the obligation: the archive's payments close only what they carry.
    if (row.filedMinor !== null) {
      if (BigInt(row.filedMinor) <= paidMinor) continue;
      result.push({ year: row.year, quarter: row.quarter, dueOn, current, minor: row.filedMinor, paidMinor: paidMinor.toString(), filed: true,
        label: `${name} · подано ${euro(row.filedMinor)}${paidMinor ? `, оплачено ${euro(paidMinor.toString())}` : ""}, срок ${dayText(dueOn)}` });
      continue;
    }
    // Without the filed result a payment of the archive is all that is known: the quarter is closed.
    if (payments.length) continue;
    if (!row.estimate || row.estimate.minor === "0") continue;
    result.push({ year: row.year, quarter: row.quarter, dueOn, current, minor: row.estimate.minor, filed: false,
      label: `${name} · ${row.estimate.minor === null ? row.estimate.label : "не оплачено"}, срок ${dayText(dueOn)}` });
  }
  return result;
}

/** One line of «Налоги» for all of them: today's quarter alone is exactly its own line, as before. */
export function openVatLine(open: readonly OpenVat[]): { minor: string | null; label: string } | null {
  if (!open.length) return null;
  if (open.length === 1 && open[0].current) return { minor: open[0].minor, label: open[0].label };
  // A quarter that cannot be counted does not hide the known debts beside it: they are summed, the label says what is not.
  const known = open.filter(row => row.minor !== null);
  const total = known.reduce((sum, row) => sum + BigInt(row.minor!) - BigInt(row.paidMinor ?? "0"), 0n);
  return { minor: known.length ? total.toString() : null, label: open.map(row => row.label).join(" + ") };
}
