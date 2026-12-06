import { describe, expect, it } from "vitest";
import { agentCreateTask, agentMoveTask, agentUpdateTask } from "./agent-tasks.ts";
import { createBoard, createTask } from "./board.ts";
import { createFakeClock, createFakeId, createFakeStore } from "./testing/fakes.ts";

function setup() {
  const deps = { store: createFakeStore(), idgen: createFakeId(), clock: createFakeClock() };
  const board = createBoard("Local", deps);
  const jiraBoard = createBoard("Jira", deps);
  deps.store.saveBoard({ id: jiraBoard.id, name: "Jira", connectionId: "conn" });
  return { deps, board, jiraBoard };
}

describe("agent task tools", () => {
  it("creates a local task in the first column by default", () => {
    const { deps, board } = setup();
    const task = agentCreateTask({ boardId: board.id, title: "  Bug found  ", description: "login fails" }, deps);
    expect(task).toMatchObject({ title: "Bug found", description: "login fails", origin: "local", originKey: null, status: board.columns[0]!.id });
  });

  it("creates a task in a named column", () => {
    const { deps, board } = setup();
    expect(agentCreateTask({ boardId: board.id, title: "Later", status: "In progress" }, deps).status).toBe(board.columns[1]!.id);
  });

  it("refuses to create on a Jira-connected board", () => {
    const { deps, jiraBoard } = setup();
    expect(() => agentCreateTask({ boardId: jiraBoard.id, title: "x" }, deps)).toThrowError(expect.objectContaining({ kind: "conflict" }));
  });

  it("refuses an unknown board and an unknown column", () => {
    const { deps, board } = setup();
    expect(() => agentCreateTask({ boardId: "nope", title: "x" }, deps)).toThrowError(expect.objectContaining({ kind: "not_found" }));
    expect(() => agentCreateTask({ boardId: board.id, title: "x", status: "Nowhere" }, deps)).toThrowError(expect.objectContaining({ kind: "invalid" }));
  });

  it("updates a local task", () => {
    const { deps, board } = setup();
    const task = createTask({ boardId: board.id, title: "Old" }, deps);
    expect(agentUpdateTask({ taskId: task.id, title: "New" }, deps)).toMatchObject({ title: "New", description: "" });
  });

  it("never updates or moves a Jira task", () => {
    const { deps, jiraBoard } = setup();
    const task = createTask({ boardId: jiraBoard.id, title: "J" }, deps);
    deps.store.saveTask({ ...task, origin: "jira", originKey: "B-1" });
    expect(() => agentUpdateTask({ taskId: task.id, title: "x" }, deps)).toThrowError(expect.objectContaining({ kind: "conflict" }));
    expect(() => agentMoveTask({ taskId: task.id, status: jiraBoard.columns[1]!.id }, deps)).toThrowError(expect.objectContaining({ kind: "conflict" }));
    expect(deps.store.getTask(task.id)!.status).toBe(jiraBoard.columns[0]!.id);
  });

  it("moves a local task by column id or by column name", () => {
    const { deps, board } = setup();
    const task = createTask({ boardId: board.id, title: "T" }, deps);
    expect(agentMoveTask({ taskId: task.id, status: board.columns[2]!.id }, deps).status).toBe(board.columns[2]!.id);
    expect(agentMoveTask({ taskId: task.id, status: "in progress" }, deps).status).toBe(board.columns[1]!.id);
  });

  it("refuses an unknown or ambiguous column and an unknown task", () => {
    const { deps, board } = setup();
    const task = createTask({ boardId: board.id, title: "T" }, deps);
    deps.store.saveColumns(board.id, [...board.columns, { id: "dup", boardId: board.id, name: "DONE", order: 3 }]);
    expect(() => agentMoveTask({ taskId: task.id, status: "Done" }, deps)).toThrowError(expect.objectContaining({ kind: "invalid" }));
    expect(() => agentMoveTask({ taskId: task.id, status: "Nowhere" }, deps)).toThrowError(expect.objectContaining({ kind: "invalid" }));
    expect(() => agentMoveTask({ taskId: "nope", status: "dup" }, deps)).toThrowError(expect.objectContaining({ kind: "not_found" }));
    expect(deps.store.getTask(task.id)!.status).toBe(board.columns[0]!.id);
  });

  it("never changes a local task that sits on a Jira-connected board", () => {
    const { deps, jiraBoard } = setup();
    const task = createTask({ boardId: jiraBoard.id, title: "Local on Jira board" }, deps);
    expect(() => agentUpdateTask({ taskId: task.id, title: "x" }, deps)).toThrowError(expect.objectContaining({ kind: "conflict" }));
    expect(() => agentMoveTask({ taskId: task.id, status: jiraBoard.columns[1]!.id }, deps)).toThrowError(expect.objectContaining({ kind: "conflict" }));
    expect(deps.store.getTask(task.id)).toMatchObject({ title: "Local on Jira board", status: jiraBoard.columns[0]!.id });
  });

  it("prefers a column id over another column's name", () => {
    const { deps, board } = setup();
    deps.store.saveColumns(board.id, [
      { id: "c-todo", boardId: board.id, name: "c-wip", order: 0 },
      { id: "c-wip", boardId: board.id, name: "Doing", order: 1 },
    ]);
    const task = createTask({ boardId: board.id, title: "T" }, deps);
    expect(agentMoveTask({ taskId: task.id, status: "c-wip" }, deps).status).toBe("c-wip");
  });

  it("finds a column by a mixed-case, space-padded name when creating and when its own name has padding", () => {
    const { deps, board } = setup();
    deps.store.saveColumns(board.id, [...board.columns, { id: "padded", boardId: board.id, name: "Review ", order: 3 }]);
    expect(agentCreateTask({ boardId: board.id, title: "x", status: " IN PROGRESS " }, deps).status).toBe(board.columns[1]!.id);
    expect(agentCreateTask({ boardId: board.id, title: "y", status: "review" }, deps).status).toBe("padded");
  });
});
