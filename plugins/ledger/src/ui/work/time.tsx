import { useEffect, useMemo, useState } from "react";
import type { RegistryRecord } from "../../core/registry/model.ts";
import { Button } from "../kit/button.tsx";
import { MonthSwitcher } from "../kit/month-switcher.tsx";
import { Notice } from "../kit/notice.tsx";
import { Tabs } from "../kit/tabs.tsx";
import { JiraNotices } from "./jira-notices.tsx";
import { MeetingQueue, type QueueState } from "./meetings/queue.tsx";
import { blockingMeetings } from "../../core/meetings/settled.ts";
import { describeIssue } from "./primitives.tsx";
import { ActiveTimer, AddTime } from "./time-add.tsx";
import { TimeEntries, taskKey } from "./time-entries.tsx";
import { monthSummary } from "./time-format.ts";
import type { Calendar, WorkScreensProps } from "./types.ts";
import "./time.css";

type TimeProps = WorkScreensProps["time"];
type Contract = Extract<RegistryRecord, { kind: "contract" }>;
type Project = Extract<RegistryRecord, { kind: "project" }>;
type Load = { state: "loading" } | { state: "ready"; calendar: Calendar } | { state: "error"; message: string };

/** «Время и встречи»: the month's line, its records and its meeting queue. */
export function Time({ time, projects, contracts, projectIds, allowAssignments, month: shared, external, initialTab, onInitialTab }: {
  /** The tab to open on until the owner picks one; `onInitialTab` tells the host the owner did. */
  initialTab?: "meetings";
  onInitialTab?(): void;
  time: TimeProps;
  /** The host's context bar picks the month; until it has one the server's current month is shown. */
  external?: boolean;
  /** The month of the host's context bar; without it the screen has its own switcher. */
  month?: string;
  projects: readonly Project[];
  contracts: readonly Contract[];
  projectIds?: ReadonlySet<string>;
  allowAssignments: boolean;
}) {
  const [ownMonth, setMonth] = useState("");
  const [revision, setRevision] = useState(0);
  const [timer, setTimer] = useState<TimeProps["runningTimer"]>();
  const [stoppedId, setStoppedId] = useState<string>();
  const [load, setLoad] = useState<Load>({ state: "loading" });
  const [queue, setQueue] = useState<QueueState>({ status: "loading" });
  const [chosenTab, setTab] = useState<string>();
  // The host's tab holds until the owner picks one here.
  const tab = chosenTab ?? initialTab ?? "entries";
  const [adding, setAdding] = useState(false);
  const calendar = time.operations.calendar;
  const meetings = time.meetingQueue;
  const refresh = () => setRevision(previous => previous + 1);
  const month = shared ?? ownMonth;

  useEffect(() => {
    let current = true;
    const input = month ? { view: "month" as const, anchor: `${month}-01` } : { view: "month" as const };
    void Promise.resolve().then(() => calendar(input)).then(
      result => { if (current) setLoad({ state: "ready", calendar: result }); },
      error => { if (current) setLoad({ state: "error", message: describeIssue(error) }); },
    );
    return () => { current = false; };
  }, [calendar, month, revision]);

  const result = load.state === "ready" ? load.calendar : undefined;
  const queueMonth = month || result?.from.slice(0, 7);
  useEffect(() => {
    if (!meetings || !queueMonth) return;
    let current = true;
    meetings.meetingQueue({ month: queueMonth }).then(
      value => { if (current) setQueue({ status: "ready", items: value.items, problems: value.problems, timeZone: value.timeZone }); },
      error => { if (current) setQueue({ status: "error", message: describeIssue(error) }); },
    );
    return () => { current = false; };
  }, [meetings, queueMonth, revision]);

  const rows = result?.entries.filter(row => !projectIds || (row.target && projectIds.has(row.target.projectId)) ||
    row.assignmentTargets?.some(target => projectIds.has(target.projectId))) ?? [];
  const tasks = allowAssignments ? [...new Map(time.tasks.filter(task => projectIds?.has(task.projectId))
    .map(task => [taskKey(task), task])).values()] : [];
  const active = rows.find(row => row.state === "running" && row.localId && row.startedAt);
  const loadedTimer = active?.localId && active.startedAt ? { id: active.localId, startedAt: active.startedAt } : undefined;
  const running = [timer, time.runningTimer, loadedTimer].find(item => item && item.id !== stoppedId);
  const name = (id: string) => projects.find(project => project.id === id)?.name ?? id;
  // Like the calendar's own total: spent time is submitted Ledger time and time already in Jira or MacTower.
  const summary = monthSummary(rows.filter(row => row.state === "submitted" || row.origin !== "ledger"), name);
  const review = rows.filter(row => row.needsReview).length;
  const queueItems = queue.status === "ready" ? queue.items : [];
  // The same rule as the close step, for the chosen client's projects; with all clients, every meeting.
  const waiting = blockingMeetings(queueItems, { projectIds });
  const meetingEntries = useMemo(() => new Set(queueItems.flatMap(item => item.entry ? [item.entry.id] : [])), [queueItems]);

  return <div className="lw-stack">
    <div className="ledger-time-head">
      {result && <p className="ledger-time-summary" aria-label="Сводка месяца">
        <strong>{summary.total}</strong>
        {summary.projects.map(project => <span key={project.id}> · {project.name} {project.time}</span>)}
        <span> · на проверку: {review}</span>
      </p>}
      <div className="lw-actions">
        {!external && shared === undefined && (month || result) && <MonthSwitcher label="Выбрать месяц"
          month={month || (result?.from ?? "").slice(0, 7)} onChange={selected => {
            setLoad({ state: "loading" });
            setQueue({ status: "loading" });
            setMonth(selected);
          }} />}
        {time.canEdit && <Button rank="primary" aria-expanded={adding} onClick={() => setAdding(value => !value)}>Добавить время</Button>}
        <Button rank="quiet" onClick={refresh}>Обновить время</Button>
      </div>
    </div>
    {!time.canEdit && <p>Доступен просмотр времени.</p>}
    {time.jiraNotices?.length
      ? <JiraNotices notices={time.jiraNotices} place="time" />
      : time.jiraUnavailable && <Notice tone="warning" urgent>Jira недоступна. Данные могут быть неполными.</Notice>}
    {running && <ActiveTimer key={running.id} timer={running} time={time} refresh={refresh} stopped={() => {
      setStoppedId(running.id);
      setTimer(undefined);
    }} />}
    {adding && time.canEdit && <AddTime key={JSON.stringify([...projectIds ?? []])} time={time} tasks={tasks}
      projects={projects.filter(item => projectIds?.has(item.id))} canStart={!running} refresh={refresh} setTimer={setTimer}
      close={() => setAdding(false)} />}
    {load.state === "loading" && <p role="status">Загружается время…</p>}
    {load.state === "error" && <Notice tone="error">{load.message}</Notice>}
    {result && !result.readyToClose && <p className="ledger-time-review">Период требует проверки перед закрытием.</p>}
    {result && <Tabs label="Время и встречи" active={meetings ? tab : "entries"} onChange={next => { setTab(next); onInitialTab?.(); }} tabs={[
      { id: "entries", label: "Записи" },
      ...(meetings ? [{ id: "meetings", label: "Встречи", count: waiting }] : []),
    ]}>
      {tab === "meetings" && meetings
        ? <MeetingQueue queue={queue} operations={meetings} time={time.operations} projects={projects} projectIds={projectIds}
          canEdit={time.canEdit} refresh={refresh} />
        : <TimeEntries rows={rows} time={time} tasks={tasks} projects={projects} contracts={contracts} projectIds={projectIds}
          meetingEntries={meetingEntries} refresh={refresh} />}
    </Tabs>}
  </div>;
}
