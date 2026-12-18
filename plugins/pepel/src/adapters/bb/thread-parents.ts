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
  };
}
