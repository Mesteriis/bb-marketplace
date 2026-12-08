/**
 * What the zone keeps and for how long: a thread's views and their images go
 * only when the thread is deleted (an archived thread can come back, with its
 * questions), and the images of all views together stay under a cap, oldest
 * views first.
 */
import type { Store } from "./store.js";

/**
 * Which of the given thread ids still exist, archived or not. No `archived`
 * filter: BB then lists both, and leaves deleted ids out (at most 200 per call).
 */
export function existingThreads(
  list: (args: { threadIds: readonly string[]; includeHidden: true; limit: number }) => Promise<ReadonlyArray<{ id: string }>>,
): (threadIds: string[]) => Promise<Set<string>> {
  return async (threadIds) => new Set((await list({ threadIds, includeHidden: true, limit: threadIds.length })).map((thread) => thread.id));
}

/** Visual reviews' images, all views together. */
export const MAX_STORED_IMAGE_BYTES = 200 * 1024 * 1024;
const BATCH = 200;

/**
 * `liveOf` answers which of the given thread ids still exist and are not
 * deleted. A failed lookup forgets nothing: a view is never dropped on a guess.
 */
export async function pruneZone(
  store: Store,
  liveOf: (threadIds: string[]) => Promise<Set<string>>,
  maxImageBytes = MAX_STORED_IMAGE_BYTES,
  /** Views published at or after this time are kept: their thread may have come back since the lookup. */
  startedAt = new Date().toISOString(),
): Promise<{ forgotten: number; trimmed: number; error?: string }> {
  let forgotten = 0;
  const ids = store.threadIds();
  try {
    for (let from = 0; from < ids.length; from += BATCH) {
      const batch = ids.slice(from, from + BATCH);
      const live = await liveOf(batch);
      forgotten += store.forgetThreads(batch.filter((id) => !live.has(id)), startedAt);
    }
  } catch (error) {
    // Keep what is left; the next pass tries again.
    return { forgotten, trimmed: store.trimImages(maxImageBytes), error: String(error) };
  }
  return { forgotten, trimmed: store.trimImages(maxImageBytes) };
}
