// The Bank of Russia's official euro rate kept as history (rates history slice): the days the bank set a rate, from
// XML_dynamic.asp for the euro (R01239) — five years back, one request a calendar year, once a day, every missing day caught
// up, the same rules as the ECB's (ecb-history.ts). «Foreign Currency Market Dynamic» is the service's name: the rate is the
// bank's official one. Only the days of setting are kept (a weekend and a holiday have none); the rate in force on a day is
// read as the last one set on it or before — exactly what XML_daily answers for that day (the real bank, 06.12.2026 → set
// 05.12.2026). Rules of small slice 10 hold: no day after today is asked or kept, an answer with a day outside the range asked
// is refused, the day of setting is kept with the rate. Days small slice 10 already stored keep their row (cbr-store.ts).
import { z } from "zod";
import { cbrMaxEmptyDays, coverAfter, historyGaps, longEmpty, planHistory, splitYears, type Coverage, type HistorySpan } from "../../../core/spain-tax/ecb-history.ts";
import type { RateQuote } from "../../../core/russia-tax/foreign.ts";
import { parseJson, requireIntegrity } from "../backup/integrity.ts";
import type { ImportDatabase } from "../import.ts";

export const cbrHistorySource = "ЦБ РФ, официальный курс евро";
export const cbrEuroCode = "R01239";
const endpoint = "https://www.cbr.ru/scripts/XML_dynamic.asp";
const maxBytes = 256 * 1024;
export const cbrAttempts = 3;
export const cbrPauseMs = 5_000;

export const cbrHistoryTable = "ledger_cbr_eur_history";
export const cbrHistoryRunsTable = "ledger_cbr_history_runs";
export const cbrHistoryTables = [cbrHistoryTable, cbrHistoryRunsTable] as const;
export const cbrHistoryDdl = `
  CREATE TABLE IF NOT EXISTS ${cbrHistoryTable} (
    date TEXT PRIMARY KEY NOT NULL, body TEXT NOT NULL CHECK(json_valid(body))
  ) STRICT;
  CREATE TABLE IF NOT EXISTS ${cbrHistoryRunsTable} (
    id TEXT PRIMARY KEY NOT NULL, body TEXT NOT NULL CHECK(json_valid(body))
  ) STRICT;`;

export const cbrSetRate = z.strictObject({
  /** The day the bank set the rate (it is in force from it until the next one). */
  date: z.iso.date(), value: z.string().regex(/^[1-9]\d{0,5}\.\d{1,4}$/u), nominal: z.int().min(1).max(1_000_000),
  source: z.string().startsWith(`${endpoint}?date_req1=`), receivedAt: z.iso.datetime(),
});
export const cbrHistoryRun = z.strictObject({
  id: z.string().min(1).max(100), trigger: z.enum(["auto", "button"]), day: z.iso.date(), until: z.iso.date(),
  startedAt: z.iso.datetime(), finishedAt: z.iso.datetime(), received: z.int().min(0), left: z.int().min(0), error: z.string().max(300).nullable(),
  coverage: z.strictObject({ from: z.iso.date(), through: z.iso.date() }).nullable(),
});
export type CbrHistoryRun = z.output<typeof cbrHistoryRun>;

const has = (db: ImportDatabase, table: string) => Boolean(db.prepare("SELECT 1 FROM main.sqlite_schema WHERE type='table' AND name=?").get(table));
const ddmmyyyy = (date: string) => date.split("-").reverse().join("/");
const dotted = (date: string) => date.split("-").reverse().join(".");
const iso = (stated: string) => stated.split(".").reverse().join("-");
const span = (from: string, until: string) => Math.round((Date.parse(until) - Date.parse(from)) / 86_400_000) + 1;

export function cbrHistoryUrl(from: string, until: string) {
  return `${endpoint}?date_req1=${ddmmyyyy(from)}&date_req2=${ddmmyyyy(until)}&VAL_NM_RQ=${cbrEuroCode}`;
}

/** The answer read strictly: the euro's series, the range asked, every record a day inside it with a positive number. */
export function parseCbrDynamic(xml: string, asked: HistorySpan): { rates: { date: string; value: string; nominal: number }[] } | { error: string } {
  const range = `${dotted(asked.from)}–${dotted(asked.until)}`;
  const root = /<ValCurs\b([^>]*)>/u.exec(xml)?.[1];
  if (root === undefined) return { error: "Ответ ЦБ РФ не прочитан: нет ValCurs." };
  const attribute = (name: string) => new RegExp(`\\b${name}="([^"]*)"`, "u").exec(root)?.[1];
  if (attribute("ID") !== cbrEuroCode) return { error: `Ответ ЦБ РФ не по евро: ${attribute("ID") ?? "без ID"}.` };
  if (attribute("DateRange1") !== dotted(asked.from) || attribute("DateRange2") !== dotted(asked.until)) {
    return { error: `Ответ ЦБ РФ не за запрошенные ${range}.` };
  }
  const records = [...xml.matchAll(/<Record\b[^>]*>[\s\S]*?<\/Record>/gu)].map(match => match[0]);
  if (records.length !== (xml.match(/<Record\b/gu) ?? []).length) return { error: "Ответ ЦБ РФ не прочитан: запись без конца." };
  const rates = new Map<string, { date: string; value: string; nominal: number }>();
  for (const record of records) {
    const stated = /\bDate="(\d{2}\.\d{2}\.\d{4})"/u.exec(record)?.[1];
    const id = /\bId="([^"]*)"/u.exec(record)?.[1];
    const nominal = /<Nominal>\s*(\d{1,7})\s*<\/Nominal>/u.exec(record)?.[1];
    const value = /<Value>\s*([1-9]\d{0,5},\d{1,4})\s*<\/Value>/u.exec(record)?.[1];
    if (!stated || id !== cbrEuroCode || !nominal || !value || Number(nominal) < 1) return { error: "Ответ ЦБ РФ не прочитан: запись не по форме." };
    const date = iso(stated);
    // A day outside the range asked — after it above all — is not a rate of the range (small slice 10's rule).
    if (date < asked.from || date > asked.until) return { error: `В ответе ЦБ РФ день ${stated} вне запрошенных ${range}.` };
    const rate = { date, value: value.replace(",", "."), nominal: Number(nominal) };
    const twin = rates.get(date);
    if (twin && (twin.value !== rate.value || twin.nominal !== rate.nominal)) return { error: `В ответе ЦБ РФ два курса на ${stated}.` };
    rates.set(date, rate);
  }
  return { rates: [...rates.values()].sort((a, b) => a.date.localeCompare(b.date)) };
}

/** The answer as text, or the reason there is none; `transient` — worth asking again (5xx, 429, no answer, time out). */
export async function readCbrDynamic(fetcher: () => typeof fetch, url: string): Promise<{ text: string } | { error: string; transient?: true }> {
  let response: Response;
  try {
    response = await fetcher()(url, { redirect: "error", signal: AbortSignal.timeout(10_000) });
  } catch {
    return { error: "ЦБ РФ не ответил: курсы не получены.", transient: true };
  }
  if (response.status !== 200) {
    return { error: `ЦБ РФ ответил кодом ${response.status}: курсы не получены.`, ...response.status >= 500 || response.status === 429 ? { transient: true as const } : {} };
  }
  try {
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.byteLength > maxBytes) return { error: "Ответ ЦБ РФ слишком большой: курсы не получены." };
    return { text: new TextDecoder("windows-1251", { fatal: true }).decode(bytes) };
  } catch {
    return { error: "Ответ ЦБ РФ не прочитан: курсы не получены." };
  }
}

function runsOf(db: ImportDatabase): CbrHistoryRun[] {
  if (!has(db, cbrHistoryRunsTable)) return [];
  return db.prepare(`SELECT body FROM ${cbrHistoryRunsTable}`).all().flatMap(row => cbrHistoryRun.safeParse(JSON.parse(String(row.body))).data ?? [])
    .sort((a, b) => a.startedAt.localeCompare(b.startedAt) || a.id.localeCompare(b.id));
}
const settingDays = (db: ImportDatabase) => has(db, cbrHistoryTable)
  ? db.prepare(`SELECT date FROM ${cbrHistoryTable} ORDER BY date`).all().map(row => String(row.date)) : [];
const coverageOf = (db: ImportDatabase) => runsOf(db).at(-1)?.coverage ?? null;
export const cbrLoadedOn = (db: ImportDatabase, today: string) => runsOf(db).some(run => run.day === today && run.until === today && run.error === null);

/**
 * The rate in force on a day from the history: the last one set on it or before, when the history covers every day from
 * that setting through the day (no later setting can be missing); `null` otherwise. A read: never creates a table.
 */
export function cbrHistoryRate(db: ImportDatabase, day: string): RateQuote | null {
  const covered = coverageOf(db);
  if (!covered || covered.through < day || !has(db, cbrHistoryTable)) return null;
  const row = db.prepare(`SELECT body FROM ${cbrHistoryTable} WHERE date<=? ORDER BY date DESC LIMIT 1`).get(day);
  const parsed = row ? cbrSetRate.safeParse(JSON.parse(String(row.body))).data : undefined;
  // A rate set longer ago than the bank's longest break (the New Year holidays) is not taken for the day: the month stays
  // without a rate, as before the history (review 1, finding 1).
  if (!parsed || parsed.date < covered.from || (Date.parse(day) - Date.parse(parsed.date)) / 86_400_000 > cbrMaxEmptyDays) return null;
  return { date: dotted(parsed.date), value: parsed.value, nominal: parsed.nominal, source: parsed.source };
}

/**
 * The latest rate the history holds on a day, with the day the bank set it («Обзор», «Все»: a sum «в эквиваленте» shown
 * with the rate's day). Unlike `cbrHistoryRate` it does not ask the history to reach the day itself — a history loaded
 * yesterday still gives yesterday's rate — but keeps its other bounds: the setting lies inside the covered span and is
 * not older than the bank's longest break. A read: never creates a table.
 */
export function cbrLatestRate(db: ImportDatabase, day: string): { setOn: string; value: string; nominal: number } | null {
  const covered = coverageOf(db);
  if (!covered || !has(db, cbrHistoryTable)) return null;
  const row = db.prepare(`SELECT body FROM ${cbrHistoryTable} WHERE date<=? ORDER BY date DESC LIMIT 1`).get(day);
  const parsed = row ? cbrSetRate.safeParse(JSON.parse(String(row.body))).data : undefined;
  if (!parsed || parsed.date < covered.from || (Date.parse(day) - Date.parse(parsed.date)) / 86_400_000 > cbrMaxEmptyDays) return null;
  return { setOn: parsed.date, value: parsed.value, nominal: parsed.nominal };
}

export type CbrHistoryView = { source: string; loadedToday: boolean; from: string | null; through: string | null; days: number; first: string | null;
  last: string | null; gaps: HistorySpan[]; run: { trigger: "auto" | "button"; startedAt: string; finishedAt: string; received: number; left: number; error: string | null } | null };

/** What the screen shows: the span covered, the days of setting kept, the latest run. A read: no network, no write. */
export function cbrHistoryView(db: ImportDatabase, today: string): CbrHistoryView {
  const last = runsOf(db).at(-1) ?? null;
  const kept = has(db, cbrHistoryTable) ? db.prepare(`SELECT min(date) AS first, max(date) AS last, count(*) AS days FROM ${cbrHistoryTable}`).get() : undefined;
  const days = Number(kept?.days ?? 0);
  return { source: cbrHistorySource, loadedToday: cbrLoadedOn(db, today), from: last?.coverage?.from ?? null, through: last?.coverage?.through ?? null,
    days, first: days ? String(kept?.first) : null, last: days ? String(kept?.last) : null,
    gaps: last?.coverage ? historyGaps(settingDays(db), last.coverage, today, cbrMaxEmptyDays) : [],
    run: last && { trigger: last.trigger, startedAt: last.startedAt, finishedAt: last.finishedAt, received: last.received, left: last.left, error: last.error } };
}

/**
 * Whether the data needs the rouble's rate: an uploaded payslip, or an account, a balance or a bank operation in RUB. Read from
 * the records themselves, never from the payslips' parse cache — the parse may still run in the background at the start
 * (review 1, finding 4).
 */
export function dataHasRub(db: ImportDatabase) {
  const ask = (table: string, sql: string) => has(db, table) && Boolean(db.prepare(sql).get());
  return ask("ledger_registry_records", "SELECT 1 FROM ledger_registry_records WHERE kind='employmentDocument' AND json_extract(body, '$.type')='payslip' LIMIT 1")
    || ask("ledger_owner_accounts", "SELECT 1 FROM ledger_owner_accounts, json_each(ledger_owner_accounts.body, '$.currencies') WHERE value='RUB' LIMIT 1")
    || ask("ledger_account_balances", "SELECT 1 FROM ledger_account_balances WHERE currency='RUB' LIMIT 1")
    || ask("ledger_bank_operations", "SELECT 1 FROM ledger_bank_operations WHERE currency='RUB' LIMIT 1");
}

export function cbrHistoryRefresher(deps: { db: ImportDatabase; read(url: string): Promise<{ text: string } | { error: string; transient?: true }>;
  /** Whether the data needs the rouble's rate at all (roubles or payslips): an automatic run without the need asks nothing. */
  needed?(): Promise<boolean>;
  today(): string; now(): Date; pause(ms: number): Promise<void>; newId(): string; transaction<T>(run: () => T): T }) {
  const db = deps.db;
  let running: Promise<CbrHistoryRun | null> | null = null;

  async function ask(asked: HistorySpan, url: string) {
    for (let attempt = 1; ; attempt++) {
      const answer = await deps.read(url);
      if ("text" in answer) {
        const parsed = parseCbrDynamic(answer.text, asked);
        if ("error" in parsed) return parsed;
        // An empty or thin answer for working days is broken, not the New Year holidays (review 1, finding 1).
        const hole = longEmpty(parsed.rates.map(rate => rate.date), asked, today, cbrMaxEmptyDays);
        return hole ? { error: `ЦБ РФ не дал курсы за ${dotted(hole.from)}–${dotted(hole.until)}: ответ пуст дольше новогодних каникул.` } : parsed;
      }
      if (!answer.transient || attempt >= cbrAttempts) return { error: answer.error };
      await deps.pause(cbrPauseMs);
    }
  }

  let today = "";
  async function perform(trigger: "auto" | "button"): Promise<CbrHistoryRun | null> {
    today = deps.today();
    if (trigger === "auto" && (cbrLoadedOn(db, today) || (deps.needed && !await deps.needed()))) return null;
    // Today's rate was set yesterday: the history asks through today, never a later day.
    const until = today;
    let coverage: Coverage | null = coverageOf(db);
    // Gaps of the kept history first (asked again), then the older years and the missing days.
    const plan = [...coverage ? historyGaps(settingDays(db), coverage, today, cbrMaxEmptyDays).flatMap(splitYears) : [], ...planHistory(today, coverage, until)];
    if (!plan.length && trigger === "auto") return null;
    const startedAt = deps.now().toISOString();
    let received = 0;
    let error: string | null = null;
    let done = 0;
    for (const asked of plan) {
      const url = cbrHistoryUrl(asked.from, asked.until);
      const answer = await ask(asked, url);
      if ("error" in answer) {
        error = `${dotted(asked.from)}–${dotted(asked.until)}: ${answer.error}`.slice(0, 300);
        break;
      }
      received += deps.transaction(() => {
        db.exec(cbrHistoryDdl);
        let added = 0;
        for (const rate of answer.rates) {
          const body = cbrSetRate.parse({ ...rate, source: url, receivedAt: deps.now().toISOString() });
          const result = db.prepare(`INSERT INTO ${cbrHistoryTable} (date, body) VALUES (?, ?) ON CONFLICT(date) DO NOTHING`)
            .run(rate.date, JSON.stringify(body)) as { changes?: number | bigint };
          added += Number(result.changes ?? 0);
        }
        return added;
      });
      // Days after the last rate set that reach yesterday or today stay uncovered: asked again by the next run.
      coverage = coverAfter(coverage, asked, today, answer.rates.at(-1)?.date ?? null);
      done++;
    }
    const left = plan.slice(done).reduce((sum, asked) => sum + span(asked.from, asked.until), 0);
    const run: CbrHistoryRun = { id: deps.newId(), trigger, day: today, until, startedAt, finishedAt: deps.now().toISOString(), received, left, error, coverage };
    deps.transaction(() => {
      db.exec(cbrHistoryDdl);
      db.prepare(`INSERT INTO ${cbrHistoryRunsTable} (id, body) VALUES (?, ?)`).run(run.id, JSON.stringify(cbrHistoryRun.parse(run)));
      for (const old of runsOf(db).slice(0, -20)) db.prepare(`DELETE FROM ${cbrHistoryRunsTable} WHERE id=?`).run(old.id);
    });
    return run;
  }
  return {
    /** One run at a time; `null` — the day is loaded or nothing is missing, nothing asked. */
    run(trigger: "auto" | "button" = "auto") {
      running ??= perform(trigger).finally(() => { running = null; });
      return running;
    },
  };
}

/** Backup check: every kept rate reads as one of its own day, every run as one of its own id. */
export function verifyCbrHistoryRows(db: ImportDatabase) {
  for (const row of db.prepare(`SELECT date, body FROM main.${cbrHistoryTable}`).all()) {
    requireIntegrity(cbrSetRate.safeParse(parseJson(row.body)).data?.date === row.date);
  }
  for (const row of db.prepare(`SELECT id, body FROM main.${cbrHistoryRunsTable}`).all()) {
    requireIntegrity(cbrHistoryRun.safeParse(parseJson(row.body)).data?.id === row.id);
  }
}
