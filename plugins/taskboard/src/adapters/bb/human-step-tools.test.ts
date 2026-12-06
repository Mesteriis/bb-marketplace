import { expect, it } from "vitest";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { createBoard, type HumanStepDeps } from "../../core/index.ts";
import { createFakeClock, createFakeHumanSteps, createFakeId, createFakeStore } from "../../core/testing/fakes.ts";
import { createThreadMessenger, registerHumanStepTools } from "./human-step-tools.ts";

it("registers human_step_request which records a step for the calling thread", async () => {
  const tools = new Map<string, (input: unknown, ctx: { threadId: string }) => Promise<unknown>>();
  const bb = { agents: { registerTool: (tool: { name: string; execute: (input: unknown, ctx: { threadId: string }) => Promise<unknown> }) => tools.set(tool.name, tool.execute) } } as unknown as BbPluginApi;
  const deps: HumanStepDeps = { store: createFakeStore(), idgen: createFakeId(), clock: createFakeClock(), steps: createFakeHumanSteps(), messenger: { send: async () => {} } };
  expect(registerHumanStepTools(bb, deps)).toEqual(["human_step_request"]);
  const board = createBoard("Home", deps);
  const result = JSON.parse((await tools.get("human_step_request")!({ boardId: board.id, title: "Approve", instruction: "please" }, { threadId: "th9" })) as string);
  expect(deps.steps.get(result.taskId)).toMatchObject({ threadId: "th9", state: "waiting", instruction: "please" });
  expect(await tools.get("human_step_request")!({ boardId: board.id, title: "x", instruction: "y", threadId: "other" }, { threadId: "th9" })).toMatchObject({ isError: true });
  expect(await tools.get("human_step_request")!({ boardId: "nope", title: "x", instruction: "y" }, { threadId: "th9" })).toMatchObject({ isError: true });
});

it("the messenger puts agent-only text in the thread, queued behind a running turn", async () => {
  const sent: unknown[] = [];
  const bb = { sdk: { threads: { send: async (args: unknown) => { sent.push(args); } } } } as unknown as BbPluginApi;
  await createThreadMessenger(bb).send("th1", "hello");
  expect(sent).toEqual([{ threadId: "th1", mode: "queue-if-active", input: [{ type: "text", text: "hello", visibility: "agent-only", mentions: [] }] }]);
});
