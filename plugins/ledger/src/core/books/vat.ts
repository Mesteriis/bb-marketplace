// K2b, stage 2: the IVA of 303 and 349 read from the record books — each document's IVA part in its period, as the books
// count it (`buildBooks`, the derivation that posts them). A line held back by a provisional list (`held303`) or outside the
// Spanish books (another currency without a rate) is no part of 303. Pure: no host code.
import type { BookLine } from "./model.ts";

/** The IVA part of one document in its period, as the books count it. */
export type BookVat = { treatment: string; baseMinor: string; quotaMinor: string; deductibleMinor: string; boxes: readonly string[] };

/** The books' IVA by period (`year:quarter`) and document (`sale:…`, `purchase:…`). */
export function vatOfBooks(lines: readonly BookLine[]): ReadonlyMap<string, ReadonlyMap<string, BookVat>> {
  const periods = new Map<string, Map<string, BookVat>>();
  for (const line of lines) {
    if (!line.vat || line.vat.held303 || line.outside) continue;
    const period = `${line.period.year}:${line.period.quarter}`;
    const own = periods.get(period) ?? new Map<string, BookVat>();
    own.set(line.document, { treatment: line.vat.treatment, baseMinor: line.vat.baseMinor, quotaMinor: line.vat.quotaMinor,
      deductibleMinor: line.vat.deductibleMinor, boxes: line.vat.boxes });
    periods.set(period, own);
  }
  return periods;
}
