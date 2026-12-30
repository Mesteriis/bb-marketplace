// T1574: что видно о треде текущей попытки помимо команд Империуму — идёт ли его ход и ждёт ли он ответа. Записанное
// состояние попытки не меняется: чтения доски и задачи называют действующее.
import type { SqlReader } from "../../storage/sql-port.ts";
import type { ManualAttention } from "../../storage/reminders.ts";

export type WaitingKind = "approval" | "question" | "form";
export type WaitingSubject = "command" | "file_change" | "permission" | "plan" | "tool";

export interface Waiting {
  readonly count: number;
  /** `kind`, `subject`, `reason` — самого раннего из неотвеченных вопросов. */
  readonly kind: WaitingKind;
  readonly subject?: WaitingSubject;
  /** Данные из вопроса: одна короткая очищенная строка. */
  readonly reason?: string;
}

export interface ExecutorSeen {
  readonly working: boolean;
  readonly waiting?: Waiting;
  readonly attention?: ManualAttention;
}

export interface ExecutorThread {
  readonly taskId: string;
  readonly attemptId: string;
  readonly threadId: string;
}

/** Состояния, в которых тред ещё может работать и спрашивать. */
const ASKING: ReadonlySet<string> = new Set(["dispatching", "running", "awaiting_input"]);

/** Вопрос важнее хода; ход сам по себе — уже первое действие исполнителя. */
export function effectiveAttempt<S extends string>(stored: S, seen: ExecutorSeen | undefined): { executionState: S; waiting?: Waiting; attention?: ManualAttention } {
  if (seen === undefined || !ASKING.has(stored)) return { executionState: stored };
  if (seen.waiting !== undefined) return { executionState: "awaiting_input" as S, waiting: seen.waiting };
  if (!seen.working && seen.attention !== undefined) return { executionState: stored, attention: seen.attention };
  return { executionState: stored === "dispatching" && seen.working ? ("running" as S) : stored };
}

const CURRENT = `SELECT t.id AS taskId, a.id AS attemptId, a.thread_id AS threadId FROM task t
  JOIN execution_attempt a ON a.id = t.current_attempt_id
  WHERE a.thread_node_id = ? AND a.thread_id IS NOT NULL AND a.execution_state IN ('dispatching', 'running', 'awaiting_input')`;

/** Только треды текущих попыток этого узла: прочие Империум не опрашивает. */
export const currentThreads = (reader: SqlReader, nodeId: string): ExecutorThread[] => reader.all<ExecutorThread>(CURRENT, [nodeId]);

export const currentThreadOfTask = (reader: SqlReader, nodeId: string, taskId: string): ExecutorThread[] =>
  reader.all<ExecutorThread>(`${CURRENT} AND t.id = ?`, [nodeId, taskId]);

export const currentThreadById = (reader: SqlReader, nodeId: string, threadId: string): ExecutorThread | undefined =>
  reader.get<ExecutorThread>(`${CURRENT} AND a.thread_id = ?`, [nodeId, threadId]);
