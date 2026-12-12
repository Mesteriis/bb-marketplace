// «Диагностика» in the settings: how long Ledger's calls take, by name, since the plugin started — the longest first.
import type { CallTiming } from "../../core/diagnostics/timings.ts";

export type DiagnosticRow = { id: string; name: string; count: string; average: string; max: string; last: string; failed: string };

/** How many calls the table shows: the longest ones. */
export const diagnosticLimit = 30;

/** «310 мс», from a second on «19,8 с». */
export function durationText(ms: number) {
  return ms < 1000 ? `${String(Math.round(ms))} мс` : `${(ms / 1000).toFixed(1).replace(".", ",")} с`;
}

export function diagnosticRows(rows: readonly CallTiming[]): DiagnosticRow[] {
  return rows.slice(0, diagnosticLimit).map(row => ({
    id: row.name, name: row.name, count: String(row.count), average: durationText(row.totalMs / row.count), max: durationText(row.maxMs),
    last: durationText(row.lastMs), failed: row.failed ? String(row.failed) : "—",
  }));
}
