// Inbox, «Очередь»: what waits for the owner by group, the counts of the groups and the meetings that wait.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { QueueItemView } from "../../src/core/meetings/contract.ts";
import { inboxView, minutesText, queueMonths, waitingMeetings, type InboxSource } from "../../src/ui/inbox/model.ts";

const ready = (value: number) => ({ status: "ready" as const, value });
const all = (patch: Partial<Record<InboxSource["id"], InboxSource["data"]>> = {}): InboxSource[] =>
  (["meetings", "zenmoney", "transfers", "periods", "dry", "reviews", "deadlines", "radar"] as const).map(id => ({ id, data: patch[id] ?? ready(0) }));

test("the groups and their counts; the rows of the chosen group in the queue's order", () => {
  const sources = all({ meetings: ready(4), zenmoney: ready(2), transfers: ready(1), reviews: ready(1), radar: ready(3) });
  const view = inboxView(sources, "all");
  assert.deepEqual(view.tabs, [
    { id: "all", label: "Все", count: "11" }, { id: "meetings", label: "Встречи", count: "4" }, { id: "bank", label: "Банк", count: "3" },
    { id: "documents", label: "Документы", count: "1" }, { id: "taxes", label: "Налоги", count: "3" },
  ]);
  assert.deepEqual(view.rows.map(row => [row.id, row.title, row.detail, row.count]), [
    ["meetings", "Встречи к разбору", "Готовы к списанию, ждут проверки или задачи", 4],
    ["zenmoney", "Вопросы ZenMoney", "Дубль, изменение или удаление операции, чей это счёт — нужен ответ", 2],
    ["transfers", "Переводы между своими счетами", "Предложены — подтвердить или отклонить", 1],
    ["reviews", "Оценки договоров", "Готовы и ещё не открыты", 1],
    ["radar", "Очередь радара", "Законы и возможности ждут решения", 3],
  ]);
  assert.deepEqual(view.total, { value: "11", note: "" });
  assert.equal(view.loading, false);
  assert.deepEqual(inboxView(sources, "bank").rows.map(row => row.id), ["zenmoney", "transfers"]);
  assert.deepEqual(inboxView(sources, "taxes").rows.map(row => row.id), ["radar"]);
  assert.deepEqual(inboxView(sources, "documents").empty, "");
});

test("nothing waits: zeros and «Всё разобрано.»; an empty group says so of itself", () => {
  const view = inboxView(all(), "all");
  assert.deepEqual(view.tabs.map(tab => tab.count), ["0", "0", "0", "0", "0"]);
  assert.deepEqual(view.rows, []);
  assert.deepEqual(view.total, { value: "0", note: "Всё разобрано" });
  assert.equal(view.empty, "Всё разобрано.");
  assert.equal(inboxView(all({ zenmoney: ready(2) }), "taxes").empty, "В этой группе ничего не ждёт.");
});

test("a source that failed is never a zero: its row stays, the counts read «не меньше»", () => {
  const view = inboxView(all({ zenmoney: { status: "error", message: "нет связи" }, transfers: ready(2), radar: ready(1) }), "all");
  assert.deepEqual(view.tabs.map(tab => tab.count), ["не меньше 3", "0", "не меньше 2", "0", "1"]);
  assert.deepEqual(view.rows.map(row => [row.id, row.detail, row.count, row.failed]), [
    ["zenmoney", "Не удалось прочитать: нет связи", null, true],
    ["transfers", "Предложены — подтвердить или отклонить", 2, false],
    ["radar", "Законы и возможности ждут решения", 1, false],
  ]);
  assert.deepEqual(view.total, { value: "не меньше 3", note: "Не всё прочитано" });
});

test("a right the session lacks is said, not counted as empty", () => {
  const denied = { status: "denied" as const };
  const view = inboxView(all({ meetings: denied, reviews: denied, deadlines: denied, transfers: ready(1) }), "all");
  assert.deepEqual(view.tabs.map(tab => tab.count), ["не меньше 1", "—", "1", "—", "0"]);
  assert.deepEqual(view.denied, ["Встречи доступны с правом на учёт времени.", "Оценки и сроки договоров доступны с правом на реестр."]);
  assert.deepEqual(view.total, { value: "не меньше 1", note: "Не всё доступно этому сеансу" });
  assert.deepEqual(inboxView(all({ meetings: denied }), "meetings").denied, ["Встречи доступны с правом на учёт времени."]);
  assert.equal(inboxView(all({ meetings: denied }), "meetings").empty, "");
  const archive = inboxView(all({ zenmoney: denied, transfers: denied, periods: denied, dry: denied, radar: denied }), "bank");
  assert.deepEqual(archive.denied, ["Банк, периоды и радар доступны с правом на архив."]);
});

test("while a source is on its way the counts wait", () => {
  const view = inboxView(all({ radar: { status: "loading" }, transfers: ready(1) }), "all");
  assert.equal(view.loading, true);
  assert.deepEqual(view.tabs.map(tab => tab.count), ["…", "0", "1", "0", "…"]);
  assert.deepEqual(view.total, { value: "…", note: "" });
  assert.deepEqual(view.rows.map(row => row.id), ["transfers"]);
});

const meeting = (title: string, startedAt: string, state: QueueItemView["state"], minutes: number | null = 30): QueueItemView => ({
  eventKey: title, eventKeys: [title], subjects: [title], meetingId: null, series: null, title, day: startedAt.slice(0, 10), startedAt, minutes,
  recorded: false, state, match: { kind: "unassigned" }, entry: null });

test("the meetings that wait: in time's order, with their states; the written ones are counted apart", () => {
  const items = [
    meeting("Architecture review", "2026-12-10T13:00:00.000Z", "unassigned", 60), meeting("Daily", "2026-12-10T08:30:00.000Z", "ready"),
    meeting("Sync", "2026-12-09T10:00:00.000Z", "needsReview", 45), meeting("1:1", "2026-12-10T15:00:00.000Z", "ambiguous", null),
    meeting("Planning", "2026-12-01T09:00:00.000Z", "submitted", 90), meeting("Retro", "2026-12-02T09:00:00.000Z", "skipped"),
    meeting("Demo", "2026-12-11T09:00:00.000Z", "upcoming"), meeting("Lost", "2026-12-03T09:00:00.000Z", "recordingUnavailable"),
  ];
  const view = waitingMeetings(items);
  assert.deepEqual(view.rows.map(row => [row.day, row.title, row.minutes, row.state]), [
    ["09.12.2026", "Sync", "45 мин", "Нужна проверка"], ["10.12.2026", "Daily", "30 мин", "Готова"],
    ["10.12.2026", "Architecture review", "1 ч", "Нет задачи"], ["10.12.2026", "1:1", "—", "Несколько задач"],
  ]);
  assert.deepEqual([view.count, view.minutes, view.written], [4, 135, 1]);
  assert.equal(waitingMeetings(items, 2).rows.length, 2);
  assert.equal(waitingMeetings(items, 2).count, 4);
});

test("minutes read as hours and minutes", () => {
  assert.deepEqual([0, 45, 60, 135, 600].map(minutesText), ["0 мин", "45 мин", "1 ч", "2 ч 15 мин", "10 ч"]);
});

test("a queue that may be incomplete counts from below", () => {
  const view = inboxView(all({ meetings: { status: "ready", value: 2, partial: true }, transfers: ready(1) }), "all");
  assert.deepEqual(view.tabs.map(tab => tab.count), ["не меньше 3", "не меньше 2", "1", "0", "0"]);
  assert.deepEqual(view.total, { value: "не меньше 3", note: "Не всё прочитано" });
  assert.deepEqual(view.rows.map(row => [row.id, row.count]), [["meetings", 2], ["transfers", 1]]);
  // Nothing found in an incomplete queue is not «всё разобрано».
  const none = inboxView(all({ meetings: { status: "ready", value: 0, partial: true } }), "all");
  assert.deepEqual([none.total, none.empty], [{ value: "не меньше 0", note: "Не всё прочитано" }, ""]);
});

test("the queue is read for the month before and the month of today: a meeting of the last days still waits on the 1st", () => {
  assert.deepEqual(queueMonths("2026-12-10"), ["2026-11", "2026-12"]);
  assert.deepEqual(queueMonths("2027-01-01"), ["2026-12", "2027-01"]);
  const items = [
    meeting("Retro", "2026-11-30T15:00:00.000Z", "needsReview", 60), meeting("Planning", "2026-11-12T09:00:00.000Z", "submitted", 90),
    meeting("Daily", "2026-12-01T08:30:00.000Z", "ready"), meeting("Demo", "2026-12-01T09:30:00.000Z", "submitted", 45),
  ];
  const view = waitingMeetings(items, 8, "2026-12");
  assert.deepEqual(view.rows.map(row => [row.day, row.title]), [["30.11.2026", "Retro"], ["01.12.2026", "Daily"]]);
  // «Учтено за месяц» is of the month of today alone; the way to «Время и встречи» opens the month of the oldest meeting that waits.
  assert.deepEqual([view.count, view.minutes, view.written, view.oldestMonth], [2, 90, 1, "2026-11"]);
  assert.equal(waitingMeetings(items.filter(item => item.state === "submitted"), 8, "2026-12").oldestMonth, null);
});
