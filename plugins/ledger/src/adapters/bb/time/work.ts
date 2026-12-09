// The work time of the contracts by day, by the rules the time calendar (and so the month's calculation of a contract)
// uses: an imported worklog's day in Ledger's time zone and its contract by its assignment or the registry's project; a
// Ledger entry's day there and its contract by its target. One rule for «Время», the month's calculation and «Периоды»
// (K3b): the periods read the work through it, never by a second reading of the tables. Local only: no Jira request.
import { civilDay, uniqueTarget } from "../../../core/time/calendar.ts";
import type { JiraIssue, ResolveTarget, Target, Window } from "../../../core/time/contract.ts";
import type { TimeStore } from "./store.ts";

/** Imported worklogs of the window, deleted ones and those without an issue left out; the day from the start in the zone. */
export function importedIn(store: TimeStore, timeZone: string, window: Window) {
  return store.imported(window).flatMap(row => {
    if (row.deleted || !row.issue_key || !row.day) return [];
    // MacTower stores seconds since the Unix epoch, with fractions in a REAL column.
    const started = row.started_at === null ? null : new Date(row.started_at * 1000);
    const day = started && Number.isFinite(started.getTime()) ? civilDay(started, timeZone) : row.day;
    return day >= window.from && day <= window.through ? [{ ...row, day, issue_key: row.issue_key }] : [];
  });
}

/** An external worklog's target: its binding decides; a binding «без договора» is no target. */
export function boundTarget(resolve: ResolveTarget, day: string, issue: JiraIssue,
  binding: { taskId?: string; projectId?: string; contractId?: string | null } | undefined): Target | null {
  return binding?.contractId === null ? null
    : uniqueTarget(resolve, { day, jira: issue, taskId: binding?.taskId }, binding?.projectId, binding?.contractId);
}

// All the time there is: SQLite's date() gives no year past 9999, so the window's day after must stay inside it.
const allTime: Window = { from: "1900-01-01", through: "9000-12-31" };

/** Each day with work time of a contract: imported worklogs with seconds and the Ledger entries, each with its contract. */
export function contractWork(store: TimeStore, resolve: ResolveTarget, timeZone: string, window: Window = allTime) {
  const result: { day: string; contractId: string }[] = [];
  for (const row of importedIn(store, timeZone, window)) {
    if (!row.seconds) continue;
    const assignment = store.assignment(row.instance, row.remote_id);
    const target = boundTarget(resolve, row.day, { instance: row.instance, issueKey: row.issue_key }, assignment);
    if (target) result.push({ day: row.day, contractId: target.contractId });
  }
  for (const row of store.all()) {
    const day = civilDay(new Date(row.startedAt), timeZone);
    if (day < window.from || day > window.through) continue;
    const target = uniqueTarget(resolve, { day, taskId: row.target.taskId, jira: row.target.jira ?? undefined }, row.target.projectId, row.target.contractId);
    if (target) result.push({ day, contractId: target.contractId });
  }
  return result;
}
