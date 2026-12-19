// One line per thread in the popover: title, CPU, memory and the "…" toggle,
// and the rest unfolded in place.
import type { ThreadEntry } from "../hooks/use-steady-list";
import { bytesText } from "../lib/labels";
import { cpuText, threadMeta } from "../lib/present";
import { cn } from "../lib/utils";
import { ACTIONS_COLUMN, ALERT_TEXT, CPU_COLUMN, MEM_COLUMN, TOUCH } from "./popover-columns";
import { type EndedAs, ProcessList } from "./process-list";
import { SlotBadge } from "./slot-rows";
import { Button } from "./ui/button";
import { Icon } from "./ui/icon";

/**
 * One line per thread: the title opens it, then CPU, memory and a "…"
 * toggle. The toggle unfolds the rest in place (processes, whether a turn
 * runs, Stop turn and Kill processes…), so the rare actions cost no space
 * until asked for and Kill stays one step further away than Open.
 */
export function ThreadRow({
  thread,
  present,
  slot = null,
  running,
  hot,
  expanded,
  onToggle,
  onOpen,
  busy,
  allowKill,
  onStop,
  onKill,
  ended,
  confirming,
}: {
  thread: ThreadEntry;
  /** False when the latest reading left this thread out: CPU is unknown, memory is the last seen. */
  present: boolean;
  /** The place under the limit this thread holds while it runs a turn. */
  slot?: { slot: number; lastSlot?: number; over: boolean } | null;
  /** Null while the overview loads. */
  running: boolean | null;
  hot: boolean;
  expanded: boolean;
  onToggle: () => void;
  onOpen: () => void;
  busy: string | null;
  allowKill: boolean;
  onStop: (threadId: string, title: string) => void;
  /** The thread's work, or with `key` one of its processes. */
  onKill: (threadId: string, key?: string) => void;
  ended: ReadonlyMap<string, EndedAs>;
  /** A kill confirmation covers the list. */
  confirming: boolean;
}) {
  const title = thread.title ?? thread.threadId;
  const meta = threadMeta(thread.processes, running);
  const panelId = `hotspot-actions-${thread.threadId}`;
  // The meta line in the panel says why Stop turn is off ("no turn running").
  const metaId = `hotspot-meta-${thread.threadId}`;
  return (
    <li className={cn("-mx-2 rounded-md", slot !== null && "my-0.5", expanded ? "bg-muted/60" : slot !== null && "bg-muted/40")}>
      <div className="flex items-center gap-3 pr-0 pl-2">
        <button
          type="button"
          onClick={onOpen}
          title={`${title}\n${meta}`}
          className={cn(
            "group flex h-8 min-w-0 flex-1 items-center gap-1.5 rounded-sm text-left font-medium text-foreground outline-none focus-visible:ring-1 focus-visible:ring-ring",
            TOUCH,
          )}
        >
          {slot === null ? null : <SlotBadge slot={slot.slot} lastSlot={slot.lastSlot} over={slot.over} />}
          <span className="truncate decoration-muted-foreground/60 underline-offset-4 group-hover:underline">{title}</span>
          {/* The badge already says it runs; without one, a phone's row has no room for the tag. */}
          {slot === null && running === true ? (
            <span className="shrink-0 text-xs font-normal text-muted-foreground max-sm:sr-only">· running</span>
          ) : null}
        </button>
        <span
          title={present ? undefined : "Not in the latest reading"}
          className={cn(CPU_COLUMN, "font-medium tabular-nums", present ? "text-foreground" : "text-muted-foreground", hot && ALERT_TEXT.hot)}
        >
          {present ? cpuText(thread.cpu) : "—"}
        </span>
        <span className={cn(MEM_COLUMN, "tabular-nums", present ? "text-foreground" : "text-muted-foreground")}>
          {thread.memBytes === null ? "—" : bytesText(thread.memBytes)}
        </span>
        <button
          type="button"
          onClick={onToggle}
          aria-expanded={expanded}
          aria-controls={panelId}
          aria-label={`Actions for ${title}`}
          title="Stop turn or kill processes"
          className={cn(
            ACTIONS_COLUMN,
            "grid h-8 place-items-center rounded-md text-muted-foreground outline-none hover:bg-state-hover hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring aria-expanded:text-foreground",
            TOUCH,
          )}
        >
          <Icon name="MoreHorizontal" className="size-4" />
        </button>
      </div>
      {expanded ? (
        <ProcessList
          thread={thread}
          present={present}
          allowKill={allowKill}
          busy={busy}
          ended={ended}
          confirming={confirming}
          onKill={(key) => onKill(thread.threadId, key)}
        />
      ) : null}
      {expanded ? (
        <div id={panelId} className="flex flex-wrap items-center gap-x-3 gap-y-1.5 px-2 pb-2">
          <p id={metaId} className="min-w-0 basis-full truncate text-xs text-muted-foreground sm:basis-0 sm:flex-1">
            {meta}
          </p>
          <div className="flex shrink-0 items-center gap-1.5">
            <Button
              size="sm"
              variant="outline"
              className={cn("h-7 px-2.5", TOUCH)}
              disabled={running !== true || busy !== null}
              aria-describedby={metaId}
              onClick={() => onStop(thread.threadId, title)}
            >
              {busy === `stop:${thread.threadId}` ? "Stopping…" : "Stop turn"}
            </Button>
            {allowKill ? (
              <Button
                size="sm"
                variant="ghost"
                className={cn("h-7 px-2 text-muted-foreground hover:text-destructive", TOUCH)}
                data-kill-thread={thread.threadId}
                disabled={busy !== null}
                onClick={() => onKill(thread.threadId)}
              >
                {busy === `kill:${thread.threadId}` ? "Checking…" : "Kill processes…"}
              </Button>
            ) : null}
          </div>
        </div>
      ) : null}
    </li>
  );
}
