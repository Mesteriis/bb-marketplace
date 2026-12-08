import type { z } from "zod";
import type { Brief } from "../../core/brief";
import type { stageReport } from "../../core/stage-progress";
import type { Database } from "./brief-store";

type Report = z.infer<typeof stageReport>;
type Row = Pick<Report, "stage" | "attempt" | "verdict" | "evidence">;

function names(brief: Brief) {
  return brief.stages.length ? brief.stages.map(stage => stage.name) : [brief.outcome];
}

export class StageReports {
  constructor(private db: Database) {
    db.exec(`CREATE TABLE IF NOT EXISTS stage_reports (
      root TEXT NOT NULL, revision INTEGER NOT NULL, stage INTEGER NOT NULL,
      attempt INTEGER NOT NULL, verdict TEXT NOT NULL, evidence TEXT NOT NULL,
      PRIMARY KEY(root,revision,stage,attempt))`);
  }

  list(root: string, revision: number, brief: Brief) {
    const rows = this.db.prepare<[string, number], Row>(
      "SELECT stage,attempt,verdict,evidence FROM stage_reports WHERE root=? AND revision=? ORDER BY stage,attempt",
    ).all(root, revision);
    const latest = new Map(rows.map(row => [row.stage, row]));
    return names(brief).map((name, i) => ({
      name, stage: i + 1, attempt: 0, verdict: null, evidence: "", ...latest.get(i + 1),
    }));
  }

  save(root: string, input: Report, brief: Brief) {
    const { revision, stage, attempt, verdict, evidence } = input;
    if (stage > names(brief).length) throw new Error("Этап отсутствует в этой редакции.");
    this.db.transaction(() => {
      const last = this.db.prepare<[string, number, number], Row>(
        "SELECT attempt,verdict,evidence,stage FROM stage_reports WHERE root=? AND revision=? AND stage=? ORDER BY attempt DESC LIMIT 1",
      ).get(root, revision, stage);
      if (last?.attempt === attempt && last.verdict === verdict && last.evidence === evidence) return;
      if (last?.verdict === "approve" || attempt !== (last?.attempt ?? 0) + 1)
        throw new Error("Этап завершён или отчёт устарел. Перечитайте состояние.");
      this.db.prepare("INSERT INTO stage_reports VALUES(?,?,?,?,?,?)")
        .run(root, revision, stage, attempt, verdict, evidence);
    }).immediate();
  }
}
