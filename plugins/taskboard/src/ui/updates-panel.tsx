import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import type { FeedItem, FeedKind } from "../core/index.ts";
import { messageOf, type Notify, type TaskboardApi } from "./api.ts";

const LABEL: Record<FeedKind, string> = { overdue: "Overdue", due_soon: "Due soon", new_assignment: "Newly assigned" };

function when(item: FeedItem): string {
  return item.kind === "new_assignment" ? (item.atIso ?? "").slice(0, 10) : "due " + (item.dueDate ?? "");
}

/** The owner's own calendar day, YYYY-MM-DD. */
export function localDay(date: Date): string {
  const two = (value: number) => String(value).padStart(2, "0");
  return date.getFullYear() + "-" + two(date.getMonth() + 1) + "-" + two(date.getDate());
}

/**
 * What needs a look: Jira tasks assigned since the last look and Jira tasks that
 * are overdue or due within two days. Read from the tasks when opened; nothing
 * runs in the background.
 */
export function UpdatesPanel({ api, notify, refreshKey, onOpenTask }: { api: TaskboardApi; notify: Notify; refreshKey: number; onOpenTask: (item: FeedItem) => void }) {
  const [items, setItems] = useState<FeedItem[]>([]);
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const notifyRef = useRef(notify);
  useEffect(() => { notifyRef.current = notify; }, [notify]);
  const load = useCallback(async () => {
    if (!api.getFeed) return;
    try { setItems(await api.getFeed(localDay(new Date()))); } catch (error) { notifyRef.current("error", messageOf(error)); }
  }, [api]);
  useEffect(() => { void load(); }, [load, refreshKey]);
  // Escape and a click outside close the list; Escape returns focus to the button.
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") { setOpen(false); buttonRef.current?.focus(); } };
    const onPointer = (event: MouseEvent) => { if (rootRef.current !== null && event.target instanceof Node && !rootRef.current.contains(event.target)) setOpen(false); };
    document.addEventListener("keydown", onKey);
    document.addEventListener("mousedown", onPointer);
    return () => { document.removeEventListener("keydown", onKey); document.removeEventListener("mousedown", onPointer); };
  }, [open]);
  if (!api.getFeed) return null;
  const seen = async () => {
    try { await api.markFeedSeen?.(); await load(); } catch (error) { notifyRef.current("error", messageOf(error)); }
  };
  return <div className="relative" ref={rootRef}>
    <Button ref={buttonRef} size="sm" variant="outline" aria-expanded={open} onClick={() => setOpen(!open)}>Updates{items.length > 0 ? " (" + items.length + ")" : ""}</Button>
    {open && <div role="region" aria-label="Updates" className="absolute right-0 z-10 mt-1 flex w-80 max-w-[90vw] flex-col gap-1 rounded-md border border-border bg-background p-2 text-xs shadow-md">
      {items.length === 0 && <p className="text-muted-foreground">Nothing new.</p>}
      {items.map((item) => <button key={item.kind + item.taskId} type="button" className="flex flex-col items-start rounded px-2 py-1 text-left hover:bg-secondary" onClick={() => { onOpenTask(item); setOpen(false); }}>
        <span className="font-medium">{LABEL[item.kind]} · {item.key}</span>
        <span className="break-words text-muted-foreground">{item.title} · {when(item)}</span>
      </button>)}
      {items.some((item) => item.kind === "new_assignment") && <Button size="sm" variant="ghost" onClick={() => void seen()}>Mark assignments as seen</Button>}
    </div>}
  </div>;
}
