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

function load(db: Db): Record<string, StoredPriority> {
  const row = db.prepare(`SELECT value FROM state WHERE key = ?`).get(STATE_KEY) as { value: string } | undefined;
  if (row === undefined) return {};
  let json: unknown;
  try {
    json = JSON.parse(row.value);
  } catch {
    return {};
  }
  const parsed = storedSchema.safeParse(json);
  if (!parsed.success) return {};
  const priorities: Record<string, StoredPriority> = {};
  for (const [root, value] of Object.entries(parsed.data)) {
    if (value === "high" || value === "background") priorities[root] = value;
  }
  return priorities;
}

export function createPriorityStore(db: Db) {
  const upsert = db.prepare(
    `INSERT INTO state (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
  );
  let priorities = load(db);

  const persist = (): void => {
    upsert.run(STATE_KEY, JSON.stringify(priorities));
  };

  return {
    /** "normal" when the thread has no entry. */
    get(root: string): Priority {
      return priorities[root] ?? "normal";
    },
    /** "normal" is the default, so it removes the entry. */
    set(root: string, priority: Priority): void {
      const next = { ...priorities };
      if (priority === "normal") delete next[root];
      else next[root] = priority;
      priorities = next;
      persist();
    },
    forget(root: string): void {
      if (!(root in priorities)) return;
      const next = { ...priorities };
      delete next[root];
      priorities = next;
      persist();
    },
    /** A copy of the entries that differ from "normal". */
    all(): Record<string, StoredPriority> {
      return { ...priorities };
    },
  };
}

export type PriorityStore = ReturnType<typeof createPriorityStore>;
