// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { installTestPluginRuntime } from "@get-bb/plugin-sdk/testing/app";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import type { TaskRunStatus } from "../core/index.ts";
import type { TaskboardApi } from "./api.ts";
import { TaskboardPage } from "./taskboard-page.tsx";

beforeAll(() => installTestPluginRuntime());
afterEach(cleanup);

const columns = [{ id: "c1", boardId: "b", name: "To do", order: 0 }];
const board = { id: "b", name: "Board", connectionId: null, columns };
const task = { id: "t", boardId: "b", title: "Work item", description: "", status: "c1", origin: "local" as const, originKey: null, originUrl: null, labels: [], createdAt: "x", updatedAt: "x", sortOrder: 0 };
const base: TaskRunStatus = { taskId: "t", runId: "r1", threadId: "th1", branchName: "feat-1", thread: "waiting", hint: "The agent is idle: the work may be ready for your review. Taskboard changes nothing; completing the task is up to you." };

async function open(getRunStatus?: TaskboardApi["getRunStatus"]) {
  const api = {
    listBoards: async () => [board], listConnections: async () => [], listTasks: async () => ({ columns, tasks: [task] }),
    moveTask: async () => task, listTransitions: async () => [], listRuns: async () => [], listPendingTimeEntries: async () => [], listTimeEntriesByTask: async () => [], listProjects: async () => [],
    ...(getRunStatus === undefined ? {} : { getRunStatus }),
  } as unknown as TaskboardApi;
  render(<TaskboardPage api={api} />);
  fireEvent.click(await screen.findByText("Work item"));
}

it("shows the agent state with the branch and the review hint, and offers no action on the task", async () => {
  await open(async () => base);
  const block = await screen.findByLabelText("Agent status");
  expect(block.textContent).toContain("The agent is waiting · feat-1");
  expect(block.textContent).toContain(base.hint!);
  expect(screen.queryByRole("button", { name: /complete|done|ready/i })).toBeNull();
});

it("says working without a hint, and refreshes on demand", async () => {
  const read = vi.fn<NonNullable<TaskboardApi["getRunStatus"]>>().mockResolvedValueOnce({ ...base, thread: "working", hint: null }).mockResolvedValueOnce({ ...base, thread: "failed", hint: null });
  await open(read);
  const block = await screen.findByLabelText("Agent status");
  expect(block.textContent).toBe("The agent is working · feat-1Refresh");
  fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
  await waitFor(() => expect(screen.getByLabelText("Agent status").textContent).toBe("The agent's turn failed · feat-1Refresh"));
});

it("shows nothing for a task without an active run", async () => {
  await open(async () => null);
  await screen.findByText("Work item", { selector: "h3" });
  expect(screen.queryByLabelText("Agent status")).toBeNull();
});
