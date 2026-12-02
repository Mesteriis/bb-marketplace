import assert from "node:assert/strict";
import { test } from "node:test";
import { issueKeys, matchTask, seriesOf } from "../../src/core/meetings/match.ts";
import { buildQueue, recordedMinutes, scheduledMinutes } from "../../src/core/meetings/queue.ts";
import type { QueueSources } from "../../src/core/meetings/queue.ts";
import type { ResolveTarget, Target } from "../../src/core/time/contract.ts";

// Ledger knows Jira project ABC (a contract with a daily rate in November 2026); XYZ is not in Ledger.
const resolve: ResolveTarget = ({ day, taskId }) => {
  if (!taskId?.startsWith("ABC-") || !day.startsWith("2026-11")) return [];
  return [{ projectId: "proj-abc", contractId: "contract-1", taskId, jira: { instance: "jira-a", issueKey: taskId } }];
};
const abc = (taskId: string): Target => ({ projectId: "proj-abc", contractId: "contract-1", taskId, jira: { instance: "jira-a", issueKey: taskId } });

test("ключи задач берутся из названия по выражению MacTower", () => {
  assert.deepEqual(issueKeys("Синк ABC-123"), ["ABC-123"]);
  assert.deepEqual(issueKeys("ABC-2 и ABC-1, снова ABC-2"), ["ABC-1", "ABC-2"]);
  assert.deepEqual(issueKeys("AB-0 и AB-01"), []);
  assert.deepEqual(issueKeys("1ABC-1 ABC-10 ABC-9 ABC-12345678901"), ["ABC-9", "ABC-10"]);
});

test("ключ проекта из названия даёт задачу, несколько ключей — кандидатов по возрастанию", () => {
  assert.deepEqual(matchTask({ title: "Синк ABC-123", day: "2026-11-05", resolve }),
    { kind: "matched", source: "issueKey", target: abc("ABC-123") });
  assert.deepEqual(matchTask({ title: "ABC-2 и ABC-1", day: "2026-11-05", resolve }),
    { kind: "ambiguous", candidates: [abc("ABC-1"), abc("ABC-2")] });
  assert.deepEqual(matchTask({ title: "XYZ-7 и ABC-5", day: "2026-11-05", resolve }),
    { kind: "matched", source: "issueKey", target: abc("ABC-5") });
  assert.deepEqual(matchTask({ title: "XYZ-7", day: "2026-11-05", resolve }), { kind: "unassigned" });
  assert.deepEqual(matchTask({ title: "Синк ABC-123", day: "2026-12-05", resolve }), { kind: "unassigned" });
});

test("ручная привязка встречи главнее серии, серия главнее ключа в названии", () => {
  const meeting = { taskId: "ABC-1", projectId: "proj-abc", contractId: null };
  const series = { taskId: "ABC-2", projectId: "proj-abc", contractId: null };
  assert.deepEqual(matchTask({ title: "ABC-3", day: "2026-11-05", resolve, meeting, series }),
    { kind: "matched", source: "manual", target: abc("ABC-1") });
  assert.deepEqual(matchTask({ title: "ABC-3", day: "2026-11-05", resolve, series }),
    { kind: "matched", source: "series", target: abc("ABC-2") });
  assert.deepEqual(matchTask({ title: "ABC-3", day: "2026-12-05", resolve, series }), { kind: "unassigned" });
});

test("серия выводится из ключа события", () => {
  assert.equal(seriesOf("uid-1#2026-11-05T10:00:00.000Z"), "uid-1");
  assert.equal(seriesOf("uid#with#hash#2026-11-05T10:00:00.000Z"), "uid#with#hash");
  assert.equal(seriesOf("gcal:cal#tag:abc_20261105T100000Z"), "gcal:cal#tag:abc");
  assert.equal(seriesOf("gcal:cal:abc"), null);
  assert.equal(seriesOf("plain"), null);
});

test("длительность записи округляется вверх до минуты, без записи берётся расписание", () => {
  assert.equal(recordedMinutes(1674), 28);
  assert.equal(recordedMinutes(1680), 28);
  assert.equal(recordedMinutes(1681), 29);
  assert.equal(recordedMinutes(0), null);
  assert.equal(scheduledMinutes(Date.parse("2026-11-05T10:00:00Z"), Date.parse("2026-11-05T10:30:00Z")), 30);
  assert.equal(scheduledMinutes(Date.parse("2026-11-05T10:00:00Z"), null), null);
});

const at = (value: string) => Date.parse(value);
function sources(overrides: Partial<QueueSources> = {}): QueueSources {
  return {
    month: "2026-11", timeZone: "Europe/Madrid", now: at("2026-11-20T12:00:00Z"), resolve,
    events: [], recordings: [], recordingsComplete: true, bindings: [], skips: [], claims: [], ...overrides,
  };
}
const event = (key: string, title: string, startsAt: string, endsAt: string | null, extra: Partial<QueueSources["events"][number]> = {}) =>
  ({ key, series: seriesOf(key), title, startsAt: at(startsAt), endsAt: endsAt === null ? null : at(endsAt), meetingId: null, removed: false, ...extra });
const recording = (id: string, title: string, startedAt: string, durationSec: number, eventKey: string | null = null) =>
  ({ id, title, recordingStartedAt: at(startedAt), endedAt: at(startedAt) + durationSec * 1000, durationSec, eventKey });

test("запись и событие с одним ключом — один элемент с длиной записи", () => {
  const key = "uid-1#2026-11-05T10:00:00.000Z";
  const queue = buildQueue(sources({
    events: [event(key, "Синк ABC-1", "2026-11-05T10:00:00Z", "2026-11-05T10:30:00Z", { meetingId: "mtg-1" })],
    recordings: [recording("mtg-1", "Синк ABC-1", "2026-11-05T10:02:00Z", 1674, key)],
  }));
  assert.deepEqual(queue, [{
    eventKey: key, eventKeys: [key], subjects: [key, "mtg-1"], meetingId: "mtg-1", series: "uid-1", title: "Синк ABC-1", day: "2026-11-05",
    startedAt: "2026-11-05T10:02:00.000Z", minutes: 28, recorded: true, state: "ready",
    match: { kind: "matched", source: "issueKey", target: abc("ABC-1") }, entry: null,
  }]);
});

test("событие без записи требует проверки длительности, его начало — по расписанию", () => {
  const [item] = buildQueue(sources({
    events: [event("uid-2#2026-11-06T10:00:00.000Z", "Обзор ABC-4", "2026-11-06T10:00:00Z", "2026-11-06T10:30:00Z")],
  }));
  assert.deepEqual([item.startedAt, item.minutes, item.recorded, item.state], ["2026-11-06T10:00:00.000Z", 30, false, "needsReview"]);
});

test("состояния элементов идут в порядке проекта", () => {
  const key = (n: number) => `uid-${n}#2026-11-0${n}T10:00:00.000Z`;
  const queue = buildQueue(sources({
    now: at("2026-11-09T10:10:00Z"),
    events: [
      event(key(1), "ABC-1", "2026-11-01T10:00:00Z", "2026-11-01T10:30:00Z", { removed: true }),
      event(key(2), "ABC-1", "2026-11-02T10:00:00Z", "2026-11-02T10:30:00Z"),
      event(key(3), "ABC-1", "2026-11-03T10:00:00Z", "2026-11-03T10:30:00Z"),
      event(key(4), "Без ключа", "2026-11-04T10:00:00Z", "2026-11-04T10:30:00Z"),
      event(key(5), "ABC-1 ABC-2", "2026-11-05T10:00:00Z", "2026-11-05T10:30:00Z"),
      event(key(9), "ABC-1", "2026-11-09T10:00:00Z", "2026-11-09T10:30:00Z"),
    ],
    claims: [{ subject: key(2), entryId: "entry-2", entryState: "submitted" }],
    skips: [key(3)],
  }));
  assert.deepEqual(queue.map(item => [item.eventKey, item.state]), [
    [key(1), "cancelled"], [key(2), "submitted"], [key(3), "skipped"],
    [key(4), "unassigned"], [key(5), "ambiguous"], [key(9), "upcoming"],
  ]);
  assert.deepEqual(queue[1].entry, { id: "entry-2", state: "submitted" });
});

test("ручная привязка встречи находит запись без события, учтённая запись помечается по её id", () => {
  const queue = buildQueue(sources({
    recordings: [recording("mtg-7", "Разговор", "2026-11-07T09:00:00Z", 600), recording("mtg-8", "ABC-1", "2026-11-08T09:00:00Z", 600)],
    bindings: [{ scope: "meeting", subject: "mtg-7", taskId: "ABC-9", projectId: "proj-abc", contractId: null }],
    claims: [{ subject: "mtg-8", entryId: "e-8", entryState: "draft" }],
  }));
  assert.deepEqual(queue.map(item => [item.meetingId, item.eventKey, item.state, item.match.kind === "matched" && item.match.source]), [
    ["mtg-7", null, "ready", "manual"], ["mtg-8", null, "submitted", "issueKey"],
  ]);
});

test("день записи считается в часовом поясе учёта, месяц отбирается по нему", () => {
  const queue = buildQueue(sources({
    recordings: [
      recording("late", "ABC-1", "2026-11-30T22:30:00Z", 600),
      recording("october", "ABC-1", "2026-10-31T22:30:00Z", 600),
      recording("first", "ABC-1", "2026-10-31T23:30:00Z", 600),
      recording("december", "ABC-1", "2026-11-30T23:30:00Z", 600),
    ],
  }));
  assert.deepEqual(queue.map(item => [item.meetingId, item.day]), [["first", "2026-11-01"], ["late", "2026-11-30"]]);
});

const ics = "uid-x#2026-11-10T10:00:00.000Z";
const google = "gcal:cal:evx_20261110T100000Z";

test("одна встреча из двух календарей — один элемент: по общему meetingId или по времени и названию", () => {
  const byTime = buildQueue(sources({ events: [
    event(ics, "Синк ABC-1", "2026-11-10T10:00:00Z", "2026-11-10T10:30:00Z"),
    event(google, "  синк abc-1 ", "2026-11-10T10:00:00Z", "2026-11-10T10:30:00Z"),
    event("uid-y#2026-11-10T10:00:00.000Z", "Другая", "2026-11-10T10:00:00Z", "2026-11-10T10:30:00Z"),
  ] }));
  assert.deepEqual(byTime.map(item => [item.eventKey, item.eventKeys, item.subjects]), [
    [google, [google, ics], [google, ics]],
    ["uid-y#2026-11-10T10:00:00.000Z", ["uid-y#2026-11-10T10:00:00.000Z"], ["uid-y#2026-11-10T10:00:00.000Z"]],
  ]);
  const byMeeting = buildQueue(sources({
    events: [
      event(ics, "Синк ABC-1", "2026-11-10T10:00:00Z", "2026-11-10T10:30:00Z", { meetingId: "mtg-x" }),
      event(google, "Sync", "2026-11-10T10:05:00Z", "2026-11-10T10:30:00Z", { meetingId: "mtg-x" }),
    ],
    recordings: [recording("mtg-x", "Синк ABC-1", "2026-11-10T10:01:00Z", 600, ics)],
    claims: [{ subject: google, entryId: "e-x", entryState: "draft" }],
  }));
  assert.deepEqual(byMeeting.map(item => [item.eventKeys, item.meetingId, item.state, item.minutes]), [
    [[google, ics], "mtg-x", "submitted", 10],
  ]);
});

test("пропуск и привязка встречи по любому ключу близнеца действуют на весь элемент", () => {
  const events = [
    event(ics, "Синк", "2026-11-10T10:00:00Z", "2026-11-10T10:30:00Z"),
    event(google, "Синк", "2026-11-10T10:00:00Z", "2026-11-10T10:30:00Z"),
  ];
  assert.equal(buildQueue(sources({ events, skips: [ics] }))[0].state, "skipped");
  const bound = buildQueue(sources({ events, bindings: [{ scope: "meeting", subject: ics, taskId: "ABC-3", projectId: "proj-abc", contractId: null }] }));
  assert.deepEqual([bound[0].state, bound[0].match], ["needsReview", { kind: "matched", source: "manual", target: abc("ABC-3") }]);
  const series = buildQueue(sources({ events, bindings: [{ scope: "series", subject: "uid-x", taskId: "ABC-4", projectId: "proj-abc", contractId: null }] }));
  assert.deepEqual(series[0].match, { kind: "matched", source: "series", target: abc("ABC-4") });
});

test("запись без ссылки на календарь сводится с единственным событием, в интервал которого попадает", () => {
  const solo = event("uid-s#2026-11-12T10:00:00.000Z", "Синк ABC-1", "2026-11-12T10:00:00Z", "2026-11-12T11:00:00Z");
  const early = buildQueue(sources({ events: [solo], recordings: [recording("rec-1", "Встреча", "2026-11-12T09:50:00Z", 600)] }));
  assert.deepEqual(early.map(item => [item.eventKey, item.meetingId, item.recorded]), [["uid-s#2026-11-12T10:00:00.000Z", "rec-1", true]]);
  const tooEarly = buildQueue(sources({ events: [solo], recordings: [recording("rec-1", "Встреча", "2026-11-12T09:49:00Z", 600)] }));
  assert.deepEqual(tooEarly.map(item => [item.eventKey, item.meetingId]), [[null, "rec-1"], ["uid-s#2026-11-12T10:00:00.000Z", null]]);
  const other = event("uid-o#2026-11-12T10:30:00.000Z", "Другая", "2026-11-12T10:30:00Z", "2026-11-12T11:30:00Z");
  const two = buildQueue(sources({ events: [solo, other], recordings: [recording("rec-1", "Встреча", "2026-11-12T10:40:00Z", 600)] }));
  assert.deepEqual(two.map(item => [item.eventKey, item.meetingId]), [
    ["uid-s#2026-11-12T10:00:00.000Z", null], ["uid-o#2026-11-12T10:30:00.000Z", null], [null, "rec-1"],
  ]);
  const taken = buildQueue(sources({
    events: [{ ...solo, meetingId: "rec-0" }],
    recordings: [recording("rec-0", "Синк", "2026-11-12T10:00:00Z", 600, solo.key), recording("rec-1", "Встреча", "2026-11-12T10:20:00Z", 600)],
  }));
  assert.deepEqual(taken.map(item => [item.eventKey, item.meetingId]), [["uid-s#2026-11-12T10:00:00.000Z", "rec-0"], [null, "rec-1"]]);
});

test("событие с записью, которую Meetings не отдал, — «запись недоступна» без минут по расписанию", () => {
  const events = [event(ics, "Синк ABC-1", "2026-11-10T10:00:00Z", "2026-11-10T10:30:00Z", { meetingId: "mtg-x" })];
  const [unavailable] = buildQueue(sources({ events, recordingsComplete: false }));
  assert.deepEqual([unavailable.state, unavailable.minutes, unavailable.recorded, unavailable.meetingId], ["recordingUnavailable", null, false, "mtg-x"]);
  const [failedBot] = buildQueue(sources({ events }));
  assert.deepEqual([failedBot.state, failedBot.minutes], ["needsReview", 30]);
});

test("события с разными meetingId не склеиваются по времени и названию", () => {
  const queue = buildQueue(sources({ events: [
    event(ics, "Синк", "2026-11-10T10:00:00Z", "2026-11-10T10:30:00Z", { meetingId: "mtg-1" }),
    event(google, "синк", "2026-11-10T10:00:00Z", "2026-11-10T10:30:00Z", { meetingId: "mtg-2" }),
    event("uid-z#2026-11-10T10:00:00.000Z", "Синк", "2026-11-10T10:00:00Z", "2026-11-10T10:30:00Z"),
  ] }));
  assert.deepEqual(queue.map(item => [item.eventKeys, item.meetingId]), [
    [[google], "mtg-2"], [[ics, "uid-z#2026-11-10T10:00:00.000Z"], "mtg-1"],
  ]);
});
