/**
 * The set of threads whose queued messages this plugin is holding, fed from
 * BB's queue events. The admission decision uses it to keep a free place for a
 * family that is under its share. In memory only; no method throws on odd input.
 */

/** A structural subset of the SDK's `ThreadQueuedMessage`. */
export interface QueuedEntry {
  id: string;
  threadId: string;
  waitingOn: { kind: string; pluginId?: string } | null;
}

export interface Waiting {
  /** Counts the row if this plugin holds it; otherwise releases it. True when it released a row held until now. */
  queued(entry: QueuedEntry): boolean;
  /** The row dispatched or was cancelled; true when it was one this plugin held. */
  gone(entry: QueuedEntry): boolean;
  forget(threadId: string): void;
  /** Each thread once, in the order it first started waiting. */
  threads(): string[];
}

function ids(entry: unknown): { id: string; threadId: string } | null {
  const e = entry as { id?: unknown; threadId?: unknown } | null | undefined;
  if (!e || typeof e.id !== "string" || typeof e.threadId !== "string") return null;
  return { id: e.id, threadId: e.threadId };
}

export function createWaiting(pluginId: string): Waiting {
  const held = new Map<string, Set<string>>();

  function release(threadId: string, id: string): boolean {
    const rows = held.get(threadId);
    if (!rows) return false;
    const had = rows.delete(id);
    if (rows.size === 0) held.delete(threadId);
    return had;
  }

  return {
    queued(entry) {
      const key = ids(entry);
      if (!key) return false;
      const wait = entry.waitingOn;
      if (wait?.kind === "plugin" && wait.pluginId === pluginId) {
        const rows = held.get(key.threadId) ?? new Set<string>();
        rows.add(key.id);
        held.set(key.threadId, rows);
        return false;
      }
      return release(key.threadId, key.id);
    },
    gone(entry) {
      const key = ids(entry);
      return key ? release(key.threadId, key.id) : false;
    },
    forget(threadId) {
      held.delete(threadId);
    },
    threads() {
      return [...held.keys()];
    },
  };
}
