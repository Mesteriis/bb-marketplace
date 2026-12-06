import { describe, expect, it } from "vitest";
import { createConnection } from "./connections.ts";
import { JIRA_RESPONSE_MAX_BYTES, type FetchLike } from "./jira.ts";
import { fetchIssues, type SyncDeps } from "./sync.ts";
import { createFakeClock, createFakeCredentials, createFakeId, createFakeStore } from "./testing/fakes.ts";

const BASE = "https://jira.example.com";

function issue(key: string, withCounts: boolean) {
  return { key, fields: { summary: "Issue " + key, status: { name: "To do", id: "1" }, issuetype: { name: "Task" }, labels: [], assignee: null, ...(withCounts ? { subtasks: [{ key: key + "-s" }], issuelinks: [{ id: "1" }, { id: "2" }] } : {}) } };
}

type Body = { maxResults: number; fields: string[] };

function setup(tooLarge: (body: Body) => boolean) {
  const bodies: Body[] = [];
  const fetchFn: FetchLike = async (_url, init) => {
    const body = JSON.parse(String(init.body)) as Body;
    bodies.push(body);
    if (tooLarge(body)) return new Response("{}", { headers: { "Content-Length": String(JIRA_RESPONSE_MAX_BYTES + 1) } });
    const withCounts = body.fields.includes("subtasks");
    return new Response(JSON.stringify({ issues: [issue("B-1", withCounts), issue("B-2", withCounts)], total: 2 }));
  };
  const store = createFakeStore();
  const deps: SyncDeps = { store, credentials: createFakeCredentials(), idgen: createFakeId(), clock: createFakeClock(), fetchFn };
  const connection = createConnection({ name: "J", edition: "server", baseUrl: BASE, projectKey: "B", jql: "", credential: "tok" }, deps);
  const tasks = () => store.listTasks(store.listBoards()[0]!.id);
  return { deps, connection, bodies, tasks };
}

describe("an oversized Jira page degrades instead of failing the sync", () => {
  it("retries the page with fewer issues and keeps the counts", async () => {
    const { deps, connection, bodies, tasks } = setup((body) => body.maxResults > 25);
    expect((await fetchIssues(connection.id, deps)).imported).toBe(2);
    expect(bodies.map((body) => body.maxResults)).toEqual([50, 25]);
    expect(tasks()[0]!.jiraFields).toMatchObject({ subtaskCount: 1, linkCount: 2 });
  });

  it("falls back to smaller pages in two steps before dropping fields", async () => {
    const { deps, connection, bodies } = setup((body) => body.maxResults > 10);
    await fetchIssues(connection.id, deps);
    expect(bodies.map((body) => body.maxResults)).toEqual([50, 25, 10]);
  });

  it("drops subtasks and issuelinks when small pages are still too large, marking the counts unknown", async () => {
    const { deps, connection, bodies, tasks } = setup((body) => body.fields.includes("subtasks"));
    expect((await fetchIssues(connection.id, deps)).imported).toBe(2);
    expect(bodies.map((body) => [body.maxResults, body.fields.includes("subtasks"), body.fields.includes("issuelinks")])).toEqual([[50, true, true], [25, true, true], [10, true, true], [50, false, false]]);
    expect(tasks().map((task) => task.title)).toEqual(["Issue B-1", "Issue B-2"]);
    expect(tasks()[0]!.jiraFields).toMatchObject({ subtaskCount: null, linkCount: null, priority: null });
  });

  it("also steps the lean request down when full-size lean pages are still too large", async () => {
    const { deps, connection, bodies, tasks } = setup((body) => body.fields.includes("subtasks") || body.maxResults > 10);
    expect((await fetchIssues(connection.id, deps)).imported).toBe(2);
    expect(bodies.map((body) => [body.maxResults, body.fields.includes("subtasks")])).toEqual([[50, true], [25, true], [10, true], [50, false], [25, false], [10, false]]);
    expect(tasks()).toHaveLength(2);
  });

  it("still fails with a clear refusal when even the lean request is too large", async () => {
    const { deps, connection, tasks } = setup(() => true);
    await expect(fetchIssues(connection.id, deps)).rejects.toMatchObject({ kind: "too_large" });
    expect(tasks()).toEqual([]);
  });
});
