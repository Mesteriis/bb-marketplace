// The euro's official rate of the Bank of Russia on a day (XML_daily.asp, the source billing-fx reads): the rate in force
// that day, with the day the bank set it. Remembered per day while the plugin runs; a failure — for ten minutes.
import type { RateQuote } from "../../../core/russia-tax/foreign.ts";
import { parseDailyXml } from "../billing-fx/daily-xml.ts";

const dailyUrl = "https://www.cbr.ru/scripts/XML_daily.asp";
const maxBytes = 128 * 1024;

/** A failed day is not asked again for this long: without the network, model 100 does not wait on every call. */
export const failedRateMs = 10 * 60_000;

export function cbrEurRates(fetcher: () => typeof fetch = () => fetch, now: () => number = Date.now) {
  const remembered = new Map<string, Promise<RateQuote | null>>();
  const failed = new Map<string, number>();
  async function read(date: string): Promise<RateQuote | null> {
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
  return (date: string) => {
    const known = remembered.get(date);
    if (known) return known;
    const failedAt = failed.get(date);
    if (failedAt !== undefined && now() - failedAt < failedRateMs) return Promise.resolve(null);
    const pending = read(date).then(value => {
      if (!value) {
        remembered.delete(date);
        failed.set(date, now());
      } else failed.delete(date);
      return value;
    });
    remembered.set(date, pending);
    return pending;
  };
}
