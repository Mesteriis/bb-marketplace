// Local-task operations for the agent. Jira boards and tasks are never touched:
// the agent records "found a bug" / "postponed" items on a local board only.
import { DomainError } from "./errors.ts";
import { createTask, moveLocalTask, updateTask, type BoardDeps } from "./board.ts";
import { type Column, type Task, type TaskCreateInput, type TaskMoveInput, type TaskUpdateInput } from "./model.ts";

/** A column id, or a column name compared without case; an ambiguous name is refused. */
function resolveColumn(columns: Column[], reference: string): Column {
  const byId = columns.find((column) => column.id === reference);
  if (byId !== undefined) return byId;
  const wanted = reference.trim().toLowerCase();
  const byName = columns.filter((column) => column.name.toLowerCase() === wanted);
  if (byName.length === 1) return byName[0]!;
  throw new DomainError("invalid", byName.length === 0 ? "Unknown status column" : "Several columns have that name; use the column id");
}

export function agentCreateTask(input: TaskCreateInput, deps: BoardDeps): Task {
  const board = deps.store.getBoard(input.boardId);
  if (board === null) throw new DomainError("not_found", "Board not found");
  if (board.connectionId !== null) throw new DomainError("conflict", "Agents create tasks on local boards only");
  const status = input.status === undefined ? undefined : resolveColumn(deps.store.listColumns(board.id), input.status).id;
  return createTask({ ...input, status }, deps);
}

export function agentUpdateTask(input: TaskUpdateInput, deps: BoardDeps): Task {
  return updateTask(input, deps);
}

export function agentMoveTask(input: TaskMoveInput, deps: BoardDeps): Task {
  const task = deps.store.getTask(input.taskId);
  if (task === null) throw new DomainError("not_found", "Task not found");
  if (task.origin !== "local") throw new DomainError("conflict", "Agents move local tasks only");
  const column = resolveColumn(deps.store.listColumns(task.boardId), input.status);
  return moveLocalTask(task.id, column.id, deps);
}
