import { useEffect, useId, useState, type FormEvent } from "react";
import { timeSchemas } from "../../core/time/contract.ts";
import { Button } from "../kit/button.tsx";
import { DateField } from "../kit/date-field.tsx";
import { Field, FieldGrid } from "../kit/field.tsx";
import { DatedTargets } from "./dated-targets.tsx";
import { Card, Feedback, useMutation, useRequestId, value } from "./primitives.tsx";
import { hoursMinutes } from "./time-format.ts";
import { TaskField, taskKey, type Project } from "./time-entries.tsx";
import type { TaskChoice, WorkScreensProps } from "./types.ts";

type TimeProps = WorkScreensProps["time"];

function ContractField({ ids }: { ids: readonly string[] }) {
  if (ids.length === 1) return null;
  return <Field label="Договор">{control => <select {...control} required name="contract" defaultValue="">
    <option value="">Выберите договор</option>
    {ids.map(id => <option key={id} value={id}>{id}</option>)}
  </select>}</Field>;
}

/** `чч:мм` on the chosen day in the browser's zone; undefined when either part is not valid. */
function startOf(day: string, clock: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(clock)) return undefined;
  const date = new Date(`${day}T${clock}`);
  return Number.isFinite(date.getTime()) ? date.toISOString() : undefined;
}

/**
 * Manual time and the timer from one form: a task from the suggestions or typed as a key, the day, the start,
 * minutes and a comment. «Запустить таймер» needs only the task.
 */
export function AddTime({ time, tasks, projects, canStart, refresh, setTimer, close }: {
  time: TimeProps;
  tasks: readonly TaskChoice[];
  projects: readonly Project[];
  canStart: boolean;
  refresh: () => void;
  setTimer: (timer: TimeProps["runningTimer"]) => void;
  close: () => void;
}) {
  const mutation = useMutation(refresh);
  const request = useRequestId();
  const suggestions = useId();
  const [generation, setGeneration] = useState(0);
  const [key, setKey] = useState("");
  const [day, setDay] = useState("");
  const [clock, setClock] = useState("09:00");
  const startedAt = day ? startOf(day, clock) : undefined;
  const task = tasks.find(item => taskKey(item) === key);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const mode = (event.nativeEvent as SubmitEvent).submitter?.getAttribute("value") === "timer" ? "timer" : "manual";
    const data = new FormData(event.currentTarget);
    const saved = await mutation.run(async () => {
      const typed = value(data, "task");
      const chosen = tasks.find(item => taskKey(item) === typed);
      const projectId = time.resolveTargets ? value(data, "project") : chosen?.projectId;
      const taskId = time.resolveTargets ? typed : chosen?.id;
      if (!taskId || !projectId) throw new Error("Выберите задачу и проект для списания.");
      const contractId = value(data, "contract");
      const base = { ...(contractId && { contractId }), projectId, taskId, comment: value(data, "comment") };
      if (mode === "manual") {
        const start = startOf(value(data, "day"), value(data, "start"));
        if (!start) throw new Error("Укажите дату и время начала в формате чч:мм.");
        const minutes = Number(value(data, "minutes"));
        const fields = { ...base, startedAt: start, seconds: minutes * 60 };
        const input = timeSchemas["time.manual"].input.safeParse({ ...fields, id: request.identify({ mode, ...fields }) });
        if (!Number.isInteger(minutes) || !input.success) throw new Error("Укажите длительность от 1 минуты до 365 дней.");
        await time.operations.manual(input.data);
      } else {
        const timer = await time.operations.timerStart({ ...base, id: request.identify({ mode, ...base }) });
        if (timer.state !== "running") throw new Error("Таймер уже завершён. Обновите период.");
        setTimer({ id: timer.id, startedAt: timer.startedAt });
      }
    }, mode === "timer" ? "Таймер запущен." : "Черновик добавлен.");
    if (saved) {
      request.clear();
      setGeneration(previous => previous + 1);
      // The form is rebuilt empty, so the day and start that picked projects go with it.
      setKey("");
      setDay("");
      setClock("09:00");
    }
  }

  const hasTasks = tasks.length > 0 || (projects.length > 0 && !!time.resolveTargets);
  return <Card title="Добавить время">
    <Feedback mutation={mutation} />
    {!hasTasks ? <p>Выберите клиента и проект с доступной задачей.</p>
      : <form key={generation} onSubmit={event => void submit(event)} aria-label="Добавить время">
        <fieldset disabled={mutation.pending}>
          <FieldGrid>
            {time.resolveTargets
              ? <Field label="Задача" hint="Ключ Jira или идентификатор локальной задачи" wide>{control =>
                <input {...control} name="task" required maxLength={200} list={suggestions} autoComplete="off"
                  onChange={event => setKey(event.currentTarget.value.trim())} />}</Field>
              : <TaskField tasks={tasks} projects={projects} change={setKey} />}
            {time.resolveTargets && <datalist id={suggestions}>
              {[...new Map(tasks.map(item => [item.id, item.label]))].map(([id, label]) => <option key={id} value={id}>{label}</option>)}
            </datalist>}
            <Field label="Дата">{control => <DateField {...control} name="day" onChange={next => setDay(next ?? "")} />}</Field>
            <Field label="Начало, чч:мм">{control => <input {...control} name="start" inputMode="numeric" maxLength={5}
              defaultValue="09:00" pattern="([01][0-9]|2[0-3]):[0-5][0-9]" onChange={event => setClock(event.currentTarget.value)} />}</Field>
            <Field label="Длительность, минут">{control => <input {...control} name="minutes" type="number" min="1" max="525600" step="1" />}</Field>
            {time.resolveTargets
              ? key && <DatedTargets key={key} taskId={key} resolve={time.resolveTargets} startedAt={startedAt} projects={projects} />
              : task?.contractIds && <ContractField key={key} ids={task.contractIds} />}
            <Field label="Комментарий" wide>{control => <input {...control} name="comment" maxLength={4000} />}</Field>
          </FieldGrid>
          <div className="lw-actions">
            <Button rank="primary" type="submit" value="manual">Добавить черновик</Button>
            <Button type="submit" value="timer" disabled={!canStart}>Запустить таймер</Button>
            <Button rank="quiet" onClick={close}>Закрыть</Button>
          </div>
        </fieldset>
      </form>}
  </Card>;
}

export function ActiveTimer({ timer, time, refresh, stopped }: {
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
    <p>{hoursMinutes(Math.max(0, Math.floor((now - Date.parse(timer.startedAt)) / 1000)))}</p>
    <Feedback mutation={mutation} />
    {time.canEdit && <Button rank="primary" disabled={mutation.pending} onClick={() => void mutation.run(async () => {
      await time.operations.timerStop({ id: timer.id });
      stopped();
    }, "Таймер остановлен.")}>Остановить таймер</Button>}
  </Card>;
}
