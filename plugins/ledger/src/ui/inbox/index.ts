// Inbox, «Очередь» (the prototype's `03-meetings.png`): the groups with their counts, three figures, the rows of what
// waits and the meetings to settle. State-free: the adapter reads, keeps the chosen group and opens a row's screen.
import { createElement as h } from "react";
import { Segmented } from "../kit/segmented.ts";
import { inboxView, minutesText, type InboxGroupId, type InboxSource, type InboxSourceId, type MeetingRow } from "./model.ts";

/** The meetings' queue of Ledger's month as the page shows it; `problems` — why it may be incomplete. */
export interface InboxMeetings {
  rows: readonly MeetingRow[]; count: number; minutes: number; written: number; problems: readonly string[];
  /** The month of the oldest meeting that waits: «Время и встречи» opens on it. */
  oldestMonth?: string | null;
}
type MeetingsData = { status: "loading" } | { status: "error"; message: string } | { status: "denied" } | { status: "ready"; value: InboxMeetings };

export interface InboxProps {
  sources: readonly InboxSource[];
  meetings: MeetingsData;
  group: InboxGroupId;
  onGroup(group: InboxGroupId): void;
  /** Opens the screen where the row is decided. */
  onOpen(id: InboxSourceId): void;
}

/** A figure of the meetings: a number when the queue is read, else what stands in its way. */
function meetingsFigure(meetings: MeetingsData, value: (data: InboxMeetings) => string, note: (data: InboxMeetings) => string) {
  if (meetings.status === "ready") return { value: value(meetings.value), note: note(meetings.value) };
  if (meetings.status === "loading") return { value: "…", note: "" };
  return meetings.status === "denied" ? { value: "—", note: "нет права на учёт времени" } : { value: "нет данных", note: meetings.message };
}

/** A queue that may be incomplete counts from below: its figures say so. */
const partial = (data: InboxMeetings) => data.problems.length ? ["очередь может быть неполной"] : [];

export function Inbox({ sources, meetings, group, onGroup, onOpen }: InboxProps) {
  const view = inboxView(sources, group);
  const figures = [
    { label: "Ждёт решения", ...view.total },
    { label: "Встречи к разбору", ...meetingsFigure(meetings, data => String(data.count), data => [...data.count ? [minutesText(data.minutes)] : [], ...partial(data)].join(" · ")) },
    { label: "Учтено встреч за месяц", ...meetingsFigure(meetings, data => String(data.written), data => partial(data).join("")) },
  ];
  const queue = meetings.status === "ready" && (group === "all" || group === "meetings") ? meetings.value : undefined;
  return h("section", { className: "ledger-inbox", "aria-label": "Очередь решений" },
    h(Segmented, { label: "Группа очереди", value: group, onChange: id => onGroup(id as InboxGroupId),
      options: view.tabs.map(tab => ({ id: tab.id, label: `${tab.label} · ${tab.count}` })) }),
    h("div", { className: "ledger-inbox-figures" }, figures.map(figure => h("article", { key: figure.label, className: "ledger-inbox-figure", "aria-label": figure.label },
      h("p", { className: "ledger-inbox-label" }, figure.label),
      h("strong", { className: "ledger-inbox-value" }, figure.value),
      h("p", { className: "ledger-inbox-note" }, figure.note)))),
    h("section", { className: "ledger-inbox-card", "aria-label": "Очередь" },
      h("header", null, h("h2", null, "Очередь"), h("p", { className: "ledger-inbox-muted" }, "Каждая строка открывает экран, где принимается решение")),
      view.denied.map(text => h("p", { key: text, className: "ledger-inbox-denied" }, text)),
      view.rows.length > 0 && h("ul", { className: "ledger-inbox-rows" }, view.rows.map(row => h("li", { key: row.id },
        h("button", { type: "button", className: "ledger-inbox-row", "data-failed": row.failed || undefined,
          "aria-label": row.count === null ? `${row.title}: не удалось прочитать` : `${row.title}: ${row.count}`, onClick: () => onOpen(row.id) },
          h("span", { className: "ledger-inbox-text" }, h("strong", null, row.title), h("span", { className: "ledger-inbox-muted" }, row.detail)),
          row.count !== null && h("span", { className: "ledger-inbox-count" }, String(row.count)),
          h("span", { className: "ledger-inbox-chevron", "aria-hidden": true }, "›"))))),
      view.loading && h("p", { role: "status", className: "ledger-inbox-muted" }, "Загрузка очереди…"),
      view.empty && h("p", { className: "ledger-inbox-empty" }, view.empty)),
    queue && (queue.rows.length > 0 || queue.problems.length > 0) && h("section", { className: "ledger-inbox-card", "aria-label": "Встречи к разбору" },
      h("header", null, h("h2", null, "Встречи к разбору"), h("p", { className: "ledger-inbox-muted" }, "Очередь встреч прошлого и этого месяца: время списывается во «Времени и встречах»")),
      queue.problems.map(problem => h("p", { key: problem, role: "alert", className: "ledger-inbox-problem" }, `Очередь встреч может быть неполной: ${problem}`)),
      queue.rows.length > 0 && h("div", { className: "ledger-inbox-scroll" }, h("table", { className: "ledger-inbox-table" },
        h("caption", { className: "ledger-visually-hidden" }, "Встречи к разбору"),
        h("thead", null, h("tr", null, ["Дата", "Встреча", "Длительность", "Состояние"].map(title => h("th", { key: title, scope: "col" }, title)))),
        h("tbody", null, queue.rows.map(row => h("tr", { key: row.key },
          h("td", null, row.day), h("td", null, row.title), h("td", null, row.minutes),
          h("td", null, h("span", { className: "ledger-badge" }, row.state))))))),
      queue.count > queue.rows.length && h("p", { className: "ledger-inbox-more" }, `Показаны первые ${queue.rows.length} из ${queue.count}.`),
      h("button", { type: "button", className: "ledger-text-link", onClick: () => onOpen("meetings") }, "Разобрать во «Времени и встречах»")));
}
