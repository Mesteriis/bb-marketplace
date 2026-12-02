import { useEffect, useState } from "react";
import { matchesIssue, summarizeCalendar } from "../../core/time/calendar.ts";
import { timeSchemas, type CalendarEntry } from "../../core/time/contract.ts";
import type { RegistryRecord } from "../../core/registry/model.ts";
import { Card, DateLabel, Empty, Feedback, Form, Row, describeIssue, useMutation, useRequestId, value } from "./primitives.tsx";
import { DatedTargets } from "./dated-targets.tsx";
import type { Calendar, JiraNotice, TaskChoice, WorkScreensProps } from "./types.ts";

type TimeProps = WorkScreensProps["time"];
type Contract = Extract<RegistryRecord, { kind: "contract" }>;
type Project = Extract<RegistryRecord, { kind: "project" }>;
type Mode = "manual" | "timerStart" | "meeting";
type Load = { state: "loading" } | { state: "ready"; calendar: Calendar } | { state: "error"; message: string };

const sources = { ledger: "Ledger", jira: "Jira", mactower: "MacTower" };
const states = { draft: "Черновик", running: "Таймер идёт", submitted: "Списано", unknown: "Требует сверки" };

function duration(seconds: number) {
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor(seconds % 3600 / 60);
  const remainder = seconds % 60;
  return [hours && `${hours} ч`, minutes && `${minutes} мин`, remainder && `${remainder} с`]
    .filter(Boolean).join(" ") || "0 с";
}

function taskKey(task: TaskChoice) {
  return JSON.stringify([task.projectId, task.id]);
}

function TaskField({ tasks, projects, change }: {
  tasks: readonly TaskChoice[]; projects: readonly Project[]; change?: (key: string) => void;
}) {
  return <label>Задача<select required name="task" onChange={change && (event => change(event.currentTarget.value))}>
    <option value="">Выберите задачу</option>
    {tasks.map(task => <option key={taskKey(task)} value={taskKey(task)}>
      {task.label} · {projects.find(project => project.id === task.projectId)?.name ?? task.projectId}
    </option>)}
  </select></label>;
}

function AssignmentForm({ row, tasks, projects, contracts, mutation, assign }: {
  row: CalendarEntry & { jira: NonNullable<CalendarEntry["jira"]>; remoteId: string };
  tasks: readonly TaskChoice[];
  projects: readonly Project[];
  contracts: readonly Contract[];
  mutation: ReturnType<typeof useMutation>;
  assign: TimeProps["operations"]["assign"];
}) {
  const [task, setTask] = useState("");
  const candidates = [...new Set(row.assignmentTargets?.filter(target =>
    task === JSON.stringify([target.projectId, target.taskId])).map(target => target.contractId))];
  return <details>
    <summary>Привязать запись</summary>
    <Form label="Сохранить привязку" pending={mutation.pending} submit={data => mutation.run(async () => {
      const target = tasks.find(item => taskKey(item) === value(data, "task"));
      if (!target) throw new Error("Выберите задачу для привязки.");
      const contractId = value(data, "contract");
      if (candidates.length > 1 && !candidates.includes(contractId)) throw new Error("Выберите договор для списания.");
      await assign({ ...row.jira, remoteId: row.remoteId, day: row.day, projectId: target.projectId, taskId: target.id,
        ...(candidates.length > 1 ? { contractId } : {}) });
    }, "Запись привязана.")}>
      <TaskField tasks={tasks} projects={projects} change={setTask} />
      {candidates.length > 1 && <label>Договор<select key={task} required name="contract">
        <option value="">Выберите договор</option>
        {candidates.map(id => <option key={id} value={id}>{contracts.find(contract => contract.id === id)?.reference ?? id}</option>)}
      </select></label>}
    </Form>
  </details>;
}

function RecordList({ rows, title, time, tasks, projects, contracts, projectIds, refresh }: {
  rows: CalendarEntry[];
  title: string;
  time: TimeProps;
  tasks: readonly TaskChoice[];
  projects: readonly Project[];
  contracts: readonly Contract[];
  projectIds?: ReadonlySet<string>;
  refresh: () => void;
}) {
  const mutation = useMutation(refresh);
  const { operations, canEdit } = time;
  const offline = new Set(time.jiraNotices?.map(notice => notice.instance));
  const jiraUnavailable = (jira: { instance: string } | null) => !!time.jiraUnavailable || (!!jira && offline.has(jira.instance));

  async function post(id: string, method: "submit" | "recover") {
    await mutation.run(async () => {
      const row = await operations[method]({ id });
      if (row.state === "submitted") return;
      refresh();
      throw new Error("Списание пока не подтверждено Jira. Проверьте его статус перед повторной отправкой.");
    }, "Списание подтверждено.");
  }

  return <Card title={title}>
    <Feedback mutation={mutation} />
    {!rows.length && <Empty>За выбранный период записей нет.</Empty>}
    {rows.map(row => {
      const id = row.localId;
      const jira = row.jira;
      const remoteId = row.remoteId;
      const task = time.tasks.find(item => item.id === row.target?.taskId && item.projectId === row.target.projectId);
      const project = projects.find(item => item.id === row.target?.projectId);
      const assignable = row.needsReview && !row.target && !id && jira && remoteId && row.state === "submitted";
      const availableTasks = !assignable ? [] : row.assignmentTargets
        ? [...new Map(row.assignmentTargets.filter(target => projectIds?.has(target.projectId)).map(target => {
            const item = { id: target.taskId, projectId: target.projectId, jira: target.jira,
              label: tasks.find(task => task.projectId === target.projectId && task.id === target.taskId)?.label ?? target.taskId };
            return [taskKey(item), item] as const;
          })).values()]
        : tasks.filter(item => matchesIssue(item.jira, jira));
      return <div key={id ?? JSON.stringify([jira?.instance, remoteId, row.day])} className="lw-record">
        <Row title={task?.label ?? jira?.issueKey ?? row.target?.taskId ?? "Запись без привязки"}
          detail={<><DateLabel date={row.day} /> · {sources[row.origin]}{project && ` · ${project.name}`}
            {row.seconds !== null && ` · ${duration(row.seconds)}`}</>}>
          <span className={row.needsReview ? "lw-badge lw-warning" : "lw-badge"}>
            {!row.target && row.state === "submitted" ? "Без привязки" : states[row.state]}
          </span>
        </Row>
        {canEdit && id && row.state === "draft" &&
          <button className="lw-primary" disabled={mutation.pending || (!!jira && jiraUnavailable(jira))}
            onClick={() => void post(id, "submit")}>Списать время</button>}
        {canEdit && id && row.state === "unknown" &&
          <button disabled={mutation.pending || jiraUnavailable(jira)}
            onClick={() => void post(id, "recover")}>Проверить списание в Jira</button>}
        {canEdit && assignable && availableTasks.length > 0 &&
          <AssignmentForm row={{ ...row, jira, remoteId }} tasks={availableTasks} {...{ projects, contracts, mutation }}
            assign={operations.assign} />}
        {canEdit && assignable && availableTasks.length === 0 && <small>Для этой записи нет доступной задачи с тем же ключом и экземпляром Jira.</small>}
      </div>;
    })}
  </Card>;
}

function ContractField({ ids, prompt = "Выберите договор" }: { ids: readonly string[]; prompt?: string }) {
  if (ids.length === 1) return null;
  return <label>Договор<select required name="contract" defaultValue="">
    <option value="">{prompt}</option>
    {ids.map(id => <option key={id} value={id}>{id}</option>)}
  </select></label>;
}

function DraftFields({ tasks, projects, time, mode }: {
  tasks: readonly TaskChoice[]; projects: readonly Project[]; time: TimeProps; mode: Mode;
}) {
  const [key, setKey] = useState("");
  const [start, setStart] = useState("");
  const [meetingId, setMeetingId] = useState("");
  const task = tasks.find(item => taskKey(item) === key);
  const localStart = new Date(start);
  const startedAt = mode === "meeting" ? time.meetings.find(item => item.id === meetingId)?.startedAt
    : mode === "manual" && Number.isFinite(localStart.getTime()) ? localStart.toISOString() : undefined;
  return <>
    {time.resolveTargets ? <label>Задача<select required name="task" onChange={event => setKey(event.currentTarget.value)}>
      <option value="">Выберите задачу</option>
      {[...new Map([...tasks.map(task => [task.id, task.label] as const),
        ...(time.draftTaskIds ?? []).map(id => [id, id] as const)])].map(([id, label]) =>
        <option key={id} value={id}>{label}</option>)}
    </select></label> : <TaskField tasks={tasks} projects={projects} change={setKey} />}
    {mode === "manual" && <>
      <label>Начало (местное время)<input name="startedAt" type="datetime-local" step="1" required
        onChange={event => setStart(event.currentTarget.value)} /></label>
      <label>Длительность, секунд<input name="seconds" type="number" min="1" max="31536000" step="1" required /></label>
    </>}
    {mode === "meeting" && <label>Встреча<select name="meetingId" required
      onChange={event => setMeetingId(event.currentTarget.value)}>
      <option value="">Выберите встречу</option>
      {time.meetings.map(meeting => <option key={meeting.id} value={meeting.id}>{meeting.title}</option>)}
    </select></label>}
    {time.resolveTargets ? key && (mode === "timerStart" || startedAt) &&
      <DatedTargets key={key} taskId={key} resolve={time.resolveTargets} startedAt={startedAt} projects={projects} />
      : task?.contractIds && <ContractField key={key} ids={task.contractIds} />}
  </>;
}

function DraftActions({ time, tasks, projects, canStart, refresh, setTimer }: {
  time: TimeProps;
  tasks: readonly TaskChoice[];
  projects: readonly Project[];
  canStart: boolean;
  refresh: () => void;
  setTimer: (timer: TimeProps["runningTimer"]) => void;
}) {
  const mutation = useMutation(refresh);
  const request = useRequestId();
  const [generations, setGenerations] = useState({ manual: 0, meeting: 0, timerStart: 0 });

  async function create(mode: Mode, data: FormData) {
    const saved = await mutation.run(async () => {
      const key = value(data, "task");
      const task = tasks.find(item => taskKey(item) === key);
      const projectId = time.resolveTargets ? value(data, "project") : task?.projectId;
      const taskId = time.resolveTargets ? key : task?.id;
      if (!taskId || !projectId) throw new Error("Выберите задачу и проект для списания.");
      const contractId = value(data, "contract");
      const base = { ...(contractId && { contractId }), projectId, taskId, comment: value(data, "comment") };
      if (mode === "manual") {
        const date = new Date(value(data, "startedAt"));
        if (!Number.isFinite(date.getTime())) throw new Error("Укажите дату и время начала.");
        const fields = { ...base, startedAt: date.toISOString(), seconds: Number(value(data, "seconds")) };
        const input = timeSchemas["time.manual"].input.safeParse({ ...fields, id: request.identify({ mode, ...fields }) });
        if (!input.success) throw new Error("Укажите длительность от секунды до 365 дней.");
        await time.operations.manual(input.data);
      } else if (mode === "meeting") {
        const meetingId = value(data, "meetingId");
        if (!time.meetings.some(meeting => meeting.id === meetingId)) throw new Error("Выберите завершённую встречу.");
        const fields = { ...base, meetingId };
        await time.operations.meeting({ ...fields, id: request.identify({ mode, ...fields }) });
      } else {
        const timer = await time.operations.timerStart({ ...base, id: request.identify({ mode, ...base }) });
        if (timer.state !== "running") throw new Error("Таймер уже завершён. Обновите период.");
        setTimer({ id: timer.id, startedAt: timer.startedAt });
      }
    }, mode === "timerStart" ? "Таймер запущен." : "Черновик добавлен.");
    if (saved) {
      request.clear();
      setGenerations(previous => ({ ...previous, [mode]: previous[mode] + 1 }));
    }
    return saved;
  }

  const modes = [
    { mode: "manual", summary: "Записать вручную", submit: "Добавить черновик" },
    { mode: "timerStart", summary: "Таймер", submit: "Запустить таймер", disabled: !canStart },
    { mode: "meeting", summary: "Встречи", submit: "Учесть встречу", disabled: !time.meetings.length },
  ] as const;

  const hasTasks = tasks.length > 0 || (projects.length > 0 && !!time.draftTaskIds?.length);
  return <Card title="Добавить время">
    <Feedback mutation={mutation} />
    {!hasTasks && <Empty>Выберите клиента и проект с доступной задачей.</Empty>}
    {hasTasks && modes.map(({ mode, summary, submit, ...options }) => <details key={mode}>
      <summary>{summary}</summary>
      {"disabled" in options && options.disabled
        ? <p>{mode === "meeting" ? "Завершённых встреч для списания нет." : "Таймер уже запущен."}</p>
        : <Form label={submit} pending={mutation.pending} submit={data => create(mode, data)}>
          <DraftFields key={generations[mode]} {...{ tasks, projects, time, mode }} />
          <label>Комментарий<input name="comment" maxLength={4000} /></label>
        </Form>}
    </details>)}
  </Card>;
}

function ActiveTimer({ timer, time, refresh, stopped }: {
  timer: NonNullable<TimeProps["runningTimer"]>;
  time: TimeProps;
  refresh: () => void;
  stopped: () => void;
}) {
  const [now, setNow] = useState(Date.now);
  const mutation = useMutation(refresh);
  useEffect(() => {
    const interval = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(interval);
  }, []);
  return <Card title="Активный таймер">
    <p>{duration(Math.max(0, Math.floor((now - Date.parse(timer.startedAt)) / 1000)))}</p>
    <Feedback mutation={mutation} />
    {time.canEdit && <button className="lw-primary" disabled={mutation.pending} onClick={() => void mutation.run(async () => {
      await time.operations.timerStop({ id: timer.id });
      stopped();
    }, "Таймер остановлен.")}>Остановить таймер</button>}
  </Card>;
}

function noticeText({ clientName, instance, kind, reason }: JiraNotice) {
  if (kind === "failing") return `${clientName}: Jira не отвечает (${instance}): ${reason}. Данные могут быть неполными.`;
  const detail = reason === "Jira не подключена" ? "нет подключения" : reason;
  return `${clientName}: Jira не подключена (${instance}: ${detail}). Настройте подключение в карточке клиента на экране «Клиенты».`;
}

export function Time({ time, projects, contracts, projectIds, allowAssignments }: {
  time: TimeProps;
  projects: readonly Project[];
  contracts: readonly Contract[];
  projectIds?: ReadonlySet<string>;
  allowAssignments: boolean;
}) {
  const [view, setView] = useState<"today" | "month">("today");
  const [month, setMonth] = useState("");
  const [revision, setRevision] = useState(0);
  const [timer, setTimer] = useState<TimeProps["runningTimer"]>();
  const [stoppedId, setStoppedId] = useState<string>();
  const [load, setLoad] = useState<Load>({ state: "loading" });
  const calendar = time.operations.calendar;
  const refresh = () => setRevision(previous => previous + 1);

  useEffect(() => {
    let current = true;
    const input = view === "month" && month ? { view, anchor: `${month}-01` } : { view };
    void Promise.resolve().then(() => calendar(input)).then(
      result => { if (current) setLoad({ state: "ready", calendar: result }); },
      error => { if (current) setLoad({ state: "error", message: describeIssue(error) }); },
    );
    return () => { current = false; };
  }, [calendar, view, month, revision]);

  const result = load.state === "ready" ? load.calendar : undefined;
  const rows = result?.entries.filter(row => !projectIds || (row.target && projectIds.has(row.target.projectId)) ||
    row.assignmentTargets?.some(target => projectIds.has(target.projectId))) ?? [];
  const localRows = rows.filter(row => row.origin === "ledger");
  const externalRows = rows.filter(row => row.origin !== "ledger" && !row.needsReview);
  const reviewRows = rows.filter(row => row.origin !== "ledger" && row.needsReview);
  const tasks = allowAssignments ? [...new Map(time.tasks.filter(task => projectIds?.has(task.projectId))
    .map(task => [taskKey(task), task])).values()] : [];
  const active = rows.find(row => row.state === "running" && row.localId && row.startedAt);
  const loadedTimer = active?.localId && active.startedAt ? { id: active.localId, startedAt: active.startedAt } : undefined;
  const running = [timer, time.runningTimer, loadedTimer].find(item => item && item.id !== stoppedId);

  return <div className="lw-stack">
    <div className="lw-actions" role="group" aria-label="Период учёта">
      <button aria-pressed={view === "today"} onClick={() => { if (view !== "today") { setLoad({ state: "loading" }); setView("today"); } }}>Сегодня</button>
      <button aria-pressed={view === "month"} onClick={() => { if (view !== "month") { setLoad({ state: "loading" }); setView("month"); } }}>Месяц</button>
      {view === "month" && <label>Выбрать месяц<input type="month" value={month} onChange={event => {
        const selected = event.target.value;
        if (selected !== month && (!selected || /^\d{4}-(0[1-9]|1[0-2])$/.test(selected))) {
          setLoad({ state: "loading" });
          setMonth(selected);
        }
      }} /></label>}
      <button onClick={refresh}>Обновить время</button>
    </div>
    {!time.canEdit && <p>Доступен просмотр времени.</p>}
    {time.jiraNotices?.length
      ? <div className="lw-notice" role="alert"><ul className="lw-jira-notices">
        {time.jiraNotices.map(notice => <li key={notice.instance}>{noticeText(notice)}</li>)}
      </ul></div>
      : time.jiraUnavailable && <p className="lw-notice" role="alert">Jira недоступна. Данные могут быть неполными.</p>}
    {running && <ActiveTimer key={running.id} timer={running} time={time} refresh={refresh} stopped={() => {
      setStoppedId(running.id);
      setTimer(undefined);
    }} />}
    {load.state === "loading" && <p role="status">Загружается время…</p>}
    {load.state === "error" && <p className="lw-notice" role="alert">{load.message}</p>}
    {result && <Card title="Учтённое время" badge={<span className="lw-badge">{duration(
      projectIds ? summarizeCalendar(result, rows).totalSeconds : result.totalSeconds)}</span>}>
      <p><DateLabel date={result.from} />{result.through !== result.from && <> — <DateLabel date={result.through} /></>}</p>
      {!result.readyToClose && <p>Период требует проверки перед закрытием.</p>}
    </Card>}
    <div className="lw-grid">
      <div className="lw-stack">
        {result && <>
          <RecordList title="Записи Ledger" rows={localRows} {...{ time, tasks, projects, contracts, projectIds, refresh }} />
          <RecordList title="Внешние записи" rows={externalRows} {...{ time, tasks, projects, contracts, projectIds, refresh }} />
          <RecordList title="Неразобранные записи" rows={reviewRows} {...{ time, tasks, projects, contracts, projectIds, refresh }} />
        </>}
      </div>
      {time.canEdit && <DraftActions key={JSON.stringify([...projectIds ?? []])} time={time} tasks={tasks}
        projects={projects.filter(item => projectIds?.has(item.id))} canStart={!running} refresh={refresh} setTimer={setTimer} />}
    </div>
  </div>;
}
