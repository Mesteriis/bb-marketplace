// Inbox, «Очередь»: everything that waits for the owner in one list, by the prototype's groups. The page decides
// nothing: each row leads to the screen where it is decided. A source that failed or that the session may not read is
// never a zero — the counts then read «не меньше».
import type { QueueItemView } from "../../core/meetings/contract.ts";
import { formatDay } from "../kit/dates.ts";
import { attentionTexts, type AttentionId } from "../overview/attention-model.ts";
import { stateLabel, waitingStates } from "../work/meetings/model.ts";

export type InboxGroupId = "all" | "meetings" | "bank" | "documents" | "taxes";
export type InboxSourceId = "meetings" | AttentionId;
/** `partial` — the source answered but may not have seen everything (the meetings' queue with a problem): a count from below. */
export type InboxData = { status: "loading" } | { status: "error"; message: string } | { status: "ready"; value: number; partial?: boolean } | { status: "denied" };
export interface InboxSource { id: InboxSourceId; data: InboxData }
export interface InboxRow { id: InboxSourceId; title: string; detail: string; count: number | null; failed: boolean }

type Right = "time" | "registry" | "archive";
/** The queue's order: the groups as the tabs stand, the sources inside a group as «Требует внимания» orders them. */
const order: readonly { id: InboxSourceId; group: Exclude<InboxGroupId, "all">; right: Right }[] = [
  { id: "meetings", group: "meetings", right: "time" },
  { id: "zenmoney", group: "bank", right: "archive" }, { id: "transfers", group: "bank", right: "archive" },
  { id: "reviews", group: "documents", right: "registry" }, { id: "deadlines", group: "documents", right: "registry" },
  { id: "periods", group: "taxes", right: "archive" }, { id: "dry", group: "taxes", right: "archive" }, { id: "radar", group: "taxes", right: "archive" },
];
const groups: readonly [InboxGroupId, string][] = [["all", "Все"], ["meetings", "Встречи"], ["bank", "Банк"], ["documents", "Документы"], ["taxes", "Налоги"]];
const texts = new Map<InboxSourceId, readonly [string, string]>([
  ["meetings", ["Встречи к разбору", "Готовы к списанию, ждут проверки или задачи"]],
  ...attentionTexts.map(([id, title, detail]) => [id, [title, detail]] as [InboxSourceId, readonly [string, string]]),
]);
const rights: Record<Right, string> = {
  time: "Встречи доступны с правом на учёт времени.",
  registry: "Оценки и сроки договоров доступны с правом на реестр.",
  archive: "Банк, периоды и радар доступны с правом на архив.",
};

/** A group's count: waits while a source is on its way, a dash when the session may read none of it, «не меньше» when a part is unknown. */
function countText(data: readonly InboxData[]) {
  if (data.some(item => item.status === "loading")) return "…";
  if (data.length > 0 && data.every(item => item.status === "denied")) return "—";
  const sum = data.reduce((total, item) => total + (item.status === "ready" ? item.value : 0), 0);
  return data.some(item => item.status !== "ready" || item.partial) ? `не меньше ${sum}` : String(sum);
}

export function inboxView(sources: readonly InboxSource[], group: InboxGroupId) {
  const known = order.flatMap(place => {
    const data = sources.find(source => source.id === place.id)?.data;
    return data ? [{ ...place, data }] : [];
  });
  const chosen = known.filter(item => group === "all" || item.group === group);
  const rows = chosen.flatMap((item): InboxRow[] => {
    const [title, detail] = texts.get(item.id)!;
    if (item.data.status === "error") return [{ id: item.id, title, detail: `Не удалось прочитать: ${item.data.message}`, count: null, failed: true }];
    return item.data.status === "ready" && item.data.value > 0 ? [{ id: item.id, title, detail, count: item.data.value, failed: false }] : [];
  });
  const loading = known.some(item => item.data.status === "loading");
  const denied = [...new Set(chosen.flatMap(item => item.data.status === "denied" ? [rights[item.right]] : []))];
  const value = countText(known.map(item => item.data));
  const unread = known.some(item => item.data.status === "error" || item.data.status === "ready" && item.data.partial);
  const note = loading ? "" : unread ? "Не всё прочитано"
    : known.some(item => item.data.status === "denied") ? "Не всё доступно этому сеансу" : value === "0" ? "Всё разобрано" : "";
  return {
    tabs: groups.map(([id, label]) => ({ id, label, count: countText(known.filter(item => id === "all" || item.group === id).map(item => item.data)) })),
    rows, denied, loading, total: { value, note },
    /** What an empty list says; nothing while it loads or when a missing right already explains it. */
    empty: rows.length || loading || denied.length || chosen.some(item => item.data.status === "ready" && item.data.partial) ? ""
      : group === "all" ? "Всё разобрано." : "В этой группе ничего не ждёт.",
  };
}

/** «45 мин», «1 ч», «2 ч 15 мин». */
export function minutesText(minutes: number) {
  const hours = Math.floor(minutes / 60), rest = minutes % 60;
  return hours ? rest ? `${hours} ч ${rest} мин` : `${hours} ч` : `${rest} мин`;
}

export interface MeetingRow { key: string; day: string; title: string; minutes: string; state: string }
/** The months the queue is read for: the one before and the one of today, so a meeting of a month's last days still waits on the 1st. */
export function queueMonths(today: string): [string, string] {
  const year = Number(today.slice(0, 4)), month = Number(today.slice(5, 7));
  const before = month === 1 ? `${year - 1}-12` : `${year}-${String(month - 1).padStart(2, "0")}`;
  return [before, today.slice(0, 7)];
}

/**
 * The meetings of the queue that wait for the owner, in time's order. `written` — the ones already written off, of
 * `month` alone when it is named; `oldestMonth` — the month of the oldest one that waits, where its settling starts.
 */
export function waitingMeetings(items: readonly QueueItemView[], limit = 8, month?: string):
  { rows: MeetingRow[]; count: number; minutes: number; written: number; oldestMonth: string | null } {
  const waiting = items.filter(item => waitingStates.includes(item.state)).sort((a, b) => a.startedAt.localeCompare(b.startedAt));
  return {
    rows: waiting.slice(0, limit).map(item => ({ key: `${item.startedAt}:${item.subjects[0] ?? item.title}`, day: formatDay(item.day), title: item.title,
      minutes: item.minutes === null ? "—" : minutesText(item.minutes), state: stateLabel(item.state) })),
    count: waiting.length, minutes: waiting.reduce((sum, item) => sum + (item.minutes ?? 0), 0),
    written: items.filter(item => item.state === "submitted" && (!month || item.day.startsWith(month))).length,
    oldestMonth: waiting[0]?.day.slice(0, 7) ?? null,
  };
}
