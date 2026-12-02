import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { registerMeetingRpc } from "../../src/adapters/bb/meetings/rpc.ts";
import { registerTimeRpc } from "../../src/adapters/bb/time/rpc.ts";
import type { ResolveTarget } from "../../src/core/time/contract.ts";

const at = (value: string) => Date.parse(value);
const resolve: ResolveTarget = ({ taskId }) => taskId?.startsWith("ABC-")
  ? [{ projectId: "proj-abc", contractId: "contract-1", taskId, jira: null }] : [];
const eventA = "uid-a#2026-11-05T10:00:00.000Z";
const eventB = "uid-b#2026-11-05T12:00:00.000Z";
const eventC = "gcal:cal:ev_20261105T150000Z";

type Upcoming = { key: string; title: string; startsAt: number; endsAt: number | null; url: string | null; skipped: boolean; meetingId: string | null };
type Meeting = { id: string; title: string; createdAt: number; recordingStartedAt: number | null; endedAt: number | null; durationSec: number; calendarEventKey: string | null };

function fixture(t: TestContext) {
  const { bb, harness } = createFakePluginHost({ pluginId: "makosh-ledger" });
  t.after(() => harness.lifecycle.dispose());
  const state = {
    now: at("2026-11-05T09:00:00Z"),
    upcoming: [] as Upcoming[],
    meetings: [] as Meeting[],
    failing: new Set<string>(),
    calls: [] as string[],
  };
  harness.sdk.stub("plugins.callRpc", ({ pluginId, method, input }: { pluginId: string; method: string; input: { id?: string } }) => {
    assert.equal(pluginId, "meetings");
    state.calls.push(method);
    if (state.failing.has(method)) throw new Error("synthetic outage");
    if (method === "calendar.status") {
      return { configured: true, autoJoin: true, feeds: 1, lastSyncAt: state.now, lastError: null, upcoming: state.upcoming };
    }
    if (method === "meetings.list") return { meetings: state.meetings, nextBefore: null };
    if (method === "meetings.get") {
      const meeting = state.meetings.find(row => row.id === input.id);
      if (!meeting) throw new Error("not found");
      return { meeting };
    }
    throw new Error(`unexpected ${method}`);
  });
  const now = () => new Date(state.now);
  registerTimeRpc(bb, { timeZone: "Europe/Madrid", resolve, now, jira: { list: async () => [], submit: async () => assert.fail() } });
  const service = registerMeetingRpc(bb, { timeZone: "Europe/Madrid", resolve, now, authorize: () => undefined });
  const call = harness.behavior.callRpc.bind(harness.behavior);
  const queue = async (month = "2026-11") => await call("time.meetingQueue", { month }) as {
    items: { eventKey: string | null; meetingId: string | null; state: string; minutes: number | null; recorded: boolean;
      startedAt: string; day: string; match: { kind: string; source?: string; target?: { taskId: string } }; entry: { id: string; state: string } | null }[];
    problems: string[];
  };
  return { state, call, queue, service, harness };
}

const upcoming = (key: string, title: string, startsAt: string, endsAt: string, meetingId: string | null = null): Upcoming =>
  ({ key, title, startsAt: at(startsAt), endsAt: at(endsAt), url: "https://meet.invalid/synthetic", skipped: false, meetingId });
const recording = (id: string, title: string, startedAt: string, durationSec: number, calendarEventKey: string | null): Meeting =>
  ({ id, title, createdAt: at(startedAt) - 60_000, recordingStartedAt: at(startedAt), endedAt: at(startedAt) + durationSec * 1000, durationSec, calendarEventKey });

async function november(t: TestContext) {
  const context = fixture(t);
  const { state, queue } = context;
  state.upcoming = [
    upcoming(eventA, "Синк ABC-123", "2026-11-05T10:00:00Z", "2026-11-05T10:30:00Z", "mtg-1"),
    upcoming(eventB, "Обзор ABC-5", "2026-11-05T12:00:00Z", "2026-11-05T12:30:00Z"),
    upcoming(eventC, "Планирование ABC-6", "2026-11-05T15:00:00Z", "2026-11-05T15:30:00Z"),
  ];
  await queue();
  state.now = at("2026-11-05T13:00:00Z");
  state.upcoming = [];
  state.meetings = [recording("mtg-1", "Синк ABC-123", "2026-11-05T10:01:00Z", 1674, eventA)];
  await queue();
  return context;
}

test("очередь объединяет запись с событием, событие без записи требует проверки, пропавшее до начала снято", async t => {
  const { queue } = await november(t);
  const result = await queue();
  assert.deepEqual(result.problems, []);
  assert.deepEqual(result.items.map(item => [item.eventKey, item.meetingId, item.state, item.minutes, item.recorded, item.startedAt]), [
    [eventA, "mtg-1", "ready", 28, true, "2026-11-05T10:01:00.000Z"],
    [eventB, null, "needsReview", 30, false, "2026-11-05T12:00:00.000Z"],
    [eventC, null, "cancelled", 30, false, "2026-11-05T15:00:00.000Z"],
  ]);
  assert.deepEqual(result.items[0].match, { kind: "matched", source: "issueKey",
    target: { projectId: "proj-abc", contractId: "contract-1", taskId: "ABC-123", jira: null } });
});

test("событие, которое закончилось и пропало из окна Meetings, остаётся в очереди", async t => {
  const { state, queue } = await november(t);
  state.now = at("2026-11-07T09:00:00Z");
  assert.deepEqual((await queue()).items.map(item => [item.eventKey, item.state]), [
    [eventA, "ready"], [eventB, "needsReview"], [eventC, "cancelled"],
  ]);
});

test("сбой Meetings не роняет очередь: сохранённые события и причина", async t => {
  const { state, queue } = await november(t);
  state.failing = new Set(["calendar.status", "meetings.list"]);
  const result = await queue();
  assert.deepEqual(result.problems, ["Плагин встреч недоступен: synthetic outage"]);
  assert.deepEqual(result.items.map(item => [item.eventKey, item.meetingId, item.state]), [
    [eventA, null, "needsReview"], [eventB, null, "needsReview"], [eventC, null, "cancelled"],
  ]);
});

test("событие без записи списывается по расписанию только с подтверждением и один раз", async t => {
  const { call, queue } = await november(t);
  const base = { taskId: "ABC-5", eventKey: eventB };
  await assert.rejects(call("time.meeting", { ...base, id: "e-1" }), /Подтвердите длительность/);
  const draft = await call("time.meeting", { ...base, id: "e-1", confirmed: true }) as { startedAt: string; seconds: number; comment: string; source: string };
  assert.deepEqual([draft.startedAt, draft.seconds, draft.comment, draft.source], ["2026-11-05T12:00:00.000Z", 1800, "", "meeting"]);
  await assert.rejects(call("time.meeting", { ...base, id: "e-2", confirmed: true, minutes: 20 }), /уже внесена/);
  const item = (await queue()).items.find(row => row.eventKey === eventB);
  assert.deepEqual([item?.state, item?.entry], ["submitted", { id: "e-1", state: "draft" }]);
});

test("минуты можно изменить в пределах 1…1440", async t => {
  const { call } = await november(t);
  await assert.rejects(call("time.meeting", { id: "e-1", taskId: "ABC-123", meetingId: "mtg-1", minutes: 1441 }));
  await assert.rejects(call("time.meeting", { id: "e-1", taskId: "ABC-123", meetingId: "mtg-1", minutes: 0 }));
  const draft = await call("time.meeting", { id: "e-1", taskId: "ABC-123", meetingId: "mtg-1", minutes: 45 }) as { seconds: number };
  assert.equal(draft.seconds, 2700);
});

test("запись и её событие — одна встреча: повтор в любом порядке отклоняется", async t => {
  const { call, state } = await november(t);
  const draft = await call("time.meeting", { id: "r-1", taskId: "ABC-123", meetingId: "mtg-1" }) as { seconds: number; startedAt: string };
  assert.deepEqual([draft.seconds, draft.startedAt], [1680, "2026-11-05T10:01:00.000Z"]);
  await assert.rejects(call("time.meeting", { id: "r-2", taskId: "ABC-123", meetingId: "mtg-1" }), /уже внесена/);
  await assert.rejects(call("time.meeting", { id: "r-3", taskId: "ABC-123", eventKey: eventA, confirmed: true }), /уже внесена/);

  state.meetings.push(recording("mtg-2", "Обзор ABC-5", "2026-11-05T12:00:00Z", 1500, eventB));
  await call("time.meeting", { id: "b-1", taskId: "ABC-5", eventKey: eventB, confirmed: true });
  await assert.rejects(call("time.meeting", { id: "b-2", taskId: "ABC-5", meetingId: "mtg-2" }), /уже внесена/);
});

test("событие с записью списывается по записи и без подтверждения", async t => {
  const { call } = await november(t);
  const draft = await call("time.meeting", { id: "a-1", taskId: "ABC-123", eventKey: eventA }) as { seconds: number; sourceId: string };
  assert.deepEqual([draft.seconds, draft.sourceId], [1680, "mtg-1"]);
});

test("пропущенная встреча возвращается в очередь", async t => {
  const { call, queue } = await november(t);
  await call("time.meetingSkip", { subject: eventA, skipped: true });
  assert.equal((await queue()).items[0].state, "skipped");
  await call("time.meetingSkip", { subject: eventA, skipped: false });
  assert.equal((await queue()).items[0].state, "ready");
});

test("привязка встречи главнее серии, снятие привязки возвращает подбор по названию", async t => {
  const { call, queue } = await november(t);
  await call("time.meetingBind", { scope: "series", subject: "uid-a", taskId: "ABC-7", projectId: "proj-abc" });
  assert.deepEqual((await queue()).items[0].match, { kind: "matched", source: "series",
    target: { projectId: "proj-abc", contractId: "contract-1", taskId: "ABC-7", jira: null } });
  await call("time.meetingBind", { scope: "meeting", subject: eventA, taskId: "ABC-8", projectId: "proj-abc" });
  assert.equal((await queue()).items[0].match.target?.taskId, "ABC-8");
  await call("time.meetingUnbind", { scope: "meeting", subject: eventA });
  await call("time.meetingUnbind", { scope: "series", subject: "uid-a" });
  assert.deepEqual([(await queue()).items[0].match.source, (await queue()).items[0].match.target?.taskId], ["issueKey", "ABC-123"]);
});

test("задачи для встреч проекта: добавить, получить, убрать", async t => {
  const { call } = fixture(t);
  await call("time.meetingTaskAdd", { projectId: "proj-abc", key: "ABC-9", title: "Созвоны" });
  assert.deepEqual(await call("time.meetingTaskAdd", { projectId: "proj-abc", key: "ABC-10", title: "Демо" }), {
    tasks: [{ key: "ABC-10", title: "Демо" }, { key: "ABC-9", title: "Созвоны" }],
  });
  await assert.rejects(call("time.meetingTaskAdd", { projectId: "proj-abc", key: "ABC-01", title: "Ноль" }));
  assert.deepEqual(await call("time.meetingTaskRemove", { projectId: "proj-abc", key: "ABC-10" }), { tasks: [{ key: "ABC-9", title: "Созвоны" }] });
  assert.deepEqual(await call("time.meetingTasks", { projectId: "proj-abc" }), { tasks: [{ key: "ABC-9", title: "Созвоны" }] });
});

test("день записи — в часовом поясе учёта: 23:30 по Мадриду 30.11 остаётся в ноябре", async t => {
  const { state, queue, call } = fixture(t);
  state.now = at("2026-12-01T09:00:00Z");
  state.meetings = [recording("mtg-late", "Поздний ABC-1", "2026-11-30T22:30:00Z", 600, null)];
  assert.deepEqual((await queue("2026-11")).items.map(item => [item.meetingId, item.day]), [["mtg-late", "2026-11-30"]]);
  assert.deepEqual((await queue("2026-12")).items, []);
  const draft = await call("time.meeting", { id: "late", taskId: "ABC-1", meetingId: "mtg-late" }) as { startedAt: string };
  assert.equal(draft.startedAt, "2026-11-30T22:30:00.000Z");
});

test("расписание раз в час обновляет снимок календаря", async t => {
  const { state, service, queue } = fixture(t);
  state.upcoming = [upcoming(eventA, "Синк ABC-123", "2026-11-05T10:00:00Z", "2026-11-05T10:30:00Z")];
  await service.refresh();
  state.upcoming = [];
  state.failing = new Set(["calendar.status"]);
  assert.deepEqual((await queue()).items.map(item => [item.eventKey, item.state]), [[eventA, "upcoming"]]);
});
