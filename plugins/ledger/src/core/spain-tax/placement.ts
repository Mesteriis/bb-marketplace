// The one rule of a document's IVA period after a filing (review 3 of the K1 audit). What a filed 303 or 349 holds is an
// explicit list of documents, recorded once with the filing and never recomputed. A document belongs to its own period
// (its operation's date; a correction — the period of the invoice it corrects) while that period is not filed for the
// model, or when the period's list holds it. A document the list does not hold goes, exactly once, to the first period
// after it that either lists it or is not filed yet — never back into the filed one. A provisional list (the declaration
// is in the AEAT archive, the owner has not recorded the filing — review 4) protects its period the same way, but what it
// does not hold is held: counted in no period until the owner's record says whether the filed form had it. A correction
// made in Ledger after the archive document's day is not held (review 5): it cannot be dated back, so the filed form could
// not have it — it goes to its own period at once.

export type Quarter = { year: number; quarter: number };
/** The documents of each filed period of one model: `"<year>:<quarter>"` → the listed keys (`<kind>:<id>`). */
export type Compositions = ReadonlyMap<string, ReadonlySet<string>>;
/** The periods of one model whose list is provisional → the archive document's day (`null` — not known). */
export type Provisional = ReadonlyMap<string, string | null>;
export type Placement = Quarter & {
  /** The date the row is shown and counted with: its own, the corrected invoice's (in that invoice's period) or the
   *  first day of the later period it moved to. */
  date: string;
  /** Not in its own period (a correction of a filed period, a document its list does not hold). */
  moved: boolean;
};

export const quarterOf = (day: string): Quarter => ({ year: Number(day.slice(0, 4)), quarter: Math.floor((Number(day.slice(5, 7)) - 1) / 3) + 1 });
const keyOf = ({ year, quarter }: Quarter) => `${year}:${quarter}`;
const index = ({ year, quarter }: Quarter) => year * 4 + quarter - 1;
const fromIndex = (value: number): Quarter => ({ year: Math.floor(value / 4), quarter: value % 4 + 1 });
const firstDay = ({ year, quarter }: Quarter) => `${year}-${String(quarter * 3 - 2).padStart(2, "0")}-01`;

/**
 * Where one row of one model goes. `date` — the document's own date (a correction's day); `origin` — the invoice a
 * correction corrects (its period and date). `provisional` — the periods whose list is provisional; `null` — held.
 */
export function place(row: { key: string; date: string; origin?: { date: string } }, filed: Compositions,
  provisional: Provisional = new Map()): Placement | null {
  // Held by a provisional period — unless it is a correction made after the archive document's day.
  const holds = (period: string) => {
    if (!provisional.has(period)) return false;
    const day = provisional.get(period);
    return !(row.origin && day && row.date > day);
  };
  const own = quarterOf(row.date);
  const home = row.origin ? quarterOf(row.origin.date) : own;
  const sameQuarter = index(own) === index(home);
  // In its own period: a correction made later is shown on the corrected invoice's date there.
  const atHome = { ...home, date: sameQuarter ? row.date : row.origin!.date, moved: false };
  const homeList = filed.get(keyOf(home));
  if (!homeList || homeList.has(row.key)) return atHome;
  if (holds(keyOf(home))) return null;
  // Not in the filed period's list: the first later period that lists it or is still open — for a correction not before
  // its own day.
  let at = Math.max(index(home) + 1, row.origin ? index(own) : index(home) + 1);
  for (;; at++) {
    const list = filed.get(keyOf(fromIndex(at)));
    if (!list || list.has(row.key)) break;
    if (holds(keyOf(fromIndex(at)))) return null;
  }
  const target = fromIndex(at);
  return { ...target, date: at === index(own) ? row.date : firstDay(target), moved: true };
}

/**
 * The day the input IVA of a purchase is borne (LIVA art. 99.Cuatro: «se entenderán soportadas las cuotas deducibles en el
 * momento en que el empresario… reciba la correspondiente factura»; art. 99.Tres: deducted in that period or later; tax
 * audit item 6): the day its invoice was received when later than the invoice's own date and the invoice states IVA;
 * otherwise its own date — no day of receipt set reads as before. The IRPF expense keeps its own day.
 */
export function deductionDay(row: { date: string; vat?: { vatMinor: string; receivedOn?: string | null } | null }) {
  const received = row.vat && row.vat.vatMinor !== "0" ? row.vat.receivedOn ?? null : null;
  return received && received > row.date ? received : row.date;
}
