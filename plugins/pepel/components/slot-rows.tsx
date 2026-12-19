// Small rows and labels of the popover's thread list: BB's total, the numbered
// place badge, quiet and free place rows, the latest episode and the empty text.
import type { ReactNode } from "react";
import type { Episode, Status } from "../lib/contract";
import { thermalLabel, bytesText } from "../lib/labels";
import { bbTotalTitle, cpuText, dayClockText, durationText } from "../lib/present";
import { cn } from "../lib/utils";
import { thermalSwatch } from "./heat";
import { ACTIONS_COLUMN, CPU_COLUMN, MEM_COLUMN, TOUCH } from "./popover-columns";
import { Icon } from "./ui/icon";

/** `BB total  23%  3.1 GB`, the figures in the CPU and memory columns; the split is in the tooltip. */
export function BbTotal({ bb }: { bb: NonNullable<NonNullable<Status["latest"]>["bb"]> }) {
  const title = bbTotalTitle(bb);
  return (
    <>
      <span title={title} className="shrink-0 font-normal">
        BB total
      </span>
      <span title={title} className={cn(CPU_COLUMN, "tabular-nums text-foreground")}>
        {cpuText(bb.cpu)}
      </span>
      <span title={title} className={cn(MEM_COLUMN, "tabular-nums text-foreground")}>
        {bytesText(bb.memBytes)}
      </span>
      <span aria-hidden="true" className={ACTIONS_COLUMN} />
    </>
  );
}

/**
 * The numbered place a running thread holds; amber when the limit dropped below it. A heavy thread holds two
 * places, shown as `1–2` and marked `×2`.
 */
export function SlotBadge({ slot, lastSlot, over }: { slot: number; lastSlot?: number; over: boolean }) {
  const heavy = lastSlot !== undefined;
  const badge = (
    <span
      title={
        over
          ? "Running above the limit; it finishes its turn"
          : heavy
            ? `Places ${slot}–${lastSlot} under the limit`
            : `Place ${slot} under the limit`
      }
      className={cn(
        "grid h-[18px] shrink-0 place-items-center rounded-[5px] text-[11px] leading-none font-bold tabular-nums",
        heavy ? "min-w-[18px] px-1" : "w-[18px]",
        over ? "bg-[var(--warning)] text-background" : "bg-primary text-primary-foreground",
      )}
    >
      {heavy ? `${slot}–${lastSlot}` : slot}
    </span>
  );
  if (!heavy) return badge;
  return (
    <>
      {badge}
      <span
        title="Keeps a whole core busy; counts as two places"
        className="shrink-0 text-[11px] leading-none font-semibold tabular-nums text-muted-foreground"
      >
        ×2
      </span>
    </>
  );
}

/** A running thread the reading left out: it holds a place but its CPU and memory are not known. */
export function QuietSlotRow({ slot, title, onOpen }: { slot: { slot: number; lastSlot?: number; over: boolean } | null; title: string; onOpen: () => void }) {
  return (
    <li className="-mx-2 my-0.5 flex items-center gap-3 rounded-md bg-muted/40 pl-2">
      <button
        type="button"
        onClick={onOpen}
        title={`${title}\nRunning a turn; not among the busiest threads in the latest reading`}
        className={cn(
          "group flex h-8 min-w-0 flex-1 items-center gap-2 rounded-sm text-left font-medium text-foreground outline-none focus-visible:ring-1 focus-visible:ring-ring",
          TOUCH,
        )}
      >
        {slot === null ? null : <SlotBadge slot={slot.slot} lastSlot={slot.lastSlot} over={slot.over} />}
        <span className="truncate decoration-muted-foreground/60 underline-offset-4 group-hover:underline">{title}</span>
      </button>
      <span className={cn(CPU_COLUMN, "text-muted-foreground")}>—</span>
      <span className={cn(MEM_COLUMN, "text-muted-foreground")}>—</span>
      <span aria-hidden="true" className={ACTIONS_COLUMN} />
    </li>
  );
}

/** A place under the limit nobody holds. */
export function FreeSlotRow({ slot }: { slot: number }) {
  return (
    <li className="-mx-2 my-0.5 flex h-7 items-center gap-2 rounded-md border border-dashed border-border pl-2 text-xs text-muted-foreground">
      <span className="grid size-[18px] shrink-0 place-items-center rounded-[5px] bg-muted text-[11px] leading-none tabular-nums">
        {slot}
      </span>
      free
    </li>
  );
}

export function EpisodeRow({ episode, onOpen }: { episode: Episode; onOpen: () => void }) {
  const top = episode.culprits[0] ?? null;
  const now = Date.now();
  const end = episode.endAt ?? episode.lastHotAt;
  return (
    <li>
      <button
        type="button"
        onClick={onOpen}
        className="flex h-8 w-full items-center gap-2 rounded-md px-2 text-left text-xs outline-none hover:bg-state-hover focus-visible:ring-1 focus-visible:ring-ring max-md:pointer-coarse:h-11"
      >
        <span className="shrink-0 tabular-nums text-foreground">
          {dayClockText(episode.startAt, now)} ·{" "}
          {episode.endAt === null ? <span className="text-destructive">still hot</span> : durationText(end - episode.startAt)}
        </span>
        <span className="min-w-0 flex-1 truncate text-muted-foreground">
          {top === null ? "No BB thread to blame" : (top.title ?? top.threadId)}
        </span>
        <span className="flex shrink-0 items-center gap-1.5 text-muted-foreground">
          <span aria-hidden="true" className={cn("size-2 rounded-sm", thermalSwatch(episode.peakThermal))} />
          {thermalLabel(episode.peakThermal)}
        </span>
        <Icon name="ChevronRight" className="size-3.5 shrink-0 text-muted-foreground" />
      </button>
    </li>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <p className="py-2 text-xs text-muted-foreground">{children}</p>;
}
