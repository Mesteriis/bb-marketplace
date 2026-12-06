// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { installTestPluginRuntime } from "@get-bb/plugin-sdk/testing/app";
import { afterEach, beforeAll, expect, it } from "vitest";
import type { TaskboardApi } from "./api.ts";
import { TaskboardPage } from "./taskboard-page.tsx";

beforeAll(() => installTestPluginRuntime());
afterEach(cleanup);

const columns = [{ id: "c1", boardId: "b", name: "To do", order: 0 }];
const board = { id: "b", name: "Board", connectionId: null, columns };
const task = { id: "t", boardId: "b", title: "Local task", description: "", status: "c1", origin: "local" as const, originKey: null, originUrl: null, labels: [], createdAt: "x", updatedAt: "x", sortOrder: 0 };
const entry = { taskId: "t", draftId: "d", contentHash: "b".repeat(64), remoteId: null };

function api(overrides: Partial<TaskboardApi>): TaskboardApi {
  return {
    listBoards: async () => [board], listConnections: async () => [], listTasks: async () => ({ columns, tasks: [task] }),
    moveTask: async () => task, listTransitions: async () => [], listRuns: async () => [], listPendingTimeEntries: async () => [], listTimeEntriesByTask: async () => [],
    listProjects: async () => [],
    ...overrides,
  } as TaskboardApi;
}

it("lists what was sent for any task, without the text, with how it was allowed", async () => {
  const entries = [
    { ...entry, id: "e1", atIso: "2026-12-01T09:00:00.000Z", kind: "jira_comment" as const, length: 17, outcome: "submitted" as const, path: "form" as const },
    { ...entry, id: "e2", atIso: "2026-12-02T09:00:00.000Z", kind: "worklog" as const, length: 5, outcome: "marked_posted" as const, path: "panel_or_rpc" as const },
    { ...entry, id: "e3", atIso: "2026-12-03T09:00:00.000Z", kind: "worklog" as const, length: 8, outcome: "declined" as const, path: "form" as const },
  ];
  render(<TaskboardPage api={api({ listWriteLog: async () => entries })} />);
  fireEvent.click(await screen.findByText("Local task"));
  const log = await screen.findByLabelText("Sent from Taskboard");
  expect(Array.from(log.querySelectorAll("p")).map((row) => row.textContent)).toEqual([
    "2026-12-01T09:00:00.000Z · Comment sent · 17 characters · via the BB form",
    "2026-12-02T09:00:00.000Z · Time log marked as sent · 5 characters · recorded in Taskboard, not tied to the BB form",
    "2026-12-03T09:00:00.000Z · Time log approval declined or expired · 8 characters · via the BB form",
  ]);
});

it("shows nothing when nothing was sent", async () => {
  render(<TaskboardPage api={api({ listWriteLog: async () => [] })} />);
  fireEvent.click(await screen.findByText("Local task"));
  await screen.findByText("Local task", { selector: "h3" });
  expect(screen.queryByLabelText("Sent from Taskboard")).toBeNull();
});
