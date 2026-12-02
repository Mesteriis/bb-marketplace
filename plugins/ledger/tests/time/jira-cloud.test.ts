import assert from "node:assert/strict";
import { test } from "node:test";
import { createJiraCloudTime } from "../../src/adapters/bb/time/jira-cloud.ts";

test("Jira paginates issues and worklogs, preserving outside-BB work and a write correlation", async () => {
  const calls: string[] = [];
  const row = {
    id: "200", started: "2026-10-12T10:00:00.000+0200",
    updated: "2026-10-12T10:30:00.000+0200", timeSpentSeconds: 1800, author: { accountId: "owner" },
  };
  const jira = createJiraCloudTime([{
    instance: "jira-itq", projects: ["WEB"], accountId: "owner",
    async request(path, init) {
      calls.push(path);
      if (path.endsWith("/search/jql")) {
        const input = JSON.parse(String(init?.body));
        assert.match(input.jql, /project in \(WEB\)/);
        return input.nextPageToken
          ? { issues: [{ key: "WEB-2" }], isLast: true }
          : { issues: [{ key: "WEB-1" }], nextPageToken: "page2", isLast: false };
      }
      if (init?.method === "POST") {
        assert.match(path, /WEB-1\/worklog\?adjustEstimate=leave$/);
        const input = JSON.parse(String(init.body));
        assert.deepEqual(input.properties, [{ key: "makosh-ledger.entry", value: "ledger-1" }]);
        assert.equal(input.started, "2026-10-12T08:00:00.000+0000");
        return { ...row, id: "202" };
      }
      if (path.includes("WEB-2")) return { startAt: 0, total: 0, worklogs: [] };
      return path.includes("startAt=0")
        ? { startAt: 0, total: 2, worklogs: [{ ...row, id: "201", author: { accountId: "other" } }] }
        : { startAt: 1, total: 2, worklogs: [row] };
    },
  }], "Europe/Madrid");
  const existing = await jira.list({ from: "2026-10-12", through: "2026-10-12" });
  assert.deepEqual(existing.map(row => [row.remoteId, row.correlationId, row.startedAt, row.seconds]),
    [["200", null, "2026-10-12T08:00:00.000Z", 1800]]);
  assert.equal(calls.length, 5);
  const saved = await jira.submit({
    id: "ledger-1", jira: { instance: "jira-itq", issueKey: "WEB-1" },
    startedAt: "2026-10-12T08:00:00.000Z", seconds: 1800, comment: "Trabajo",
  });
  assert.deepEqual([saved.remoteId, saved.correlationId], ["202", "ledger-1"]);
  await assert.rejects(jira.submit({
    id: "ledger-2", jira: { instance: "jira-itq", issueKey: "OTHER-1" },
    startedAt: "2026-10-12T08:00:00.000Z", seconds: 1800, comment: "",
  }), /настроенные проекты/);
  assert.equal(calls.length, 6);
});

test("Jira lookup finds the current task by instance and worklog ID and distinguishes a missing row", async () => {
  const calls: string[] = [];
  let visible = true;
  const jira = createJiraCloudTime([{
    instance: "jira-itq", projects: ["WEB"], accountId: "owner",
    async request(path, init) {
      calls.push(path);
      if (path === "/rest/api/3/worklog/list?expand=properties") {
        assert.deepEqual(JSON.parse(String(init?.body)), { ids: [42] });
        return visible ? [{
          id: "42", issueId: "99", started: "2026-10-13T08:00:00Z", updated: "2026-10-13T10:00:00Z",
          timeSpentSeconds: 1800, author: { accountId: "owner" },
        }] : [];
      }
      assert.equal(path, "/rest/api/3/issue/99?fields=key");
      return { key: "WEB-8" };
    },
  }], "UTC");
  assert.deepEqual(await jira.lookup?.("jira-itq", "42"), {
    status: "current",
    worklog: {
      instance: "jira-itq", remoteId: "42", issueKey: "WEB-8", correlationId: null,
      seconds: 1800, startedAt: "2026-10-13T08:00:00.000Z", updatedAt: 1791885600000,
    },
  });
  visible = false;
  assert.deepEqual(await jira.lookup?.("jira-itq", "42"), { status: "missing" });
  assert.deepEqual(await jira.lookup?.("archive-only", "42"), { status: "unconfigured" });
  assert.equal(calls.length, 3);
});
