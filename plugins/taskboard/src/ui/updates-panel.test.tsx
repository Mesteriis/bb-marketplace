// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { installTestPluginRuntime } from "@get-bb/plugin-sdk/testing/app";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import type { FeedItem } from "../core/index.ts";
import type { TaskboardApi } from "./api.ts";
import { TaskboardPage } from "./taskboard-page.tsx";
import { localDay } from "./dates.ts";
import { UpdatesPanel } from "./updates-panel.tsx";
import { noNotify } from "./api.ts";

beforeAll(() => installTestPluginRuntime());
afterEach(cleanup);

const columns = [{ id: "c1", boardId: "b", name: "To do", order: 0 }];
const board = { id: "b", name: "Board", connectionId: null, columns };
const task = { id: "t", boardId: "b", title: "Late task", description: "", status: "c1", origin: "local" as const, originKey: null, originUrl: null, labels: [], createdAt: "x", updatedAt: "x", sortOrder: 0 };

const items: FeedItem[] = [
  { kind: "overdue", taskId: "t", boardId: "b", key: "B-1", title: "Late task", dueDate: "2026-06-08", atIso: null },
  { kind: "due_soon", taskId: "t2", boardId: "b", key: "B-2", title: "Soon task", dueDate: "2026-06-11", atIso: null },
  { kind: "new_assignment", taskId: "t3", boardId: "b", key: "B-3", title: "New task", dueDate: null, atIso: "2026-06-09T08:00:00.000Z" },
];

function api(overrides: Partial<TaskboardApi>): TaskboardApi {
  return {
    listBoards: async () => [board], listConnections: async () => [], listTasks: async () => ({ columns, tasks: [task] }),
    moveTask: async () => task, listTransitions: async () => [], listRuns: async () => [], listPendingTimeEntries: async () => [], listTimeEntriesByTask: async () => [], listProjects: async () => [],
    ...overrides,
  } as unknown as TaskboardApi;
}

it("counts the updates on the button and lists them with what is due or new", async () => {
  render(<TaskboardPage api={api({ getFeed: async () => items })} />);
  const button = await screen.findByRole("button", { name: "Updates (3)" }, { timeout: 5000 });
  fireEvent.click(button);
  const region = await screen.findByRole("region", { name: "Updates" });
  expect(Array.from(region.querySelectorAll("button")).map((row) => row.textContent)).toEqual([
    "Overdue · B-1Late task · due 2026-06-08",
    "Due soon · B-2Soon task · due 2026-06-11",
    "Newly assigned · B-3New task · 2026-06-09",
    "Mark assignments as seen",
  ]);
});

it("opening an update shows that task's details", async () => {
  render(<TaskboardPage api={api({ getFeed: async () => items })} />);
  fireEvent.click(await screen.findByRole("button", { name: "Updates (3)" }, { timeout: 5000 }));
  fireEvent.click(await screen.findByText("Overdue · B-1"));
  expect((await screen.findByText("Late task", { selector: "h3" })).textContent).toBe("Late task");
  expect(screen.queryByRole("region", { name: "Updates" })).toBeNull();
});

it("Mark assignments as seen asks the host and reloads the list", async () => {
  const getFeed = vi.fn<NonNullable<TaskboardApi["getFeed"]>>().mockResolvedValueOnce(items).mockResolvedValue(items.slice(0, 2));
  const markFeedSeen = vi.fn(async () => {});
  render(<TaskboardPage api={api({ getFeed, markFeedSeen })} />);
  fireEvent.click(await screen.findByRole("button", { name: "Updates (3)" }, { timeout: 5000 }));
  fireEvent.click(await screen.findByRole("button", { name: "Mark assignments as seen" }));
  await waitFor(() => expect(markFeedSeen).toHaveBeenCalledTimes(1));
  await screen.findByRole("button", { name: "Updates (2)" });
});

it("says nothing is new, and is absent when the host offers no feed", async () => {
  render(<TaskboardPage api={api({ getFeed: async () => [] })} />);
  fireEvent.click(await screen.findByRole("button", { name: "Updates" }));
  expect(await screen.findByText("Nothing new.")).toBeTruthy();
  cleanup();
  render(<TaskboardPage api={api({})} />);
  await screen.findByRole("button", { name: "Connections" });
  expect(screen.queryByRole("button", { name: /^Updates/ })).toBeNull();
});

it("localDay is the owner's calendar day, zero-padded", () => {
  expect(localDay(new Date(2026, 0, 5, 23, 59))).toBe("2026-01-05");
  expect(localDay(new Date(2026, 11, 31, 0, 1))).toBe("2026-12-31");
});

it("asks the host for the owner's own day, not the UTC day", async () => {
  const getFeed = vi.fn(async (_today?: string) => items);
  render(<UpdatesPanel api={api({ getFeed })} notify={noNotify} refreshKey={0} onOpenTask={() => {}} />);
  await screen.findByRole("button", { name: "Updates (3)" });
  expect(getFeed).toHaveBeenCalledWith(localDay(new Date()));
});

it("closes on Escape and returns focus to the button, and closes on a click outside", async () => {
  render(<div><UpdatesPanel api={api({ getFeed: async () => items })} notify={noNotify} refreshKey={0} onOpenTask={() => {}} /><p>outside</p></div>);
  const button = await screen.findByRole("button", { name: "Updates (3)" });
  fireEvent.click(button);
  await screen.findByRole("region", { name: "Updates" });
  fireEvent.keyDown(document, { key: "Escape" });
  expect(screen.queryByRole("region", { name: "Updates" })).toBeNull();
  expect(document.activeElement).toBe(button);
  fireEvent.click(button);
  await screen.findByRole("region", { name: "Updates" });
  fireEvent.mouseDown(screen.getByText("outside"));
  expect(screen.queryByRole("region", { name: "Updates" })).toBeNull();
  fireEvent.click(button);
  await screen.findByRole("region", { name: "Updates" });
  fireEvent.mouseDown(screen.getByRole("region", { name: "Updates" }));
  expect(screen.getByRole("region", { name: "Updates" })).toBeTruthy();
});
