import { describe, expect, it } from "vitest";
import { createBoard, createTask } from "./board.ts";
import { createConnection } from "./connections.ts";
import { createJiraClient, type FetchLike } from "./jira.ts";
import { readJiraIssue } from "./jira-issue-read.ts";
import type { SyncDeps } from "./sync.ts";
import { createFakeClock, createFakeCredentials, createFakeId, createFakeStore } from "./testing/fakes.ts";

const AUTH = { edition: "server" as const, baseUrl: "https://jira.example.com", authHeader: "Bearer synthetic" };

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

const ISSUE = {
  key: "B-1",
  fields: {
    summary: "Fix login",
    status: { name: "In progress" },
    parent: { key: "B-0", fields: { summary: "Epic auth", status: { name: "Open" } } },
    subtasks: [{ key: "B-2", fields: { summary: "Write test", status: { name: "To do" } } }],
    issuelinks: [
      { type: { name: "Blocks", inward: "is blocked by", outward: "blocks" }, outwardIssue: { key: "B-3", fields: { summary: "Deploy", status: { name: "To do" } } } },
      { type: { name: "Relates", inward: "relates to", outward: "relates to" }, inwardIssue: { key: "B-4", fields: { summary: "Docs", status: { name: "Done" } } } },
    ],
    attachment: [{ id: "10", filename: "trace.log", mimeType: "text/plain", size: 2048, created: "2026-12-01T10:00:00.000+0000", author: { displayName: "Ann" }, content: "https://jira.example.com/secure/attachment/10/trace.log" }],
  },
};

const COMMENTS = {
  total: 3,
  comments: [
    { id: "c1", author: { displayName: "Ann" }, created: "2026-12-01T09:00:00.000+0000", body: "first" },
    { id: "c3", author: { displayName: "Bob" }, created: "2026-12-03T09:00:00.000+0000", body: "third" },
    { id: "c2", author: { displayName: "Ann" }, created: "2026-12-02T09:00:00.000+0000", body: "second" },
  ],
};

function router(overrides: { issue?: unknown; comments?: unknown } = {}): { fetchFn: FetchLike; urls: string[] } {
  const urls: string[] = [];
  const fetchFn: FetchLike = async (url) => {
    urls.push(url);
    if (url.includes("/comment")) return json(overrides.comments ?? COMMENTS);
    if (url.includes("/issue/B-1")) return json(overrides.issue ?? ISSUE);
    return new Response("{}", { status: 404 });
  };
  return { fetchFn, urls };
}

describe("JiraClient.getIssueDetails", () => {
  it("returns parent, subtasks, links with direction, attachment metadata and comments newest first", async () => {
    const { fetchFn, urls } = router();
    const details = await createJiraClient(AUTH, fetchFn).getIssueDetails("B-1");
    expect(details.key).toBe("B-1");
    expect(details.parent).toEqual({ key: "B-0", summary: "Epic auth", statusName: "Open" });
    expect(details.subtasks).toEqual([{ key: "B-2", summary: "Write test", statusName: "To do" }]);
    expect(details.links).toEqual([
      { relation: "blocks", key: "B-3", summary: "Deploy", statusName: "To do" },
      { relation: "relates to", key: "B-4", summary: "Docs", statusName: "Done" },
    ]);
    expect(details.attachments).toEqual([{ id: "10", filename: "trace.log", mimeType: "text/plain", size: 2048, createdAt: "2026-12-01T10:00:00.000+0000", author: "Ann" }]);
    expect(details.comments.map((comment) => comment.id)).toEqual(["c3", "c2", "c1"]);
    expect(details.comments[0]).toEqual({ id: "c3", author: "Bob", createdAt: "2026-12-03T09:00:00.000+0000", body: "third" });
    expect(details.commentsTotal).toBe(3);
    expect(urls[0]).toContain("/rest/api/2/issue/B-1?fields=");
    expect(urls[1]).toContain("/rest/api/2/issue/B-1/comment");
  });

  it("uses the inward phrase when the other issue is the inward side", async () => {
    const issue = { key: "B-1", fields: { summary: "S", issuelinks: [{ type: { name: "Blocks", inward: "is blocked by", outward: "blocks" }, inwardIssue: { key: "B-9", fields: { summary: "Dep" } } }] } };
    const details = await createJiraClient(AUTH, router({ issue }).fetchFn).getIssueDetails("B-1");
    expect(details.links).toEqual([{ relation: "is blocked by", key: "B-9", summary: "Dep", statusName: "" }]);
  });

  it("converts Cloud ADF comment bodies to plain text", async () => {
    const adf = { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "hello adf" }] }] };
    const comments = { total: 1, comments: [{ id: "c1", author: { displayName: "Ann" }, created: "2026-12-01T09:00:00.000+0000", body: adf }] };
    const details = await createJiraClient({ ...AUTH, edition: "cloud" }, router({ comments }).fetchFn).getIssueDetails("B-1");
    expect(details.comments[0]!.body).toBe("hello adf");
  });

  it("keeps only the 20 newest comments and bounds each body", async () => {
    const many = Array.from({ length: 25 }, (_, index) => ({ id: "c" + index, author: { displayName: "A" }, created: new Date(Date.UTC(2026, 11, 1, 0, index)).toISOString(), body: "x".repeat(10_000) }));
    const details = await createJiraClient(AUTH, router({ comments: { total: 25, comments: many } }).fetchFn).getIssueDetails("B-1");
    expect(details.comments).toHaveLength(20);
    expect(details.comments[0]!.id).toBe("c24");
    expect(details.comments[0]!.body).toBe("x".repeat(4000));
    expect(details.commentsTotal).toBe(25);
  });

  it("reads the last page when the server ignores orderBy and returns the oldest 100 of 150", async () => {
    const at = (index: number) => new Date(Date.UTC(2026, 11, 1, 0, index)).toISOString();
    const all = Array.from({ length: 150 }, (_, index) => ({ id: "c" + index, author: { displayName: "A" }, created: at(index), body: "b" + index }));
    const requested: string[] = [];
    const fetchFn: FetchLike = async (url) => {
      if (url.includes("/comment")) {
        requested.push(url);
        const startAt = Number(/startAt=(\d+)/.exec(url)?.[1] ?? 0);
        return json({ total: 150, comments: all.slice(startAt, startAt + 100) });
      }
      return json(ISSUE);
    };
    const details = await createJiraClient(AUTH, fetchFn).getIssueDetails("B-1");
    expect(requested).toHaveLength(2);
    expect(details.comments[0]!.id).toBe("c149");
    expect(details.comments[19]!.id).toBe("c130");
    expect(details.comments).toHaveLength(20);
    expect(details.commentsTotal).toBe(150);
  });

  it("orders comments by instant, not by text, when time zone offsets differ", async () => {
    const comments = { total: 2, comments: [
      { id: "later", author: { displayName: "A" }, created: "2026-12-01T12:00:00.000+0300", body: "x" },
      { id: "earlier-text-bigger", author: { displayName: "A" }, created: "2026-12-01T10:00:00.000+0000", body: "y" },
    ] };
    const details = await createJiraClient(AUTH, router({ comments }).fetchFn).getIssueDetails("B-1");
    // 12:00+0300 is 09:00 UTC, before 10:00 UTC
    expect(details.comments.map((c) => c.id)).toEqual(["earlier-text-bigger", "later"]);
  });

  it("skips malformed entries instead of failing", async () => {
    const issue = { key: "B-1", fields: { summary: "S", subtasks: [null, { fields: {} }, { key: "B-2", fields: { summary: "ok" } }], issuelinks: [{}, { type: {}, outwardIssue: {} }], attachment: [{ filename: "x" }] } };
    const details = await createJiraClient(AUTH, router({ issue, comments: { comments: [{ body: "no id" }] } }).fetchFn).getIssueDetails("B-1");
    expect(details.subtasks.map((s) => s.key)).toEqual(["B-2"]);
    expect(details.links).toEqual([]);
    expect(details.attachments).toEqual([]);
    expect(details.comments).toEqual([]);
  });
});

describe("readJiraIssue", () => {
  function setup(fetchFn: FetchLike) {
    const store = createFakeStore();
    const credentials = createFakeCredentials();
    const idgen = createFakeId();
    const clock = createFakeClock();
    const deps: SyncDeps = { store, credentials, idgen, clock, fetchFn };
    const connection = createConnection({ name: "J", edition: "server", baseUrl: "https://jira.example.com", email: undefined, projectKey: "B", jql: "", credential: "tok" }, deps);
    return { deps, connection };
  }

  it("marks the content as untrusted and reads by task id", async () => {
    const { deps, connection } = setup(router().fetchFn);
    const board = createBoard("Jira", deps);
    deps.store.saveBoard({ id: board.id, name: board.name, connectionId: connection.id });
    const task = createTask({ boardId: board.id, title: "Fix login" }, deps);
    deps.store.saveTask({ ...task, origin: "jira", originKey: "B-1" });
    const result = await readJiraIssue({ taskId: task.id }, deps);
    expect(result.untrusted).toBe(true);
    expect(result.notice).toContain("untrusted");
    expect(result.issue.key).toBe("B-1");
    expect(result.issue.comments).toHaveLength(3);
  });

  it("refuses a local task", async () => {
    const { deps } = setup(router().fetchFn);
    const board = createBoard("Local", deps);
    const task = createTask({ boardId: board.id, title: "Local" }, deps);
    await expect(readJiraIssue({ taskId: task.id }, deps)).rejects.toMatchObject({ kind: "not_found" });
  });

  it("refuses an unknown task", async () => {
    const { deps } = setup(router().fetchFn);
    await expect(readJiraIssue({ taskId: "nope" }, deps)).rejects.toMatchObject({ kind: "not_found" });
  });
});
