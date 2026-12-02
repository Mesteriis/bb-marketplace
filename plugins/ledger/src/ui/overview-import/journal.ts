import { createElement as h } from "react";
import { Card, Counts, LoadState, Screen } from "./primitives.ts";
import type { ImportJournalEntry, ScreenState } from "./types.ts";

const dateTime = new Intl.DateTimeFormat("ru-RU", { dateStyle: "long", timeStyle: "short", timeZone: "UTC" });

export function ImportJournalScreen({ state }: { state: ScreenState<readonly ImportJournalEntry[]> }) {
  const empty = "Подтверждённых партий пока нет.";
  return h(Screen, { title: "Журнал импорта", children: h(Card, {
    title: "Подтверждённые партии",
    children: state.status === "ready" && state.data.length
      ? h("ul", { className: "lo-journal" }, state.data.map(entry =>
        h("li", { key: entry.token },
          h("time", { dateTime: entry.appliedAt }, dateTime.format(new Date(entry.appliedAt)), " UTC"),
          h(Counts, { counts: entry.counts }))))
      : h(LoadState, { status: state.status === "ready" ? "empty" : state.status, empty }),
  }) });
}
