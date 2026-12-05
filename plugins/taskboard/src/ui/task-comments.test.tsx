// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { installTestPluginRuntime } from "@get-bb/plugin-sdk/testing/app";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { BoardView, CommentDraft, Task } from "../core/index.ts";
import type { TaskboardApi } from "./api.ts";
import { TaskboardPage } from "./taskboard-page.tsx";

beforeAll(() => installTestPluginRuntime());
afterEach(cleanup);

const columns = [{ id: "c1", boardId: "b", name: "To do", order: 0 }];
const board: BoardView = { id: "b", name: "Board", connectionId: "conn", columns };
const connection = { id: "conn", name: "Jira", edition: "server" as const, baseUrl: "https://j.example.com", email: null, projectKey: "", jql: "", hasCredential: true, createdAt: "x", updatedAt: "x" };
const jiraTask = { id: "t", boardId: "b", title: "Jira task", description: "", status: "c1", origin: "jira" as const, originKey: "B-1", originUrl: "https://j.example.com/browse/B-1", labels: [], createdAt: "x", updatedAt: "x", sortOrder: 0 };

function draft(state: CommentDraft["state"], id = "d1", body = "Needs a retest"): CommentDraft {
  return { id, taskId: "t", body, state, remoteId: null, createdAtIso: "x", submittedAtIso: null, hash: "a".repeat(64), threadId: "th1" };
}

function fakeApi(overrides: Partial<TaskboardApi>, tasks: Task[] = [jiraTask], boardOverride = board): TaskboardApi {
  return {
    listBoards: async () => [boardOverride],
    listConnections: async () => [connection],
    listTasks: async () => ({ columns, tasks }),
    createBoard: async () => { throw new Error("u"); }, updateBoard: async () => { throw new Error("u"); }, deleteBoard: async () => {},
    createTask: async () => { throw new Error("u"); }, updateTask: async () => { throw new Error("u"); }, moveTask: async () => tasks[0]!, deleteTask: async () => {},
    createConnection: async () => { throw new Error("u"); }, updateConnection: async () => { throw new Error("u"); }, deleteConnection: async () => {}, testConnection: async () => {},
    fetchIssues: async () => ({ imported: 0, total: null, truncated: false }),
    listTransitions: async () => [], applyTransition: async () => tasks[0]!,
    listProjects: async () => [], takeIntoWork: async () => { throw new Error("u"); }, cancelRun: async () => undefined, listRuns: async () => [], completeRun: async () => { throw new Error("u"); },
    updateTimeEntry: async () => { throw new Error("u"); }, submitTimeEntry: async () => { throw new Error("u"); }, listPendingTimeEntries: async () => [],
    listTimeEntriesByTask: async () => [], retryTimeEntry: async () => { throw new Error("u"); }, resolveTimeEntry: async () => { throw new Error("u"); },
    ...overrides,
  } as TaskboardApi;
}

async function open(api: TaskboardApi) {
  render(<TaskboardPage api={api} />);
  fireEvent.click(await screen.findByText("Jira task"));
  return await screen.findByLabelText("Jira comments");
}

const comments = { total: 2, comments: [
  { id: "c2", author: "Bob", createdAt: "2026-12-02", body: "second" },
  { id: "c1", author: "Ann", createdAt: "2026-12-01", body: "first" },
] };

describe("Jira comments in task details", () => {
  it("reads the comments once when the task opens and shows them as text", async () => {
    const list = vi.fn(async () => ({ total: 1, comments: [{ id: "c1", author: "Ann", createdAt: "2026-12-01", body: "<img src=x onerror=alert(1)> hi" }] }));
    const section = await open(fakeApi({ listJiraComments: list, listCommentDrafts: async () => [] }));
    await waitFor(() => expect(section.textContent).toContain("<img src=x onerror=alert(1)> hi"));
    expect(section.querySelector("img")).toBeNull();
    expect(section.textContent).toContain("Comments (1)");
    expect(list).toHaveBeenCalledTimes(1);
  });

  it("lists the comments with author and date", async () => {
    const section = await open(fakeApi({ listJiraComments: async () => comments, listCommentDrafts: async () => [] }));
    await waitFor(() => expect(section.textContent).toContain("Bob · 2026-12-02"));
    expect(section.textContent).toContain("Comments (2)");
    expect(section.textContent).toContain("second");
  });

  it("a waiting draft says it is not sent and offers no way to post it", async () => {
    await open(fakeApi({ listJiraComments: async () => comments, listCommentDrafts: async () => [draft("pending")], discardComment: async () => {} }));
    expect(await screen.findByText("Needs a retest")).toBeTruthy();
    expect(screen.getByText("Waiting for your approval in the agent's thread. It is not sent.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /post/i })).toBeNull();
    expect(screen.queryByLabelText("New comment")).toBeNull();
    expect(screen.queryByRole("button", { name: "Add comment" })).toBeNull();
  });

  it("discards a draft", async () => {
    const discard = vi.fn(async () => {});
    await open(fakeApi({ listJiraComments: async () => comments, listCommentDrafts: async () => [draft("pending")], discardComment: discard }));
    fireEvent.click(await screen.findByRole("button", { name: "Discard" }));
    await waitFor(() => expect(discard).toHaveBeenCalledWith("d1"));
  });

  it("an unknown draft can be marked posted but never posted again", async () => {
    const resolve = vi.fn(async () => draft("submitted"));
    await open(fakeApi({ listJiraComments: async () => comments, listCommentDrafts: async () => [draft("unknown")], resolveComment: resolve }));
    expect(await screen.findByText("This comment may already be in Jira. Check Jira, then mark it posted.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Mark posted" }));
    await waitFor(() => expect(resolve).toHaveBeenCalledWith({ draftId: "d1" }));
  });

  it("shows the journal of what was sent without any comment text", async () => {
    const entries = [
      { id: "e1", atIso: "2026-12-01T09:00:00.000Z", taskId: "t", kind: "jira_comment" as const, draftId: "d1", contentHash: "b".repeat(64), length: 17, outcome: "submitted" as const, path: "form" as const, remoteId: "900" },
      { id: "e2", atIso: "2026-12-02T09:00:00.000Z", taskId: "t", kind: "jira_comment" as const, draftId: "d2", contentHash: "c".repeat(64), length: 5, outcome: "marked_posted" as const, path: "panel_or_rpc" as const, remoteId: null },
    ];
    await open(fakeApi({ listJiraComments: async () => comments, listCommentDrafts: async () => [], listWriteLog: async () => entries }));
    const log = await screen.findByLabelText("Sent to Jira");
    expect(Array.from(log.querySelectorAll("p")).map((row) => row.textContent)).toEqual([
      "2026-12-01T09:00:00.000Z · Comment posted · 17 characters · approved in the BB form",
      "2026-12-02T09:00:00.000Z · Marked as posted · 5 characters · recorded in Taskboard, not tied to the BB form",
    ]);
  });

  it("shows no comments section for a local task", async () => {
    const localTask: Task = { ...jiraTask, origin: "local" as const, originKey: null, originUrl: null, title: "Local task" };
    const api = fakeApi({ listJiraComments: async () => comments, listCommentDrafts: async () => [] }, [localTask], { ...board, connectionId: null });
    render(<TaskboardPage api={api} />);
    fireEvent.click(await screen.findByText("Local task"));
    await screen.findByText("Local task", { selector: "h3" });
    expect(screen.queryByLabelText("Jira comments")).toBeNull();
  });
});
