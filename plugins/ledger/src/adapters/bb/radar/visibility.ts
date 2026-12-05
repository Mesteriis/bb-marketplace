// Whether the radar's threads show in BB's thread list. They are spawned hidden (the owner reads the radar in Ledger)
// unless «show the threads» is on; switching it gives the existing ones — the main chat and the runs' subthreads of the
// journal — the same visibility through `threads.update`. Threads made before hidden threads existed are hidden once.
// Hidden is not archived: a hidden main chat stays the main chat.
import type { RadarStore } from "./store.ts";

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

/** Hides the threads of settings stored before hidden threads, once: the settings are saved in the new form only when
 * BB took every change, so a failure is tried again on the next tick. */
export async function hideEarlierThreads(store: RadarStore, update: VisibilityUpdate) {
  if (!store.visibilityPending()) return null;
  const result = await applyVisibility(store, "hidden", update);
  if (result.failed === 0) {
    store.saveSettings(store.settings());
    store.record("radar", "radar.threadsHidden", result);
  }
  return result;
}
