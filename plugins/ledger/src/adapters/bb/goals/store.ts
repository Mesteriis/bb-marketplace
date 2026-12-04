// Persistence of the savings goals as versions in time and their journal.
import { goalBody, type Goal } from "../../../core/goals/model.ts";
import type { ImportDatabase } from "../import.ts";
import { goalsJournalTable, goalsTable, goalTablesDdl } from "./schema.ts";

export type GoalVersion = { id: string; version: number; author: string; at: string; body: Omit<Goal, "id"> };

export function openGoalStore(db: ImportDatabase) {
  db.exec(goalTablesDdl);
  const read = (row: Record<string, unknown>): GoalVersion | null => {
    const body = goalBody.safeParse(JSON.parse(String(row.body)));
    return body.success ? { id: String(row.id), version: Number(row.version), author: String(row.author), at: String(row.at), body: body.data } : null;
  };
  return {
    /** The version in force of every goal. */
    current(): GoalVersion[] {
      return db.prepare(`SELECT g.id, g.version, g.body, g.author, g.at FROM ${goalsTable} g
        WHERE g.version = (SELECT MAX(version) FROM ${goalsTable} WHERE id = g.id) ORDER BY g.id`).all()
        .flatMap(row => read(row) ?? []);
    },
    history(id: string): GoalVersion[] {
      return db.prepare(`SELECT id, version, body, author, at FROM ${goalsTable} WHERE id=? ORDER BY version`).all(id).flatMap(row => read(row) ?? []);
    },
    add(author: string, id: string, version: number, body: Omit<Goal, "id">) {
      db.prepare(`INSERT INTO ${goalsTable} (id, version, body, author, at) VALUES (?, ?, ?, ?, ?)`)
        .run(id, version, JSON.stringify(body), author, new Date().toISOString());
    },
    record(actor: string, action: string, detail: unknown) {
      db.prepare(`INSERT INTO ${goalsJournalTable} (actor_id, at, action, detail) VALUES (?, ?, ?, ?)`)
        .run(actor, new Date().toISOString(), action, JSON.stringify(detail));
    },
  };
}

export type GoalStore = ReturnType<typeof openGoalStore>;
