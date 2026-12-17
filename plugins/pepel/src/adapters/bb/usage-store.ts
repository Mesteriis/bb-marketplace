/**
 * Usage snapshots and stack samples in the plugin's SQLite database. A
 * snapshot is stored as it was read; the growth of plugin counters is worked
 * out against the one before it when it is shown.
 */
import type Database from "better-sqlite3";
import { z } from "zod";
import { BB_ROLES } from "../../core/usage-processes";
import type { StackSample } from "../../core/usage-stacks-text";

type Db = Database.Database;

/** Appended to the plugin's migration list (lib/store.ts). Never edit a shipped entry. */
export const USAGE_MIGRATIONS = [
  `CREATE TABLE usage_snapshots (id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, body TEXT NOT NULL)`,
  `CREATE TABLE usage_stacks (id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, body TEXT NOT NULL)`,
];

export const SNAPSHOTS_KEPT = 50;
export const STACKS_KEPT = 5;

const roleUsageSchema = z.object({
  role: z.enum(BB_ROLES),
  count: z.number(),
  /** Percent of one core. */
  cpuPercent: z.number(),
  rssBytes: z.number(),
  cpuMs: z.number().nullable(),
  /** The role's busiest process: what a stack sample is taken from. */
  topPid: z.number(),
});
export const pluginUsageSchema = z.object({
  id: z.string(),
  name: z.string(),
  status: z.string(),
  count: z.number(),
  /** Time callers waited, in ms; not processor time. */
  totalMs: z.number(),
  maxMs: z.number(),
  errorCount: z.number(),
});
const threadUsageSchema = z.object({
  threadId: z.string(),
  title: z.string().nullable(),
  /** Share of the whole machine, 0–100. */
  cpu: z.number().nullable(),
  memBytes: z.number().nullable(),
  tokens: z
    .object({
      totalTokens: z.number(),
      inputTokens: z.number(),
      cachedInputTokens: z.number(),
      outputTokens: z.number(),
      lastTurnTokens: z.number(),
    })
    .nullable(),
  context: z
    .object({
      usedTokens: z.number().nullable(),
      windowTokens: z.number().nullable(),
      percent: z.number().nullable(),
      compactAtTokens: z.number().nullable(),
      estimated: z.boolean(),
    })
    .nullable(),
});
/** A snapshot as read: plugin counters are BB's running totals. */
export const storedSnapshotSchema = z.object({
  at: z.number(),
  processes: z.array(roleUsageSchema),
  /** Null when BB's plugin list could not be read. */
  plugins: z.array(pluginUsageSchema).nullable(),
  threads: z.array(threadUsageSchema),
  notes: z.array(z.string()),
});
export type StoredSnapshot = z.infer<typeof storedSnapshotSchema>;

export const stackSampleSchema = z.object({
  at: z.number(),
  role: z.enum(BB_ROLES),
  pid: z.number(),
  seconds: z.number(),
  top: z.array(z.object({ symbol: z.string(), library: z.string().nullable(), count: z.number(), waiting: z.boolean() })),
  busySamples: z.number(),
  waitingSamples: z.number(),
  /** The full report, on the server's machine. */
  path: z.string(),
});

/** A stored row as the schema reads it; a row written by another build that does not fit is dropped. */
function parse<T>(schema: z.ZodType<T>, body: string): T | null {
  try {
    const parsed = schema.safeParse(JSON.parse(body));
    return parsed.success ? parsed.data : null;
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
  const read = <T>(statement: Database.Statement, schema: z.ZodType<T>, limit: number) =>
    (statement.all(limit) as { body: string }[]).flatMap((row) => {
      const value = parse(schema, row.body);
      return value === null ? [] : [value];
    });

  return {
    save(snapshot: StoredSnapshot): void {
      insertSnapshot.run(snapshot.at, JSON.stringify(snapshot));
      trimSnapshots.run(SNAPSHOTS_KEPT);
    },
    /** The newest snapshot and the one before it, newest first. */
    latestTwo(): StoredSnapshot[] {
      // A few more rows than needed, so rows that no longer parse do not hide the ones that do.
      return read(newestSnapshots, storedSnapshotSchema, 10).slice(0, 2);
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
      return read<StackSample>(newestStacks, stackSampleSchema, STACKS_KEPT);
    },
    prune(cutoff: number): void {
      removeSnapshots.run(cutoff);
      removeStacks.run(cutoff);
    },
  };
}

export type UsageStore = ReturnType<typeof createUsageStore>;
