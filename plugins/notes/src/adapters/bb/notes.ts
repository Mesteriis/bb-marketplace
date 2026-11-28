import { randomUUID } from "node:crypto";
import type { z } from "zod";
import { add, list, note, update, batchSize } from "../../core/contracts";
interface Database {
  exec(sql: string): unknown;
  prepare(sql: string): {
    run(...p: (string | number | null)[]): unknown;
    get(...p: string[]): unknown;
    all(): unknown[];
  };
}
export class Notes {
  constructor(private db: Database) {
    db.exec(
      "CREATE TABLE IF NOT EXISTS notes(id TEXT PRIMARY KEY, text TEXT NOT NULL, projectId TEXT, done INTEGER NOT NULL DEFAULT 0)",
    );
  }
  private decode(row: unknown) {
    const r = row as Record<string, unknown>;
    return note.parse({ ...r, done: r.done === 1 });
  }
  private read(id: string) {
    const row = this.db.prepare("SELECT * FROM notes WHERE id=?").get(id);
    if (!row) throw new Error("Заметка не найдена");
    return this.decode(row);
  }
  add(input: z.input<typeof add>) {
    const { text, projectId } = add.parse(input);
    const id = randomUUID();
    this.db
      .prepare("INSERT INTO notes(id,text,projectId) VALUES(?,?,?)")
      .run(id, text, projectId ?? null);
    return this.read(id);
  }
  update(input: z.input<typeof update>) {
    const { id, text, done, projectId } = update.parse(input);
    this.db
      .prepare(
        "UPDATE notes SET text=COALESCE(?,text), done=COALESCE(?,done), projectId=CASE WHEN ? THEN ? ELSE projectId END WHERE id=?",
      )
      .run(
        text ?? null,
        done === undefined ? null : Number(done),
        Number(projectId !== undefined),
        projectId ?? null,
        id,
      );
    return this.read(id);
  }
  list(input: z.input<typeof list>) {
    const { projectId, query, offset } = list.parse(input);
    const needle = query?.trim().toLowerCase() ?? "";
    return this.db
      .prepare("SELECT * FROM notes ORDER BY rowid DESC")
      .all()
      .map((row) => this.decode(row))
      .filter(
        (n) =>
          (projectId === undefined || n.projectId === projectId) &&
          n.text.toLowerCase().includes(needle),
      )
      .slice(offset ?? 0, (offset ?? 0) + batchSize);
  }
}
