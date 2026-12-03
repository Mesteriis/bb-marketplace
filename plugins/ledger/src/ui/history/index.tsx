import { useState, type ReactNode } from "react";
import { Button } from "../kit/button.tsx";
import { DataTable, type TableGroup } from "../kit/data-table.tsx";
import { EmptyState } from "../kit/empty-state.tsx";
import { Field } from "../kit/field.tsx";
import { Notice } from "../kit/notice.tsx";
import { historySections, type HistoryItem, type HistoryScope, type HistoryTarget } from "./model.ts";
import "./history.css";

type Resource<T> = { status: "loading" } | { status: "error"; message: string } | { status: "ready"; value: T };
const pageSize = 50;
const columns = [
  { key: "time", label: "Время" }, { key: "text", label: "Событие" }, { key: "section", label: "Раздел" },
  { key: "object", label: "Объект", align: "end" as const },
];

/** «История»: one feed by day with a section filter; older events load with «Показать ещё». */
export function History({ items, problems = [], navigate, more, children }: {
  items: Resource<readonly HistoryItem[]>;
  /** Sources that could not be read, e.g. the backup history. */
  problems?: readonly string[];
  /** Opens the object's section with its client, contract and month. */
  navigate(target: HistoryTarget, scope?: HistoryScope): void;
  /** Older registry journal pages not read yet. */
  more?: { pending: boolean; load(): void };
  /** Detail blocks under the feed, e.g. the MacTower import journal. */
  children?: ReactNode;
}) {
  const [section, setSection] = useState("");
  const [shown, setShown] = useState(pageSize);
  if (items.status === "loading") return <p role="status">Загрузка истории…</p>;
  if (items.status === "error") return <Notice tone="error">{items.message}</Notice>;
  const sections = historySections(items.value);
  const filtered = items.value.filter(item => !section || item.section === section);
  const visible = filtered.slice(0, shown);
  const groups: TableGroup[] = [];
  for (const item of visible) {
    let group = groups.at(-1);
    if (!group || group.id !== item.day) groups.push(group = { id: item.day, label: item.day, rows: [] });
    (group.rows as unknown[]).push({ id: item.id, cells: {
      time: item.time, text: item.text, section: item.section,
      object: item.object && (item.object.target === "history" ? item.object.label
        : <Button rank="quiet" aria-label={`Открыть: ${item.object.label}`} onClick={() => navigate(item.object!.target, item.object!.scope)}>{item.object.label}</Button>),
    } });
  }
  return <section className="ledger-history" aria-label="Лента событий">
    <div className="ledger-history-toolbar">
      <Field label="Раздел">{control => <select {...control} value={section} onChange={event => { setSection(event.target.value); setShown(pageSize); }}>
        <option value="">Все разделы</option>
        {sections.map(name => <option key={name} value={name}>{name}</option>)}
      </select>}</Field>
    </div>
    {problems.map(problem => <Notice key={problem} tone="warning">{problem}</Notice>)}
    {visible.length ? <DataTable label="События по дням" columns={columns} groups={groups} />
      : <EmptyState>{section ? "В этом разделе событий нет." : "Пока нет событий."}</EmptyState>}
    {(filtered.length > shown || more) && <div><Button rank="quiet" disabled={more?.pending} onClick={() => {
      // Read the next older journal page once the loaded events are all shown.
      if (filtered.length <= shown) more?.load();
      setShown(value => value + pageSize);
    }}>{more?.pending ? "Загрузка…" : "Показать ещё"}</Button></div>}
    {children}
  </section>;
}
