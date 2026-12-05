import { describe, expect, it } from "vitest";
import { createBoard, createTask } from "./board.ts";
import { createConnection } from "./connections.ts";
import { createJiraClient, type FetchLike } from "./jira.ts";
import { discardComment, listJiraComments, markCommentPosted, postComment, prepareComment, type CommentDeps } from "./jira-comments.ts";
import { createFakeClock, createFakeCommentDrafts, createFakeCredentials, createFakeId, createFakeStore } from "./testing/fakes.ts";

const BASE = "https://jira.example.com";

describe("JiraClient comments", () => {
  it("posts a plain-text body on Server and an ADF document on Cloud, returning the new id", async () => {
    const seen: Array<{ url: string; body: unknown }> = [];
    const fetchFn: FetchLike = async (url, init) => { seen.push({ url, body: JSON.parse(String(init.body)) }); return new Response(JSON.stringify({ id: "900" })); };
    expect(await createJiraClient({ edition: "server", baseUrl: BASE, authHeader: "Bearer x" }, fetchFn).addComment("B-1", "hello")).toEqual({ id: "900" });
    expect(await createJiraClient({ edition: "cloud", baseUrl: "https://a.atlassian.net", authHeader: "Bearer x" }, fetchFn).addComment("B-1", "hello")).toEqual({ id: "900" });
    expect(seen[0]).toEqual({ url: BASE + "/rest/api/2/issue/B-1/comment", body: { body: "hello" } });
    expect(seen[1]).toEqual({ url: "https://a.atlassian.net/rest/api/3/issue/B-1/comment", body: { body: { type: "doc", version: 1, content: [{ type: "paragraph", content: [{ type: "text", text: "hello" }] }] } } });
  });

  it("ignores a fractional server total", async () => {
    const client = createJiraClient({ edition: "server", baseUrl: BASE, authHeader: "Bearer x" }, async () => new Response(JSON.stringify({ total: 2.5, comments: [{ id: "c1", author: { displayName: "Ann" }, created: "2026-12-01T09:00:00.000+0000", body: "one" }] })));
    expect((await client.listComments("B-1")).total).toBe(1);
  });

  it("refuses an answer with no comment id", async () => {
    const client = createJiraClient({ edition: "server", baseUrl: BASE, authHeader: "Bearer x" }, async () => new Response("{}"));
    await expect(client.addComment("B-1", "hi")).rejects.toMatchObject({ kind: "http" });
  });

  it("lists comments newest first with the server total", async () => {
    const client = createJiraClient({ edition: "server", baseUrl: BASE, authHeader: "Bearer x" }, async () => new Response(JSON.stringify({ total: 2, comments: [
      { id: "c1", author: { displayName: "Ann" }, created: "2026-12-01T09:00:00.000+0000", body: "first" },
      { id: "c2", author: { displayName: "Bob" }, created: "2026-12-02T09:00:00.000+0000", body: "second" },
    ] })));
    expect(await client.listComments("B-1")).toEqual({ total: 2, comments: [
      { id: "c2", author: "Bob", createdAt: "2026-12-02T09:00:00.000+0000", body: "second" },
      { id: "c1", author: "Ann", createdAt: "2026-12-01T09:00:00.000+0000", body: "first" },
    ] });
  });
});

function setup(handler: (url: string, init: RequestInit) => Response | Promise<Response> = () => new Response(JSON.stringify({ id: "900" }))) {
  const calls: Array<{ url: string; method: string; body: string }> = [];
  const fetchFn: FetchLike = async (url, init) => { calls.push({ url, method: init.method ?? "GET", body: String(init.body ?? "") }); return handler(url, init); };
  const store = createFakeStore();
  const deps: CommentDeps = { store, credentials: createFakeCredentials(), idgen: createFakeId(), clock: createFakeClock(), fetchFn, drafts: createFakeCommentDrafts() };
  const connection = createConnection({ name: "J", edition: "server", baseUrl: BASE, projectKey: "B", jql: "", credential: "tok" }, deps);
  const board = createBoard("Work", deps);
  store.saveBoard({ id: board.id, name: "Work", connectionId: connection.id });
  const jiraTask = createTask({ boardId: board.id, title: "J" }, deps);
  store.saveTask({ ...jiraTask, origin: "jira", originKey: "B-1" });
  const local = createTask({ boardId: createBoard("Home", deps).id, title: "L" }, deps);
  return { deps, calls, task: jiraTask, local };
}

describe("comment drafts: nothing reaches Jira without the owner", () => {
  it("prepare only saves a pending draft and sends nothing", () => {
    const { deps, calls, task } = setup();
    const draft = prepareComment({ taskId: task.id, draftId: "d1", body: "  Needs a retest  " }, deps);
    expect(draft).toMatchObject({ id: "d1", taskId: task.id, body: "Needs a retest", state: "pending", remoteId: null, submittedAtIso: null });
    expect(calls).toEqual([]);
  });

  it("keeps at most 20 unposted drafts per task so an agent cannot flood the owner", () => {
    const { deps, task } = setup();
    for (let i = 0; i < 20; i += 1) prepareComment({ taskId: task.id, draftId: "d" + i, body: "c" + i }, deps);
    expect(() => prepareComment({ taskId: task.id, draftId: "d20", body: "one more" }, deps)).toThrowError(expect.objectContaining({ kind: "conflict" }));
    expect(prepareComment({ taskId: task.id, draftId: "d0", body: "c0" }, deps).id).toBe("d0");
    discardComment({ draftId: "d3" }, deps);
    expect(prepareComment({ taskId: task.id, draftId: "d20", body: "one more" }, deps).state).toBe("pending");
  });

  it("prepare is idempotent for the same draft id and refuses a different body under it", () => {
    const { deps, task } = setup();
    const first = prepareComment({ taskId: task.id, draftId: "d1", body: "same" }, deps);
    expect(prepareComment({ taskId: task.id, draftId: "d1", body: "same" }, deps)).toEqual(first);
    expect(() => prepareComment({ taskId: task.id, draftId: "d1", body: "other" }, deps)).toThrowError(expect.objectContaining({ kind: "conflict" }));
  });

  it("refuses local tasks, unknown tasks and empty bodies", () => {
    const { deps, task, local } = setup();
    expect(() => prepareComment({ taskId: local.id, body: "x" }, deps)).toThrowError(expect.objectContaining({ kind: "not_found" }));
    expect(() => prepareComment({ taskId: "nope", body: "x" }, deps)).toThrowError(expect.objectContaining({ kind: "not_found" }));
    expect(() => prepareComment({ taskId: task.id, body: "   " }, deps)).toThrowError(expect.objectContaining({ kind: "invalid" }));
  });

  it("post sends exactly one comment and a second post is refused without a second request", async () => {
    const { deps, calls, task } = setup();
    prepareComment({ taskId: task.id, draftId: "d1", body: "hello" }, deps);
    const posted = await postComment({ draftId: "d1" }, deps);
    expect(posted).toMatchObject({ state: "submitted", remoteId: "900" });
    expect(posted.submittedAtIso).not.toBeNull();
    expect(calls.map((call) => [call.method, call.url, call.body])).toEqual([["POST", BASE + "/rest/api/2/issue/B-1/comment", '{"body":"hello"}']]);
    await expect(postComment({ draftId: "d1" }, deps)).rejects.toMatchObject({ kind: "conflict" });
    expect(calls).toHaveLength(1);
  });

  it("two simultaneous posts send one request", async () => {
    const { deps, calls, task } = setup();
    prepareComment({ taskId: task.id, draftId: "d1", body: "hello" }, deps);
    const results = await Promise.allSettled([postComment({ draftId: "d1" }, deps), postComment({ draftId: "d1" }, deps)]);
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect(calls).toHaveLength(1);
  });

  it("a rejected post keeps a failed draft that can be posted again", async () => {
    let reject = true;
    const { deps, calls, task } = setup(() => (reject ? new Response("{}", { status: 400 }) : new Response(JSON.stringify({ id: "901" }))));
    prepareComment({ taskId: task.id, draftId: "d1", body: "hello" }, deps);
    await expect(postComment({ draftId: "d1" }, deps)).rejects.toMatchObject({ kind: "invalid" });
    expect(deps.drafts.getDraft("d1")!.state).toBe("failed");
    reject = false;
    expect(await postComment({ draftId: "d1" }, deps)).toMatchObject({ state: "submitted", remoteId: "901" });
    expect(calls).toHaveLength(2);
  });

  it("an ambiguous failure becomes unknown, is never re-posted, and the owner can mark it posted", async () => {
    const { deps, calls, task } = setup(() => { throw new Error("socket closed"); });
    prepareComment({ taskId: task.id, draftId: "d1", body: "hello" }, deps);
    await expect(postComment({ draftId: "d1" }, deps)).rejects.toMatchObject({ kind: "network" });
    expect(deps.drafts.getDraft("d1")!.state).toBe("unknown");
    await expect(postComment({ draftId: "d1" }, deps)).rejects.toMatchObject({ kind: "conflict" });
    expect(calls).toHaveLength(1);
    expect(markCommentPosted({ draftId: "d1", remoteId: "77" }, deps)).toMatchObject({ state: "submitted", remoteId: "77" });
    expect(calls).toHaveLength(1);
  });

  it("discard removes a pending, failed or unknown draft but never a posted one", async () => {
    const { deps, task } = setup();
    prepareComment({ taskId: task.id, draftId: "d1", body: "a" }, deps);
    discardComment({ draftId: "d1" }, deps);
    expect(deps.drafts.getDraft("d1")).toBeNull();
    prepareComment({ taskId: task.id, draftId: "d2", body: "b" }, deps);
    await postComment({ draftId: "d2" }, deps);
    expect(() => discardComment({ draftId: "d2" }, deps)).toThrowError(expect.objectContaining({ kind: "conflict" }));
    expect(() => discardComment({ draftId: "nope" }, deps)).toThrowError(expect.objectContaining({ kind: "not_found" }));
  });

  it("lists the drafts of a task", () => {
    const { deps, task } = setup();
    prepareComment({ taskId: task.id, draftId: "d1", body: "a" }, deps);
    prepareComment({ taskId: task.id, draftId: "d2", body: "b" }, deps);
    expect(deps.drafts.listDraftsByTask(task.id).map((draft) => draft.id)).toEqual(["d1", "d2"]);
  });
});

describe("listJiraComments", () => {
  it("reads the live comments of a Jira task and refuses a local task", async () => {
    const { deps, task, local } = setup((url) => new Response(JSON.stringify(url.includes("/comment") ? { total: 1, comments: [{ id: "c1", author: { displayName: "Ann" }, created: "2026-12-01T09:00:00.000+0000", body: "live" }] } : {})));
    expect(await listJiraComments(task.id, deps)).toEqual({ total: 1, comments: [{ id: "c1", author: "Ann", createdAt: "2026-12-01T09:00:00.000+0000", body: "live" }] });
    await expect(listJiraComments(local.id, deps)).rejects.toMatchObject({ kind: "not_found" });
  });
});
