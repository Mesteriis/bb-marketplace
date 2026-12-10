import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { Brief } from "../../core/brief";
import {
  teamRunSchema,
  teamStageSchema,
  type TeamRole,
  type TeamRun,
  type TeamVerdict,
} from "../../core/team-run";
import type { Database } from "./brief-store";

const storedRun = teamRunSchema.pick({ final: true, evidence: true }).extend({
  stages: z.array(
    teamStageSchema.extend({
      dependsOn: z.array(z.number()),
      consecutiveReworks: z.number(),
      sourceRevision: z.number().nullable(),
    }),
  ),
});
type Run = z.infer<typeof storedRun>;
type Stage = Run["stages"][number];
type OwnerVerdict = "accepted" | "escalated";
type Outcome = TeamVerdict | "submitted" | "blocked";

export interface TeamAction {
  id: string;
  root: string;
  revision: number;
  stage: number;
  attempt: number;
  kind: TeamRole | "escalate" | "final";
  target: string | null;
  evidence: string;
}
interface ActionRow extends TeamAction {
  status: "queued" | "running" | "uncertain" | "done";
  spawned: string | null;
  outcome: Outcome | null;
  response: string | null;
}
export interface TeamHistoryEntry {
  attempt: number;
  worker: string | null;
  verdict: TeamVerdict | null;
  reviewer: string | null;
}

function stageAt(run: Run, number: number) {
  const stage = run.stages[number - 1];
  if (!stage || stage.stage !== number) throw new Error("Этап отсутствует в редакции.");
  return stage;
}

export class TeamStore {
  constructor(private readonly db: Database) {
    db.exec(`CREATE TABLE IF NOT EXISTS team_runs (
      root TEXT NOT NULL, revision INTEGER NOT NULL, body TEXT NOT NULL, base TEXT,
      PRIMARY KEY(root,revision));
      CREATE TABLE IF NOT EXISTS team_actions (
      id TEXT PRIMARY KEY, root TEXT NOT NULL, revision INTEGER NOT NULL, stage INTEGER NOT NULL,
      attempt INTEGER NOT NULL, kind TEXT NOT NULL, target TEXT, evidence TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'queued', error TEXT, spawned TEXT UNIQUE, outcome TEXT, response TEXT,
      UNIQUE(root,revision,stage,attempt,kind))`);
  }

  private read(root: string, revision: number): Run | null {
    const row = this.db
      .prepare<[string, number], { body: string }>("SELECT body FROM team_runs WHERE root=? AND revision=?")
      .get(root, revision);
    return row ? storedRun.parse(JSON.parse(row.body)) : null;
  }

  private mutate(root: string, revision: number, change: (run: Run) => void) {
    this.db
      .transaction(() => {
        const run = this.read(root, revision);
        if (!run) throw new Error("Командная работа этой редакции ещё не началась.");
        change(run);
        this.db
          .prepare("UPDATE team_runs SET body=? WHERE root=? AND revision=?")
          .run(JSON.stringify(run), root, revision);
      })
      .immediate();
  }

  latest(root: string) {
    return (
      this.db
        .prepare<[string], { revision: number | null }>(
          "SELECT MAX(revision) AS revision FROM team_runs WHERE root=?",
        )
        .get(root)?.revision ?? null
    );
  }

  base(root: string, revision: number) {
    return (
      this.db
        .prepare<[string, number], { base: string | null }>(
          "SELECT base FROM team_runs WHERE root=? AND revision=?",
        )
        .get(root, revision)?.base ?? null
    );
  }

  view(root: string, revision: number): TeamRun | null {
    const run = this.read(root, revision);
    if (!run) return null;
    const failure = this.db
      .prepare<[string, number], { error: string }>(
        "SELECT error FROM team_actions WHERE root=? AND revision=? AND status='uncertain' ORDER BY rowid LIMIT 1",
      )
      .get(root, revision);
    return teamRunSchema.parse({ ...run, issue: failure?.error ?? null });
  }

  start(
    root: string,
    revision: number,
    brief: Brief,
    reuse: Array<{ stage: number; sourceRevision: number }> = [],
    base?: string,
  ) {
    this.db
      .transaction(() => {
        if (this.read(root, revision)) return;
        const stages = brief.stages;
        if (!brief.team || !stages.length) throw new Error("Выберите команду и добавьте этапы.");
        const run: Run = {
          final: "waiting",
          evidence: "",
          stages: stages.map((def, i) => ({
            stage: i + 1,
            name: def.name,
            dependsOn: def.dependsOn ?? [],
            state: "waiting",
            attempt: 0,
            evidence: "",
            workerThreadId: null,
            reviewerThreadId: null,
            sourceRevision: null,
            consecutiveReworks: 0,
          })),
        };
        for (const { stage: index, sourceRevision } of reuse) {
          const previous = sourceRevision < revision && this.read(root, sourceRevision);
          const source = previous && stageAt(previous, index);
          if (!source || source.state !== "approved" || !base || this.base(root, sourceRevision) !== base)
            throw new Error("Нет проверенного результата этапа для этой базы.");
          const stage = stageAt(run, index);
          Object.assign(stage, {
            state: "approved",
            evidence: source.evidence,
            attempt: source.attempt,
            workerThreadId: source.workerThreadId,
            reviewerThreadId: source.reviewerThreadId,
            sourceRevision: source.sourceRevision ?? sourceRevision,
          });
        }
        this.release(root, revision, run);
        this.db
          .prepare("INSERT INTO team_runs(root,revision,body,base) VALUES(?,?,?,?)")
          .run(root, revision, JSON.stringify(run), base ?? null);
      })
      .immediate();
  }

  private queue(
    root: string,
    revision: number,
    stage: number,
    attempt: number,
    kind: TeamAction["kind"],
    target: string | null,
    evidence: string,
  ) {
    this.db
      .prepare(
        `INSERT INTO team_actions(id,root,revision,stage,attempt,kind,target,evidence)
      VALUES(?,?,?,?,?,?,?,?)`,
      )
      .run(randomUUID(), root, revision, stage, attempt, kind, target, evidence);
  }

  private release(root: string, revision: number, run: Run) {
    for (const stage of run.stages) {
      if (
        stage.state !== "waiting" ||
        !stage.dependsOn.every((dep) => stageAt(run, dep).state === "approved")
      )
        continue;
      stage.state = "working";
      stage.attempt = 1;
      this.queue(root, revision, stage.stage, stage.attempt, "worker", null, "");
    }
    if (run.final === "waiting" && run.stages.every((s) => s.state === "approved")) {
      run.final = "ready";
      this.queue(root, revision, 0, 1, "final", root, "");
    }
  }

  byAction(id: string) {
    return this.db.prepare<[string], ActionRow>("SELECT * FROM team_actions WHERE id=?").get(id) ?? null;
  }

  claim(root: string, revision: number): TeamAction | null {
    return this.db
      .transaction(() => {
        const next = this.db
          .prepare<[string, number], TeamAction>(
            "SELECT * FROM team_actions WHERE root=? AND revision=? AND status='queued' ORDER BY rowid LIMIT 1",
          )
          .get(root, revision);
        if (!next) return null;
        this.db.prepare("UPDATE team_actions SET status='running' WHERE id=?").run(next.id);
        return next;
      })
      .immediate();
  }

  private completeAction(id: string) {
    this.db.prepare("UPDATE team_actions SET status='done',error=NULL WHERE id=?").run(id);
  }

  delivered(id: string, child?: string) {
    this.db
      .transaction(() => {
        const action = this.byAction(id);
        if (!action) throw new Error("Назначение не найдено.");
        if (action.target === null) {
          if (!child || (action.spawned && action.spawned !== child))
            throw new Error("Назначение связано с другим тредом или тред отсутствует.");
          if (!action.spawned) {
            this.db.prepare("UPDATE team_actions SET spawned=? WHERE id=?").run(child, id);
            this.mutate(action.root, action.revision, (run) => {
              const stage = stageAt(run, action.stage);
              if (action.kind === "worker") stage.workerThreadId = child;
              else stage.reviewerThreadId = child;
            });
          }
        }
        this.completeAction(id);
      })
      .immediate();
  }

  failed(id: string, error: string) {
    this.db
      .prepare("UPDATE team_actions SET status='uncertain',error=? WHERE id=? AND status='running'")
      .run(error.slice(0, 1000), id);
  }

  interrupt() {
    this.db
      .prepare("UPDATE team_actions SET status='uncertain',error=? WHERE status='running'")
      .run("BB перезапущен во время доставки. Требуется сверка.");
  }

  pendingRecovery(root: string, revision: number): TeamAction[] {
    return this.db
      .prepare<[string, number], TeamAction>(
        "SELECT * FROM team_actions WHERE root=? AND revision=? AND status='uncertain' ORDER BY rowid",
      )
      .all(root, revision);
  }

  queuedRuns() {
    return this.db
      .prepare<[], { root: string; revision: number }>(
        "SELECT DISTINCT root,revision FROM team_actions WHERE status='queued'",
      )
      .all();
  }

  retry(id: string) {
    this.db
      .prepare("UPDATE team_actions SET status='queued',error=NULL WHERE id=? AND status='uncertain'")
      .run(id);
  }

  assignment(child: string) {
    return (
      this.db
        .prepare<[string], { root: string; revision: number; stage: number; role: TeamRole }>(
          "SELECT root,revision,stage,kind AS role FROM team_actions WHERE spawned=?",
        )
        .get(child) ?? null
    );
  }

  private respond(
    root: string,
    revision: number,
    stageNumber: number,
    attempt: number,
    role: TeamRole,
    child: string,
    outcome: Outcome,
    evidence: string,
    apply: (run: Run, stage: Stage) => void,
  ) {
    const detail = z.string().trim().min(1).max(4000).parse(evidence);
    this.mutate(root, revision, (run) => {
      const stage = stageAt(run, stageNumber);
      const thread = role === "worker" ? stage.workerThreadId : stage.reviewerThreadId;
      if (thread !== child || stage.sourceRevision !== null)
        throw new Error("Отчёт может передать только назначенный тред.");
      const action = this.db
        .prepare<[string, number, number, number, string], ActionRow>(
          "SELECT * FROM team_actions WHERE root=? AND revision=? AND stage=? AND attempt=? AND kind=?",
        )
        .get(root, revision, stageNumber, attempt, role);
      if (!action || action.status === "queued") throw new Error("Назначение ещё не отправлено.");
      if (action.response !== null) {
        if (action.outcome === outcome && action.response === detail) return;
        throw new Error("У этой попытки уже есть другой отчёт.");
      }
      const expectedState =
        role === "reviewer" ? stage.state === "reviewing" : ["working", "rework"].includes(stage.state);
      if (!expectedState || stage.attempt !== attempt) throw new Error("Попытка устарела.");
      this.db
        .prepare("UPDATE team_actions SET outcome=?,response=?,status='done',error=NULL WHERE id=?")
        .run(outcome, detail, action.id);
      stage.evidence = detail;
      apply(run, stage);
    });
  }

  submit(root: string, revision: number, stage: number, attempt: number, child: string, evidence: string) {
    this.respond(root, revision, stage, attempt, "worker", child, "submitted", evidence, (_, s) => {
      s.state = "reviewing";
      this.queue(root, revision, stage, attempt, "reviewer", s.reviewerThreadId, s.evidence);
    });
  }

  private escalate(root: string, revision: number, stage: Stage) {
    stage.state = "escalated";
    this.queue(root, revision, stage.stage, stage.attempt, "escalate", root, stage.evidence);
  }

  workerBlocked(
    root: string,
    revision: number,
    stage: number,
    attempt: number,
    child: string,
    evidence: string,
  ) {
    this.respond(root, revision, stage, attempt, "worker", child, "blocked", evidence, (_, s) =>
      this.escalate(root, revision, s),
    );
  }

  private continueWorker(root: string, revision: number, stage: Stage, rework: boolean) {
    stage.attempt += 1;
    stage.state = rework ? "rework" : "working";
    this.queue(root, revision, stage.stage, stage.attempt, "worker", stage.workerThreadId, stage.evidence);
  }

  review(
    root: string,
    revision: number,
    stage: number,
    attempt: number,
    child: string,
    verdict: TeamVerdict,
    evidence: string,
  ) {
    this.respond(root, revision, stage, attempt, "reviewer", child, verdict, evidence, (run, s) => {
      s.consecutiveReworks = verdict === "rework" ? s.consecutiveReworks + 1 : 0;
      if (verdict === "approve") {
        s.state = "approved";
        this.release(root, revision, run);
      } else if (verdict === "escalate" || s.consecutiveReworks > 2) {
        if (verdict === "rework") s.evidence = "Две автоматические доработки исчерпаны. " + s.evidence;
        this.escalate(root, revision, s);
      } else {
        this.continueWorker(root, revision, s, verdict === "rework");
      }
    });
  }

  resume(root: string, revision: number, stageNumber: number, answer: string, expectedAttempt?: number) {
    const detail = z.string().trim().min(1).max(4000).parse(answer);
    this.mutate(root, revision, (run) => {
      const stage = stageAt(run, stageNumber);
      const escalation = this.db
        .prepare<[string, number, number, number], ActionRow>(
          "SELECT * FROM team_actions WHERE root=? AND revision=? AND stage=? AND attempt=? AND kind='escalate'",
        )
        .get(root, revision, stageNumber, expectedAttempt ?? stage.attempt);
      if (escalation?.response === detail) return;
      if (stage.state !== "escalated" || !escalation || escalation.attempt !== stage.attempt)
        throw new Error("Этот этап уже продолжен или ещё не требует решения.");
      this.db
        .prepare("UPDATE team_actions SET response=?,status='done',error=NULL WHERE id=?")
        .run(detail, escalation.id);
      stage.consecutiveReworks = 0;
      stage.evidence = detail;
      this.continueWorker(root, revision, stage, false);
    });
  }

  finish(root: string, revision: number, verdict: OwnerVerdict, evidence: string) {
    const detail = z.string().trim().min(1).max(4000).parse(evidence);
    this.mutate(root, revision, (run) => {
      if (run.final === verdict && run.evidence === detail) return;
      if (run.final !== "ready" && run.final !== "escalated") throw new Error("Итоговая приёмка недоступна.");
      run.final = verdict;
      run.evidence = detail;
      this.db
        .prepare(
          "UPDATE team_actions SET status='done',error=NULL WHERE root=? AND revision=? AND kind='final'",
        )
        .run(root, revision);
    });
  }

  history(root: string, revision: number, stageNumber: number): TeamHistoryEntry[] {
    const run = this.read(root, revision);
    if (!run) return [];
    const stage = stageAt(run, stageNumber);
    const rows = this.db
      .prepare<[string, number, number], TeamHistoryEntry>(
        `SELECT attempt,MAX(CASE WHEN kind='worker' THEN response END) AS worker,
        MAX(CASE WHEN kind='reviewer' THEN outcome END) AS verdict,
        MAX(CASE WHEN kind='reviewer' THEN response END) AS reviewer
        FROM team_actions WHERE root=? AND revision=? AND stage=? AND kind IN ('worker','reviewer')
        GROUP BY attempt ORDER BY attempt`,
      )
      .all(root, stage.sourceRevision ?? revision, stageNumber);
    return rows;
  }

  workerEvidence(root: string, revision: number, stage: number, attempt: number) {
    const run = this.read(root, revision);
    if (!run) return null;
    const source = stageAt(run, stage).sourceRevision ?? revision;
    return (
      this.db
        .prepare<[string, number, number, number], { response: string | null }>(
          "SELECT response FROM team_actions WHERE root=? AND revision=? AND stage=? AND attempt=? AND kind='worker'",
        )
        .get(root, source, stage, attempt)?.response ?? null
    );
  }
}
