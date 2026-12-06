import { describe, expect, it } from "vitest";
import { createBoard, createTask } from "./board.ts";
import type { WorklogRecord } from "./lifecycle.ts";
import { buildTimeReport, reportToCsv, reportToTsv, REPORT_ROWS_MAX, timeReport, type TimeReportDeps } from "./time-report.ts";
import { createFakeClock, createFakeId, createFakeLifecycleStore, createFakeStore } from "./testing/fakes.ts";

const log = (id: string, taskId: string, startedAtIso: string, durationSeconds: number, comment = ""): WorklogRecord => ({ id, taskId, runId: id, remote: false, remoteId: null, durationSeconds, comment, startedAtIso, createdAtIso: startedAtIso });
const info = (taskId: string) => ({ "t-jira": { key: "WEB-12", title: "Fix login", project: "WEB" }, "t-api": { key: "API-3", title: "Add endpoint", project: "API" }, "t-local": { key: "Home task", title: "Home task", project: "Home" } })[taskId as "t-jira"] ?? null;

describe("buildTimeReport", () => {
  const worklogs = [
    log("1", "t-jira", "2026-06-08T09:00:00.000Z", 3600),   // Monday
    log("2", "t-jira", "2026-06-08T15:00:00.000Z", 1800),   // Monday
    log("3", "t-api", "2026-06-10T09:00:00.000Z", 7200),    // Wednesday
    log("4", "t-local", "2026-06-14T10:00:00.000Z", 600),   // Sunday
    log("5", "t-jira", "2026-06-15T09:00:00.000Z", 900),    // next Monday
  ];

  it("sums by day, by week (Monday start) and by project, newest day last", () => {
    const report = buildTimeReport({ worklogs, taskInfo: info, fromDay: "2026-06-08", toDay: "2026-06-14", utcOffsetMinutes: 0 });
    expect(report.totalSeconds).toBe(3600 + 1800 + 7200 + 600);
    expect(report.byDay).toEqual([{ day: "2026-06-08", seconds: 5400 }, { day: "2026-06-10", seconds: 7200 }, { day: "2026-06-14", seconds: 600 }]);
    expect(report.byWeek).toEqual([{ weekStart: "2026-06-08", seconds: 13200 }]);
    expect(report.byProject).toEqual([{ project: "API", seconds: 7200 }, { project: "WEB", seconds: 5400 }, { project: "Home", seconds: 600 }]);
    expect(report.rows).toHaveLength(4);
    expect(report.rows[0]).toEqual({ day: "2026-06-08", project: "WEB", key: "WEB-12", title: "Fix login", seconds: 3600, comment: "", remote: false });
  });

  it("splits a longer period into weeks", () => {
    const report = buildTimeReport({ worklogs, taskInfo: info, fromDay: "2026-06-08", toDay: "2026-06-21", utcOffsetMinutes: 0 });
    expect(report.byWeek).toEqual([{ weekStart: "2026-06-08", seconds: 13200 }, { weekStart: "2026-06-15", seconds: 900 }]);
  });

  it("assigns an entry to the owner's local day: 23:30 UTC is already tomorrow at UTC+3 and still today at UTC-8", () => {
    const late = [log("x", "t-jira", "2026-06-10T23:30:00.000Z", 60)];
    expect(buildTimeReport({ worklogs: late, taskInfo: info, fromDay: "2026-06-01", toDay: "2026-06-30", utcOffsetMinutes: 180 }).byDay).toEqual([{ day: "2026-06-11", seconds: 60 }]);
    expect(buildTimeReport({ worklogs: late, taskInfo: info, fromDay: "2026-06-01", toDay: "2026-06-30", utcOffsetMinutes: -480 }).byDay).toEqual([{ day: "2026-06-10", seconds: 60 }]);
  });

  it("includes both end days and nothing outside them", () => {
    const edge = [log("a", "t-jira", "2026-06-07T23:59:59.000Z", 1), log("b", "t-jira", "2026-06-08T00:00:00.000Z", 2), log("c", "t-jira", "2026-06-14T23:59:59.000Z", 4), log("d", "t-jira", "2026-06-15T00:00:00.000Z", 8)];
    expect(buildTimeReport({ worklogs: edge, taskInfo: info, fromDay: "2026-06-08", toDay: "2026-06-14", utcOffsetMinutes: 0 }).totalSeconds).toBe(6);
  });

  it("files an entry of a deleted task under (deleted task) and ignores unreadable dates", () => {
    const odd = [log("g", "gone", "2026-06-09T10:00:00.000Z", 30), log("h", "t-jira", "garbage", 99)];
    const report = buildTimeReport({ worklogs: odd, taskInfo: info, fromDay: "2026-06-08", toDay: "2026-06-14", utcOffsetMinutes: 0 });
    expect(report.byProject).toEqual([{ project: "(deleted task)", seconds: 30 }]);
    expect(report.totalSeconds).toBe(30);
  });

  it("is empty for an empty period", () => {
    expect(buildTimeReport({ worklogs: [], taskInfo: info, fromDay: "2026-06-08", toDay: "2026-06-14", utcOffsetMinutes: 0 })).toEqual({ totalSeconds: 0, byDay: [], byWeek: [], byProject: [], rows: [], rowsTruncated: false });
  });
});

describe("reportToCsv", () => {
  it("writes a header and one quoted row per entry", () => {
    const report = buildTimeReport({ worklogs: [log("1", "t-jira", "2026-06-08T09:00:00.000Z", 3600, 'said "hi", then\nleft')], taskInfo: info, fromDay: "2026-06-08", toDay: "2026-06-08", utcOffsetMinutes: 0 });
    expect(reportToCsv(report)).toBe('day,project,key,title,seconds,comment\r\n2026-06-08,WEB,WEB-12,Fix login,3600,"said ""hi"", then\nleft"\r\n');
  });

  it("neutralises spreadsheet formulas", () => {
    const evil = { ...info("t-jira")!, title: "=HYPERLINK(\"x\")" };
    const report = buildTimeReport({ worklogs: [log("1", "t-jira", "2026-06-08T09:00:00.000Z", 60, "+cmd")], taskInfo: () => evil, fromDay: "2026-06-08", toDay: "2026-06-08", utcOffsetMinutes: 0 });
    const lines = reportToCsv(report).split("\r\n");
    expect(lines[1]).toBe("2026-06-08,WEB,WEB-12,\"'=HYPERLINK(\"\"x\"\")\",60,'+cmd");
  });
});

describe("timeReport", () => {
  function setup() {
    const deps: TimeReportDeps = { store: createFakeStore(), lifecycle: createFakeLifecycleStore(), idgen: createFakeId(), clock: createFakeClock() };
    const jiraBoard = createBoard("Work", deps);
    deps.store.saveBoard({ id: jiraBoard.id, name: "Work", connectionId: "conn" });
    const jira = createTask({ boardId: jiraBoard.id, title: "Fix login" }, deps);
    deps.store.saveTask({ ...jira, origin: "jira", originKey: "WEB-12" });
    const home = createBoard("Home", deps);
    const local = createTask({ boardId: home.id, title: "Tidy" }, deps);
    return { deps, jira, local };
  }

  it("reads the worklogs of every task and names the project by the Jira key prefix or the board", () => {
    const { deps, jira, local } = setup();
    deps.lifecycle.saveWorklog(log("1", jira.id, "2026-06-09T09:00:00.000Z", 3600));
    deps.lifecycle.saveWorklog(log("2", local.id, "2026-06-09T10:00:00.000Z", 1200));
    deps.lifecycle.saveWorklog(log("3", local.id, "2026-07-01T10:00:00.000Z", 5));
    const report = timeReport({ from: "2026-06-01", to: "2026-06-30", utcOffsetMinutes: 0 }, deps);
    expect(report.byProject).toEqual([{ project: "WEB", seconds: 3600 }, { project: "Home", seconds: 1200 }]);
    expect(report.rows.map((row) => row.key)).toEqual(["WEB-12", "Tidy"]);
  });

  it("refuses a malformed or reversed period", () => {
    const { deps } = setup();
    expect(() => timeReport({ from: "June", to: "2026-06-30", utcOffsetMinutes: 0 }, deps)).toThrowError(expect.objectContaining({ kind: "invalid" }));
    expect(() => timeReport({ from: "2026-06-30", to: "2026-06-01", utcOffsetMinutes: 0 }, deps)).toThrowError(expect.objectContaining({ kind: "invalid" }));
    expect(() => timeReport({ from: "2026-01-01", to: "2027-06-01", utcOffsetMinutes: 0 }, deps)).toThrowError(expect.objectContaining({ kind: "invalid" }));
    expect(() => timeReport({ from: "2026-06-01", to: "2026-06-30", utcOffsetMinutes: 9999 }, deps)).toThrowError(expect.objectContaining({ kind: "invalid" }));
  });
});

describe("a very long period", () => {
  it("keeps the totals of every entry but lists at most REPORT_ROWS_MAX rows, and says so", () => {
    expect(REPORT_ROWS_MAX).toBe(5000);
    const many = Array.from({ length: REPORT_ROWS_MAX + 3 }, (_, i) => log("w" + i, "t-jira", new Date(Date.UTC(2026, 5, 8, 0, 0, i)).toISOString(), 10));
    const report = buildTimeReport({ worklogs: many, taskInfo: info, fromDay: "2026-06-08", toDay: "2026-06-08", utcOffsetMinutes: 0 });
    expect(report.rows).toHaveLength(5000);
    expect(report.rowsTruncated).toBe(true);
    expect(report.totalSeconds).toBe(50_030);
    expect(report.byDay).toEqual([{ day: "2026-06-08", seconds: 50_030 }]);
    expect(report.byProject).toEqual([{ project: "WEB", seconds: 50_030 }]);
  });

  it("does not flag a report that fits", () => {
    const report = buildTimeReport({ worklogs: [log("1", "t-jira", "2026-06-08T09:00:00.000Z", 60)], taskInfo: info, fromDay: "2026-06-08", toDay: "2026-06-08", utcOffsetMinutes: 0 });
    expect(report.rowsTruncated).toBe(false);
  });
});

describe("reportToTsv", () => {
  it("separates fields with tabs for pasting into a spreadsheet, flattening tabs and line breaks inside a field", () => {
    const report = buildTimeReport({ worklogs: [log("1", "t-jira", "2026-06-08T09:00:00.000Z", 3600, "a\tb\nc\r\nd")], taskInfo: info, fromDay: "2026-06-08", toDay: "2026-06-08", utcOffsetMinutes: 0 });
    expect(reportToTsv(report)).toBe("day\tproject\tkey\ttitle\tseconds\tcomment\n2026-06-08\tWEB\tWEB-12\tFix login\t3600\ta b c d\n");
  });

  it("defuses formulas, including after a tab or carriage return", () => {
    const evil = { ...info("t-jira")!, title: "=SUM(A1)" };
    const report = buildTimeReport({ worklogs: [log("1", "t-jira", "2026-06-08T09:00:00.000Z", 60, "\t=1+1"), log("2", "t-jira", "2026-06-08T10:00:00.000Z", 60, "\r@x")], taskInfo: () => evil, fromDay: "2026-06-08", toDay: "2026-06-08", utcOffsetMinutes: 0 });
    const lines = reportToTsv(report).split("\n");
    expect(lines[1]).toBe("2026-06-08\tWEB\tWEB-12\t'=SUM(A1)\t60\t'=1+1");
    expect(lines[2]).toBe("2026-06-08\tWEB\tWEB-12\t'=SUM(A1)\t60\t'@x");
  });
});

