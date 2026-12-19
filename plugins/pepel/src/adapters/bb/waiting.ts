/**
 * The queued rows this plugin is holding, fed from BB's queue events and, at start, from the queue
 * itself: for each row the thread, the reason BB shows and the time it began to wait. The admission
 * decision reads the thread ids to keep a free place for a family under its share; the limit status
 * reads the rows. In memory only; no method throws on odd input.
 */

/** A structural subset of the SDK's `ThreadQueuedMessage`. */
export interface QueuedEntry {
  id: string;
  threadId: string;
  createdAt?: number;
  waitingOn: { kind: string; pluginId?: string; reason?: string } | null;
}

/** One waiting thread: its earliest held row. */
export interface WaitingRow {
  threadId: string;
  reason: string;
  since: number;
}

export interface Waiting {
  /** Counts the row if this plugin holds it; otherwise releases it. True when it released a row held until now. */
  queued(entry: QueuedEntry): boolean;
  /** The row dispatched or was cancelled; true when it was one this plugin held. */
  gone(entry: QueuedEntry): boolean;
  forget(threadId: string): void;
  /** Each thread once, in the order it first started waiting. */
  threads(): string[];
  /** One row per thread (its earliest), the longest wait first. */
  rows(): WaitingRow[];
  /** Takes the rows the queue already holds for this plugin; a row an event delivered first is kept as it is. */
  seed(entries: readonly QueuedEntry[] | null | undefined): void;
  /**
   * Starts a read of the queue. Until `apply` or `abandon`, the rows and threads that leave are
   * noted, and `apply` leaves them out: they left after the read built its answer.
   */
  beginSeed(): { apply(entries: readonly QueuedEntry[] | null | undefined): void; abandon(): void };
}

interface Held {
  reason: string;
  since: number;
}

function ids(entry: unknown): { id: string; threadId: string } | null {
  const e = entry as { id?: unknown; threadId?: unknown } | null | undefined;
  if (!e || typeof e.id !== "string" || typeof e.threadId !== "string") return null;
  return { id: e.id, threadId: e.threadId };
}

/** What left the set while one start-up read was in flight. */
interface Departed {
  rows: Set<string>;
  threads: Set<string>;
}

export function createWaiting(pluginId: string, now: () => number = Date.now, onChange: () => void = () => {}): Waiting {
  const held = new Map<string, Map<string, Held>>();
  const inFlight = new Set<Departed>();
  const changed = (): void => {
    try {
      onChange();
    } catch {
      // A notification that fails must not stop the set from being kept.
    }
  };

  function release(threadId: string, id: string): boolean {
    for (const departed of inFlight) departed.rows.add(id);
    const rows = held.get(threadId);
    if (!rows) return false;
    const had = rows.delete(id);
    if (rows.size === 0) held.delete(threadId);
    if (had) changed();
    return had;
  }

  let changedSet = false;
  /** Whether the row is this plugin's; if so, it is recorded (a known row keeps the time it first had). */
  function hold(entry: QueuedEntry, key: { id: string; threadId: string }, replace: boolean): boolean {
    const wait = entry.waitingOn;
    if (wait?.kind !== "plugin" || wait.pluginId !== pluginId) return false;
    const rows = held.get(key.threadId) ?? new Map<string, Held>();
    const known = rows.get(key.id);
    if (known === undefined || replace) {
      const created = typeof entry.createdAt === "number" && Number.isFinite(entry.createdAt) ? entry.createdAt : null;
      const next = {
        reason: typeof wait.reason === "string" ? wait.reason : (known?.reason ?? ""),
        since: created ?? known?.since ?? now(),
      };
      rows.set(key.id, next);
      if (known === undefined || known.reason !== next.reason || known.since !== next.since) changedSet = true;
    }
    held.set(key.threadId, rows);
    return true;
  }

  function beginSeed(): { apply(entries: readonly QueuedEntry[] | null | undefined): void; abandon(): void } {
    const departed: Departed = { rows: new Set(), threads: new Set() };
    inFlight.add(departed);
    return {
      apply(entries) {
        inFlight.delete(departed);
        if (!Array.isArray(entries)) return;
        changedSet = false;
        for (const entry of entries) {
          const key = ids(entry);
          if (key && !departed.rows.has(key.id) && !departed.threads.has(key.threadId)) hold(entry, key, false);
        }
        if (changedSet) changed();
      },
      abandon() {
        inFlight.delete(departed);
      },
    };
  }

  return {
    queued(entry) {
      const key = ids(entry);
      if (!key) return false;
      changedSet = false;
      if (hold(entry, key, true)) {
        if (changedSet) changed();
        return false;
      }
      return release(key.threadId, key.id);
    },
    gone(entry) {
      const key = ids(entry);
      return key ? release(key.threadId, key.id) : false;
    },
    forget(threadId) {
      for (const departed of inFlight) departed.threads.add(threadId);
      if (held.delete(threadId)) changed();
    },
    threads() {
      return [...held.keys()];
    },
    rows() {
      const out: WaitingRow[] = [];
      for (const [threadId, rows] of held) {
        let first: Held | null = null;
        for (const row of rows.values()) if (first === null || row.since < first.since) first = row;
        if (first !== null) out.push({ threadId, reason: first.reason, since: first.since });
      }
      return out.sort((a, b) => a.since - b.since);
    },
    seed(entries) {
      beginSeed().apply(entries);
    },
    beginSeed,
  };
}
