import { randomUUID } from "node:crypto";
import type { z } from "zod";
import { upload, contents, details, fileLimit } from "../../core/materials";
interface Store {
  exec(sql: string): unknown;
  prepare(sql: string): {
    get(...p: string[]): unknown;
    all(...p: string[]): unknown[];
    run(...p: (string | number)[]): unknown;
  };
}
export class Materials {
  constructor(private db: Store) {
    db.exec(`CREATE TABLE IF NOT EXISTS note_files(id TEXT PRIMARY KEY,owner TEXT NOT NULL,name TEXT NOT NULL,mime TEXT NOT NULL,size INTEGER NOT NULL,data TEXT NOT NULL);
 CREATE INDEX IF NOT EXISTS note_files_owner ON note_files(owner);
 CREATE TABLE IF NOT EXISTS note_links(a TEXT NOT NULL,b TEXT NOT NULL,PRIMARY KEY(a,b),CHECK(a<b));`);
  }
  private require(id: string) {
    if (!this.db.prepare("SELECT 1 FROM notes WHERE id=?").get(id))
      throw Error("Заметка не найдена");
  }
  attach(input: z.input<typeof upload>) {
    const v = upload.parse(input);
    this.require(v.id);
    const size = Buffer.from(v.data, "base64").length;
    if (size > fileLimit) throw Error("Файл больше 4 МиБ");
    const id = randomUUID();
    this.db
      .prepare("INSERT INTO note_files VALUES(?,?,?,?,?,?)")
      .run(id, v.id, v.name, v.mime, size, v.data);
    return { id, name: v.name, mime: v.mime, size };
  }
  connect(id: string, other: string) {
    this.require(id);
    this.require(other);
    if (id === other) throw Error("Выберите другую заметку");
    this.db
      .prepare("INSERT OR IGNORE INTO note_links VALUES(?,?)")
      .run(...[id, other].sort());
  }
  details(id: string) {
    this.require(id);
    return details.parse({
      files: this.db
        .prepare(
          "SELECT id,name,mime,size FROM note_files WHERE owner=? ORDER BY rowid",
        )
        .all(id),
      links: this.db
        .prepare(
          "SELECT id,text FROM notes WHERE id IN (SELECT b FROM note_links WHERE a=? UNION ALL SELECT a FROM note_links WHERE b=?) ORDER BY rowid DESC",
        )
        .all(id, id),
    });
  }
  file(id: string) {
    return contents.parse(
      this.db
        .prepare("SELECT id,name,mime,size,data FROM note_files WHERE id=?")
        .get(id),
    );
  }
}
