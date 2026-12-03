import assert from "node:assert/strict";
import { test } from "node:test";
import { hoursMinutes, monthSummary } from "../../src/ui/work/time-format.ts";
import { matchLabel, meetingActions, meetingWriteInput, stateLabel } from "../../src/ui/work/meetings/model.ts";
import type { QueueItemView } from "../../src/core/meetings/contract.ts";

test("длительность в часах и минутах, без секунд", () => {
  assert.equal(hoursMinutes(169 * 3600 + 32 * 60), "169 ч 32 мин");
  assert.equal(hoursMinutes(7200), "2 ч");
  assert.equal(hoursMinutes(45 * 60), "45 мин");
  assert.equal(hoursMinutes(61), "1 мин");
  // Some time, yet under a minute: not «0 мин».
  assert.equal(hoursMinutes(29), "меньше минуты");
  assert.equal(hoursMinutes(59), "меньше минуты");
  assert.equal(hoursMinutes(0), "0 мин");
});

test("сводка месяца: всего, по проектам, на проверку", () => {
  const row = (projectId: string | null, seconds: number | null, needsReview = false) => ({
    seconds, needsReview, target: projectId ? { projectId, contractId: "c", taskId: "t", jira: null } : null,
  });
  assert.deepEqual(monthSummary([row("a", 3600), row("a", 1800), row("b", 600), row(null, 900, true), row("b", null)],
    id => ({ a: "Проект А", b: "Проект Б" })[id] ?? id), {
    total: "1 ч 55 мин",
    projects: [{ id: "a", name: "Проект А", time: "1 ч 30 мин" }, { id: "b", name: "Проект Б", time: "10 мин" }],
    review: 1,
  });
});

const target = { projectId: "p", contractId: "c", taskId: "ABC-1", jira: null };
function item(state: QueueItemView["state"], extra: Partial<QueueItemView> = {}): QueueItemView {
  return { eventKey: "event-1", eventKeys: ["event-1"], subjects: ["event-1"], meetingId: null, series: null,
    title: "Синтетическая встреча", day: "2026-11-05", startedAt: "2026-11-05T10:00:00.000Z", minutes: 30, recorded: false, state,
    match: { kind: "matched", source: "issueKey", target }, entry: null, ...extra };
}

test("каждое состояние встречи даёт свои действия", () => {
  const actions = (value: QueueItemView) => meetingActions(value, true).actions;
  assert.deepEqual(actions(item("ready", { recorded: true, meetingId: "m" })), ["write", "chooseTask", "skip"]);
  assert.deepEqual(actions(item("needsReview")), ["confirmWrite", "chooseTask", "skip"]);
  assert.deepEqual(actions(item("unassigned", { match: { kind: "unassigned" } })), ["chooseTask", "skip"]);
  assert.deepEqual(actions(item("ambiguous", { match: { kind: "ambiguous", candidates: [target, { ...target, taskId: "ABC-2" }] } })),
    ["chooseCandidate", "chooseTask", "skip"]);
  assert.deepEqual(actions(item("recordingUnavailable", { minutes: null })), ["skip"]);
  assert.match(meetingActions(item("recordingUnavailable"), true).note ?? "", /Запись встречи недоступна/);
  assert.deepEqual(actions(item("skipped")), ["unskip"]);
  assert.deepEqual(actions(item("cancelled")), ["reinstate"]);
  assert.deepEqual(actions(item("upcoming")), []);
  assert.deepEqual(actions(item("submitted", { entry: { id: "e", state: "draft" } })), ["submitEntry"]);
  assert.deepEqual(actions(item("submitted", { entry: { id: "e", state: "unknown" } })), ["recoverEntry"]);
  assert.deepEqual(actions(item("submitted", { entry: { id: "e", state: "submitted" } })), []);
  assert.deepEqual(meetingActions(item("ready"), false).actions, []);
});

test("подписи состояния и источника задачи", () => {
  assert.equal(stateLabel("needsReview"), "Нужна проверка");
  assert.equal(stateLabel("cancelled"), "Снята с календаря");
  assert.equal(matchLabel(item("ready", { match: { kind: "matched", source: "manual", target } })), "привязка встречи");
  assert.equal(matchLabel(item("ready", { match: { kind: "matched", source: "series", target } })), "привязка серии");
  assert.equal(matchLabel(item("ready")), "ключ в названии");
});

test("списание готовой встречи передаёт её минуты; без записи — только с подтверждением", () => {
  const ready = item("ready", { recorded: true, meetingId: "rec-1", minutes: 28 });
  assert.deepEqual(meetingWriteInput(ready, { id: "draft-1", minutes: 28, target }), {
    id: "draft-1", taskId: "ABC-1", projectId: "p", contractId: "c", meetingId: "rec-1", minutes: 28,
  });
  const scheduled = item("needsReview", { minutes: 30 });
  assert.throws(() => meetingWriteInput(scheduled, { id: "draft-2", minutes: 30, target }), /Подтвердите длительность/);
  assert.deepEqual(meetingWriteInput(scheduled, { id: "draft-2", minutes: 45, target, confirmed: true }), {
    id: "draft-2", taskId: "ABC-1", projectId: "p", contractId: "c", eventKey: "event-1", minutes: 45, confirmed: true,
  });
  assert.throws(() => meetingWriteInput(ready, { id: "draft-3", minutes: 0, target }), /от 1 до 1440/);
});
