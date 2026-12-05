import { describe, expect, it } from "vitest";
import { createConnection } from "./connections.ts";
import { toSummary, type FetchLike } from "./jira.ts";
import { fetchIssues, type SyncDeps } from "./sync.ts";
import { createFakeClock, createFakeCredentials, createFakeId, createFakeStore } from "./testing/fakes.ts";

const BASE = "https://jira.example.com";

const FULL = {
  key: "B-7",
  fields: {
    summary: "Fix login",
    status: { name: "To do", id: "1" },
    issuetype: { name: "Task" },
    labels: [],
    assignee: null,
    priority: { name: "High", id: "2" },
    duedate: "2026-12-31",
    parent: { key: "B-1", fields: { summary: "Epic auth" } },
    subtasks: [{ key: "B-8" }, { key: "B-9" }],
    issuelinks: [{ id: "1" }, { id: "2" }, { id: "3" }],
    timetracking: { originalEstimateSeconds: 28800, remainingEstimateSeconds: 7200 },
    fixVersions: [{ name: "1.2" }, { name: "1.3" }],
  },
};

describe("Jira issue fields", () => {
  it("reads priority, due date, parent, counts, estimate and fix versions", () => {
    expect(toSummary(FULL, BASE)!.jiraFields).toEqual({
      priority: "High",
      dueDate: "2026-12-31",
      parent: { key: "B-1", summary: "Epic auth" },
      subtaskCount: 2,
      linkCount: 3,
      estimateSeconds: 28800,
      remainingSeconds: 7200,
      fixVersions: ["1.2", "1.3"],
    });
  });

  it("uses nulls and zeros when the issue carries none of them", () => {
    const bare = { key: "B-7", fields: { summary: "S", status: { name: "To do" }, issuetype: { name: "Task" } } };
    expect(toSummary(bare, BASE)!.jiraFields).toEqual({ priority: null, dueDate: null, parent: null, subtaskCount: 0, linkCount: 0, estimateSeconds: null, remainingSeconds: null, fixVersions: [] });
  });

  it("drops malformed values instead of failing", () => {
    const bad = { key: "B-7", fields: { summary: "S", priority: 5, duedate: "tomorrow", parent: { fields: {} }, subtasks: "x", issuelinks: null, timetracking: { originalEstimateSeconds: -5, remainingEstimateSeconds: "9" }, fixVersions: [null, { name: "" }, { name: "ok" }] } };
    expect(toSummary(bad, BASE)!.jiraFields).toEqual({ priority: null, dueDate: null, parent: null, subtaskCount: 0, linkCount: 0, estimateSeconds: null, remainingSeconds: null, fixVersions: ["ok"] });
  });

  it("keeps at most 10 fix versions", () => {
    const many = { key: "B-7", fields: { summary: "S", fixVersions: Array.from({ length: 15 }, (_, i) => ({ name: "v" + i })) } };
    expect(toSummary(many, BASE)!.jiraFields.fixVersions).toEqual(Array.from({ length: 10 }, (_, i) => "v" + i));
  });
});

describe("fetchIssues stores the fields", () => {
  function setup(issues: () => unknown[]) {
    const bodies: unknown[] = [];
    const fetchFn: FetchLike = async (_url, init) => {
      bodies.push(JSON.parse(String(init.body)));
      return new Response(JSON.stringify({ issues: issues(), total: issues().length }));
    };
    const store = createFakeStore();
    const deps: SyncDeps = { store, credentials: createFakeCredentials(), idgen: createFakeId(), clock: createFakeClock(), fetchFn };
    const connection = createConnection({ name: "J", edition: "server", baseUrl: BASE, projectKey: "B", jql: "", credential: "tok" }, deps);
    return { deps, store, connection, bodies };
  }

  it("requests the extra fields and saves them on the task", async () => {
    const { deps, store, connection, bodies } = setup(() => [FULL]);
    await fetchIssues(connection.id, deps);
    expect((bodies[0] as { fields: string[] }).fields).toEqual(expect.arrayContaining(["priority", "duedate", "parent", "subtasks", "issuelinks", "timetracking", "fixVersions"]));
    const task = store.listTasks(store.listBoards()[0]!.id)[0]!;
    expect(task.jiraFields).toMatchObject({ priority: "High", dueDate: "2026-12-31", estimateSeconds: 28800 });
  });

  it("refreshes the fields on the next fetch", async () => {
    let current: unknown[] = [FULL];
    const { deps, store, connection } = setup(() => current);
    await fetchIssues(connection.id, deps);
    current = [{ ...FULL, fields: { ...FULL.fields, priority: { name: "Low" }, duedate: null } }];
    await fetchIssues(connection.id, deps);
    const task = store.listTasks(store.listBoards()[0]!.id)[0]!;
    expect(task.jiraFields).toMatchObject({ priority: "Low", dueDate: null });
  });
});
