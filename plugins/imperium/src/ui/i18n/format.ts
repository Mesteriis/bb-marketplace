// ru-RU formatting. Storage is UTC; the time zone is a separate user setting (default Europe/Madrid).
export const DEFAULT_TIME_ZONE = "Europe/Madrid";

const dateFormats = new Map<string, Intl.DateTimeFormat>();
const numberFormat = new Intl.NumberFormat("ru-RU", { minimumFractionDigits: 0, maximumFractionDigits: 3, useGrouping: true });

/** «20.12.2026, 00:30» — 24-hour clock in the given IANA time zone. */
export function formatDate(ms: number, timeZone: string = DEFAULT_TIME_ZONE): string {
  if (!Number.isFinite(ms)) throw new Error(`formatDate: момент должен быть конечным числом, получено ${String(ms)}`);
  let format = dateFormats.get(timeZone);
  if (format === undefined) {
    try {
      format = new Intl.DateTimeFormat("ru-RU", {
        timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
      });
    } catch {
      throw new Error(`formatDate: неизвестный часовой пояс «${timeZone}»`);
    }
    dateFormats.set(timeZone, format);
  }
  return format.format(ms);
}

/** «1 234,5» — group separator is U+00A0; at most three decimals (the card sets no precision: open question in the report). */
export function formatNumber(n: number): string {
  if (!Number.isFinite(n)) throw new Error(`formatNumber: число должно быть конечным, получено ${String(n)}`);
  // Intl prints "-0" for negative zero and for negatives that round to zero.
  const text = numberFormat.format(n).replace(/[\u202f ]/g, "\u00a0");
  return text === "-0" ? "0" : text;
}
