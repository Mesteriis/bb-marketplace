// A bounded cache of web lookups in the plugin's own SQLite database, so a UI
// rendered again (a reload, another device, the same search in a later reply)
// doesn't fetch again. Least recently used entries go first once the cache
// passes its size; expired entries are kept for conditional revalidation
// until then.
import type Database from "better-sqlite3";
import type { Statement } from "better-sqlite3";

/** Append-only migrations for `bb.storage.migrate`. */
export const CACHE_MIGRATIONS: readonly string[] = [
  `CREATE TABLE web_cache (
    key TEXT PRIMARY KEY,
    body BLOB NOT NULL,
    meta TEXT NOT NULL,
    bytes INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    used_at INTEGER NOT NULL
  );
  CREATE INDEX web_cache_used ON web_cache (used_at);`,
];

/** Per-row bookkeeping counted against the size cap, so tiny rows can't pile up unbounded. */
const ROW_OVERHEAD = 256;

export interface CacheEntry {
  readonly body: Buffer;
  /** JSON the writer stored beside the body (MIME type, validators, credits). */
  readonly meta: string;
  readonly expired: boolean;
}

interface Row {
  body: Buffer;
  meta: string;
  expires_at: number;
}

/** What the cache keeps for one database handle: its statements and the running total of `bytes`. */
interface Handle {
  readonly statements: Map<string, Statement>;
  total: number | null;
}

export class WebCache {
  // This instance is the table's only writer: the running total does not see writes made behind its back.
  // A handle can be replaced (a reload), so state is per handle. A Statement
  // prepared per call is garbage the moment it runs, and Node 24 aborts when
  // the GC finalizes one; the number of statements here is fixed.
  private readonly handles = new WeakMap<Database.Database, Handle>();

  constructor(
    private readonly database: () => Database.Database,
    private readonly maxBytes: number,
    private readonly now: () => number = Date.now,
  ) {}

  private handle(db: Database.Database): Handle {
    let handle = this.handles.get(db);
    if (handle === undefined) {
      handle = { statements: new Map(), total: null };
      this.handles.set(db, handle);
    }
    return handle;
  }

  private prepare(db: Database.Database, sql: string): Statement {
    const { statements } = this.handle(db);
    let statement = statements.get(sql);
    if (statement === undefined) {
      statement = db.prepare(sql);
      statements.set(sql, statement);
    }
    return statement;
  }

  /** The table's total once per handle; after that the writers keep it up to date. */
  private totalOf(db: Database.Database): number {
    const handle = this.handle(db);
    if (handle.total === null) {
      const row = this.prepare(db, "SELECT COALESCE(SUM(bytes), 0) AS total FROM web_cache").get() as { total: number };
      handle.total = row.total;
    }
    return handle.total;
  }

  get(key: string): CacheEntry | null {
    const db = this.database();
    const row = this.prepare(db, "SELECT body, meta, expires_at FROM web_cache WHERE key = ?").get(key) as Row | undefined;
    if (row === undefined) return null;
    const now = this.now();
    this.prepare(db, "UPDATE web_cache SET used_at = ? WHERE key = ?").run(now, key);
    return { body: row.body, meta: row.meta, expired: row.expires_at <= now };
  }

  put(key: string, body: Buffer, meta: string, ttlMs: number): void {
    const db = this.database();
    const now = this.now();
    const handle = this.handle(db);
    const before = this.totalOf(db);
    const replaced = (this.prepare(db, "SELECT bytes FROM web_cache WHERE key = ?").get(key) as { bytes: number } | undefined)?.bytes ?? 0;
    const bytes = body.length + meta.length + ROW_OVERHEAD;
    this.prepare(
      db,
      `INSERT INTO web_cache (key, body, meta, bytes, expires_at, used_at) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT (key) DO UPDATE SET body = excluded.body, meta = excluded.meta, bytes = excluded.bytes,
         expires_at = excluded.expires_at, used_at = excluded.used_at`,
    ).run(key, body, meta, bytes, now + ttlMs, now);
    handle.total = before - replaced + bytes;
    this.evict(db);
  }

  /** Extends an entry the origin confirmed unchanged (HTTP 304). */
  renew(key: string, meta: string, ttlMs: number): void {
    const now = this.now();
    this.prepare(this.database(), "UPDATE web_cache SET meta = ?, expires_at = ?, used_at = ? WHERE key = ?").run(
      meta,
      now + ttlMs,
      now,
      key,
    );
  }

  /** Total bytes held, as counted against the cap. */
  size(): number {
    return this.totalOf(this.database());
  }

  /** Drops least recently used rows until the cache is back under 80% of its cap. */
  private evict(db: Database.Database): void {
    const handle = this.handle(db);
    let total = this.totalOf(db);
    if (total <= this.maxBytes) return;
    const target = this.maxBytes * 0.8;
    const oldest = this.prepare(db, "SELECT key, bytes FROM web_cache ORDER BY used_at ASC LIMIT 64");
    const remove = this.prepare(db, "DELETE FROM web_cache WHERE key = ?");
    try {
      while (total > target) {
        const rows = oldest.all() as { key: string; bytes: number }[];
        if (rows.length === 0) {
          total = 0;
          break;
        }
        db.transaction(() => {
          for (const row of rows) {
            if (total <= target) break;
            remove.run(row.key);
            total -= row.bytes;
          }
        })();
        // Each batch is committed on its own, so the count follows it.
        handle.total = total;
      }
    } catch (error) {
      // Some batches may have committed: count the table again on next use.
      handle.total = null;
      throw error;
    }
    handle.total = total;
  }
}
