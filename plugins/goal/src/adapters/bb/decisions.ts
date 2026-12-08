import { randomUUID } from "node:crypto";
import type { z } from "zod";
import { decisionSchema } from "../../core/view";
import type { Database, BriefStore } from "./brief-store";
type Status = z.infer<typeof decisionSchema>;
export class Decisions {
  constructor(
    private db: Database,
    private briefs: BriefStore,
  ) {
    db.exec(`CREATE TABLE IF NOT EXISTS decisions(root TEXT,revision INTEGER,nonce TEXT,status TEXT,
      PRIMARY KEY(root,revision)); UPDATE decisions SET status='interrupted' WHERE status='pending'`);
  }
  get(root: string, revision: number) {
    return (
      this.db
        .prepare<[string, number], { status: Status }>(
          "SELECT status FROM decisions WHERE root=? AND revision=?",
        )
        .get(root, revision)?.status ?? null
    );
  }
  async present(
    root: string,
    revision: number,
    ask: () => Promise<"submitted" | "cancelled">,
  ) {
    if (this.briefs.read(root)?.revision !== revision)
      throw new Error("Эта редакция устарела.");
    const nonce = randomUUID();
    const claim = this.db
      .prepare(
        `INSERT INTO decisions VALUES(?,?,?,'pending') ON CONFLICT(root,revision)
      DO UPDATE SET nonce=excluded.nonce,status='pending' WHERE decisions.status IN ('interrupted','cancelled')`,
      )
      .run(root, revision, nonce);
    if (!claim.changes) return this.get(root, revision);
    const finish = (status: Status) =>
      this.db
        .prepare(
          "UPDATE decisions SET status=? WHERE root=? AND revision=? AND nonce=? AND status='pending'",
        )
        .run(status, root, revision, nonce);
    try {
      const answer = await ask();
      finish(
        this.briefs.read(root)?.revision !== revision
          ? "stale"
          : answer === "submitted"
            ? "unverified"
            : "cancelled",
      );
    } catch (error) {
      finish("interrupted");
      throw error;
    }
    return this.get(root, revision);
  }
}
