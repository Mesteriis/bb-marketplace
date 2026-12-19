// Main threads (the status `families`), listed under the places: the subthread limit
// never holds them, so they take no place themselves; each carries its priority switch and
// how much of its share of the limit its subthreads use. The block sits under the scrolling
// thread list, so its rows stay in view when the list is long; short of height it keeps its heading and
// one row, and scrolls inside its own box.
import { PrioritySwitch } from "@/components/priority-switch";
import type { LimitState } from "@/hooks/use-limit";
import { cn } from "@/lib/utils";
import type { LimitStatusView } from "../lib/contract";
import { familyCaption } from "../src/core/limit-text";

type Family = NonNullable<LimitStatusView["families"]>[number];
type MainThread = Pick<Family, "threadId" | "title">;

const MAIN_NEVER_HELD = "Main threads are never held; their subthreads share the limit";
const RUNNING_NOW = "Running a turn now; main threads are never held";

function MainThreadRow({
  thread,
  family,
  limit,
  onOpen,
}: {
  thread: MainThread;
  family: Family | undefined;
  limit: Pick<LimitState, "setPriority" | "priorityBusy" | "priorityError">;
  onOpen: () => void;
}) {
  const title = thread.title ?? thread.threadId;
  const error = limit.priorityError?.threadId === thread.threadId ? limit.priorityError.message : null;
  return (
    <li className="rounded-md pl-2">
      {/* Line 1: marker slot, title, switch. Line 2: the caption. The same at every width. */}
      <div className="flex items-center gap-2">
        <span className="flex size-1.5 shrink-0 items-center justify-center">
          {family?.mainRunning ? (
            <span role="img" aria-label={RUNNING_NOW} title={RUNNING_NOW} className="size-1.5 rounded-full bg-muted-foreground/50" />
          ) : null}
        </span>
        <button
          type="button"
          onClick={onOpen}
          title={title}
          className={cn(
            "group flex h-8 min-w-0 flex-1 items-center rounded-sm text-left font-medium text-foreground outline-none focus-visible:ring-1 focus-visible:ring-ring",
            "max-md:pointer-coarse:h-11",
          )}
        >
          <span className="truncate decoration-muted-foreground/60 underline-offset-4 group-hover:underline">{title}</span>
        </button>
        {family?.settable ? (
          <PrioritySwitch
            title={title}
            value={family.priority}
            disabled={limit.priorityBusy !== null}
            onChange={(priority) => limit.setPriority(thread.threadId, priority)}
          />
        ) : null}
      </div>
      {family === undefined ? null : <p className="truncate pl-3.5 text-xs tabular-nums text-muted-foreground">{familyCaption(family)}</p>}
      {error === null ? null : (
        <p role="alert" title={error} className="truncate pb-1 pl-3.5 text-xs text-destructive">
          {error}
        </p>
      )}
    </li>
  );
}

/** Nothing when no main thread runs or they cannot be listed. */
export function MainThreadsBlock({
  mains,
  families,
  limit,
  onOpen,
}: {
  mains: readonly MainThread[] | null;
  /** The status `families`, for each row's priority and numbers. */
  families: LimitStatusView["families"];
  limit: Pick<LimitState, "setPriority" | "priorityBusy" | "priorityError">;
  onOpen: (threadId: string) => void;
}) {
  if (mains === null || mains.length === 0) return null;
  const byId = new Map((families ?? []).map((family) => [family.threadId, family]));
  return (
    <section aria-label="Main threads · share of the limit" className="flex min-h-0 flex-1 flex-col overflow-hidden px-4 pt-2">
      <h4 title={MAIN_NEVER_HELD} className="shrink-0 pb-0.5 text-xs font-medium text-muted-foreground">
        Main threads · share of the limit
      </h4>
      {/* Up to three whole rows (48 px, 60 px under a finger), then it scrolls; the -mx-2 keeps the row highlight inside the clipping box. */}
      <ul className="-mx-2 min-h-0 max-h-36 overflow-y-auto max-md:pointer-coarse:max-h-45">
        {mains.map((thread) => (
          <MainThreadRow key={thread.threadId} thread={thread} family={byId.get(thread.threadId)} limit={limit} onOpen={() => onOpen(thread.threadId)} />
        ))}
      </ul>
    </section>
  );
}
