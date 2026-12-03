import { useState } from "react";
import type { QueueItemView } from "../../../core/meetings/contract.ts";
import type { RegistryRecord } from "../../../core/registry/model.ts";
import { Button } from "../../kit/button.tsx";
import { DataTable, type TableRow } from "../../kit/data-table.tsx";
import { EmptyState } from "../../kit/empty-state.tsx";
import { Notice } from "../../kit/notice.tsx";
import { meetingInScope } from "../../../core/meetings/settled.ts";
import { describeIssue, useRequestId } from "../primitives.tsx";
import { hoursMinutes } from "../time-format.ts";
import type { MeetingOperations, WorkScreensProps } from "../types.ts";
import { ChooseCandidate, ChooseTask } from "./choose-task.tsx";
import { matchLabel, meetingActions, meetingSubject, meetingWriteInput, settledStates, stateLabel, waitingStates,
  type MeetingAction } from "./model.ts";
import "./queue.css";

type Project = Extract<RegistryRecord, { kind: "project" }>;
type TimeOperations = WorkScreensProps["time"]["operations"];
export type QueueState = { status: "loading" } | { status: "error"; message: string }
  | { status: "ready"; items: QueueItemView[]; problems: string[]; timeZone?: string };

const labels: Record<MeetingAction, string> = {
  write: "Списать", confirmWrite: "Списать…", chooseTask: "Выбрать задачу", chooseCandidate: "Выбрать из найденных",
  skip: "Пропустить", unskip: "Вернуть", reinstate: "Вернуть в очередь", submitEntry: "Отправить", recoverEntry: "Проверить в Jira",
};
const opens: readonly MeetingAction[] = ["confirmWrite", "chooseTask", "chooseCandidate"];

/** `05.11.2026 13:00` in the accounting time zone, the one the queue's months are counted in. */
function startTime(value: string, timeZone?: string) {
  const date = new Date(value);
  return `${date.toLocaleDateString("ru-RU", { day: "2-digit", month: "2-digit", year: "numeric", timeZone })} ${
    date.toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit", timeZone })}`;
}

/** The month's meetings: what waits for the owner first, written and skipped ones only on request. */
export function MeetingQueue({ queue, operations, time, projects, projectIds, canEdit, refresh }: {
  queue: QueueState;
  operations: MeetingOperations;
  time: TimeOperations;
  projects: readonly Project[];
  projectIds?: ReadonlySet<string>;
  canEdit: boolean;
  /** Reread the queue and the month's records; the screen itself stays. */
  refresh: () => void;
}) {
  const [showSettled, setShowSettled] = useState(false);
  const [open, setOpen] = useState<{ subject: string; action: MeetingAction }>();
  const [minutes, setMinutes] = useState<Record<string, string>>({});
  const [confirmed, setConfirmed] = useState<Record<string, boolean>>({});
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ tone: "info" | "error"; text: string }>();
  const [bulk, setBulk] = useState(false);
  const request = useRequestId();
  const scope = projects.filter(row => !projectIds || projectIds.has(row.id));

  async function act(action: () => Promise<unknown>, success: string) {
    setBusy(true);
    setMessage(undefined);
    try {
      await action();
      setMessage({ tone: "info", text: success });
      setOpen(undefined);
      refresh();
      return true;
    } catch (issue) {
      setMessage({ tone: "error", text: describeIssue(issue) });
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function submitEntry(id: string, method: "submit" | "recover") {
    const row = await time[method]({ id });
    if (row.state !== "submitted") {
      refresh();
      throw new Error("Встреча записана черновиком, но списание пока не подтверждено Jira. Проверьте его статус позже.");
    }
  }

  function write(item: QueueItemView) {
    if (item.match.kind !== "matched") return;
    const target = item.match.target;
    const subject = meetingSubject(item);
    const value = Number(minutes[subject] ?? item.minutes ?? "");
    void act(async () => {
      const id = request.identify({ subject, value, target });
      const input = meetingWriteInput(item, { id, minutes: value, target, confirmed: confirmed[subject] });
      const entry = await time.meeting(input);
      request.clear();
      await submitEntry(entry.id, "submit");
    }, "Встреча списана.");
  }

  function run(item: QueueItemView, action: MeetingAction) {
    const subject = meetingSubject(item);
    if (opens.includes(action)) {
      setOpen(current => current?.subject === subject && current.action === action ? undefined : { subject, action });
      return;
    }
    if (action === "write") write(item);
    if (action === "skip") void act(() => operations.meetingSkip({ subject, skipped: true }), "Встреча пропущена.");
    if (action === "unskip") void act(() => operations.meetingSkip({ subject, skipped: false }), "Встреча возвращена в очередь.");
    if (action === "reinstate") void act(() => operations.meetingReinstate({ subject }), "Встреча возвращена в очередь.");
    if (action === "submitEntry" && item.entry) void act(() => submitEntry(item.entry!.id, "submit"), "Встреча списана.");
    if (action === "recoverEntry" && item.entry) void act(() => submitEntry(item.entry!.id, "recover"), "Списание подтверждено.");
  }

  if (queue.status === "loading") return <p role="status">Загружается очередь встреч…</p>;
  if (queue.status === "error") return <Notice tone="error">{queue.message}</Notice>;
  // A chosen client's queue holds its own meetings and those without a task; all clients see every meeting.
  const own = queue.items.filter(item => meetingInScope(item, { projectIds }));
  const items = own.filter(item => showSettled || !settledStates.includes(item.state));
  const hidden = own.length - items.length;
  const zone = queue.timeZone;
  const bind = (input: Parameters<MeetingOperations["meetingBind"]>[0]) => act(() => operations.meetingBind(input), "Задача встречи сохранена.");

  function toRow(item: QueueItemView): TableRow {
    const subject = meetingSubject(item);
    const { actions, note } = meetingActions(item, canEdit);
    const writable = waitingStates.includes(item.state) && canEdit;
    const opened = open?.subject === subject ? open.action : undefined;
    const value = minutes[subject] ?? String(item.minutes ?? "");
    const task = item.match.kind === "matched"
      ? <><span>{item.match.target.taskId}</span><small className="ledger-meeting-source">{matchLabel(item)}</small></>
      : item.match.kind === "ambiguous" ? `Несколько: ${item.match.candidates.length}` : "—";
    return {
      id: item.subjects.join("|") || subject,
      muted: settledStates.includes(item.state) || item.state === "cancelled",
      cells: {
        start: startTime(item.startedAt, zone),
        title: item.title || "Без названия",
        minutes: writable
          ? <input className="ledger-minutes" type="number" min="1" max="1440" step="1" value={value}
            aria-label={`Минуты встречи «${item.title}»`} onChange={event => {
              setMinutes({ ...minutes, [subject]: event.currentTarget.value });
              // A confirmed duration is the figure that was confirmed: new minutes need a new confirmation.
              setConfirmed({ ...confirmed, [subject]: false });
            }} />
          : item.minutes === null ? "—" : hoursMinutes(item.minutes * 60),
        recorded: item.recorded ? "есть" : "нет",
        task: <span className="ledger-meeting-task">{task}</span>,
        state: <span className="lw-badge" data-ledger-tone={item.state === "ready" ? "success"
          : waitingStates.includes(item.state) ? "warning" : undefined}>{stateLabel(item.state)}</span>,
        action: <span className="ledger-cell-actions">
          {actions.map(action => <button key={action} type="button" disabled={busy}
            className={action === "write" ? "ledger-button" : "ledger-row-action"} data-rank={action === "write" ? "secondary" : undefined}
            aria-expanded={opens.includes(action) ? opened === action : undefined}
            aria-label={`${labels[action]}: ${item.title}`} onClick={() => run(item, action)}>{labels[action]}</button>)}
          {note && <small className="ledger-meeting-note">{note}</small>}
        </span>,
      },
      detail: opened === "chooseTask" ? <ChooseTask item={item} operations={operations} projects={scope} canEdit={canEdit} bind={bind} />
        : opened === "chooseCandidate" && item.match.kind === "ambiguous"
          ? <ChooseCandidate item={item as QueueItemView & { match: { kind: "ambiguous" } }} projects={scope} bind={bind} />
          : opened === "confirmWrite" ? <form className="ledger-inline-form" aria-label={`Подтверждение встречи «${item.title}»`}
            onSubmit={event => { event.preventDefault(); write(item); }}>
            <p>У встречи нет записи: длительность берётся из календаря. Проверьте минуты в строке.</p>
            <label className="ledger-choice"><input type="checkbox" required checked={!!confirmed[subject]}
              onChange={event => setConfirmed({ ...confirmed, [subject]: event.currentTarget.checked })} />
              Подтверждаю длительность {value || "—"} мин</label>
            <button type="submit" className="ledger-button" data-rank="primary" disabled={busy || !confirmed[subject]}>Списать встречу</button>
          </form> : undefined,
    };
  }

  const unassigned = own.filter(item => item.state === "unassigned");
  function skipUnassigned() {
    void act(async () => {
      let done = 0;
      try {
        for (const item of unassigned) {
          await operations.meetingSkip({ subject: meetingSubject(item), skipped: true });
          done++;
        }
      } catch (issue) {
        // Some may already be skipped: say how many, then why the rest were not.
        if (done) refresh();
        throw new Error(`Пропущено ${done} из ${unassigned.length}. ${describeIssue(issue)}`);
      }
      setBulk(false);
    }, `Пропущено встреч без задачи: ${unassigned.length}.`);
  }

  const waiting = items.filter(item => waitingStates.includes(item.state));
  const others = items.filter(item => !waitingStates.includes(item.state));
  return <div className="lw-stack">
    {queue.problems.length > 0 && <Notice tone="warning" label="Очередь встреч может быть неполной">
      <ul>{queue.problems.map(problem => <li key={problem}>{problem}</li>)}</ul>
    </Notice>}
    {message && <Notice tone={message.tone}>{message.text}</Notice>}
    {canEdit && unassigned.length > 0 && (bulk
      ? <div className="ledger-meeting-bulk" role="group" aria-label="Пропустить встречи без задачи">
        <p>Пропустить встречи без задачи за месяц: {unassigned.length}? Каждую можно вернуть кнопкой «Вернуть».</p>
        <Button rank="primary" disabled={busy} onClick={skipUnassigned}>Пропустить все</Button>
        <Button rank="quiet" disabled={busy} onClick={() => setBulk(false)}>Отмена</Button>
      </div>
      : <div><Button rank="secondary" disabled={busy} onClick={() => setBulk(true)}>Пропустить все без задачи ({unassigned.length})</Button></div>)}
    <label className="ledger-choice">
      <input type="checkbox" checked={showSettled} onChange={event => setShowSettled(event.currentTarget.checked)} />
      Показать учтённые и пропущенные{hidden > 0 && !showSettled ? ` (${hidden})` : ""}
    </label>
    {items.length
      ? <DataTable label="Встречи за месяц" groups={[
        ...(waiting.length ? [{ id: "waiting", label: "Ждут действия", rows: waiting.map(toRow) }] : []),
        ...(others.length ? [{ id: "others", label: "Остальные", rows: others.map(toRow) }] : []),
      ]} columns={[
        { key: "start", label: "Дата и время" }, { key: "title", label: "Название" },
        { key: "minutes", label: "Длительность", align: "end" }, { key: "recorded", label: "Запись" },
        { key: "task", label: "Задача" }, { key: "state", label: "Состояние" }, { key: "action", label: "Действия", align: "end" },
      ]} />
      : <EmptyState>{own.length ? "Все встречи месяца учтены или пропущены." : "Встреч за месяц нет."}</EmptyState>}
  </div>;
}
