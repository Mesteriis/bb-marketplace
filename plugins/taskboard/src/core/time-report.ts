// Time summary from the worklogs recorded through Taskboard: totals by day, by
// week (Monday start) and by project, with the entries behind them and a CSV
// export. Days are the owner's own: the caller says its offset from UTC.
import type { BoardDeps } from "./board.ts";
import { DomainError } from "./errors.ts";
import type { WorklogRecord } from "./lifecycle.ts";
import type { LifecycleStore } from "./ports.ts";

const DAY_MS = 86_400_000;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const PERIOD_DAYS_MAX = 400;
const OFFSET_MINUTES_MAX = 14 * 60;
const DELETED = "(deleted task)";
/** Rows listed in a report; totals always cover every entry. */
export const REPORT_ROWS_MAX = 5000;

export interface TaskInfo {
  key: string;
  title: string;
  project: string;
}

export interface ReportRow {
  day: string;
  project: string;
  key: string;
  title: string;
  seconds: number;
  comment: string;
  remote: boolean;
}

export interface TimeReport {
  totalSeconds: number;
  byDay: Array<{ day: string; seconds: number }>;
  byWeek: Array<{ weekStart: string; seconds: number }>;
  byProject: Array<{ project: string; seconds: number }>;
  rows: ReportRow[];
  /** True when more entries matched than REPORT_ROWS_MAX: the totals are complete, the rows are the first ones. */
  rowsTruncated: boolean;
}

function localDay(iso: string, utcOffsetMinutes: number): string | null {
  const millis = Date.parse(iso);
  return Number.isFinite(millis) ? new Date(millis + utcOffsetMinutes * 60_000).toISOString().slice(0, 10) : null;
}

function weekStart(day: string): string {
  const weekday = new Date(day + "T00:00:00.000Z").getUTCDay();
  return new Date(Date.parse(day + "T00:00:00.000Z") - ((weekday + 6) % 7) * DAY_MS).toISOString().slice(0, 10);
}

export function buildTimeReport(input: { worklogs: readonly WorklogRecord[]; taskInfo: (taskId: string) => TaskInfo | null; fromDay: string; toDay: string; utcOffsetMinutes: number }): TimeReport {
  const rows: ReportRow[] = [];
  const ordered = [...input.worklogs].sort((a, b) => a.startedAtIso.localeCompare(b.startedAtIso));
  for (const entry of ordered) {
    const day = localDay(entry.startedAtIso, input.utcOffsetMinutes);
    if (day === null || day < input.fromDay || day > input.toDay) continue;
    const info = input.taskInfo(entry.taskId);
    rows.push({ day, project: info?.project ?? DELETED, key: info?.key ?? "", title: info?.title ?? "", seconds: entry.durationSeconds, comment: entry.comment, remote: entry.remote });
  }
  const sum = <K extends string>(keyOf: (row: ReportRow) => string, name: K) => {
    const totals = new Map<string, number>();
    for (const row of rows) totals.set(keyOf(row), (totals.get(keyOf(row)) ?? 0) + row.seconds);
    return [...totals].map(([key, seconds]) => ({ [name]: key, seconds }) as { [P in K]: string } & { seconds: number });
  };
  return {
    totalSeconds: rows.reduce((total, row) => total + row.seconds, 0),
    byDay: sum((row) => row.day, "day").sort((a, b) => a.day.localeCompare(b.day)),
    byWeek: sum((row) => weekStart(row.day), "weekStart").sort((a, b) => a.weekStart.localeCompare(b.weekStart)),
    byProject: sum((row) => row.project, "project").sort((a, b) => b.seconds - a.seconds || a.project.localeCompare(b.project)),
    rows: rows.slice(0, REPORT_ROWS_MAX),
    rowsTruncated: rows.length > REPORT_ROWS_MAX,
  };
}

/** One CSV field: a leading = + - @ is defused so a spreadsheet does not run it as a formula. */
function csvField(value: string): string {
  const safe = /^[=+\-@\t\r]/.test(value) ? "'" + value : value;
  return /[",\r\n]/.test(safe) ? '"' + safe.replace(/"/g, '""') + '"' : safe;
}

export function reportToCsv(report: TimeReport): string {
  const lines = ["day,project,key,title,seconds,comment", ...report.rows.map((row) => [row.day, row.project, row.key, row.title, String(row.seconds), row.comment].map(csvField).join(","))];
  return lines.join("\r\n") + "\r\n";
}

/** A tab-separated table, the form a spreadsheet splits into columns when pasted. */
export function reportToTsv(report: TimeReport): string {
  const field = (value: string) => {
    const flat = value.replace(/[\r\n\t]+/g, " ").trimStart();
    return /^[=+\-@]/.test(flat) ? "'" + flat : flat;
  };
  const lines = ["day\tproject\tkey\ttitle\tseconds\tcomment", ...report.rows.map((row) => [row.day, row.project, row.key, row.title, String(row.seconds), row.comment].map(field).join("\t"))];
  return lines.join("\n") + "\n";
}

export interface TimeReportDeps extends BoardDeps {
  lifecycle: LifecycleStore;
}

export function timeReport(input: { from: string; to: string; utcOffsetMinutes: number }, deps: TimeReportDeps): TimeReport {
  const span = (Date.parse(input.to + "T00:00:00.000Z") - Date.parse(input.from + "T00:00:00.000Z")) / DAY_MS;
  if (!DAY.test(input.from) || !DAY.test(input.to) || !Number.isFinite(span) || span < 0 || span > PERIOD_DAYS_MAX) throw new DomainError("invalid", "Choose a period of up to " + PERIOD_DAYS_MAX + " days");
  if (!Number.isInteger(input.utcOffsetMinutes) || Math.abs(input.utcOffsetMinutes) > OFFSET_MINUTES_MAX) throw new DomainError("invalid", "Invalid time zone offset");
  // A day in any zone lies within a day of the same UTC day: read a margin, the report trims it.
  const fromIso = new Date(Date.parse(input.from + "T00:00:00.000Z") - 2 * DAY_MS).toISOString();
  const toIso = new Date(Date.parse(input.to + "T00:00:00.000Z") + 3 * DAY_MS).toISOString();
  const taskInfo = (taskId: string): TaskInfo | null => {
    const task = deps.store.getTask(taskId);
    if (task === null) return null;
    if (task.origin === "jira" && task.originKey !== null) return { key: task.originKey, title: task.title, project: task.originKey.split("-")[0] ?? task.originKey };
    return { key: task.title, title: task.title, project: deps.store.getBoard(task.boardId)?.name ?? "(board)" };
  };
  return buildTimeReport({ worklogs: deps.lifecycle.listWorklogsBetween(fromIso, toIso), taskInfo, fromDay: input.from, toDay: input.to, utcOffsetMinutes: input.utcOffsetMinutes });
}
