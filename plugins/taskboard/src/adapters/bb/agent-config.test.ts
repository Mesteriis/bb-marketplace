import { expect, it } from "vitest";
import { createBoard, createTask, type TaskRun, type ThreadTaskDeps } from "../../core/index.ts";
import { createFakeClock, createFakeId, createFakeLifecycleStore, createFakeStore } from "../../core/testing/fakes.ts";
import { agentConfiguration, BASE_INSTRUCTIONS } from "./agent-config.ts";

function setup() {
  const deps: ThreadTaskDeps = { store: createFakeStore(), lifecycle: createFakeLifecycleStore(), idgen: createFakeId(), clock: createFakeClock(), binder: { bind: async () => {}, unbind: async () => {} } };
  const board = createBoard("Work", deps);
  const task = createTask({ boardId: board.id, title: "Fix login" }, deps);
  const run: TaskRun = { id: "r1", taskId: task.id, projectId: "p", environmentId: null, threadId: "th-run", branchName: null, startStatusId: "c1", nextStatusId: "c2", state: "active", startedAtIso: "x", completedAtIso: null, durationSeconds: null, deliveredSummary: null };
  deps.lifecycle.saveRun(run);
  return { deps, task };
}

const TOOLS = ["boards_list", "task_bind"];

it("a thread with no task gets only the base instructions and the plain tools", () => {
  const { deps } = setup();
  expect(agentConfiguration({ thread: { id: "t" }, pluginMetadata: {} }, TOOLS, deps)).toEqual({ tools: TOOLS, skills: [], instructions: BASE_INSTRUCTIONS });
});

it("a run's thread gets finish_work and its task in the instructions, again after every session start", () => {
  const { deps } = setup();
  const ask = () => agentConfiguration({ thread: { id: "th-run" }, pluginMetadata: { runId: "r1" } }, TOOLS, deps);
  const first = ask();
  expect(first.tools).toEqual([...TOOLS, "finish_work"]);
  expect(first.instructions.startsWith(BASE_INSTRUCTIONS + "\n\nThis thread is bound to the Taskboard task below.")).toBe(true);
  expect(first.instructions).toContain('"title": "Fix login"');
  expect(ask()).toEqual(first);
});

it("a bound thread gets the task but no finish_work", () => {
  const { deps, task } = setup();
  const config = agentConfiguration({ thread: { id: "th-x" }, pluginMetadata: { taskId: task.id } }, TOOLS, deps);
  expect(config.tools).toEqual(TOOLS);
  expect(config.instructions).toContain('"title": "Fix login"');
  expect(config.instructions.length).toBeLessThan(32768);
});
