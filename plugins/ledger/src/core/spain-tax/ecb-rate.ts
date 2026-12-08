// The ECB's reference rate offered for an invoice in another currency (ECB rate slice; the owner's decision of 08.12.2026).
// Banco de España publishes the ECB's rates as the official ones (art. 36 Ley 46/1998; its daily «Resolución … por la que
// se publican los cambios del euro … publicados por el Banco Central Europeo, que tendrán la consideración de cambios
// oficiales»); that they are the «tipo vendedor» of art. 79.Once LIVA is a reading, the accountant's question (PBA 77).
// Only the currency and a range of days go out; the answer is untrusted and read strictly. The quote is kept as published —
// units of the currency for 1 EUR — and only fills the owner's form: Ledger never writes a rate into an invoice itself.

/** Days before the operation's day the request covers: a weekend and a run of ECB holidays fit in it. */
export const ecbWindowDays = 14;
// Named «official» on the owner's word (08.12.2026): only the official reference series, never a market or commercial rate.
export const ecbRateSource = "ЕЦБ, официальный справочный курс (cambio oficial, ст. 36 Ley 46/1998)";
const endpoint = "https://data-api.ecb.europa.eu/service/data/EXR";

export type EcbQuote = { day: string; value: string };
export type EcbRequest = { currency: string; from: string; until: string; url: string };
export type EcbProposal = { rate: string; direction: "units_per_eur"; on: string; source: string; note: string };

const dayText = (date: string) => date.split("-").reverse().join(".");
const shift = (date: string, days: number) => new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

/** What to ask the ECB for the operation's day: the currency and the window before it, never a day after today. */
export function ecbRateRequest(currency: string, devengo: string, today: string): EcbRequest | { error: string } {
  if (currency === "EUR") return { error: "Счёт в EUR: курс не нужен." };
  // The service answers RUB with an empty body: its last reference rate is of 01.03.2022.
  if (currency === "RUB") return { error: "ЕЦБ не публикует справочный курс рубля с 01.03.2022: курс RUB вводится вручную." };
  if (!/^[A-Z]{3}$/u.test(currency)) return { error: `Валюта ${currency} не код ISO: курс ЕЦБ не запрашивается.` };
  // A day not come yet: a source asked for it may answer with its latest rate (small slice 10) — never asked.
  if (devengo > today) return { error: `День операции ${dayText(devengo)} позже сегодняшнего: курс ЕЦБ на него ещё не опубликован.` };
  const from = shift(devengo, -ecbWindowDays);
  return { currency, from, until: devengo, url: `${endpoint}/D.${currency}.EUR.SP00.A?startPeriod=${from}&endPeriod=${devengo}` };
}

/** One CSV line into fields: commas inside quotes stay, doubled quotes are one. */
function fields(line: string): string[] {
  const result: string[] = [];
  let current = "";
  let quoted = false;
  for (let index = 0; index < line.length; index++) {
    const char = line[index];
    if (quoted) {
      if (char === "\"" && line[index + 1] === "\"") { current += "\""; index++; } else if (char === "\"") quoted = false; else current += char;
    } else if (char === "\"") quoted = true;
    else if (char === ",") { result.push(current); current = ""; } else current += char;
  }
  result.push(current);
  return result;
}

const number = /^(0|[1-9][0-9]{0,5})(\.[0-9]{1,8})?$/u;

/** The answer read strictly: every row the currency asked against EUR, a day inside the range, a positive number. */
export function parseEcbCsv(text: string, asked: { currency: string; from: string; until: string }): { quotes: EcbQuote[] } | { error: string } {
  const range = `${dayText(asked.from)}–${dayText(asked.until)}`;
  const lines = text.split(/\r?\n/u).filter(line => line.trim() !== "");
  if (!lines.length) return { error: `ЕЦБ не дал справочный курс ${asked.currency} за ${range}.` };
  const head = fields(lines[0]);
  const at = (name: string) => head.indexOf(name);
  if (at("TIME_PERIOD") < 0 || at("OBS_VALUE") < 0) return { error: "Ответ ЕЦБ не прочитан: нет столбцов TIME_PERIOD и OBS_VALUE." };
  // The currency is read from the answer, never assumed (review 1 of the ECB rate slice, finding 3).
  if (at("CURRENCY") < 0) return { error: "Ответ ЕЦБ не прочитан: нет столбца валюты CURRENCY." };
  const series = `EXR.D.${asked.currency}.EUR.SP00.A`;
  const quotes: EcbQuote[] = [];
  const seen = new Map<string, string>();
  for (const line of lines.slice(1)) {
    const row = fields(line);
    const currency = row[at("CURRENCY")];
    if (currency !== asked.currency) return { error: `Ответ ЕЦБ не по той валюте: ${currency} вместо ${asked.currency}.` };
    if (at("KEY") >= 0 && row[at("KEY")] !== series) return { error: `Ответ ЕЦБ не по тому ряду: ${row[at("KEY")]} вместо ${series}.` };
    if (at("CURRENCY_DENOM") >= 0 && row[at("CURRENCY_DENOM")] !== "EUR") return { error: `Ответ ЕЦБ не к евро: ${row[at("CURRENCY_DENOM")]}.` };
    const day = row[at("TIME_PERIOD")] ?? "";
    if (!/^\d{4}-\d{2}-\d{2}$/u.test(day)) return { error: `В ответе ЕЦБ не дата: «${day}».` };
    const value = row[at("OBS_VALUE")] ?? "";
    if (!number.test(value) || Number(value) <= 0) return { error: `В ответе ЕЦБ не число: «${value}» на ${dayText(day)}.` };
    if (day < asked.from || day > asked.until) return { error: `В ответе ЕЦБ день ${dayText(day)} вне запрошенных ${range}.` };
    // One day, one quote: two different values refuse the answer (finding 2); the same one again is one quote.
    const earlier = seen.get(day);
    if (earlier !== undefined) {
      if (earlier !== value) return { error: `В ответе ЕЦБ два значения на ${dayText(day)}: ${earlier} и ${value}.` };
      continue;
    }
    seen.set(day, value);
    quotes.push({ day, value });
  }
  if (!quotes.length) return { error: `ЕЦБ не дал справочный курс ${asked.currency} за ${range}.` };
  return { quotes: quotes.sort((a, b) => a.day.localeCompare(b.day)) };
}

/**
 * The rate offered for the operation's day: its own quote, otherwise the last one before it in the window — said plainly
 * (a weekend or an ECB holiday; today before about 16:00 CET the day is not published yet).
 */
export function proposeEcbRate(currency: string, devengo: string, today: string, quotes: readonly EcbQuote[]): EcbProposal | { error: string } {
  const from = shift(devengo, -ecbWindowDays);
  const own = quotes.find(row => row.day === devengo);
  const before = [...quotes].filter(row => row.day < devengo && row.day >= from).sort((a, b) => b.day.localeCompare(a.day))[0];
  const chosen = own ?? before;
  if (!chosen) return { error: `ЕЦБ не дал курс ${currency} на ${dayText(devengo)} и за ${ecbWindowDays} дней до него.` };
  const note = own ? `ЕЦБ, официальный справочный курс на ${dayText(devengo)}.`
    : devengo === today
      ? `На день операции ${dayText(devengo)} курса ЕЦБ пока нет (публикуется около 16:00 CET); предложен последний опубликованный — от ${dayText(chosen.day)}.`
      : `ЕЦБ, ${dayText(chosen.day)} — на ${dayText(devengo)} курса нет.`;
  return { rate: chosen.value, direction: "units_per_eur", on: chosen.day, source: ecbRateSource, note };
}
