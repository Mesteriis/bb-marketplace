/**
 * The priority the owner gives each main thread, kept as one JSON object in the
 * plugin's shared `state` table. Reads are served from a copy loaded once, so
 * the dispatch handler can call `get` without touching the database.
 */
import type Database from "better-sqlite3";
import { z } from "zod";
import type { Priority } from "../../core/family-shares";

type Db = Database.Database;

type StoredPriority = Exclude<Priority, "normal">;

const STATE_KEY = "priorities";

/** Any object of root id to value; values that are not a stored priority are dropped on load. */
const storedSchema = z.record(z.string(), z.unknown());

function load(db: Db): Map<string, StoredPriority> {
  const row = db.prepare(`SELECT value FROM state WHERE key = ?`).get(STATE_KEY) as { value: string } | undefined;
  if (row === undefined) return new Map();
  let json: unknown;
  try {
    json = JSON.parse(row.value);
  } catch {
    return new Map();
  }
  const parsed = storedSchema.safeParse(json);
  if (!parsed.success) return new Map();
  const priorities = new Map<string, StoredPriority>();
  for (const [root, value] of Object.entries(parsed.data)) {
    if (value === "high" || value === "background") priorities.set(root, value);
  }
  return priorities;
}

export function createPriorityStore(db: Db) {
  const upsert = db.prepare(
    `INSERT INTO state (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
  );
  let priorities = load(db);

  /** Writes first; the memory copy changes only once the database holds the new entries. */
  const commit = (next: Map<string, StoredPriority>): void => {
    upsert.run(STATE_KEY, JSON.stringify(Object.fromEntries(next)));
    priorities = next;
  };

  return {
    /** "normal" when the thread has no entry. */
    get(root: string): Priority {
      return priorities.get(root) ?? "normal";
    },
    /** "normal" is the default, so it removes the entry. */
    set(root: string, priority: Priority): void {
      const next = new Map(priorities);
      if (priority === "normal") next.delete(root);
      else next.set(root, priority);
      commit(next);
    },
    forget(root: string): void {
      if (!priorities.has(root)) return;
      const next = new Map(priorities);
      next.delete(root);
      commit(next);
    },
    /** A copy of the entries that differ from "normal". */
    all(): Record<string, StoredPriority> {
      return Object.fromEntries(priorities);
    },
  };
}

export type PriorityStore = ReturnType<typeof createPriorityStore>;
