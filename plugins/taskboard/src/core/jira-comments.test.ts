import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { createBoard, createTask } from "./board.ts";
import { createConnection } from "./connections.ts";
import { createJiraClient, type FetchLike } from "./jira.ts";
import { discardComment, listJiraComments, markCommentPosted, postApprovedComment, prepareComment, type CommentDeps } from "./jira-comments.ts";
import { createFakeClock, createFakeCommentDrafts, createFakeCredentials, createFakeId, createFakeStore, createFakeWriteLog } from "./testing/fakes.ts";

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
  const log = createFakeWriteLog();
  const deps: CommentDeps = { store, credentials: createFakeCredentials(), idgen: createFakeId(), clock: createFakeClock(), fetchFn, drafts: createFakeCommentDrafts(), log };
  const connection = createConnection({ name: "J", edition: "server", baseUrl: BASE, projectKey: "B", jql: "", credential: "tok" }, deps);
  const board = createBoard("Work", deps);
  store.saveBoard({ id: board.id, name: "Work", connectionId: connection.id });
  const jiraTask = createTask({ boardId: board.id, title: "J" }, deps);
  store.saveTask({ ...jiraTask, origin: "jira", originKey: "B-1" });
  const local = createTask({ boardId: createBoard("Home", deps).id, title: "L" }, deps);
  const draft = (draftId: string, text: string) => prepareComment({ taskId: jiraTask.id, draftId, body: text, threadId: "th1" }, deps);
  return { deps, calls, task: jiraTask, local, log, draft };
}

const sha = (taskId: string, body: string) => createHash("sha256").update(JSON.stringify({ taskId, body })).digest("hex");

describe("comment drafts: nothing reaches Jira without the owner's approval", () => {
  it("prepare saves an immutable pending draft with its content hash and thread, and sends nothing", () => {
    const { calls, task, draft } = setup();
    const saved = draft("d1", "  Needs a retest  ");
    expect(saved).toMatchObject({ id: "d1", taskId: task.id, body: "Needs a retest", state: "pending", remoteId: null, submittedAtIso: null, threadId: "th1" });
    expect(saved.hash).toBe(sha(task.id, "Needs a retest"));
    expect(calls).toEqual([]);
  });

  it("prepare is idempotent for the same draft id and refuses a different body under it (a change is a new draft)", () => {
    const { deps, task, draft } = setup();
    const first = draft("d1", "same");
    expect(draft("d1", "same")).toEqual(first);
    expect(() => draft("d1", "other")).toThrowError(expect.objectContaining({ kind: "conflict" }));
    expect(() => prepareComment({ taskId: "other-task", draftId: "d1", body: "same", threadId: null }, deps)).toThrowError();
  });

  it("keeps at most 20 unposted drafts per task so an agent cannot flood the owner", () => {
    const { deps, draft } = setup();
    for (let i = 0; i < 20; i += 1) draft("d" + i, "c" + i);
    expect(() => draft("d20", "one more")).toThrowError(expect.objectContaining({ kind: "conflict" }));
    expect(draft("d0", "c0").id).toBe("d0");
    discardComment({ draftId: "d3" }, deps);
    expect(draft("d20", "one more").state).toBe("pending");
  });

  it("refuses local tasks, unknown tasks and empty bodies", () => {
    const { deps, task, local } = setup();
    expect(() => prepareComment({ taskId: local.id, body: "x", threadId: null }, deps)).toThrowError(expect.objectContaining({ kind: "not_found" }));
    expect(() => prepareComment({ taskId: "nope", body: "x", threadId: null }, deps)).toThrowError(expect.objectContaining({ kind: "not_found" }));
    expect(() => prepareComment({ taskId: task.id, body: "   ", threadId: null }, deps)).toThrowError(expect.objectContaining({ kind: "invalid" }));
  });

  it("an approval for other content sends nothing", async () => {
    const { deps, calls, task, draft } = setup();
    draft("d1", "hello");
    await expect(postApprovedComment({ draftId: "d1", hash: sha(task.id, "something else") }, deps)).rejects.toMatchObject({ kind: "invalid" });
    await expect(postApprovedComment({ draftId: "d1", hash: "0".repeat(64) }, deps)).rejects.toMatchObject({ kind: "invalid" });
    await expect(postApprovedComment({ draftId: "missing", hash: "0".repeat(64) }, deps)).rejects.toMatchObject({ kind: "not_found" });
    expect(calls).toEqual([]);
    expect(deps.drafts.getDraft("d1")!.state).toBe("pending");
  });

  it("an approved post sends exactly the stored text once, and a repeat is refused without a second request", async () => {
    const { deps, calls, task, draft } = setup();
    const saved = draft("d1", "hello");
    const posted = await postApprovedComment({ draftId: "d1", hash: saved.hash }, deps);
    expect(posted).toMatchObject({ state: "submitted", remoteId: "900" });
    expect(posted.submittedAtIso).not.toBeNull();
    expect(calls.map((call) => [call.method, call.url, call.body])).toEqual([["POST", BASE + "/rest/api/2/issue/B-1/comment", '{"body":"hello"}']]);
    await expect(postApprovedComment({ draftId: "d1", hash: sha(task.id, "hello") }, deps)).rejects.toMatchObject({ kind: "conflict" });
    expect(calls).toHaveLength(1);
  });

  it("two simultaneous approvals send one request", async () => {
    const { deps, calls, draft } = setup();
    const saved = draft("d1", "hello");
    const results = await Promise.allSettled([postApprovedComment({ draftId: "d1", hash: saved.hash }, deps), postApprovedComment({ draftId: "d1", hash: saved.hash }, deps)]);
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect(calls).toHaveLength(1);
  });

  it("a rejected post keeps a failed draft that a new approval can send again", async () => {
    let reject = true;
    const { deps, calls, draft } = setup(() => (reject ? new Response("{}", { status: 400 }) : new Response(JSON.stringify({ id: "901" }))));
    const saved = draft("d1", "hello");
    await expect(postApprovedComment({ draftId: "d1", hash: saved.hash }, deps)).rejects.toMatchObject({ kind: "invalid" });
    expect(deps.drafts.getDraft("d1")!.state).toBe("failed");
    reject = false;
    expect(await postApprovedComment({ draftId: "d1", hash: saved.hash }, deps)).toMatchObject({ state: "submitted", remoteId: "901" });
    expect(calls).toHaveLength(2);
  });

  it("an ambiguous failure becomes unknown, is never re-posted, and the owner can mark it posted", async () => {
    const { deps, calls, log, draft } = setup(() => { throw new Error("socket closed"); });
    const saved = draft("d1", "hello");
    await expect(postApprovedComment({ draftId: "d1", hash: saved.hash }, deps)).rejects.toMatchObject({ kind: "network" });
    expect(deps.drafts.getDraft("d1")!.state).toBe("unknown");
    await expect(postApprovedComment({ draftId: "d1", hash: saved.hash }, deps)).rejects.toMatchObject({ kind: "conflict" });
    expect(calls).toHaveLength(1);
    expect(markCommentPosted({ draftId: "d1", remoteId: "77" }, deps)).toMatchObject({ state: "submitted", remoteId: "77" });
    expect(calls).toHaveLength(1);
    expect(log.entries.map((entry) => [entry.outcome, entry.path])).toEqual([["unknown", "form"], ["marked_posted", "panel_or_rpc"]]);
  });

  it("discard removes a pending, failed or unknown draft but never a posted one", async () => {
    const { deps, draft } = setup();
    draft("d1", "a");
    discardComment({ draftId: "d1" }, deps);
    expect(deps.drafts.getDraft("d1")).toBeNull();
    const second = draft("d2", "b");
    await postApprovedComment({ draftId: "d2", hash: second.hash }, deps);
    expect(() => discardComment({ draftId: "d2" }, deps)).toThrowError(expect.objectContaining({ kind: "conflict" }));
    expect(() => discardComment({ draftId: "nope" }, deps)).toThrowError(expect.objectContaining({ kind: "not_found" }));
  });
});

describe("the journal of external writes", () => {
  it("records when, which task, the hash and length, how permission arrived and the result - never the text", async () => {
    const { deps, task, log, draft } = setup();
    const saved = draft("d1", "Secret-looking text 12345");
    await postApprovedComment({ draftId: "d1", hash: saved.hash }, deps);
    expect(log.entries).toHaveLength(1);
    expect(log.entries[0]).toEqual({ id: expect.any(String), atIso: "2026-01-01T00:00:00.000Z", taskId: task.id, kind: "jira_comment", draftId: "d1", contentHash: sha(task.id, "Secret-looking text 12345"), length: 25, outcome: "submitted", path: "form", remoteId: "900" });
    expect(JSON.stringify(log.entries)).not.toContain("Secret-looking");
  });

  it("records a rejected attempt as failed and an ambiguous one as unknown", async () => {
    const rejected = setup(() => new Response("{}", { status: 400 }));
    const a = rejected.draft("d1", "x");
    await postApprovedComment({ draftId: "d1", hash: a.hash }, rejected.deps).catch(() => undefined);
    expect(rejected.log.entries.map((entry) => entry.outcome)).toEqual(["failed"]);
    const lost = setup(() => { throw new Error("socket"); });
    const b = lost.draft("d1", "x");
    await postApprovedComment({ draftId: "d1", hash: b.hash }, lost.deps).catch(() => undefined);
    expect(lost.log.entries.map((entry) => entry.outcome)).toEqual(["unknown"]);
  });

  it("records a discard with its hash and length", () => {
    const { deps, task, log, draft } = setup();
    draft("d1", "to be dropped");
    discardComment({ draftId: "d1" }, deps);
    expect(log.entries).toEqual([{ id: expect.any(String), atIso: "2026-01-01T00:00:00.000Z", taskId: task.id, kind: "jira_comment", draftId: "d1", contentHash: sha(task.id, "to be dropped"), length: 13, outcome: "discarded", path: "panel_or_rpc", remoteId: null }]);
  });

  it("records nothing for a refused approval", async () => {
    const { deps, log, draft } = setup();
    draft("d1", "x");
    await postApprovedComment({ draftId: "d1", hash: "0".repeat(64) }, deps).catch(() => undefined);
    expect(log.entries).toEqual([]);
  });
});

describe("listJiraComments", () => {
  it("reads the live comments of a Jira task and refuses a local task", async () => {
    const { deps, task, local } = setup((url) => new Response(JSON.stringify(url.includes("/comment") ? { total: 1, comments: [{ id: "c1", author: { displayName: "Ann" }, created: "2026-12-01T09:00:00.000+0000", body: "live" }] } : {})));
    expect(await listJiraComments(task.id, deps)).toEqual({ total: 1, comments: [{ id: "c1", author: "Ann", createdAt: "2026-12-01T09:00:00.000+0000", body: "live" }] });
    await expect(listJiraComments(local.id, deps)).rejects.toMatchObject({ kind: "not_found" });
  });
});
