// «Today» of the accounting core (tech audit 13): one function, in Ledger's time zone, for every date check of K1 —
// an issue not in the future, a void or a correction dated today, the series' year. At 00:30 in Madrid on 1 January it
// is already the new year whatever UTC says.
import { civilDay } from "../time/calendar.ts";

export const ledgerTimeZone = "Europe/Madrid";

/** The civil day of an instant in Ledger's time zone, `YYYY-MM-DD`. */
export function ledgerDay(instant: string | Date = new Date()) {
  return civilDay(instant instanceof Date ? instant : new Date(instant), ledgerTimeZone);
}
