/**
 * Usage snapshots and stack samples in the plugin's SQLite database. A
 * snapshot is stored as it was read; the growth of plugin counters is worked
 * out against the one before it when it is shown.
 */
import type Database from "better-sqlite3";
import type { PluginUsage } from "../../core/usage-plugins";
import type { RoleUsage } from "../../core/usage-processes";
import type { StackSample } from "../../core/usage-stacks-text";
import type { ThreadUsage } from "../../core/usage-text";

type Db = Database.Database;

/** Appended to the plugin's migration list (lib/store.ts). Never edit a shipped entry. */
export const USAGE_MIGRATIONS = [
  `CREATE TABLE usage_snapshots (id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, body TEXT NOT NULL)`,
  `CREATE TABLE usage_stacks (id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, body TEXT NOT NULL)`,
];

export const SNAPSHOTS_KEPT = 50;
export const STACKS_KEPT = 5;

/** A snapshot as read: plugin counters are BB's running totals. */
export interface StoredSnapshot {
  at: number;
  processes: RoleUsage[];
  plugins: PluginUsage[] | null;
  threads: ThreadUsage[];
  notes: string[];
}

function parse<T>(body: string): T | null {
  try {
    return JSON.parse(body) as T;
  } catch {
    return null;
  }
}

export function createUsageStore(db: Db) {
  const insert = (table: string) => db.prepare(`INSERT INTO ${table} (at, body) VALUES (?, ?)`);
  const trim = (table: string) =>
    db.prepare(`DELETE FROM ${table} WHERE id NOT IN (SELECT id FROM ${table} ORDER BY id DESC LIMIT ?)`);
  const newest = (table: string) => db.prepare(`SELECT body FROM ${table} ORDER BY id DESC LIMIT ?`);
  const insertSnapshot = insert("usage_snapshots");
  const insertStack = insert("usage_stacks");
  const trimSnapshots = trim("usage_snapshots");
  const trimStacks = trim("usage_stacks");
  const newestSnapshots = newest("usage_snapshots");
  const newestStacks = newest("usage_stacks");
  const countSnapshots = db.prepare(`SELECT COUNT(*) AS n FROM usage_snapshots`);
  const removeSnapshots = db.prepare(`DELETE FROM usage_snapshots WHERE at < ?`);
  const removeStacks = db.prepare(`DELETE FROM usage_stacks WHERE at < ?`);
  const read = <T>(statement: Database.Statement, limit: number) =>
    (statement.all(limit) as { body: string }[]).flatMap((row) => {
      const value = parse<T>(row.body);
      return value === null ? [] : [value];
    });

  return {
    save(snapshot: StoredSnapshot): void {
      insertSnapshot.run(snapshot.at, JSON.stringify(snapshot));
      trimSnapshots.run(SNAPSHOTS_KEPT);
    },
    /** The newest snapshot and the one before it, newest first. */
    latestTwo(): StoredSnapshot[] {
      return read<StoredSnapshot>(newestSnapshots, 2);
    },
    count(): number {
      return (countSnapshots.get() as { n: number }).n;
    },
    saveStack(sample: StackSample): void {
      insertStack.run(sample.at, JSON.stringify(sample));
      trimStacks.run(STACKS_KEPT);
    },
    /** Stack samples, newest first. */
    stacks(): StackSample[] {
      return read<StackSample>(newestStacks, STACKS_KEPT);
    },
    prune(cutoff: number): void {
      removeSnapshots.run(cutoff);
      removeStacks.run(cutoff);
    },
  };
}

export type UsageStore = ReturnType<typeof createUsageStore>;
