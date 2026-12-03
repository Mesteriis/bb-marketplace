import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { setup } from "../server/fixture.ts";

const at = (value: string) => Date.parse(value);
const eventKey = "uid-sync#2026-11-05T10:00:00.000Z";

async function server(t: TestContext, meetingsDown: boolean) {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-11-05T09:00:00Z") });
  const env = await setup(t);
  env.harness.sdk.stub("plugins.callRpc", ({ method }: { method: string }) => {
    if (meetingsDown) throw new Error("plugin meetings is not installed");
    if (method === "calendar.status") {
      return { configured: true, autoJoin: false, feeds: 1, lastSyncAt: at("2026-11-05T08:55:00Z"), lastError: null, upcoming: [
        { key: eventKey, title: "Синк ABC-123", startsAt: at("2026-11-05T10:00:00Z"), endsAt: at("2026-11-05T10:30:00Z"),
          url: "https://meet.invalid/synthetic", skipped: false, meetingId: null },
      ] };
    }
    if (method === "meetings.list") return { meetings: [], nextBefore: null };
    throw new Error(`unexpected ${method}`);
  });
  let token = await env.unlock();
  const call = (method: string, input: Record<string, unknown>) => env.rpc(method, { token, ...input });
  const relock = async () => { token = await env.unlock(); };
  for (const record of [
    { kind: "business", id: "biz", name: "Synthetic", timeZone: "Europe/Madrid" },
    { kind: "client", id: "client", businessId: "biz", name: "Synthetic" },
    { kind: "project", id: "proj-abc", clientId: "client", name: "Synthetic", jiraInstance: "jira-a", jiraProjectKey: "ABC" },
    { kind: "contract", id: "contract-1", clientId: "client", reference: "A" },
    { kind: "rate", id: "rate", contractId: "contract-1", projectId: "proj-abc", startsOn: "2026-11-01", endsBefore: null,
      unit: "hour", currency: "EUR", minor: "4000", source: "Реестр" },
  ]) await call("registry.add", record);
  return { ...env, call, relock };
}

test("очередь встреч доступна владельцу и подбирает задачу по ключу проекта Ledger", async t => {
  const { call, harness, relock } = await server(t, false);
  await call("time.meetingQueue", { month: "2026-11" });
  t.mock.timers.setTime(at("2026-11-05T11:00:00Z"));
  await relock();
  const queue = await call("time.meetingQueue", { month: "2026-11" }) as {
    problems: string[]; items: { eventKey: string; state: string; minutes: number; match: unknown }[];
  };
  assert.deepEqual(queue.problems, []);
  assert.deepEqual(queue.items.map(item => [item.eventKey, item.state, item.minutes, item.match]), [[eventKey, "needsReview", 30, {
    kind: "matched", source: "issueKey",
    target: { projectId: "proj-abc", contractId: "contract-1", taskId: "ABC-123", jira: { instance: "jira-a", issueKey: "ABC-123" } },
  }]]);
  assert.ok(harness.registrations.schedules.some(row => row.name === "meetings-calendar" && row.cron === "0 * * * *"));
  const draft = await call("time.meeting", { id: "sync", taskId: "ABC-123", eventKey, confirmed: true }) as { seconds: number; comment: string };
  assert.deepEqual([draft.seconds, draft.comment], [1800, ""]);
});

test("без плагина встреч экран времени работает и называет причину, а не молчит", async t => {
  const { call, harness } = await server(t, true);
  const workspace = await call("workspace.time", {}) as { meetings: unknown[]; meetingsProblem: string | null };
  assert.deepEqual([workspace.meetings, workspace.meetingsProblem], [[], "Плагин встреч недоступен: plugin meetings is not installed"]);
  const queue = await call("time.meetingQueue", { month: "2026-11" }) as { items: unknown[]; problems: string[] };
  assert.deepEqual(queue, { month: "2026-11", items: [], timeZone: "Europe/Moscow", problems: ["Плагин встреч недоступен: plugin meetings is not installed"] });
  await harness.runSchedule("meetings-calendar");
  assert.ok(harness.inspection.logEntries.some(row => row.level === "warn" && row.message === "Плагин встреч недоступен: plugin meetings is not installed"));
});
