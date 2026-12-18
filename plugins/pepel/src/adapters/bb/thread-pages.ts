/**
 * Reading BB's thread list, which pages by `offset` with a required `limit` and no cursor:
 * every page in one call, and a wrapper that lets callers inside a short window share one read.
 */

export const PAGE_SIZE = 200;
export const MAX_PAGES = 50;

/**
 * Reads a list that has only `offset` and `limit`: page after page until a short page, at most
 * `MAX_PAGES` pages. A failing page rejects; a page that is not a list ends the read.
 */
export async function listAllPages<T>(page: (offset: number, limit: number) => Promise<readonly T[] | null | undefined>): Promise<T[]> {
  const all: T[] = [];
  for (let index = 0; index < MAX_PAGES; index++) {
    const items = await page(index * PAGE_SIZE, PAGE_SIZE);
    if (!Array.isArray(items)) break;
    all.push(...items);
    if (items.length < PAGE_SIZE) break;
  }
  return all;
}

/**
 * A read that callers share: one in flight, or one that finished less than `windowMs` ago, answers
 * every caller. A failed read is not kept, so the next caller reads again.
 */
export function createRecentRead<T>(read: () => Promise<T>, now: () => number, windowMs: number): () => Promise<T> {
  let current: { promise: Promise<T>; doneAt: number | null } | null = null;
  return () => {
    if (current !== null && (current.doneAt === null || now() - current.doneAt < windowMs)) return current.promise;
    const entry: { promise: Promise<T>; doneAt: number | null } = { promise: read(), doneAt: null };
    current = entry;
    entry.promise.then(
      () => {
        entry.doneAt = now();
      },
      () => {
        if (current === entry) current = null;
      },
    );
    return entry.promise;
  };
}
