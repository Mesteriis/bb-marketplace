// Main threads running a turn, listed under the places: the subthread limit
// never holds them, so they take no place and carry no number.
import { cn } from "@/lib/utils";
import type { LimitStatusView } from "../lib/contract";

type MainThread = NonNullable<LimitStatusView["mains"]>[number];

function MainThreadRow({ thread, onOpen }: { thread: MainThread; onOpen: () => void }) {
  const title = thread.title ?? thread.threadId;
  return (
    <li className="-mx-2 flex items-center rounded-md pl-2">
      <button
        type="button"
        onClick={onOpen}
        title={`${title}\nA main thread: running outside the subthread limit`}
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
    <section aria-label="Main threads outside the limit" className="pt-2">
      <h4 className="pb-0.5 pl-2 text-xs font-medium text-muted-foreground">Main threads · outside the limit</h4>
      <ul>
        {mains.map((thread) => (
          <MainThreadRow key={thread.threadId} thread={thread} onOpen={() => onOpen(thread.threadId)} />
        ))}
      </ul>
    </section>
  );
}
