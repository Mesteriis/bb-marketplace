import { day } from "./contract.ts";
import type { CalendarEntry, JiraIssue, ResolveTarget, Target, Window } from "./contract.ts";

/**
 * Ledger's zone as a reader holds it: the zone itself, or how to read it now — the business card's zone changes after a
 * restore or an edit of the card, and a reader made at the start reads the current one (tails of K3, move 2).
 */
export type ZoneSource = string | (() => string);
export const zoneNow = (zone: ZoneSource) => typeof zone === "function" ? zone() : zone;

export function civilDay(date: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat("en", {
    timeZone, year: "numeric", month: "2-digit", day: "2-digit",
  }).formatToParts(date);
  const fields = Object.fromEntries(parts.map(({ type, value }) => [type, value]));
  return day.parse(`${fields.year}-${fields.month}-${fields.day}`);
}

export function calendarWindow(view: "today" | "month", anchor: string): Window {
  if (view === "today") return { from: anchor, through: anchor };
  const from = `${anchor.slice(0, 7)}-01`;
  const last = new Date(`${from}T00:00:00Z`);
  last.setUTCMonth(last.getUTCMonth() + 1, 0);
  return { from, through: last.toISOString().slice(0, 10) };
}

export function matchesIssue(left: JiraIssue | null, right: JiraIssue): boolean {
  return left?.instance === right.instance && left.issueKey === right.issueKey;
}

export function matchingTargets(
  resolve: ResolveTarget,
  query: Parameters<ResolveTarget>[0],
  projectId?: string,
  contractId?: string,
): Target[] {
  return resolve(query).filter(item =>
    (!query.taskId || item.taskId === query.taskId) &&
    (!query.jira || matchesIssue(item.jira, query.jira)) &&
    (!projectId || item.projectId === projectId) &&
    (!contractId || item.contractId === contractId),
  );
}

export function uniqueTarget(
  resolve: ResolveTarget,
  query: Parameters<ResolveTarget>[0],
  projectId?: string,
  contractId?: string,
): Target | null {
  const matches = matchingTargets(resolve, query, projectId, contractId);
  return matches.length === 1 ? matches[0] : null;
}

export function summarizeCalendar(window: Window, entries: CalendarEntry[]) {
  const visible = entries.filter(row => row.day >= window.from && row.day <= window.through);
  visible.sort((a, b) => a.day.localeCompare(b.day) || (a.startedAt ?? "").localeCompare(b.startedAt ?? ""));
  return {
    ...window, entries: visible,
    totalSeconds: visible.reduce((sum, row) => sum + ((row.state === "submitted" || row.origin !== "ledger") ? row.seconds ?? 0 : 0), 0),
    readyToClose: visible.every(row => !row.needsReview),
  };
}
