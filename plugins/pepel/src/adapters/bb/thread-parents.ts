/**
 * In-memory directory of thread → parent thread, used to tell subthreads
 * (a thread with a parent) from main threads. Seeded from the thread list and
 * kept current by lifecycle events; nothing here is persisted.
 */
export interface ParentRecord {
  id: string;
  parentThreadId: string | null;
}

export interface ThreadParents {
  /**
   * Fills the directory from the thread list; on a list error keeps earlier entries. A thread
   * noted or forgotten while the list is in flight keeps that newer answer. Never throws.
   */
  seed(): Promise<void>;
  note(thread: ParentRecord): void;
  forget(threadId: string): void;
  /** `undefined` means the thread is unknown; `null` means a known main thread. */
  parentOf(threadId: string): string | null | undefined;
  hasChildren(threadId: string): boolean;
  /**
   * Topmost known ancestor; the thread itself when it has no known parent; `undefined` when the
   * thread is unknown. Walks at most 32 steps, so a cycle or a very deep chain ends on a string.
   */
  rootOf(threadId: string): string | undefined;
}

const MAX_ROOT_STEPS = 32;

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

export function createThreadParents(deps: {
  list(): Promise<ParentRecord[]>;
  warn(message: string): void;
}): ThreadParents {
  const parents = new Map<string, string | null>();
  /** Threads changed by an event while a list request is in flight; one set per request. */
  const changedInFlight = new Set<Set<string>>();
  const touch = (threadId: string): void => {
    for (const changed of changedInFlight) changed.add(threadId);
  };
  return {
    async seed() {
      const changed = new Set<string>();
      changedInFlight.add(changed);
      try {
        for (const thread of await deps.list()) {
          if (!changed.has(thread.id)) parents.set(thread.id, thread.parentThreadId);
        }
      } catch (error) {
        deps.warn(`thread parents: cannot list threads: ${error instanceof Error ? error.message : String(error)}`);
      } finally {
        changedInFlight.delete(changed);
      }
    },
    note(thread) {
      touch(thread.id);
      parents.set(thread.id, thread.parentThreadId);
    },
    forget(threadId) {
      touch(threadId);
      parents.delete(threadId);
    },
    parentOf: (threadId) => parents.get(threadId),
    hasChildren(threadId) {
      for (const parent of parents.values()) if (parent === threadId) return true;
      return false;
    },
    rootOf(threadId) {
      if (!parents.has(threadId)) return undefined;
      let current = threadId;
      for (let step = 0; step < MAX_ROOT_STEPS; step++) {
        const parent = parents.get(current);
        if (parent === null || parent === undefined || !parents.has(parent)) return current;
        current = parent;
      }
      return current;
    },
  };
}
