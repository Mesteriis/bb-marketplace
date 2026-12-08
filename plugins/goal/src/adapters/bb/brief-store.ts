import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { briefSchema, type Brief } from "../../core/brief";

export type Database = ReturnType<BbPluginApi["storage"]["database"]>;
export class BriefStore {
  constructor(private readonly db: Database) {
    db.exec(`CREATE TABLE IF NOT EXISTS briefs (
      root TEXT NOT NULL, revision INTEGER NOT NULL, body TEXT NOT NULL,
      PRIMARY KEY(root,revision))`);
  }
  read(root: string, revision?: number) {
    const row = this.db
      .prepare<
        [string, number | null, number | null],
        { revision: number; body: string }
      >(
        "SELECT revision,body FROM briefs WHERE root=? AND (? IS NULL OR revision=?) ORDER BY revision DESC LIMIT 1",
      )
      .get(root, revision ?? null, revision ?? null);
    return row
      ? {
          revision: row.revision,
          brief: briefSchema.parse(JSON.parse(row.body)),
        }
      : null;
  }
  save(root: string, expected: number, input: Brief) {
    const brief = briefSchema.parse(input);
    return this.db
      .transaction(() => {
        const current = this.read(root);
        if (expected === 0 && current) return current;
        if (expected !== (current?.revision ?? 0))
          throw new Error(
            "Конфликт версий. Сравните черновик с текущей редакцией.",
          );
        this.db
          .prepare("INSERT INTO briefs(root,revision,body) VALUES(?,?,?)")
          .run(root, expected + 1, JSON.stringify(brief));
        return { revision: expected + 1, brief };
      })
      .immediate();
  }
}
