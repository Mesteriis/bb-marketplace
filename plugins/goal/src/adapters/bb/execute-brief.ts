import type { BbPluginApi } from "@get-bb/plugin-sdk";
import type { BriefStore, Database } from "./brief-store";

export class BriefExecution {
  constructor(private db: Database, private briefs: BriefStore) {
    db.exec("CREATE TABLE IF NOT EXISTS brief_dispatch(root TEXT, revision INTEGER, sent INTEGER NOT NULL, PRIMARY KEY(root,revision))");
  }

  latest(root: string): number | null {
    return this.db.prepare<[string], { revision: number | null }>(
      "SELECT MAX(revision) AS revision FROM brief_dispatch WHERE root=?",
    ).get(root)?.revision ?? null;
  }

  status(root: string, revision: number): "pending" | "sent" | null {
    const row = this.db.prepare<[string, number], { sent: number }>(
      "SELECT sent FROM brief_dispatch WHERE root=? AND revision=?",
    ).get(root, revision);
    return row ? (row.sent ? "sent" : "pending") : null;
  }

  beginInChat(root: string, revision: number) {
    if (this.briefs.read(root)?.revision !== revision) throw new Error("Эта редакция устарела.");
    const claim = this.db.prepare("INSERT OR IGNORE INTO brief_dispatch VALUES(?,?,1)").run(root, revision);
    if (!claim.changes) return "Эта редакция уже запускалась. Проверьте goal_stage_progress перед продолжением.";
    return "Выполняй эту редакцию в основном треде. По этапам записывай результаты проверок через goal_stage_report.";
  }

  async send(bb: BbPluginApi, threadId: string, revision: number) {
    if (this.briefs.read(threadId)?.revision !== revision)
      throw new Error("Эта редакция устарела.");
    const claim = this.db.prepare(
      "INSERT OR IGNORE INTO brief_dispatch VALUES(?,?,0)",
    ).run(threadId, revision);
    if (!claim.changes) return;
    // Keep the reservation on uncertain delivery: retrying could start a second turn.
    await bb.sdk.threads.send({
      threadId, mode: "queue-if-active",
      input: [{ type: "text", mentions: [], text:
        `Выполняй бриф v${revision}, подтверждённый в панели Makosh Goal. Прочитай goal_brief перед началом. Если текущая редакция отличается от v${revision}, остановись и покажи владельцу новую версию. Иначе приступай к работе по этой редакции в этом треде. Прочитай goal_stage_progress для этой редакции. По каждому этапу записывай goal_stage_report с результатом фактической проверки и следующей попыткой: approve — готово, rework — исправь и проверь снова, escalate — запиши вопрос и обратись к владельцу в основном чате. Возобновляй спорный этап после его ответа.` }],
    });
    this.db.prepare("UPDATE brief_dispatch SET sent=1 WHERE root=? AND revision=?").run(threadId, revision);
  }
}
