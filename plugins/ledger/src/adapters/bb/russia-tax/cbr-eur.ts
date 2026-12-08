// The euro's official rate of the Bank of Russia on a day (XML_daily.asp, the source billing-fx reads): the rate in force
// that day, with the day the bank set it. Small slice 10: model 100 reads the rates Ledger has stored
// (cbr-store.ts); this step fills the store — at the plugin's start, on its schedule and on the owner's «Обновить курсы ЦБ»:
// the days the payslips need and the store lacks, one after another, with a pause after a refusal, three refusals in a row
// ending the run. Billing (billing-fx/cbr.ts) keeps its own path: only the XML reader is shared, no cache.
import type { RateQuote } from "../../../core/russia-tax/foreign.ts";
import { parseDailyXml } from "../billing-fx/daily-xml.ts";
import type { CbrEurRun, CbrEurStore } from "./cbr-store.ts";

const dailyUrl = "https://www.cbr.ru/scripts/XML_daily.asp";
const maxBytes = 128 * 1024;
/** Every hour at :25 (a time no other Ledger schedule takes). */
export const cbrEurSchedule = "25 * * * *";
/** A refused day waits this long before the next one is asked. */
export const cbrEurPauseMs = 5_000;
const refusalsInARow = 3;

/** One day's official rate from the bank; `null` — no answer, not official, or not readable. */
export async function readCbrEurRate(fetcher: () => typeof fetch, date: string): Promise<RateQuote | null> {
  const [year, month, day] = date.split("-");
  const source = `${dailyUrl}?date_req=${day}/${month}/${year}`;
  try {
    const response = await fetcher()(source, { redirect: "error", signal: AbortSignal.timeout(10_000) });
    if (response.status !== 200) return null;
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.byteLength > maxBytes) return null;
    const xml = new TextDecoder("windows-1251", { fatal: true }).decode(bytes);
    const stated = /<ValCurs\s+Date="(\d{2}\.\d{2}\.\d{4})"/u.exec(xml)?.[1];
    if (!stated) return null;
    const snapshot = parseDailyXml(xml, stated);
    if (snapshot.status !== "official") return null;
    return { date: stated, value: snapshot.EUR.value, nominal: snapshot.EUR.nominal, source };
  } catch {
    return null;
  }
}

const dayText = (date: string) => date.split("-").reverse().join(".");

export function cbrEurRefresher(deps: { store: CbrEurStore; read(date: string): Promise<RateQuote | null>; days(): Promise<string[]>;
  now(): Date; pause(ms: number): Promise<void>; newId(): string }) {
  let running: Promise<CbrEurRun> | null = null;
  async function perform(): Promise<CbrEurRun> {
    const startedAt = deps.now().toISOString();
    let error: string | null = null;
    let received = 0;
    let missing: string[] = [];
    try {
      missing = deps.store.missing(await deps.days());
      let refused = 0;
      for (const date of missing) {
        const quote = await deps.read(date);
        if (quote) {
          deps.store.keep({ day: date, ...quote, receivedAt: deps.now().toISOString() });
          received++;
          refused = 0;
          continue;
        }
        error = `ЦБ РФ не дал официальный курс евро на ${dayText(date)}.`;
        if (++refused >= refusalsInARow) break;
        await deps.pause(cbrEurPauseMs);
      }
    } catch {
      error = "Не удалось прочитать, какие дни нужны: курсы не обновлены.";
    }
    const run = { id: deps.newId(), startedAt, finishedAt: deps.now().toISOString(), received, left: missing.length - received, error };
    // Nothing to ask and nothing went wrong: no row (a start with all rates in place writes nothing).
    if (missing.length || error) deps.store.record(run);
    return run;
  }
  return {
    /** One run at a time: a second call while one runs gets its result. */
    run() {
      running ??= perform().finally(() => { running = null; });
      return running;
    },
  };
}
