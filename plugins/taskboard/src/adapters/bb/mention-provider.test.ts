import { expect, it } from "vitest";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { createBoard, createTask, type BoardDeps } from "../../core/index.ts";
import { createFakeClock, createFakeId, createFakeStore } from "../../core/testing/fakes.ts";
import { registerTaskMentionProvider } from "./mention-provider.ts";

it("registers one @ provider whose search and resolve use the core", async () => {
  const deps: BoardDeps = { store: createFakeStore(), idgen: createFakeId(), clock: createFakeClock() };
  const registered: Array<{ id: string; label: string; triggers?: readonly string[]; search: (ctx: { query: string }) => unknown; resolve: (id: string) => unknown }> = [];
  const bb = { ui: { registerMentionProvider: (provider: (typeof registered)[number]) => registered.push(provider) } } as unknown as BbPluginApi;
  registerTaskMentionProvider(bb, deps);
  expect(registered).toHaveLength(1);
  expect(registered[0]).toMatchObject({ id: "task", label: "Tasks", triggers: ["@"] });
  const board = createBoard("Home", deps);
  const task = createTask({ boardId: board.id, title: "Fix login", description: "details" }, deps);
  expect(await registered[0]!.search({ query: "login" })).toEqual([{ id: task.id, title: "Fix login", subtitle: "Home · To do" }]);
  expect((await registered[0]!.resolve(task.id) as { context: string }).context).toContain('"title": "Fix login"');
  expect(() => registered[0]!.resolve("nope")).toThrow("Task not found");
});
