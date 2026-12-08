// The left column of the "Ждут ответа" tab: the rows in groups. Arrow keys walk the
// rows, Delete or Backspace on a row removes it, the cross at its end does the same.
import { memo, useEffect, useRef, type KeyboardEvent } from "react";
import { Icon } from "@/components/ui/icon";
import { cn } from "@/lib/utils";
import { listedRows, neighborKey, rowKey, type GroupKind, type RowGroup, type ZoneRow } from "./banner-logic";
import { ZONE_TEXT } from "./strings";
import { TONE_CLASS } from "./view-panel";

const GROUP_ICON: Record<GroupKind, string> = { question: "CircleQuestion", task: "ListTodo", design: "Palette", answered: "Check" };

const FOCUS = "focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring";

export interface ZoneListProps {
  groups: readonly RowGroup[];
  selected: string | null;
  /** The keys of the staged rows whose answer is not in the draft. */
  missing: ReadonlySet<string>;
  onSelect: (key: string) => void;
  onRemove: (row: ZoneRow) => void;
}

export const ZoneList = memo(function ZoneList({ groups, selected, missing, onSelect, onRemove }: ZoneListProps) {
  const listed = listedRows(groups);
  const nav = useRef<HTMLElement>(null);
  // After a keyboard removal focus moves to the row that took its place.
  const focusAfter = useRef<string | null>(null);
  useEffect(() => {
    const key = focusAfter.current;
    if (key === null) return;
    const target = rowElement(key);
    if (target !== undefined) {
      focusAfter.current = null;
      target.focus();
    }
  });

  const rowElement = (key: string) => Array.from(nav.current?.querySelectorAll<HTMLElement>("[data-row]") ?? []).find((element) => element.dataset.row === key);
  const focusRow = (key: string) => rowElement(key)?.focus();
  /** Removes a row; focus that was in the list moves to the row that takes its place. */
  const remove = (row: ZoneRow) => {
    focusAfter.current = nav.current?.contains(document.activeElement) ? neighborKey(listed, rowKey(row)) : null;
    onRemove(row);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>, row: ZoneRow) => {
    const at = listed.indexOf(row);
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      const next = listed[at + (event.key === "ArrowDown" ? 1 : -1)];
      event.preventDefault();
      if (next === undefined) return;
      onSelect(rowKey(next));
      focusRow(rowKey(next));
    } else if (event.key === "Delete" || event.key === "Backspace") {
      event.preventDefault();
      if (!event.repeat) remove(row);
    }
  };

  return (
    <nav ref={nav} aria-label={ZONE_TEXT.list} className="max-h-[min(34rem,60vh)] min-h-0 overflow-y-auto border-r border-border p-2">
      {groups.map((group) => (
        <div key={group.kind} role="group" aria-label={ZONE_TEXT.groups[group.kind]}>
          <div aria-hidden className="px-2 pb-1 pt-2.5 text-[11px] uppercase tracking-[0.06em] text-subtle-foreground">
            {ZONE_TEXT.groups[group.kind]}
          </div>
          <ul className="flex flex-col gap-0.5">
            {group.rows.map((row) => {
              const key = rowKey(row);
              const on = key === selected;
              const badge = row.item.badges[0];
              return (
                <li key={key} data-item={key} className={cn("group flex items-center gap-1 rounded-lg pr-1 text-[13px]", on && "bg-state-hover", !on && "hover:bg-state-hover/60")}>
                  <button
                    type="button"
                    data-row={key}
                    aria-current={on ? "true" : undefined}
                    onClick={() => onSelect(key)}
                    onKeyDown={(event) => onKeyDown(event, row)}
                    className={cn("flex min-w-0 flex-1 items-center gap-2 rounded-lg p-2 text-left", row.state === "done" || row.state === "dismissed" ? "text-subtle-foreground" : "text-foreground", FOCUS)}
                  >
                    <Icon name={row.state === "staged" ? "CircleCheck" : GROUP_ICON[group.kind]} className={cn("size-4 shrink-0", row.state === "staged" ? "text-success" : "text-muted-foreground")} aria-hidden />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate">{row.item.title}</span>
                      {row.state === "staged" && missing.has(key) ? <span className="block truncate text-[11px] text-warning">{ZONE_TEXT.notInDraft}</span> : null}
                    </span>
                    {badge === undefined ? null : <span className={cn("shrink-0 rounded border px-1.5 text-[11px] leading-4", TONE_CLASS[badge.tone])}>{badge.label}</span>}
                    {row.state === "staged" && !missing.has(key) ? <span className="sr-only">Ответ в сообщении</span> : null}
                  </button>
                  <button
                    type="button"
                    aria-label={`${ZONE_TEXT.removeItem}: ${row.item.title}`}
                    title={ZONE_TEXT.removeItem}
                    tabIndex={-1}
                    onClick={() => remove(row)}
                    className={cn(
                      "flex h-7 shrink-0 items-center justify-center overflow-hidden rounded-md text-muted-foreground hover:bg-state-active hover:text-foreground",
                      // Room for the cross only where it shows, so the titles of the other rows keep it.
                      on ? "w-7 opacity-100" : "w-0 opacity-0 group-hover:w-7 group-hover:opacity-100 focus-visible:w-7 focus-visible:opacity-100",
                      FOCUS,
                    )}
                  >
                    <Icon name="X" className="size-4" aria-hidden />
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      ))}
    </nav>
  );
});
