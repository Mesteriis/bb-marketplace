/**
 * Reading BB's thread list, which pages by `offset` with a required `limit` and no cursor:
 * every page in one call, and a wrapper that lets callers inside a short window share one read.
 */
import { withTimeout } from "./admission-gate";

export const PAGE_SIZE = 200;
export const MAX_PAGES = 50;

/**
 * Reads a list that has only `offset` and `limit`: page after page until a short page, at most
 * `MAX_PAGES` pages. A failing page rejects; a page that is not a list ends the read.
 */
export async function listAllPages<T>(page: (offset: number, limit: number) => Promise<readonly T[] | null | undefined>): Promise<T[]> {
  return (await readAllPages(page)).items;
}

/**
 * Like `listAllPages`, and says whether the whole list was read: `complete` is false when a page was
 * not a list or the page cap was reached with the last page still full.
 */
export async function readAllPages<T>(
  page: (offset: number, limit: number) => Promise<readonly T[] | null | undefined>,
): Promise<{ items: T[]; complete: boolean }> {
  const items: T[] = [];
  for (let index = 0; index < MAX_PAGES; index++) {
    const got = await page(index * PAGE_SIZE, PAGE_SIZE);
    if (!Array.isArray(got)) return { items, complete: false };
    items.push(...got);
    if (got.length < PAGE_SIZE) return { items, complete: true };
  }
  return { items, complete: false };
}

/** How long one shared read may take before it fails. */
export const READ_TIMEOUT_MS = 5000;

/** A shared read: call it for the answer; `invalidate` drops what it holds, so the next call reads again. */
export interface RecentRead<T> {
  (): Promise<T>;
  invalidate(): void;
}

/**
 * A read that callers share: one in flight, or one that finished less than `windowMs` ago, answers
 * every caller. The read has `timeoutMs` to answer; a read that fails or times out is not kept, its
 * callers get the error, and the next caller reads again. `invalidate` is for a change that makes
 * the answer stale: a read in flight before it is not handed to callers that arrive after it.
 */
export function createRecentRead<T>(
  read: () => Promise<T>,
  now: () => number,
  windowMs: number,
  timeoutMs: number = READ_TIMEOUT_MS,
): RecentRead<T> {
  let current: { promise: Promise<T>; doneAt: number | null } | null = null;
  const get = (): Promise<T> => {
    if (current !== null && (current.doneAt === null || now() - current.doneAt < windowMs)) return current.promise;
    const entry: { promise: Promise<T>; doneAt: number | null } = {
      promise: withTimeout(() => read(), timeoutMs, "thread list read"),
      doneAt: null,
    };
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
  return Object.assign(get, {
    invalidate: () => {
      current = null;
    },
  });
}
