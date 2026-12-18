/**
 * The limiter's rows in the plugin's SQLite database: the journal of limit
 * changes, and the limiter's own state in the shared `state` table.
 */
import type Database from "better-sqlite3";
import { z } from "zod";
import { INITIAL_LIMIT_STATE } from "../../core/limit-rule";

type Db = Database.Database;

/** Appended to the plugin's migration list (lib/store.ts). Never edit a shipped entry. */
export const LIMIT_MIGRATIONS = [
  `CREATE TABLE limit_changes (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     at INTEGER NOT NULL,
     from_limit INTEGER NOT NULL,
     to_limit INTEGER NOT NULL,
     source TEXT NOT NULL,
     cause TEXT,
     load1 REAL,
     load5 REAL,
     pressure TEXT,
     thermal INTEGER,
     bb_share REAL
   )`,
  `CREATE INDEX limit_changes_at ON limit_changes (at)`,
];

export const LIMIT_SOURCES = ["rule", "hold", "manual", "migrate", "release"] as const;
export const LIMIT_CAUSES = ["clamp", "memory", "load", "thermal", "calm", "foreign", "cooldown"] as const;

export const limitChangeSchema = z.object({
  at: z.number(),
  from: z.number(),
  to: z.number(),
  /** Who moved it: the rule, a hold the user set, a change made outside the plugin, the one-time take-over of the host's limit, or the end of a hold giving the earlier limit back. */
  source: z.enum(LIMIT_SOURCES),
  cause: z.enum(LIMIT_CAUSES).nullable(),
  /** The sample the rule decided on; null for holds and outside changes. */
  load1: z.number().nullable(),
  load5: z.number().nullable(),
  pressure: z.enum(["normal", "warn", "critical"]).nullable(),
  thermal: z.number().nullable(),
  bbShare: z.number().nullable(),
});
export type LimitChange = z.infer<typeof limitChangeSchema>;

const limiterStateSchema = z.object({
  rule: z.object({
    calm: z.number().int().nonnegative(),
    sinceLowered: z.number().int().nonnegative(),
    floorStreak: z.number().int().nonnegative(),
  }),
  /** A limit the user pinned, and when the rule takes over again. */
  hold: z.object({ limit: z.number().int().nonnegative(), until: z.number() }).nullable(),
  /** The limit in force before the hold began; the hold's end gives it back. Null without a hold, and for a hold saved by 0.3.0. */
  previousLimit: z.number().int().nonnegative().nullable().default(null),
  lastStuckAt: z.number().nullable(),
  /** The subthread limit; null until the host's limit has been taken over. */
  limit: z.number().int().nonnegative().nullable().default(null),
  /** The host the limit belongs to. */
  hostId: z.string().nullable().default(null),
  /** The host's built-in limit has been handed back to `auto`. */
  ceilingReleased: z.boolean().default(false),
});
export type LimiterState = z.infer<typeof limiterStateSchema>;

export const INITIAL_LIMITER_STATE: LimiterState = {
  rule: INITIAL_LIMIT_STATE,
  hold: null,
  previousLimit: null,
  lastStuckAt: null,
  limit: null,
  hostId: null,
  ceilingReleased: false,
};

const STATE_KEY = "limiter";

interface ChangeRow {
  at: number;
  from_limit: number;
  to_limit: number;
  source: string;
  cause: string | null;
  load1: number | null;
  load5: number | null;
  pressure: string | null;
  thermal: number | null;
  bb_share: number | null;
}

export function createLimitStore(db: Db) {
  const insert = db.prepare(
    `INSERT INTO limit_changes (at, from_limit, to_limit, source, cause, load1, load5, pressure, thermal, bb_share)
     VALUES (@at, @from, @to, @source, @cause, @load1, @load5, @pressure, @thermal, @bbShare)`,
  );
  const select = db.prepare(
    `SELECT * FROM limit_changes WHERE at >= @from AND at <= @to ORDER BY at DESC, id DESC LIMIT @limit`,
  );
  const remove = db.prepare(`DELETE FROM limit_changes WHERE at < ?`);
  const selectState = db.prepare(`SELECT value FROM state WHERE key = ?`);
  const upsertState = db.prepare(
    `INSERT INTO state (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
  );

  return {
    add(change: LimitChange): void {
      insert.run(change);
    },
    /** Changes in [from, to], newest first. Rows that do not parse are skipped. */
    changes(from: number, to: number, limit: number): LimitChange[] {
      return (select.all({ from, to, limit }) as ChangeRow[]).flatMap((row) => {
        const parsed = limitChangeSchema.safeParse({
          at: row.at,
          from: row.from_limit,
          to: row.to_limit,
          source: row.source,
          cause: row.cause,
          load1: row.load1,
          load5: row.load5,
          pressure: row.pressure,
          thermal: row.thermal,
          bbShare: row.bb_share,
        });
        return parsed.success ? [parsed.data] : [];
      });
    },
    prune(cutoff: number): number {
      return remove.run(cutoff).changes;
    },
    /** The stored state, or the initial one when there is none or it does not parse. */
    state(): LimiterState {
      const row = selectState.get(STATE_KEY) as { value: string } | undefined;
      if (row === undefined) return INITIAL_LIMITER_STATE;
      try {
        const parsed = limiterStateSchema.safeParse(JSON.parse(row.value));
        return parsed.success ? parsed.data : INITIAL_LIMITER_STATE;
      } catch {
        return INITIAL_LIMITER_STATE;
      }
    },
    saveState(state: LimiterState): void {
      upsertState.run(STATE_KEY, JSON.stringify(state));
    },
  };
}

export type LimitStore = ReturnType<typeof createLimitStore>;
