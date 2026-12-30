// Вкладка «Задача» (P4-06): разделы выбранной задачи в порядке прототипа design/imperium-workspace.
import { s1T } from "../s1/text.ts";
import { useEffect, useRef, useSyncExternalStore, type ReactNode } from "react";
import { useConfirmFree } from "../owner/confirm-mode.ts";
import { formatDate } from "../i18n/format.ts";
import type { StepPort } from "../ports.ts";
import { stepsOf } from "../s1/step-commands.ts";
import { ExecutorThreadContext } from "../s1/previous-thread.tsx";
import { StepPanel } from "../s1/step-panel.tsx";
import { timeZoneOf, useUiValue, type UiStore } from "../state/view-state.ts";
import { AttemptHistory } from "./attempt-history.tsx";
import { eventList, type Look } from "./events-tab.tsx";
import type { AttentionItem, ReportRow, RightPanePort, SectionRow, TaskDetails, UseExecutorThread } from "./ports.ts";
import { questionText, readOnlyAnswer } from "./question.tsx";
import { readingBody, rightT, stateText, TabFrame, useReading, useReadKey, type RightTranslator } from "./tab-frame.tsx";

function rows(t: RightTranslator, list: readonly SectionRow[] | null): ReactNode {
  if (list === null) return <p data-part="meta">{t("right.noData")}</p>;
  if (list.length === 0) return <p data-part="meta">{t("right.empty")}</p>;
  return (
    <ul>
      {list.map((row) => (
        <li key={row.id}>
          {row.title}
          {row.note === null ? null : <span data-part="meta">{row.note}</span>}
        </li>
      ))}
    </ul>
  );
}

function section(name: string, title: string, count: number | undefined, open: boolean, body: ReactNode): ReactNode {
  return (
    <details key={name} data-section={name} open={open}>
      <summary>
        {title}
        {count === undefined ? null : <span data-part="count">{count}</span>}
      </summary>
      <div data-part="section-body">{body}</div>
    </details>
  );
}

/** «Нет данных», «Пусто» or the rows — the same words for every section. */
function listOf<T>(t: RightTranslator, list: readonly T[] | null, item: (row: T) => ReactNode): ReactNode {
  if (list === null) return <p data-part="meta">{t("right.noData")}</p>;
  if (list.length === 0) return <p data-part="meta">{t("right.empty")}</p>;
  return <ul>{list.map(item)}</ul>;
}

/** A question of the task. Without a `resolve` of the port there is nothing to press, and it is said why. */
const question = (t: RightTranslator, readOnly: boolean, unasked: boolean) => (item: AttentionItem): ReactNode => (
  <li key={item.id}>
    {item.reconcile?.advisory === true && !unasked ? <span data-part="badge">{t("right.queue.advisory")}</span> : null}
    <p data-part="question">{questionText(t, item)}</p>
    {readOnly ? readOnlyAnswer(t, item) : null}
  </li>
);

/** A cut queue never reads «Пусто»: the question of this task may be beyond the cut. */
function questions(t: RightTranslator, task: TaskDetails, readOnly: boolean, unasked: boolean): ReactNode {
  if (task.questionsError !== undefined) return <p role="alert">{t("right.read.projection_invalid")}</p>;
  if (!task.questionsCut) return listOf(t, task.questions, question(t, readOnly, unasked));
  return (
    <>
      {task.questions === null || task.questions.length === 0 ? null : <ul>{task.questions.map(question(t, readOnly, unasked))}</ul>}
      <p data-part="truncated">{t("right.questions.truncated")}</p>
    </>
  );
}

/** A claim of the executor: its words, never a verdict. */
const report = ({ t, timeZone }: Look) => (row: ReportRow): ReactNode => (
  <li key={row.id}>
    {row.corrupt ? t("right.report.corrupt") : (row.summary ?? t("right.report.noText"))}
    <span data-part="meta">
      {[
        row.previous === true ? s1T("s1.claim.previousMark") : null,
        t("status.evidenceLevel.claimed" as never),
        row.executor === null ? null : t("right.report.executor", { id: row.executor }),
        formatDate(row.at, timeZone),
      ].filter((part) => part !== null).join(" · ")}
    </span>
  </li>
);

function sections(look: Look, task: TaskDetails, readOnly: boolean, useThread: UseExecutorThread | undefined, unasked: boolean, compact: boolean): ReactNode {
  const { t } = look;
  const show = (...args: Parameters<typeof section>) => compact && args[2] === 0 ? null : section(...args);
  const reports = show("reports", t("right.section.reports"), task.reports?.length, true, listOf(t, task.reports, report(look)));
  const listed = (name: "checks" | "requirements" | "context" | "artifacts", open = false) =>
    show(name, t(`right.section.${name}`), task[name]?.length, open, rows(t, task[name]));
  return (
    <>
      {task.corrupt === 0 ? null : <p data-part="corrupt">{t("right.corrupt", { count: task.corrupt })}</p>}
      {task.truncated ? <p data-part="truncated">{t("right.truncated")}</p> : null}
      {compact && reports}
      {show("attempts", t("right.section.attempt"), task.attempts.length, true, <AttemptHistory compact={compact} t={t} attempts={task.attempts} useThread={useThread} />)}
      {show("questions", t("right.section.questions"), task.questionsCut ? undefined : task.questions?.length, true, questions(t, task, readOnly, unasked))}
      {!compact && reports}
      {listed("checks", true)}
      {compact && task.history?.rows.length === 0 ? null : history(look, task)}
      {listed("requirements")}
      {listed("context")}
      {listed("artifacts")}
    </>
  );
}

function history(look: Look, task: TaskDetails): ReactNode {
  const { t } = look;
  const body = task.history === null ? <p data-part="meta">{t("right.noData")}</p> : eventList(look, task.history, <p data-part="meta">{t("right.empty")}</p>);
  return section("history", t("right.section.history"), task.history?.rows.length, false, body);
}

export function TaskTab({ store, port, steps, useThread, compact = false, t = rightT }: {
  readonly compact?: boolean;
  readonly store: UiStore;
  readonly port?: RightPanePort | undefined;
  /** The step and the criteria of the task (P4-14). */
  readonly steps?: StepPort | undefined;
  /** BB's side of the executor's thread (T1553). */
  readonly useThread?: UseExecutorThread | undefined;
  readonly t?: RightTranslator;
}) {
  const unasked = useConfirmFree();
  const taskId = useUiValue(store, (s) => s.selectedTaskId);
  const { key } = useReadKey(store);
  const timeZone = useUiValue(store, (s) => timeZoneOf(s.view));
  const read = port === undefined || taskId === null ? undefined : () => port.task(taskId);
  const reading = useReading(JSON.stringify([key, taskId]), port, read, taskId ?? "");
  // A step changes what the sections show: they are read again, keeping what is on screen.
  const commands = stepsOf(steps);
  const answeredNow = () => commands.state().answered;
  const answered = useSyncExternalStore(commands.subscribe, answeredNow, answeredNow);
  const seen = useRef(answered);
  useEffect(() => {
    if (seen.current === answered) return;
    seen.current = answered;
    reading.reread();
  }, [answered]); // eslint-disable-line react-hooks/exhaustive-deps
  const task = reading.answer !== undefined && "value" in reading.answer ? reading.answer.value : undefined;
  const body = (): ReactNode => {
    if (port === undefined) return stateText(t("right.unconnected"));
    if (taskId === null) return stateText(t("right.task.none"));
    return readingBody(t, reading, (value) => sections({ t, timeZone }, value, port.resolve === undefined, useThread, unasked, compact));
  };
  // The step does not wait for the sections and keeps its place when they come: an open form is not lost.
  return (
    <TabFrame name="task">
      {task === undefined ? null : (
        <div>
          {compact ? null : <p data-part="meta">{task.taskId}</p>}
          <h3>{task.title}</h3>
        </div>
      )}
      {steps === undefined ? null : <ExecutorThreadContext value={useThread}><StepPanel compact={compact} store={store} port={steps} /></ExecutorThreadContext>}
      {body()}
    </TabFrame>
  );
}
