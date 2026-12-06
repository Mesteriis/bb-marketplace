import { expect, it } from "vitest";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { createBoard, createTask, type ThreadTaskDeps } from "../../core/index.ts";
import { createFakeClock, createFakeId, createFakeLifecycleStore, createFakeStore } from "../../core/testing/fakes.ts";
import { createThreadBinder, registerThreadBindingTools } from "./thread-binding.ts";

function setup() {
  const updates: unknown[] = [];
  const bb = {
    pluginId: "makosh-taskboard",
    sdk: { threads: { updatePluginMetadata: async (args: unknown) => { updates.push(args); } } },
    agents: { registerTool: (tool: { name: string; execute: (input: unknown, ctx: { threadId: string }) => Promise<unknown> }) => tools.set(tool.name, tool.execute) },
  } as unknown as BbPluginApi;
  const tools = new Map<string, (input: unknown, ctx: { threadId: string }) => Promise<unknown>>();
  const deps: ThreadTaskDeps = { store: createFakeStore(), lifecycle: createFakeLifecycleStore(), idgen: createFakeId(), clock: createFakeClock(), binder: createThreadBinder(bb) };
  const names = registerThreadBindingTools(bb, deps);
  const board = createBoard("Work", deps);
  const task = createTask({ boardId: board.id, title: "T" }, deps);
  return { updates, tools, names, task };
}

it("registers task_bind and task_unbind that write only this thread's metadata under this plugin", async () => {
  const { updates, tools, names, task } = setup();
  expect(names).toEqual(["task_bind", "task_unbind"]);
  const ctx = { threadId: "th1" };
  expect(await tools.get("task_bind")!({ taskId: task.id }, ctx)).toContain("bound to the task");
  expect(await tools.get("task_unbind")!({}, ctx)).toContain("removed");
  expect(updates).toEqual([
    { threadId: "th1", pluginId: "makosh-taskboard", set: { taskId: task.id } },
    { threadId: "th1", pluginId: "makosh-taskboard", remove: ["taskId"] },
  ]);
});

it("refuses an unknown task and extra arguments without writing", async () => {
  const { updates, tools } = setup();
  const ctx = { threadId: "th1" };
  expect(await tools.get("task_bind")!({ taskId: "nope" }, ctx)).toMatchObject({ isError: true });
  expect(await tools.get("task_bind")!({ taskId: "x", threadId: "other" }, ctx)).toMatchObject({ isError: true });
  expect(await tools.get("task_unbind")!({ threadId: "other" }, ctx)).toMatchObject({ isError: true });
  expect(updates).toEqual([]);
});
