// The ECB's reference rates Ledger keeps as history (rates history slice; the owner's word of 08.12.2026: «курсы должны
// загружаться исторически, в идеале за последние 5 лет, но если нет — максимальное количество»). Five years back from
// Ledger's today, asked by calendar years — one request a year keeps each answer small. What has been asked with an answer
// (rows, or none for days the ECB did not publish) is the covered span: the older years are asked backwards from it and the
// newer days forwards, so it stays one span when a run stops halfway. Today is never covered: before about 16:00 CET it is
// not published, and the next run asks it again.

export type Coverage = { from: string; through: string };
export type HistoryRequest = { currency: string; from: string; until: string; url: string };

const endpoint = "https://data-api.ecb.europa.eu/service/data/EXR";
export const historyYears = 5;

const shift = (date: string, days: number) => new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

/** The same day five years back; 29 February — the 28th. */
export function historyFrom(today: string) {
  const [year, month, day] = today.split("-");
  const back = `${Number(year) - historyYears}-${month}-${day}`;
  return month === "02" && day === "29" ? `${Number(year) - historyYears}-02-28` : back;
}

export const ecbHistoryRequest = (currency: string, from: string, until: string): HistoryRequest =>
  ({ currency, from, until, url: `${endpoint}/D.${currency}.EUR.SP00.A?startPeriod=${from}&endPeriod=${until}` });

export type HistorySpan = { from: string; until: string };

/** A span cut into calendar years, in the order given. */
function years(from: string, until: string, backwards: boolean) {
  const result: HistorySpan[] = [];
  for (let year = Number(from.slice(0, 4)); year <= Number(until.slice(0, 4)); year++) {
    result.push({ from: year === Number(from.slice(0, 4)) ? from : `${year}-01-01`, until: year === Number(until.slice(0, 4)) ? until : `${year}-12-31` });
  }
  return backwards ? result.reverse() : result;
}

/** A span cut into calendar years, forwards. */
export const splitYears = (span: HistorySpan) => years(span.from, span.until, false);

/**
 * The spans still to ask of any source, up to `until`: nothing covered — all five years forwards; otherwise the older years
 * backwards, then every missing day from the last covered one on, one span a year (shared by the ECB and the Bank of Russia).
 */
export function planHistory(today: string, covered: Coverage | null, until = today): HistorySpan[] {
  const start = historyFrom(today);
  if (!covered) return until >= start ? years(start, until, false) : [];
  return [
    ...covered.from > start ? years(start, shift(covered.from, -1), true) : [],
    ...covered.through < until ? years(shift(covered.through, 1), until, false) : [],
  ];
}

/** What is still to ask the ECB for a currency, up to `until` (today; before the day's publication — yesterday). */
export function planEcbHistory(currency: string, today: string, covered: Coverage | null, until = today): HistoryRequest[] {
  return planHistory(today, covered, until).map(span => ecbHistoryRequest(currency, span.from, span.until));
}

/**
 * The longest runs of days without a rate the real services have (own requests of 08.12.2026, five years each): the ECB —
 * 4 days (Good Friday to Easter Monday; 25–26 December with a weekend); the Bank of Russia — 12 (31.12.2025 → 13.01.2026,
 * the New Year holidays otherwise 9–11). With a margin, a longer run is not a holiday but a broken answer.
 */
export const ecbMaxEmptyDays = 5;
export const cbrMaxEmptyDays = 14;

const days = (from: string, until: string) => Math.round((Date.parse(until) - Date.parse(from)) / 86_400_000) + 1;

/** Runs of days in [from, until] that are not in `kept` (sorted), longer than `max`. */
function runs(kept: readonly string[], from: string, until: string, max: number): HistorySpan[] {
  const result: HistorySpan[] = [];
  let start = from;
  for (const day of [...kept.filter(item => item >= from && item <= until), shift(until, 1)]) {
    const end = shift(day, -1);
    if (end >= start && days(start, end) > max) result.push({ from: start, until: end });
    start = shift(day, 1) > start ? shift(day, 1) : start;
  }
  return result;
}

/**
 * The first run of days without a rate in an answer longer than the source allows — the answer is broken, not a holiday
 * (review 1 of the slice, finding 1). Yesterday and today are not judged: their rate may not be out yet.
 */
export function longEmpty(kept: readonly string[], asked: HistorySpan, today: string, max: number): HistorySpan | null {
  const until = asked.until < shift(today, -2) ? asked.until : shift(today, -2);
  return until < asked.from ? null : runs(kept, asked.from, until, max)[0] ?? null;
}

/** Runs without a rate longer than the source allows inside the covered history (before yesterday): to be asked again. */
export function historyGaps(kept: readonly string[], covered: Coverage, today: string, max: number): HistorySpan[] {
  const until = covered.through < shift(today, -2) ? covered.through : shift(today, -2);
  return until < covered.from ? [] : runs(kept, covered.from, until, max);
}

/**
 * The covered span after a request was answered, joined when it touches the span. `lastGot` — the last day the answer gave a
 * rate for. Days after it that reach yesterday or today stay uncovered: their rate may not be out yet, and the next run
 * asks them again; a day received is never asked again.
 */
export function coverAfter(covered: Coverage | null, asked: { from: string; until: string }, today: string, lastGot: string | null = null): Coverage | null {
  const open = (lastGot === null || lastGot < asked.until) && asked.until >= shift(today, -1);
  const through = open ? lastGot ?? shift(asked.from, -1) : asked.until;
  if (through < asked.from) return covered;
  if (!covered) return { from: asked.from, through };
  const touches = asked.from <= shift(covered.through, 1) && through >= shift(covered.from, -1);
  if (!touches) return covered;
  return { from: asked.from < covered.from ? asked.from : covered.from, through: through > covered.through ? through : covered.through };
}
