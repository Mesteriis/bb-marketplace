import { randomUUID } from "node:crypto";
import {
  reportSchema,
  type Report,
  type Review,
} from "../../core/brief-review";
import type { Database } from "./brief-store";

type Row = Omit<Review, "report"> & { report: string | null };
export class ReviewStore {
  constructor(private readonly db: Database) {
    db.exec(`CREATE TABLE IF NOT EXISTS reviews (
      id TEXT PRIMARY KEY, root TEXT NOT NULL, project TEXT NOT NULL, revision INTEGER NOT NULL,
      threadId TEXT UNIQUE, status TEXT NOT NULL, report TEXT, fallback TEXT, detail TEXT, UNIQUE(root,revision))`);
  }
  get(root: string, revision: number) {
    const row = this.db
      .prepare<[string, number], Row>(
        "SELECT * FROM reviews WHERE root=? AND revision=?",
      )
      .get(root, revision);
    return row
      ? {
          ...row,
          report: row.report
            ? reportSchema.parse(JSON.parse(row.report))
            : null,
        }
      : null;
  }
  byId(id: string) {
    const row = this.db
      .prepare<[string], { root: string; revision: number }>(
        "SELECT root,revision FROM reviews WHERE id=?",
      )
      .get(id);
    return row ? this.get(row.root, row.revision) : null;
  }
  reserve(root: string, project: string, revision: number) {
    const id = randomUUID();
    const added = this.db
      .prepare(
        "INSERT INTO reviews(id,root,project,revision,status) VALUES(?,?,?,?,'starting') ON CONFLICT(root,revision) DO UPDATE SET status='starting',detail=NULL WHERE reviews.status='retryable' AND reviews.threadId IS NULL",
      )
      .run(id, root, project, revision);
    return { created: added.changes === 1, review: this.get(root, revision)! };
  }
  bind(id: string, child: string) {
    const update = this.db
      .prepare(
        `UPDATE reviews SET threadId=?,status=CASE WHEN report IS NULL THEN 'waiting' ELSE 'reported' END,detail=NULL
      WHERE id=? AND (threadId IS NULL OR threadId=?)`,
      )
      .run(child, id, child);
    if (!update.changes)
      throw new Error("Назначение уже связано с другим тредом.");
  }
  failedStart(id: string, detail: string, status: "uncertain" | "retryable") {
    this.db
      .prepare(
        "UPDATE reviews SET status=?,detail=? WHERE id=? AND threadId IS NULL",
      )
      .run(status, detail.slice(0, 1000), id);
  }
  complete(id: string, report: Report, fallback: string | null) {
    const result = this.db
      .prepare(
        "UPDATE reviews SET status='reported',report=?,fallback=? WHERE id=? AND report IS NULL",
      )
      .run(JSON.stringify(report), fallback, id);
    if (
      !result.changes &&
      JSON.stringify(this.byId(id)?.report) !== JSON.stringify(report)
    ) {
      throw new Error("У назначения уже есть другой отчёт.");
    }
  }
  unfinished() {
    return this.db
      .prepare<[], { root: string; revision: number }>(
        "SELECT root,revision FROM reviews WHERE threadId IS NULL AND status IN ('starting','uncertain')",
      )
      .all();
  }
}
