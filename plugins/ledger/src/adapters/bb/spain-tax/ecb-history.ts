// The step that keeps the ECB's official reference rates as history (rates history slice; the owner's word of 08.12.2026).
// Only the official series is asked — D.<currency>.EUR.SP00.A, the euro foreign exchange reference rate that Banco de
// España publishes as the cambio oficial (art. 36 Ley 46/1998); never a market, interbank or commercial rate.
// Once a day per source: a run that asked through today without an error is the day's load, and no automatic run goes to the
// network again that day (a restart included). A failed run is not a load: the next start and the hourly schedule try again.
// Each run takes every missing day from the last loaded one through today (a first run — five years), in one request a year.
import { coverAfter, ecbHistoryRequest, ecbMaxEmptyDays, historyGaps, longEmpty, planEcbHistory, splitYears, type Coverage, type HistoryRequest } from "../../../core/spain-tax/ecb-history.ts";
import type { EcbRatesView } from "../../../core/spain-tax/contract.ts";
import { ecbRateSource, parseEcbCsv } from "../../../core/spain-tax/ecb-rate.ts";
import type { ImportDatabase } from "../import.ts";
import { ecbStored, openEcbRates, openEcbRuns, type EcbRun } from "./ecb-rates.ts";

/** Every hour at :20 (no other Ledger schedule takes it); a day already loaded makes the run a no-op without network. */
export const ecbHistorySchedule = "20 * * * *";
/**
 * The day's rates count as published from 17:00 in Frankfurt: the ECB publishes them «at around 16:00 CET» on working days;
 * an hour's margin keeps a late publication from being taken for a holiday.
 */
export const ecbPublishedFrom = "17:00";
export const ecbAttempts = 3;
export const ecbPauseMs = 5_000;

const shift = (date: string, days: number) => new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
const span = (from: string, until: string) => Math.round((Date.parse(until) - Date.parse(from)) / 86_400_000) + 1;
const dayText = (date: string) => date.split("-").reverse().join(".");

/** Whether today's rates are out: Frankfurt's clock is past 17:00 on Ledger's today, or already on a later day. */
export function ecbPublished(now: Date, today: string) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Berlin", year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(now).map(part => [part.type, part.value]));
  const day = `${parts.year}-${parts.month}-${parts.day}`;
  return day > today || (day === today && `${parts.hour}:${parts.minute}` >= ecbPublishedFrom);
}

const has = (db: ImportDatabase, table: string) => Boolean(db.prepare("SELECT 1 FROM main.sqlite_schema WHERE type='table' AND name=?").get(table));

/**
 * The currencies whose history is kept: those of the owner's accounts and balances, of bank statements, of the settlements
 * of contracts, of invoices and of expenses — without EUR (no rate needed) and RUB (the ECB publishes none since
 * 01.03.2022), and only ISO codes. The ECB's whole list is never loaded.
 */
export function historyCurrencies(db: ImportDatabase): string[] {
  const found = new Set<string>();
  const read = (table: string, sql: string) => {
    if (!has(db, table)) return;
    for (const row of db.prepare(sql).all()) found.add(String(row.currency ?? ""));
  };
  read("ledger_owner_accounts", "SELECT DISTINCT value AS currency FROM ledger_owner_accounts, json_each(ledger_owner_accounts.body, '$.currencies')");
  read("ledger_account_balances", "SELECT DISTINCT currency FROM ledger_account_balances");
  read("ledger_bank_operations", "SELECT DISTINCT currency FROM ledger_bank_operations");
  read("ledger_registry_records", "SELECT DISTINCT json_extract(body, '$.currency') AS currency FROM ledger_registry_records WHERE kind='settlement'");
  read("ledger_settlement_moves", "SELECT DISTINCT currency FROM ledger_settlement_moves");
  read("ledger_invoices", "SELECT DISTINCT json_extract(body, '$.fields.currency') AS currency FROM ledger_invoices");
  read("imported_invoices", "SELECT DISTINCT currency FROM imported_invoices");
  read("ledger_expenses", "SELECT DISTINCT json_extract(details, '$.currency') AS currency FROM ledger_expenses");
  return [...found].filter(code => /^[A-Z]{3}$/u.test(code) && code !== "EUR" && code !== "RUB").sort();
}

/** Today is loaded: a run of today asked through today and ended without an error. */
export const loadedOn = (db: ImportDatabase, today: string) => openEcbRuns(db).all().some(run => run.day === today && run.until === today && run.error === null);

export type EcbAnswer = { text: string } | { error: string; transient?: true; status?: number };

export function ecbHistoryRefresher(deps: { db: ImportDatabase; currencies(): string[]; read(url: string): Promise<EcbAnswer>;
  /** Ledger's day (its time zone). */
  today(): string; now(): Date; pause(ms: number): Promise<void>; newId(): string; transaction<T>(run: () => T): T }) {
  const rates = openEcbRates(deps.db);
  const runs = openEcbRuns(deps.db);
  let running: Promise<EcbRun | null> | null = null;

  const loaded = (today: string) => loadedOn(deps.db, today);

  // An empty or thin answer for working days is broken, not a holiday (review 1, finding 1): refused, nothing covered.
  let today = "";
  const refuseLongEmpty = (kept: string[], request: HistoryRequest) => {
    const hole = longEmpty(kept, request, today, ecbMaxEmptyDays);
    return hole && { error: `ЕЦБ не дал курсы за ${dayText(hole.from)}–${dayText(hole.until)}: на рабочие дни ответ пуст.` };
  };

  /** `noAnswer` — the service answered «nothing» (404 or an empty refusal), not a network failure. */
  async function ask(request: HistoryRequest): Promise<{ quotes: { day: string; value: string }[] } | { error: string; noAnswer?: true }> {
    for (let attempt = 1; ; attempt++) {
      const answer = await deps.read(request.url);
      if ("text" in answer) {
        // No row for days the ECB did not publish (a weekend, a holiday): an empty body or the header alone is «nothing».
        const lines = answer.text.split(/\r?\n/u).filter(line => line.trim() !== "");
        if (!lines.length || (lines.length === 1 && lines[0].includes("TIME_PERIOD") && lines[0].includes("OBS_VALUE"))) {
          const refused = refuseLongEmpty([], request);
          return refused ? { ...refused, noAnswer: true } : { quotes: [] };
        }
        const parsed = parseEcbCsv(answer.text, request);
        if ("error" in parsed) return parsed;
        return refuseLongEmpty(parsed.quotes.map(quote => quote.day), request) ?? parsed;
      }
      if (answer.status === 404) return { error: answer.error, noAnswer: true };
      if (!answer.transient || attempt >= ecbAttempts) return { error: answer.error };
      await deps.pause(ecbPauseMs);
    }
  }

  /** The currency's plan: gaps of its history first (asked again), then the older years and the missing days. */
  const planOf = (currency: string, covered: Coverage | null, until: string): HistoryRequest[] => [
    ...covered ? historyGaps(rates.days(currency), covered, today, ecbMaxEmptyDays).flatMap(splitYears)
      .map(gap => ecbHistoryRequest(currency, gap.from, gap.until)) : [],
    ...planEcbHistory(currency, today, covered, until),
  ];

  async function perform(trigger: "auto" | "button"): Promise<EcbRun | null> {
    today = deps.today();
    // A currency the history has never asked (a new contract's, review of small slice 15) is asked by the next scheduled run,
    // not the next day's.
    const known = runs.last();
    const fresh = deps.currencies().some(currency => !known?.coverage[currency] && known?.answered?.[currency] === undefined
      && known?.unpublished?.[currency] !== today);
    if (trigger === "auto" && loaded(today) && !fresh) return null;
    const until = ecbPublished(deps.now(), today) ? today : shift(today, -1);
    const startedAt = deps.now().toISOString();
    const last = runs.last();
    const coverage: Record<string, Coverage> = { ...last?.coverage };
    const answered: Record<string, string> = { ...last?.answered };
    const unpublished: Record<string, string> = { ...last?.unpublished };
    // Once a day (review 2, finding 1): an automatic run asks a currency only for a day later than the one the ECB has
    // already answered through — the open days of a weekend or a holiday wait for the run that brings a new day; a currency
    // without a series is asked once a day.
    const quiet = (currency: string) => trigger === "auto" && (unpublished[currency] === today || (answered[currency] !== undefined && until <= answered[currency]));
    const plans = deps.currencies().map(currency => ({ currency, requests: quiet(currency) ? [] : planOf(currency, coverage[currency] ?? null, until) }));
    // Nothing missing: an automatic run asks nothing and writes nothing (a profile without foreign currencies stays as it is).
    if (!plans.some(plan => plan.requests.length) && trigger === "auto") return null;
    let received = 0;
    let left = 0;
    const failed: Record<string, string> = {};
    // Each currency goes its own way (review 1, finding 3): an error ends only its own plan.
    for (const { currency, requests } of plans) {
      for (const [index, request] of requests.entries()) {
        const answer = await ask(request);
        if ("error" in answer && answer.noAnswer && !rates.days(currency).length) {
          // No series: never a quote kept and the service says «nothing» (review 2, finding 2) — not an error of the run.
          unpublished[currency] = today;
          break;
        }
        if ("error" in answer) {
          failed[currency] = `${dayText(request.from)}–${dayText(request.until)}: ${answer.error}`.slice(0, 300);
          left += requests.slice(index).reduce((sum, item) => sum + span(item.from, item.until), 0);
          break;
        }
        received += deps.transaction(() => rates.keep(currency, answer.quotes, request.url, deps.now().toISOString()));
        const after = coverAfter(coverage[currency] ?? null, request, today, answer.quotes.at(-1)?.day ?? null);
        if (after) coverage[currency] = after;
        if (index === requests.length - 1) {
          answered[currency] = until;
          delete unpublished[currency];
        }
      }
    }
    const errors = Object.entries(failed);
    const error = errors.length ? errors.map(([currency, text]) => `${currency} ${text}`).join(" ").slice(0, 300) : null;
    const run: EcbRun = { id: deps.newId(), trigger, day: today, until, startedAt, finishedAt: deps.now().toISOString(), received, left, error, coverage,
      ...errors.length ? { failed } : {}, ...Object.keys(answered).length ? { answered } : {}, ...Object.keys(unpublished).length ? { unpublished } : {} };
    deps.transaction(() => runs.record(run));
    return run;
  }
  return {
    loaded,
    /** One run at a time: a second call while one runs gets its result. `null` — the day is loaded, nothing asked. */
    run(trigger: "auto" | "button" = "auto") {
      running ??= perform(trigger).finally(() => { running = null; });
      return running;
    },
  };
}

/**
 * What the screen shows: every currency of the data and every one with kept quotes — the span asked (from the journal) and
 * the quotes kept, first to last; the latest run. A read: no network, no write.
 */
export function ecbHistoryView(db: ImportDatabase, currencies: readonly string[], today: string): EcbRatesView {
  const runs = openEcbRuns(db);
  const last = runs.last();
  const stored = new Map(ecbStored(db).map(row => [row.currency, row]));
  const all = [...new Set([...currencies, ...stored.keys()])].sort();
  return {
    source: ecbRateSource,
    loadedToday: loadedOn(db, today),
    currencies: all.map(currency => {
      const covered = last?.coverage[currency];
      const kept = stored.get(currency);
      return { currency, from: covered?.from ?? null, through: covered?.through ?? null, days: kept?.days ?? 0, first: kept?.first ?? null, last: kept?.last ?? null,
        gaps: covered ? historyGaps(openEcbRates(db).days(currency), covered, today, ecbMaxEmptyDays) : [], error: last?.failed?.[currency] ?? null,
        unpublished: last?.unpublished?.[currency] !== undefined };
    }),
    last: last && { trigger: last.trigger, startedAt: last.startedAt, finishedAt: last.finishedAt, received: last.received, left: last.left, error: last.error },
  };
}
