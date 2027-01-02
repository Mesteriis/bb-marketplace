import { z } from "zod";
import { commandCheckReport, PreviousFailures } from "../domain/check-digest.ts";
import type { SqlReader } from "./sql-port.ts";
import type { Tx } from "./unit-of-work.ts";

function previous(report: string | null): PreviousFailures[] {
  const found = commandCheckReport(report);
  return found?.preexisting ? found.previousFailures.filter(item => !item.fresh.length) : [];
}

/** Сверки этого круга на заданной вершине. Исторический провал другой вершины к ней не относится. */
export function previousCardFailures(reader: SqlReader, taskId: string, round: number, head: string | null): PreviousFailures[] {
  return reader.all<{ report_json: string | null }>(
    "SELECT report_json FROM pipeline_check WHERE task_id = ? AND round = ? AND commit_sha = ? AND outcome = 'fail' ORDER BY step",
    [taskId, round, head],
  ).flatMap(row => previous(row.report_json));
}

export function previousFailureLines(items: readonly PreviousFailures[]): string[] {
  return [...new Set(items.flatMap(item => item.old.map(name => `- ${item.command}: ${name}`)))];
}

const ReviewedBrief = z.strictObject({
  head: z.string(), assignmentId: z.string(), items: PreviousFailures.array(),
});

/** Закрепляем основание, только если в поручение вошёл весь список прежних падений. */
export function rememberCommandFailuresForReview(tx: Tx, work: { task_id: string; round: number; subject_task_id: string },
  assignmentId: string, notes: readonly string[], now: number): void {
  const subject = tx.get<{ head: string | null }>("SELECT head_commit AS head FROM pipeline_card WHERE task_id=?", [work.subject_task_id]);
  if (!subject?.head) return;
  const lines = new Set(notes.flatMap(note => note.split("\n")));
  const items = previousCardFailures(tx, work.subject_task_id, work.round, subject.head);
  const key = "pipeline:card-check-reviewed:" + work.task_id;
  if (!items.length || !previousFailureLines(items).every(line => lines.has(line))) {
    tx.run("DELETE FROM meta WHERE key=?", [key]);
    return;
  }
  tx.run(`INSERT INTO meta (key,value,created_at,updated_at,created_by) VALUES (?, ?, ?, ?, 'pipeline')
    ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at`,
  [key, JSON.stringify({ head: subject.head, assignmentId, items }), now, now]);
}

export interface FailedCommandReview {
  readonly criterionId: string;
  readonly criterionVersion: number;
  readonly command: string;
  readonly base: string;
  readonly head: string;
  readonly names: readonly string[];
  readonly reviewTaskId: string;
}

interface Candidate {
  readonly id: string;
  readonly head: string;
  readonly round: number;
  readonly report_json: string | null;
}

function readReviewedItems(raw: string, head: string, assignmentId: string): PreviousFailures[] {
  try {
    const brief = ReviewedBrief.parse(JSON.parse(raw));
    return brief.head === head && brief.assignmentId === assignmentId ? brief.items : [];
  } catch {
    return [];
  }
}

function sameTests(approved: PreviousFailures, current: PreviousFailures): boolean {
  return approved.criterionId === current.criterionId && approved.command === current.command && approved.base === current.base &&
    approved.tool === current.tool && current.old.every(name => approved.old.includes(name));
}

/** Исключение возможно только для последнего полного запуска текущей попытки и принятых вердиктов на её вершине. */
export function commandFailureReviews(reader: SqlReader, taskId: string): {
  readonly required: readonly string[];
  readonly approved: readonly FailedCommandReview[];
} {
  const candidate = reader.get<Candidate>(`SELECT r.run_id AS id, c.head_commit AS head, c.round, p.report_json
    FROM task t JOIN pipeline_card c ON c.task_id=t.id
    JOIN check_run r ON r.run_id=(SELECT last.run_id FROM check_run last WHERE last.task_id=t.id AND last.attempt_id=t.current_attempt_id
      ORDER BY last.run_no DESC LIMIT 1)
    JOIN pipeline_check p ON p.task_id=c.task_id AND p.round=c.round AND p.commit_sha=c.head_commit AND p.run_id=r.run_id
    WHERE t.id=? AND r.complete=1 AND r.simulated=0 AND r.commit_sha=c.head_commit AND p.outcome='fail'`, [taskId]);
  const items = candidate ? previous(candidate.report_json) : [];
  if (!candidate || !items.length) return { required: [], approved: [] };

  const approvals = reader.all<{ id: string; value: string; assignmentId: string }>(`SELECT v.task_id AS id, m.value, a.assignment_id AS assignmentId
    FROM pipeline_card v JOIN task t ON t.id=v.task_id JOIN execution_attempt a ON a.id=t.current_attempt_id
    JOIN meta m ON m.key='pipeline:card-check-reviewed:' || v.task_id
    WHERE v.subject_task_id=? AND v.kind='verify' AND v.role<>'imperium-tester' AND v.step>=0 AND v.round=? AND v.reviewed_head=?
      AND v.verdict='pass' AND t.phase='accepted' AND v.verdict_at>=m.updated_at ORDER BY v.step`, [taskId, candidate.round, candidate.head])
    .map(row => ({ id: row.id, items: readReviewedItems(row.value, candidate.head, row.assignmentId) }));
  const failed = reader.all<{ id: string; version: number; command: string }>(`SELECT r.criterion_id AS id,r.criterion_version AS version,o.command
    FROM check_result r JOIN check_command_output o ON o.run_id=r.run_id AND o.criterion_id=r.criterion_id
    WHERE r.run_id=? AND r.result='fail' AND r.reason='command_failed' AND o.exit_code<>0 AND o.timed_out=0`, [candidate.id]);
  const approved = failed.flatMap(({ id, version, command }) => {
    const item = items.find(row => row.criterionId === id && row.command === command);
    const review = item && approvals.find(approval => approval.items.some(row => sameTests(row, item)));
    return item && review ? [{ criterionId: id, criterionVersion: version, command, names: item.old,
      base: item.base, head: candidate.head, reviewTaskId: review.id }] : [];
  });
  return { required: items.map(item => item.criterionId), approved };
}

const ReviewedFailure = z.strictObject({
  criterionId: z.string(), criterionVersion: z.number(), command: z.string(), base: z.string(), head: z.string(),
  names: z.array(z.string()), reviewTaskId: z.string(),
});

export function acceptedCommandFailureReviews(reader: SqlReader, taskId: string): readonly FailedCommandReview[] {
  const row = reader.get<{ basis: string }>(`SELECT json_extract(payload_json,'$.previous_failures_reviewed') AS basis FROM event
    WHERE action='task.accept' AND result='ok' AND json_extract(entity_refs_json,'$[0].id')=?
    AND json_type(payload_json,'$.previous_failures_reviewed')='array' ORDER BY seq DESC LIMIT 1`, [taskId]);
  if (!row) return [];
  try {
    return ReviewedFailure.array().parse(JSON.parse(row.basis));
  } catch {
    return [];
  }
}
