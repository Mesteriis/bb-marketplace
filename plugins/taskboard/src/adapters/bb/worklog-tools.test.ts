import { expect, it } from "vitest";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { createBoard, createTask, type LifecycleDeps } from "../../core/index.ts";
import { createFakeClock, createFakeCredentials, createFakeId, createFakeLifecycleStore, createFakeProjects, createFakeRunSpawner, createFakeStore, createFakeWorklogSink } from "../../core/testing/fakes.ts";
import { registerWorklogTools } from "./worklog-tools.ts";

it("agent tools discover tasks and prepare an agent-origin entry; there is no submit tool", async () => {
  const deps: LifecycleDeps = { store: createFakeStore(), lifecycle: createFakeLifecycleStore(), clock: createFakeClock(), idgen: createFakeId(), credentials: createFakeCredentials(), projects: createFakeProjects(), runSpawner: createFakeRunSpawner(), worklogs: createFakeWorklogSink() };
  const handlers = new Map<string, (input: unknown, ctx: { threadId: string }) => Promise<unknown>>();
  const bb = { agents: { registerTool: (tool: { name: string; execute: (input: unknown, ctx: { threadId: string }) => Promise<unknown> }) => handlers.set(tool.name, tool.execute) } } as unknown as BbPluginApi;
  const names = registerWorklogTools(bb, deps);
  expect(names).toEqual(["boards_list", "tasks_list", "worklog_prepare", "worklogs_list", "time_entries_by_task"]);
  expect([...handlers.keys()]).toEqual(names);
  const ctx = { threadId: "th1" };
  const board = createBoard("Test", deps);
  const task = createTask({ boardId: board.id, title: "Investigate" }, deps);
  expect(JSON.parse(await handlers.get("tasks_list")!({ boardId: board.id }, ctx) as string).tasks[0].id).toBe(task.id);
  expect(await handlers.get("worklog_prepare")!({ taskId: task.id, durationSeconds: 600, comment: "Checked" }, ctx)).toMatchObject({ isError: true });
  const prepared = JSON.parse(await handlers.get("worklog_prepare")!({ taskId: task.id, entryId: "agent-entry", durationSeconds: 600, comment: "Checked" }, ctx) as string);
  expect(prepared.timeEntry).toMatchObject({ id: "agent-entry", state: "pending", origin: "agent", threadId: "th1" });
  const dated = await handlers.get("worklog_prepare")!({ taskId: task.id, entryId: "prior", durationSeconds: 600, comment: "Checked", startedAtIso: "2025-06-05T09:10:00Z" }, ctx);
  expect(typeof dated).toBe("string");
  expect(JSON.parse(dated as string).timeEntry).toMatchObject({ id: "prior", state: "pending", startedAtIso: "2025-06-05T09:10:00Z" });
  expect(deps.lifecycle.listWorklogsForTask(task.id)).toEqual([]);
});
