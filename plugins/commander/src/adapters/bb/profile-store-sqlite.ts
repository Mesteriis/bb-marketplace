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
export const MAX_PROBE_MARKS = 8;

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
    /** The target changed: the generation grows by one (a counter, never a clock). */
    bumpGeneration?: boolean;
    /** When the current secret was entered; null clears it; undefined keeps it. */
    secretAt?: string | null;
    deleteRefs?: readonly string[]; dropIntents?: readonly string[]; at?: string;
  }) => {
    const result = db.prepare(`UPDATE connection_profiles SET json = ?, target_generation = target_generation + ?, revision = revision + 1,
      secret_at = CASE WHEN ? THEN ? ELSE secret_at END WHERE id = ?`)
      .run(JSON.stringify(profile), change.bumpGeneration ? 1 : 0, change.secretAt === undefined ? 0 : 1, change.secretAt ?? null, profile.id);
    if (result.changes !== 1) throw new Error("Profile does not exist");
    for (const ref of change.dropIntents ?? []) dropIntent.run(ref);
    for (const ref of change.deleteRefs ?? []) insertIntent.run(ref, change.at ?? new Date().toISOString());
  });

  const remove = db.transaction((id: string, deleteRefs: readonly string[], at: string) => {
    db.prepare("DELETE FROM connection_profiles WHERE id = ?").run(id);
    db.prepare("DELETE FROM plan_stamps WHERE endpoint LIKE ?").run("%:" + id);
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
    meta(id: string): { generation: number; revision: number; secretAt: string | null } | null {
      const row = db.prepare("SELECT target_generation AS generation, revision, secret_at AS secretAt FROM connection_profiles WHERE id = ?").get(id) as { generation: number; revision: number; secretAt: string | null } | undefined;
      return row ?? null;
    },
    /** Probe marks by key: one per probe that has not been resolved; a new probe never overwrites an older one. */
    addProbeMark(id: string, mark: ProbeMark): void {
      const marks = this.probeMarks(id).filter((item) => item.key !== mark.key);
      // Unresolved marks are the paths the owner must clean up: never drop one to make room.
      if (marks.length >= MAX_PROBE_MARKS) throw new Error("Too many unresolved probe marks");
      marks.push(mark);
      db.prepare("UPDATE connection_profiles SET probe_marks_json = ? WHERE id = ?").run(JSON.stringify(marks), id);
    },
    removeProbeMark(id: string, key: string): void {
      const marks = this.probeMarks(id).filter((item) => item.key !== key);
      db.prepare("UPDATE connection_profiles SET probe_marks_json = ? WHERE id = ?").run(marks.length ? JSON.stringify(marks) : null, id);
    },
    probeMarks(id: string): ProbeMark[] {
      const row = db.prepare("SELECT probe_marks_json AS json FROM connection_profiles WHERE id = ?").get(id) as { json: string | null } | undefined;
      if (!row?.json) return [];
      try {
        const result = z.array(ProbeMark).safeParse(JSON.parse(row.json));
        return result.success ? result.data : [];
      } catch {
        return [];
      }
    },
    /** The target generation a plan was made against, per profile endpoint. */
    stamp(planId: string, endpoint: string, generation: number): void {
      db.prepare("INSERT OR REPLACE INTO plan_stamps (plan_id, endpoint, generation) VALUES (?, ?, ?)").run(planId, endpoint, generation);
    },
    /** Drops the stamps of plans that are not in `live` (in memory) and belong to no stored job: a job keeps its stamp until it is deleted (a retry checks it). */
    sweepStamps(live: readonly string[]): void {
      const keep = new Set(live);
      const open = new Set((db.prepare("SELECT json_extract(plan_json, '$.id') AS id FROM jobs WHERE json_valid(plan_json)").all() as { id: string }[]).map((row) => row.id));
      for (const { id } of db.prepare("SELECT DISTINCT plan_id AS id FROM plan_stamps").all() as { id: string }[]) {
        if (!keep.has(id) && !open.has(id)) db.prepare("DELETE FROM plan_stamps WHERE plan_id = ?").run(id);
      }
    },
    stampOf(planId: string, endpoint: string): number | null {
      const row = db.prepare("SELECT generation FROM plan_stamps WHERE plan_id = ? AND endpoint = ?").get(planId, endpoint) as { generation: number } | undefined;
      return row?.generation ?? null;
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
