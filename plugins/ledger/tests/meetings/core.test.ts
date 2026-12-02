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
    events: [], recordings: [], bindings: [], skips: [], claims: [], ...overrides,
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
    eventKey: key, meetingId: "mtg-1", series: "uid-1", title: "Синк ABC-1", day: "2026-11-05",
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
