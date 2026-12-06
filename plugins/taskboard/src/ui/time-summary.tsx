import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { reportToCsv, reportToTsv, type TimeReport } from "../core/index.ts";
import { localDay } from "./dates.ts";
import { messageOf, type Notify, type TaskboardApi } from "./api.ts";

export const PERIODS = ["this-week", "last-7-days", "this-month", "last-month"] as const;
export type Period = (typeof PERIODS)[number];
const PERIOD_TEXT: Record<Period, string> = { "this-week": "This week", "last-7-days": "Last 7 days", "this-month": "This month", "last-month": "Last month" };

/** The owner's calendar days (inclusive) for a period, relative to `now`. Weeks start on Monday. */
export function periodFor(period: Period, now: Date): { from: string; to: string } {
  const day = (date: Date) => localDay(date);
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  if (period === "this-week") return { from: day(new Date(today.getFullYear(), today.getMonth(), today.getDate() - ((today.getDay() + 6) % 7))), to: day(today) };
  if (period === "last-7-days") return { from: day(new Date(today.getFullYear(), today.getMonth(), today.getDate() - 6)), to: day(today) };
  if (period === "this-month") return { from: day(new Date(today.getFullYear(), today.getMonth(), 1)), to: day(today) };
  return { from: day(new Date(today.getFullYear(), today.getMonth() - 1, 1)), to: day(new Date(today.getFullYear(), today.getMonth(), 0)) };
}

export function hoursMinutes(seconds: number): string {
  const minutes = Math.round(seconds / 60);
  return Math.floor(minutes / 60) + "h " + String(minutes % 60).padStart(2, "0") + "m";
}

/** Time recorded through Taskboard, summed by day, week and project for a period, with a CSV copy. */
export function TimeSummary({ api, notify, open, onOpenChange }: { api: TaskboardApi; notify: Notify; open: boolean; onOpenChange: (open: boolean) => void }) {
  const [period, setPeriod] = useState<Period>("this-week");
  const [report, setReport] = useState<TimeReport | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const notifyRef = useRef(notify);
  useEffect(() => { notifyRef.current = notify; }, [notify]);
  useEffect(() => {
    if (!open || !api.getTimeReport) return;
    let live = true;
    const now = new Date();
    setFailed(false);
    api.getTimeReport({ ...periodFor(period, now), utcOffsetMinutes: -now.getTimezoneOffset() }).then((next) => { if (live) setReport(next); }, (error) => { if (live) { setFailed(true); notifyRef.current("error", messageOf(error)); } });
    return () => { live = false; };
  }, [api, open, period, attempt]);
  const copy = async (text: string, what: string) => {
    try { await navigator.clipboard.writeText(text); notifyRef.current("success", what + " copied"); }
    catch { notifyRef.current("error", "Could not copy the " + what); }
  };
  return <Dialog open={open} onOpenChange={onOpenChange}>
    <DialogContent>
      <DialogHeader><DialogTitle>Time summary</DialogTitle></DialogHeader>
      <div className="flex flex-col gap-3 text-sm">
        <select aria-label="Period" className="h-8 rounded-md border border-input bg-transparent px-2 text-xs" value={period} onChange={(event) => { setReport(null); setFailed(false); setPeriod(event.target.value as Period); }}>
          {PERIODS.map((value) => <option key={value} value={value}>{PERIOD_TEXT[value]}</option>)}
        </select>
        {failed ? <div className="flex items-center gap-2 text-xs"><p role="alert">Could not load the report.</p><Button size="sm" variant="outline" onClick={() => { setReport(null); setAttempt(attempt + 1); }}>Retry</Button></div> : report === null ? <p className="text-xs text-muted-foreground">Loading…</p> : report.rows.length === 0 ? <p className="text-xs text-muted-foreground">No time recorded in this period.</p> : <>
          <p aria-label="Total" className="font-medium">Total {hoursMinutes(report.totalSeconds)}</p>
          <table aria-label="By day" className="text-xs"><tbody>{report.byDay.map((row) => <tr key={row.day}><td>{row.day}</td><td className="text-right">{hoursMinutes(row.seconds)}</td></tr>)}</tbody></table>
          {report.byWeek.length > 1 && <table aria-label="By week" className="text-xs"><tbody>{report.byWeek.map((row) => <tr key={row.weekStart}><td>Week of {row.weekStart}</td><td className="text-right">{hoursMinutes(row.seconds)}</td></tr>)}</tbody></table>}
          <table aria-label="By project" className="text-xs"><tbody>{report.byProject.map((row) => <tr key={row.project}><td>{row.project}</td><td className="text-right">{hoursMinutes(row.seconds)}</td></tr>)}</tbody></table>
          <p className="text-xs text-muted-foreground">Entries recorded through Taskboard, by the day the work started; days use your current UTC offset.</p>
          {report.rowsTruncated && <p role="status" className="text-xs">Only the first 5000 entries are listed and copied; the totals cover all of them.</p>}
          <div className="flex gap-2">
            <Button size="sm" variant="outline" onClick={() => void copy(reportToTsv(report), "table")}>Copy for spreadsheet</Button>
            <Button size="sm" variant="outline" onClick={() => void copy(reportToCsv(report), "CSV")}>Copy CSV</Button>
          </div>
        </>}
      </div>
    </DialogContent>
  </Dialog>;
}
