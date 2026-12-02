import { lastWorkingDate, type BillingCalendar } from "../../../core/billing-fx/calendar.ts";
import type { BillingRatesResult } from "../../../core/billing-fx/rates.ts";
import { parseDailyXml } from "./daily-xml.ts";

const dailyUrl = "https://www.cbr.ru/scripts/XML_daily.asp";
const maxSnapshotBytes = 128 * 1024;

export async function readItqOfficialRates(
  month: string,
  calendar: BillingCalendar | null | undefined,
  fetcher: typeof fetch = fetch,
): Promise<BillingRatesResult> {
  const date = lastWorkingDate(month, calendar);
  if (!date || !calendar) return { status: "manual_confirmation_required", reason: "unconfirmed_calendar" };
  const calendarSource = calendar.source;
  const [year, monthNumber, day] = date.split("-");
  const source = `${dailyUrl}?date_req=${day}/${monthNumber}/${year}`;
  const manual = (reason: "source_unavailable" | "date_mismatch" | "invalid_snapshot") =>
    ({ status: "manual_confirmation_required", reason, source, date } as const);

  let xml: string;
  try {
    const response = await fetcher(source, { redirect: "error", signal: AbortSignal.timeout(10_000) });
    if (response.status !== 200 || !response.body) {
      await response.body?.cancel();
      return manual("source_unavailable");
    }
    const reader = response.body.getReader();
    const decoder = new TextDecoder("windows-1251", { fatal: true });
    xml = "";
    let size = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > maxSnapshotBytes) {
          await reader.cancel();
          return manual("invalid_snapshot");
        }
        xml += decoder.decode(value, { stream: true });
      }
      xml += decoder.decode();
    } finally {
      reader.releaseLock();
    }
  } catch {
    return manual("source_unavailable");
  }

  const snapshot = parseDailyXml(xml, `${day}.${monthNumber}.${year}`);
  if (snapshot.status !== "official") return manual(snapshot.status);
  return {
    status: "official", date, source, calendarSource, baseCurrency: "RUB",
    rates: { RUB: { value: "1", nominal: 1 }, USD: snapshot.USD, EUR: snapshot.EUR },
  };
}
