import { expect, it } from "vitest";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { createBoard, createTask, type BoardDeps } from "../../core/index.ts";
import { createFakeClock, createFakeId, createFakeStore } from "../../core/testing/fakes.ts";
import { registerTaskTools } from "./task-tools.ts";

function setup() {
  const deps: BoardDeps = { store: createFakeStore(), idgen: createFakeId(), clock: createFakeClock() };
  const handlers = new Map<string, (input: unknown) => Promise<unknown>>();
  const bb = { agents: { registerTool: (tool: { name: string; execute: (input: unknown) => Promise<unknown> }) => handlers.set(tool.name, tool.execute) } } as unknown as BbPluginApi;
  return { deps, handlers, names: registerTaskTools(bb, deps) };
}

it("registers task_create, task_update and task_move and runs them on a local board", async () => {
  const { deps, handlers, names } = setup();
  expect(names).toEqual(["task_create", "task_update", "task_move"]);
  const board = createBoard("Local", deps);
  const created = JSON.parse((await handlers.get("task_create")!({ boardId: board.id, title: "Found a bug", description: "login" })) as string);
  expect(created.task).toMatchObject({ title: "Found a bug", origin: "local", status: board.columns[0]!.id });
  const updated = JSON.parse((await handlers.get("task_update")!({ taskId: created.task.id, title: "Login bug" })) as string);
  expect(updated.task.title).toBe("Login bug");
  const moved = JSON.parse((await handlers.get("task_move")!({ taskId: created.task.id, status: "Done" })) as string);
  expect(moved.task.status).toBe(board.columns[2]!.id);
});

it("returns an error result for Jira tasks, Jira boards and invalid input", async () => {
  const { deps, handlers } = setup();
  const board = createBoard("Jira", deps);
  deps.store.saveBoard({ id: board.id, name: "Jira", connectionId: "conn" });
  const task = createTask({ boardId: board.id, title: "J" }, deps);
  deps.store.saveTask({ ...task, origin: "jira", originKey: "B-1" });
  expect(await handlers.get("task_create")!({ boardId: board.id, title: "x" })).toMatchObject({ isError: true });
  expect(await handlers.get("task_update")!({ taskId: task.id, title: "x" })).toMatchObject({ isError: true });
  expect(await handlers.get("task_move")!({ taskId: task.id, status: "Done" })).toMatchObject({ isError: true });
  expect(await handlers.get("task_create")!({ boardId: board.id })).toMatchObject({ isError: true });
  expect(deps.store.getTask(task.id)).toMatchObject({ title: "J", status: board.columns[0]!.id });
});
