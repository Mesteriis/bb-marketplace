import { cleanerOf } from "./sanitizer.ts";
import type { Tx } from "./unit-of-work.ts";
import { reviewAnswerProblems, type ReviewAnswer, type ReviewFinding, type ReviewFindingInput } from "../domain/review-finding.ts";
import type { SqlReader } from "./sql-port.ts";
import { decidedRuleHint, reviewRuleHint } from "./project-rule-findings.ts";

export function readFindings(reader: SqlReader, taskId: string): ReviewFinding[] {
  return reader.all<ReviewFinding>(
    "SELECT no, round, step, place, problem, need, state, note FROM review_finding WHERE task_id = ? ORDER BY no",
    [taskId],
  );
}

type ReviewRound = { work: string; taskId: string; round: number; step: number };

export function openStepFindings(reader: SqlReader, taskId: string, round: number, step: number): ReviewFinding[] {
  return reader.all<ReviewFinding>(
    "SELECT no, round, step, place, problem, need, state, note FROM review_finding WHERE task_id = ? AND state = 'open' AND round < ? AND step = ? ORDER BY no",
    [taskId, round, step],
  );
}

export function validateReviewAnswers(reader: SqlReader, { taskId, round, step }: Omit<ReviewRound, "work">, answers: readonly ReviewAnswer[], passing: boolean) {
  const open = openStepFindings(reader, taskId, round, step).map(({ no }) => no);
  return { open, ...reviewAnswerProblems(open, answers, passing) };
}

export function saveReviewFindings(tx: Tx, { work, taskId, round, step }: ReviewRound, findings: readonly ReviewFindingInput[], answers: readonly ReviewAnswer[]): void {
  const clean = cleanerOf(tx);
  for (const { no, state, note, rule } of answers) {
    const hint = decidedRuleHint(tx, taskId, no)
      ?? (state === "fixed" && rule !== undefined ? reviewRuleHint(tx, work, taskId, rule) : null);
    tx.run("UPDATE review_finding SET state=?,note=?,answered_by=?,rule_hint=? WHERE task_id=? AND no=?",
      [state, (clean?.text(note) ?? note) || null, work, hint, taskId, no]);
  }
  if (!findings.length) return;
  let no = tx.get<{ no: number }>("SELECT coalesce(max(no),0) AS no FROM review_finding WHERE task_id=?", [taskId])!.no;
  for (const input of findings) {
    const { place, problem, need } = clean?.text(input) ?? input;
    tx.run("INSERT INTO review_finding(task_id,no,round,step,place,problem,need,state) VALUES (?,?,?,?,?,?,?,'open')",
      [taskId, ++no, round, step, place, problem, need]);
  }
}

/** Снятый вердикт больше не голосует. Ключ темы остаётся для проверки решения владельца при новом ответе. */
export function reopenReviewAnswers(tx: Tx, work: string): void {
  tx.run(`UPDATE review_finding SET state='open',note=NULL,answered_by=NULL,
    rule_hint=CASE WHEN json_valid(rule_hint) THEN json_object('topic',json_extract(rule_hint,'$.topic')) ELSE NULL END
    WHERE answered_by=?`, [work]);
}

export function outsideReviewCounts(reader: SqlReader, runId: string): { created: number; omitted: number } | undefined {
  return reader.get<{ created: number; omitted: number }>(
    "SELECT outside_count AS created,outside_omitted AS omitted FROM pipeline_run WHERE campaign_id=? AND (outside_count>0 OR outside_omitted>0)",
    [runId],
  );
}
