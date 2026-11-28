import type Database from "better-sqlite3";
import { z } from "zod";
import { ConnectionProfile, ProbeKey } from "../../core/connection-profile.ts";

/** Recorded before the first probe request: the exact object key, who asked, for which profile, and when. */
export const ProbeMark = z.strictObject({
  key: ProbeKey,
  owner: z.literal("owner"),
  profileId: z.uuid(),
  at: z.iso.datetime(),
});
export type ProbeMark = z.infer<typeof ProbeMark>;

/** Synchronous like the SQLite driver: every method is one statement or one transaction. */
export function createProfileStore(db: Database.Database) {
  const insertIntent = db.prepare("INSERT OR IGNORE INTO credential_deletions (ref, created_at) VALUES (?, ?)");
  const dropIntent = db.prepare("DELETE FROM credential_deletions WHERE ref = ?");

  function parse(json: string): ConnectionProfile | null {
    try {
      const result = ConnectionProfile.safeParse(JSON.parse(json));
      return result.success ? result.data : null;
    } catch {
      return null;
    }
  }

  const save = db.transaction((profile: ConnectionProfile, change: {
    retargetedAt?: string; deleteRefs?: readonly string[]; dropIntents?: readonly string[]; at?: string;
  }) => {
    const result = db.prepare("UPDATE connection_profiles SET json = ?, retargeted_at = COALESCE(?, retargeted_at) WHERE id = ?")
      .run(JSON.stringify(profile), change.retargetedAt ?? null, profile.id);
    if (result.changes !== 1) throw new Error("Profile does not exist");
    for (const ref of change.dropIntents ?? []) dropIntent.run(ref);
    for (const ref of change.deleteRefs ?? []) insertIntent.run(ref, change.at ?? new Date().toISOString());
  });

  const remove = db.transaction((id: string, deleteRefs: readonly string[], at: string) => {
    db.prepare("DELETE FROM connection_profiles WHERE id = ?").run(id);
    for (const ref of deleteRefs) insertIntent.run(ref, at);
  });

  return {
    list(): ConnectionProfile[] {
      const rows = db.prepare("SELECT json FROM connection_profiles ORDER BY created_at, id").all() as { json: string }[];
      return rows.flatMap(({ json }) => parse(json) ?? []);
    },
    get(id: string): ConnectionProfile | null {
      const row = db.prepare("SELECT json FROM connection_profiles WHERE id = ?").get(id) as { json: string } | undefined;
      return row ? parse(row.json) : null;
    },
    insert(profile: ConnectionProfile): void {
      db.prepare("INSERT INTO connection_profiles (id, protocol, json, created_at) VALUES (?, ?, ?, ?)")
        .run(profile.id, profile.protocol, JSON.stringify(profile), profile.createdAt);
    },
    /** Rewrites the profile; queues the old refs and drops the intents it activates, all in one transaction. */
    save,
    /** Deletes the row and queues its refs in one transaction. */
    remove,
    /** null: no such profile. */
    meta(id: string): { retargetedAt: string | null } | null {
      const row = db.prepare("SELECT retargeted_at AS retargetedAt FROM connection_profiles WHERE id = ?").get(id) as { retargetedAt: string | null } | undefined;
      return row ?? null;
    },
    setProbeMark(id: string, mark: ProbeMark | null): void {
      db.prepare("UPDATE connection_profiles SET probe_mark_json = ? WHERE id = ?").run(mark ? JSON.stringify(mark) : null, id);
    },
    probeMark(id: string): ProbeMark | null {
      const row = db.prepare("SELECT probe_mark_json AS json FROM connection_profiles WHERE id = ?").get(id) as { json: string | null } | undefined;
      if (!row?.json) return null;
      try {
        const result = ProbeMark.safeParse(JSON.parse(row.json));
        return result.success ? result.data : null;
      } catch {
        return null;
      }
    },
    addIntent(ref: string, at: string): void {
      insertIntent.run(ref, at);
    },
    completeIntent(ref: string): void {
      dropIntent.run(ref);
    },
    intents(): { ref: string; createdAt: string }[] {
      return db.prepare("SELECT ref, created_at AS createdAt FROM credential_deletions ORDER BY created_at, ref").all() as { ref: string; createdAt: string }[];
    },
  };
}

export type ProfileStore = ReturnType<typeof createProfileStore>;
