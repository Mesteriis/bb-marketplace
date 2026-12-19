// The threads Pepel holds for a place (the status `queue`), under the places list and outside its
// scrolling box like the main threads block. Folded by default: the header says how many wait; the
// rows say who, why and for how long, longest first.
import { useEffect, useState } from "react";
import { cn } from "@/lib/utils";
import type { LimitStatusView } from "../lib/contract";
import { causeLabel, waitedText } from "../src/core/wait-cause";
import { TOUCH } from "./popover-columns";
import { Icon } from "./ui/icon";

type Row = NonNullable<LimitStatusView["queue"]>[number];

function WaitingRow({ row, now, onOpen }: { row: Row; now: number; onOpen: () => void }) {
  const title = row.title ?? row.threadId;
  return (
    <li className="rounded-md pl-2">
      <button
        type="button"
        onClick={onOpen}
        title={title}
        className={cn(
          "group flex h-8 w-full min-w-0 items-center rounded-sm text-left font-medium text-foreground outline-none focus-visible:ring-1 focus-visible:ring-ring",
          "max-md:pointer-coarse:h-11",
        )}
      >
        <span className="truncate decoration-muted-foreground/60 underline-offset-4 group-hover:underline">{title}</span>
      </button>
      <p className="truncate text-xs tabular-nums text-muted-foreground" title={row.reason}>
        {causeLabel(row.cause, row.reason)} · {waitedText(row.since, now)}
      </p>
    </li>
  );
}

/** Nothing when nobody waits or the queue could not be read. */
export function WaitingList({ queue, onOpen }: { queue: LimitStatusView["queue"]; onOpen: (threadId: string) => void }) {
  const [open, setOpen] = useState(false);
  // The waited times are plain texts of the clock: re-render once a minute while the list is unfolded.
  const [, setMinute] = useState(0);
  const empty = queue === null || queue.length === 0;
  // An emptied queue folds the list, so the next queue starts folded again; an unreadable one keeps it as it is.
  const emptied = queue !== null && queue.length === 0;
  useEffect(() => {
    if (emptied) setOpen(false);
  }, [emptied]);
  useEffect(() => {
    if (!open || empty) return;
    const timer = setInterval(() => setMinute((count) => count + 1), 60_000);
    return () => clearInterval(timer);
  }, [open, empty]);
  if (queue === null || queue.length === 0) return null;
  const now = Date.now();
  const panelId = "pepel-waiting-list";
  // The section gives up height first when the popover is short: the places list above keeps its rows.
  return (
    <section aria-label="Waiting for a place" data-pepel-area="waiting" className={cn("flex flex-col px-4 pt-2", open ? "min-h-22 shrink-[10] overflow-hidden max-md:pointer-coarse:min-h-28" : "shrink-0")}>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen(!open)}
        className={cn(
          "-mx-2 flex h-8 w-[calc(100%+1rem)] shrink-0 items-center gap-1.5 rounded-md px-2 text-left text-xs font-medium text-muted-foreground outline-none hover:bg-state-hover hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring",
          TOUCH,
        )}
      >
        <Icon name="ChevronRight" className={cn("size-3.5 shrink-0 transition-transform", open && "rotate-90")} />
        <span className="truncate tabular-nums">Waiting · {queue.length}</span>
      </button>
      {open ? (
        // Up to three whole rows (48 px, 60 px under a finger), then it scrolls; the -mx-2 keeps the row highlight inside the clipping box.
        <ul id={panelId} className="-mx-2 min-h-0 max-h-36 flex-1 overflow-y-auto max-md:pointer-coarse:max-h-45">
          {queue.map((row) => (
            <WaitingRow key={row.threadId} row={row} now={now} onOpen={() => onOpen(row.threadId)} />
          ))}
        </ul>
      ) : null}
    </section>
  );
}
