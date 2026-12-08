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

const request = (currency: string, from: string, until: string): HistoryRequest =>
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
  return planHistory(today, covered, until).map(span => request(currency, span.from, span.until));
}

/**
 * The covered span after a request was answered: joined when it touches the span. Today is covered only when its quote
 * came (`gotToday`); before the publication it is not, and is asked again — a day received is never asked again.
 */
export function coverAfter(covered: Coverage | null, asked: { from: string; until: string }, today: string, gotToday = false): Coverage | null {
  const through = asked.until < today || gotToday ? asked.until : shift(today, -1);
  if (through < asked.from) return covered;
  if (!covered) return { from: asked.from, through };
  const touches = asked.from <= shift(covered.through, 1) && through >= shift(covered.from, -1);
  if (!touches) return covered;
  return { from: asked.from < covered.from ? asked.from : covered.from, through: through > covered.through ? through : covered.through };
}
