// Main threads (the status `families`), listed under the places: the subthread limit
// never holds them, so they take no place and carry no number. The block sits
// under the scrolling thread list, so its rows stay in view when the list is long.
import { cn } from "@/lib/utils";
import type { LimitStatusView } from "../lib/contract";

type MainThread = Pick<NonNullable<LimitStatusView["families"]>[number], "threadId" | "title"> & { mainRunning?: boolean };

function MainThreadRow({ thread, onOpen }: { thread: MainThread; onOpen: () => void }) {
  const title = thread.title ?? thread.threadId;
  return (
    <li className="flex items-center rounded-md pl-2">
      <button
        type="button"
        onClick={onOpen}
        title={thread.mainRunning !== false ? `${title}\nA main thread: running outside the subthread limit` : title}
        className={cn(
          "group flex h-8 min-w-0 flex-1 items-center rounded-sm text-left font-medium text-foreground outline-none focus-visible:ring-1 focus-visible:ring-ring",
          "max-md:pointer-coarse:h-11",
        )}
      >
        <span className="truncate decoration-muted-foreground/60 underline-offset-4 group-hover:underline">{title}</span>
      </button>
    </li>
  );
}

/** Nothing when no main thread runs or they cannot be listed. */
export function MainThreadsBlock({ mains, onOpen }: { mains: readonly MainThread[] | null; onOpen: (threadId: string) => void }) {
  if (mains === null || mains.length === 0) return null;
  return (
    <section aria-label="Main threads outside the limit" className="shrink-0 px-4 pt-2">
      <h4 className="pb-0.5 text-xs font-medium text-muted-foreground">Main threads · outside the limit</h4>
      {/* About three rows tall, then it scrolls; the -mx-2 keeps the row highlight inside the clipping box. */}
      <ul className="-mx-2 max-h-24 overflow-y-auto">
        {mains.map((thread) => (
          <MainThreadRow key={thread.threadId} thread={thread} onOpen={() => onOpen(thread.threadId)} />
        ))}
      </ul>
    </section>
  );
}
