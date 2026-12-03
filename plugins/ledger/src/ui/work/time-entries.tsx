import { useState } from "react";
import { matchesIssue } from "../../core/time/calendar.ts";
import type { CalendarEntry } from "../../core/time/contract.ts";
import type { RegistryRecord } from "../../core/registry/model.ts";
import { DataTable, type TableGroup, type TableRow } from "../kit/data-table.tsx";
import { formatDay } from "../kit/dates.ts";
import { EmptyState } from "../kit/empty-state.tsx";
import { Feedback, Form, useMutation, value } from "./primitives.tsx";
import { hoursMinutes } from "./time-format.ts";
import type { TaskChoice, WorkScreensProps } from "./types.ts";

type TimeProps = WorkScreensProps["time"];
type Contract = Extract<RegistryRecord, { kind: "contract" }>;
export type Project = Extract<RegistryRecord, { kind: "project" }>;

const origins = { ledger: "Ledger", jira: "Jira", mactower: "MacTower" };
const states = { draft: "Черновик", running: "Таймер идёт", submitted: "Списано", unknown: "Требует сверки" };

export function taskKey(task: Pick<TaskChoice, "projectId" | "id">) {
  return JSON.stringify([task.projectId, task.id]);
}

export function TaskField({ tasks, projects, change }: {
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
  return <Form label="Сохранить привязку" pending={mutation.pending} submit={data => mutation.run(async () => {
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
  </Form>;
}

function rowId(row: CalendarEntry) {
  return row.localId ?? JSON.stringify([row.jira?.instance, row.remoteId, row.day]);
}

/** One table for the month: records waiting for review first, then the days, newest first. */
export function TimeEntries({ rows, time, tasks, projects, contracts, projectIds, meetingEntries, refresh }: {
  rows: readonly CalendarEntry[];
  time: TimeProps;
  tasks: readonly TaskChoice[];
  projects: readonly Project[];
  contracts: readonly Contract[];
  projectIds?: ReadonlySet<string>;
  /** Ledger records written from the meeting queue, shown with the «встреча» source. */
  meetingEntries: ReadonlySet<string>;
  refresh: () => void;
}) {
  const mutation = useMutation(refresh);
  const [assigning, setAssigning] = useState<string>();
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

  function toRow(row: CalendarEntry): TableRow {
    const id = row.localId;
    const jira = row.jira;
    const remoteId = row.remoteId;
    const task = time.tasks.find(item => item.id === row.target?.taskId && item.projectId === row.target.projectId);
    const project = projects.find(item => item.id === row.target?.projectId);
    const assignable = row.needsReview && !row.target && !id && jira && remoteId && row.state === "submitted";
    const availableTasks = !assignable ? [] : row.assignmentTargets
      ? [...new Map(row.assignmentTargets.filter(target => projectIds?.has(target.projectId)).map(target => {
          const item = { id: target.taskId, projectId: target.projectId, jira: target.jira,
            label: tasks.find(choice => choice.projectId === target.projectId && choice.id === target.taskId)?.label ?? target.taskId };
          return [taskKey(item), item] as const;
        })).values()]
      : tasks.filter(item => matchesIssue(item.jira, jira));
    const key = rowId(row);
    const action = !canEdit ? null
      : id && row.state === "draft" ? <button type="button" className="ledger-row-action"
        disabled={mutation.pending || (!!jira && jiraUnavailable(jira))} onClick={() => void post(id, "submit")}>Списать время</button>
      : id && row.state === "unknown" ? <button type="button" className="ledger-row-action"
        disabled={mutation.pending || jiraUnavailable(jira)} onClick={() => void post(id, "recover")}>Проверить списание в Jira</button>
      : assignable && availableTasks.length > 0 ? <button type="button" className="ledger-row-action" aria-expanded={assigning === key}
        onClick={() => setAssigning(current => current === key ? undefined : key)}>Привязать запись</button>
      : assignable ? <small>Для этой записи нет доступной задачи с тем же ключом и экземпляром Jira.</small> : null;
    return {
      id: key,
      cells: {
        day: formatDay(row.day),
        task: task?.label ?? jira?.issueKey ?? row.target?.taskId ?? "Запись без привязки",
        project: project?.name ?? "—",
        duration: row.seconds === null ? "—" : hoursMinutes(row.seconds),
        source: id && meetingEntries.has(id) ? "Встреча" : origins[row.origin],
        state: <span className={row.needsReview ? "lw-badge lw-warning" : "lw-badge"}>
          {!row.target && row.state === "submitted" ? "Без привязки" : states[row.state]}</span>,
        action: action && <span className="ledger-cell-actions">{action}</span>,
      },
      detail: assignable && assigning === key && availableTasks.length > 0 && jira && remoteId
        ? <AssignmentForm row={{ ...row, jira, remoteId }} tasks={availableTasks} {...{ projects, contracts, mutation }}
          assign={operations.assign} /> : undefined,
    };
  }

  const review = rows.filter(row => row.needsReview);
  const days = [...new Set(rows.filter(row => !row.needsReview).map(row => row.day))].sort().reverse();
  const groups: TableGroup[] = [
    ...(review.length ? [{ id: "review", label: "На проверке", rows: review.map(toRow) }] : []),
    ...days.map(day => ({ id: day, label: formatDay(day), rows: rows.filter(row => !row.needsReview && row.day === day).map(toRow) })),
  ];
  return <div className="lw-stack">
    <Feedback mutation={mutation} />
    {rows.length
      ? <DataTable label="Записи времени за месяц" groups={groups} columns={[
        { key: "day", label: "День" }, { key: "task", label: "Задача" }, { key: "project", label: "Проект" },
        { key: "duration", label: "Длительность", align: "end" }, { key: "source", label: "Источник" },
        { key: "state", label: "Состояние" }, { key: "action", label: "Действие", align: "end" },
      ]} />
      : <EmptyState>За выбранный месяц записей нет.</EmptyState>}
  </div>;
}
