// P4-06b: порт правой панели поверх RPC панели — `view.task`, `view.journal` (P4-13) и `view.attention` (P4-14). Только
// чтения: решений по вопросам в срезе S1 нет, обзора тоже, поэтому их в порте нет. Ответ не той формы — отказ чтения
// (`core/application/view/panel-replies.ts`): пустым или неполным он не показывается.
import { attentionReply, journalReply, taskReply, type JournalReply, type TaskReply } from "../../core/application/view/panel-replies.ts";
import { ReadRefusal, type AttemptRow, type AttentionPage, type EventPage, type EventRow, type RightPanePort, type SectionRow, type TaskDetails } from "../right-pane/ports.ts";
import { labelOf, rightT } from "../right-pane/tab-frame.tsx";
import { s1T } from "../s1/text.ts";
import { ownDiagnostics } from "./diagnostics.ts";
import { answered, type PanelRpc } from "./panel-rpc.ts";

interface Envelope {
  readonly ok: boolean;
  readonly value?: unknown;
  readonly code?: unknown;
}

/** Всё, что порт знает о схеме ответа: сам zod интерфейсу не разрешён. */
interface Schema<V> {
  safeParse(value: unknown): { readonly success: true; readonly data: V } | { readonly success: false };
}

/** Значение ответа по схеме, разобранное `map`; нет ответа, отказ и чужая форма — `ReadRefusal`. */
async function read<V, T>(rpc: PanelRpc, method: string, input: unknown, schema: Schema<V>, map: (value: V) => T): Promise<T> {
  let reply: Envelope;
  try {
    reply = await answered<Envelope>(rpc, method, input);
  } catch {
    throw new ReadRefusal("no_reply");
  }
  if (!reply.ok) throw new ReadRefusal(typeof reply.code === "string" ? reply.code : "bad_reply");
  const value = schema.safeParse(reply.value);
  if (!value.success) throw new ReadRefusal("bad_reply");
  return map(value.data);
}

type JournalRow = JournalReply["rows"][number];
type AttemptView = TaskReply["attempts"][number];
type CheckView = TaskReply["checks"][number];

const eventOf = (row: JournalRow): EventRow => ({
  seq: row.no, originNodeId: row.originNodeId, clustered: false, actor: row.actor ?? { kind: "unknown", id: "" },
  action: row.action, reason: row.reason, sourceTs: row.sourceTs, receivedTs: row.receivedTs, confidence: row.confidence,
  ...(row.ownerLevel === undefined ? {} : { ownerLevel: row.ownerLevel }),
});

const pageOf = (page: JournalReply): EventPage => ({
  rows: page.rows.map(eventOf),
  corrupt: page.rows.filter((row) => row.corrupt).length + page.corruptRows,
  more: page.nextBefore !== null,
});

/** Имя известно только у текущей попытки и только по принятому назначению: чтение не говорит, кто вёл прежние. */
function assigneeOf(attempt: AttemptView, assignment: TaskReply["assignment"]): AttemptRow["assignee"] {
  const taken = assignment !== null && ["accepted", "active", "completed"].includes(assignment.state);
  if (!attempt.current || !taken || assignment.profileId === null || assignment.profileName === null) return "unknown";
  return { profileId: assignment.profileId, name: assignment.profileName };
}

const attemptOf = (assignment: TaskReply["assignment"]) => (attempt: AttemptView): AttemptRow => ({
  attemptId: attempt.attemptId,
  attemptNo: attempt.attemptNo,
  ...(attempt.roleVersion === undefined ? {} : { roleVersion: attempt.roleVersion }),
  ...(attempt.roleObservation === undefined ? {} : { roleObservation: attempt.roleObservation }),
  executionState: attempt.executionState,
  ...(attempt.executionState === "stopped" && attempt.stopProven !== true ? { stopUnproven: true } : {}),
  ...(attempt.withdrawn === true ? { withdrawn: true } : {}),
  assignee: assigneeOf(attempt, assignment),
  nodeId: attempt.nodeId,
  hostId: attempt.hostId,
  replaced: false,
  threadRef: attempt.threadRef === null ? null : { nodeId: attempt.threadRef.nodeId ?? attempt.nodeId, threadId: attempt.threadRef.threadId },
});

const ownThreadOn = (node: string | null) => (attempt: AttemptRow): AttemptRow =>
  attempt.threadRef !== null && attempt.threadRef.nodeId === node ? { ...attempt, ownThread: true } : attempt;

const word = (key: string, value: string): string => labelOf(`${key}.${value}`) ?? value;

function checkOf(check: CheckView): SectionRow {
  const note = [
    word("right.applicability", check.applicability),
    check.command === null ? null : rightT("right.check.command", { command: check.command }),
    check.executor === null ? null : rightT("right.report.executor", { id: check.executor }),
    check.previousAttempt === true ? s1T("s1.claim.previousMark") : null,
  ].filter((part) => part !== null).join(" · ");
  return { id: check.evidenceId, title: `${word("status.evidenceResult", check.result)} — ${word("status.evidenceLevel", check.level)}`, note };
}

function taskOf(value: TaskReply): { readonly projectId: string; readonly task: Omit<TaskDetails, "questions" | "questionsCut"> } {
  const history = pageOf(value.events);
  const reports = value.reports.map((report) => ({
    id: report.evidenceId, summary: report.summary, result: report.result, executor: report.executor, at: report.at, corrupt: report.corrupt,
    ...(report.previousAttempt === true ? { previous: true as const } : {}),
  }));
  return {
    projectId: value.task.projectId,
    task: {
      taskId: value.task.id,
      rev: value.task.rev,
      title: value.task.title,
      attempts: value.attempts.map(attemptOf(value.assignment)),
      reports,
      requirements: value.requirements.map((requirement) => ({
        id: requirement.id,
        title: `${requirement.code} — ${requirement.text}`,
        note: requirement.status === "withdrawn" ? rightT("right.requirement.withdrawn") : null,
      })),
      context: null,
      history,
      checks: value.checks.map(checkOf),
      artifacts: null,
      corrupt: history.corrupt + reports.filter((report) => report.corrupt).length,
      truncated: [value.totals.attempts, value.totals.criteria, value.totals.reports, value.totals.checks].some((total) => total.truncated),
    },
  };
}

export function rightPanePort(rpc: PanelRpc): RightPanePort {
  const queue = (projectId: string) =>
    read(rpc, "view.attention", { projectId }, attentionReply, ({ items, truncated }): AttentionPage => ({ items, more: truncated }));
  return {
    async task(taskId) {
      const { projectId, task: view } = await read(rpc, "view.task", { taskId }, taskReply(taskId), taskOf);
      // Свой узел нужен только кнопке треда; не прочитан — кнопки нет, задача показывается (D1193).
      const node = view.attempts.some((attempt) => attempt.threadRef !== null) ? await ownDiagnostics(rpc).node().catch(() => null) : null;
      const task = { ...view, attempts: view.attempts.map(ownThreadOn(node)) };
      // Задача показывается и без очереди. Испорченная очередь получает свою причину в разделе вопросов.
      const found = await queue(projectId).catch((error: unknown) =>
        error instanceof ReadRefusal && error.code === "projection_invalid" ? "projection_invalid" as const : null);
      if (found === null) return { ...task, questions: null, questionsCut: false };
      if (found === "projection_invalid") return { ...task, questions: null, questionsCut: false, questionsError: found };
      return { ...task, questions: found.items.filter((item) => item.blockedTaskIds.includes(taskId)), questionsCut: found.more };
    },
    // Очередь — всего проекта (P4-06): вопрос по другой задаче не прячется, и «нет решений» означает именно это.
    async attention(projectId): Promise<AttentionPage> {
      if (projectId === null) throw new ReadRefusal("no_project");
      return queue(projectId);
    },
    async events(projectId) {
      if (projectId === null) throw new ReadRefusal("no_project");
      return read(rpc, "view.journal", { projectId }, journalReply, pageOf);
    },
  };
}
