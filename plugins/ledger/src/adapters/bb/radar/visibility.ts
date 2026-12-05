// Whether the radar's threads show in BB's thread list. They are spawned hidden (the owner reads the radar in Ledger)
// unless «show the threads» is on; switching it gives the existing ones — the main chat and the runs' subthreads of the
// journal — the same visibility through `threads.update`. Threads of settings stored before hidden threads are hidden
// once (named in the journal before anything rewrites the settings).
// Hidden is not archived: a hidden main chat stays the main chat.
import { earlierThreadsAction, type RadarStore } from "./store.ts";

export type Visibility = "hidden" | "visible";
export type VisibilityUpdate = (threadId: string, visibility: Visibility) => Promise<void>;

/** The visibility new radar threads are spawned with. */
export const spawnVisibility = (store: RadarStore): Visibility => store.settings().showThreads ? "visible" : "hidden";

/** The main chat and every run's subthreads in the journal. */
function radarThreadIds(store: RadarStore) {
  const ids = [store.settings().mainThreadId, ...store.runs(200).flatMap(run => [run.researcher?.threadId, run.verifier?.threadId])];
  return [...new Set(ids.filter((id): id is string => typeof id === "string"))];
}

/** Gives every known radar thread the visibility; a thread BB refuses (gone, unavailable) is counted, not fatal. */
export async function applyVisibility(store: RadarStore, visibility: Visibility, update: VisibilityUpdate) {
  let updated = 0;
  let failed = 0;
  for (const threadId of radarThreadIds(store)) {
    try {
      await update(threadId, visibility);
      updated++;
    } catch {
      failed++;
    }
  }
  return { updated, failed };
}

/** How many times a thread of the earlier settings is tried before the hiding gives it up. */
export const hideAttempts = 3;
const attemptAction = "radar.threadsHideAttempt";
const doneAction = "radar.threadsHidden";

/** What is left to hide of the earlier settings' threads, from the journal; `null` — nothing pending. */
function earlierPlan(store: RadarStore) {
  const rows = store.journal([earlierThreadsAction, attemptAction, doneAction]);
  const start = rows.map(row => row.action).lastIndexOf(earlierThreadsAction);
  if (start < 0 || rows.slice(start).some(row => row.action === doneAction)) return null;
  const pending = rows[start].detail as { main: string | null; threads: string[] };
  const hidden = new Set<string>();
  const failures = new Map<string, number>();
  for (const row of rows.slice(start + 1)) {
    const detail = row.detail as { hidden: string[]; failed: string[] };
    for (const id of detail.hidden) hidden.add(id);
    for (const id of detail.failed) failures.set(id, (failures.get(id) ?? 0) + 1);
  }
  const left = pending.threads.filter(id => !hidden.has(id) && (failures.get(id) ?? 0) < hideAttempts);
  return { main: pending.main, threads: pending.threads, hidden, failures, left };
}

/**
 * Hides the threads of settings stored before hidden threads, once (the hourly tick): the old main chat is also unpinned
 * when BB allows it. A thread BB refuses is tried again on the next ticks, at most `hideAttempts` times; then it is
 * given up, written to the journal, and the hiding stops.
 */
export async function hideEarlierThreads(store: RadarStore, update: VisibilityUpdate, unpin: (threadId: string) => Promise<void>) {
  store.noteEarlierThreads();
  const plan = earlierPlan(store);
  if (!plan) return null;
  // The owner turned «show the threads» on before the tick: the earlier threads stay as they are, the hiding is done.
  if (store.settings().showThreads) {
    store.record("radar", doneAction, { hidden: 0, gaveUp: [], skipped: "showThreads" });
    return { hidden: 0, failed: 0 };
  }
  const hidden: string[] = [];
  const failed: string[] = [];
  for (const threadId of plan.left) {
    try {
      await update(threadId, "hidden");
      hidden.push(threadId);
    } catch {
      failed.push(threadId);
      continue;
    }
    if (threadId === plan.main) await unpin(threadId).catch(() => undefined);
  }
  if (plan.left.length) store.record("radar", attemptAction, { hidden, failed });
  const after = earlierPlan(store)!;
  if (!after.left.length) {
    const gaveUp = after.threads.filter(id => !after.hidden.has(id));
    store.record("radar", doneAction, { hidden: after.hidden.size, gaveUp });
  }
  return { hidden: hidden.length, failed: failed.length };
}
