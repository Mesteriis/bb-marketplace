// К5 (T1575): задачи, вердикт по которым поручен назначению. Читают поручение исполнителя и выдача инструментов треду;
// право при вызове по-прежнему решает `execute`.
import type { VerdictSubject } from "../ports/stage-brief.ts";
import type { SqlReader } from "../storage/sql-port.ts";
import { provenReviewTasks } from "./review-grant.ts";

/** `projectId`, `campaignId` — область команды вердикта: поручение выдаётся только внутри проекта и кампании назначения. */
export interface GrantedSubject extends VerdictSubject {
  readonly projectId: string;
  readonly campaignId: string;
}

export function verdictSubjects(reader: SqlReader, assignmentId: string): GrantedSubject[] {
  const row = reader.get<{ authorityJson: string; projectId: string; campaignId: string }>(
    `SELECT s.authority_json AS authorityJson, t.project_id AS projectId, t.campaign_id AS campaignId
       FROM assignment s JOIN task t ON t.id = s.task_id WHERE s.id = ?`, [assignmentId],
  );
  if (row === undefined) return [];
  const { projectId, campaignId } = row;
  return provenReviewTasks(reader, { id: assignmentId, ...row }).flatMap((taskId) => {
    const task = reader.get<{ title: string; rev: number }>("SELECT title, rev FROM task WHERE id = ?", [taskId]);
    return task === undefined ? [] : [{ taskId, ...task, projectId, campaignId }];
  });
}

export function subjectsOfAttempt(reader: SqlReader, attemptId: string): GrantedSubject[] {
  const attempt = reader.get<{ assignment_id: string }>("SELECT assignment_id FROM execution_attempt WHERE id = ?", [attemptId]);
  return attempt === undefined ? [] : verdictSubjects(reader, attempt.assignment_id);
}
