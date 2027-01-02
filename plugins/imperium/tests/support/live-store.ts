import type { SqlPort } from "../../src/core/storage/sql-port.ts";

export const head = "5813a3b9ffd3e46a8ac26d1f6b77c1d478bc848e";
export const basis = "1788c3d6c3ef76463df0b5b13ef4ac7ed62007762322e23bde3f0b5d5904b30d";
export const changedBasis = "c552c3a9196f9534c5664ea1bca543ef7525866d8fa3bdf804dc2ecdaed31d62";
export const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLttAAAAABJRU5ErkJggg==";
export const sha256 = "d8aeb7b31114535bbf9035568464d5eb3dadfabaa70525a487d2c04571203426";

export function seedLive(port: SqlPort, campaignId: string, projectId = "p") {
  const attemptId = `${campaignId}-attempt`;
  const taskId = `${campaignId}-acceptor`;
  const summaryId = `${campaignId}-summary`;
  port.run("INSERT OR IGNORE INTO project(id,name,created_at,updated_at,created_by) VALUES (?,'Проект',1,1,'seed')", [projectId]);
  port.run("INSERT INTO campaign(id,project_id,title,state,created_at,updated_at,created_by) VALUES (?,?,'Заявка','active',1,1,'seed')", [campaignId, projectId]);
  port.run(`INSERT INTO pipeline_run(campaign_id,pipeline_id,version,branch,state,seq,created_at,updated_at,created_by)
    VALUES (?,'development',5,'fixture','running',1,1,1,'seed')`, [campaignId]);
  port.run(`INSERT INTO task(id,campaign_id,project_id,title,phase,availability,current_attempt_id,created_at,updated_at,created_by) VALUES
    (?,?,?,'Приёмщик','work','runnable',?,1,1,'seed'), (?,?,?,'Итог','work','runnable',NULL,1,1,'seed')`,
  [taskId, campaignId, projectId, attemptId, summaryId, campaignId, projectId]);
  port.run(`INSERT INTO pipeline_card(task_id,campaign_id,stage_key,kind,role,subject_task_id,step,round,created_at,updated_at,created_by) VALUES
    (?,?,'owner','verify','imperium-acceptor',?,-2,1,1,1,'seed'), (?,?,'owner','summary',NULL,NULL,NULL,1,1,1,'seed')`,
  [taskId, campaignId, summaryId, summaryId, campaignId]);
  port.run(`INSERT INTO execution_attempt(id,task_id,assignment_id,attempt_no,node_id,fence_epoch,fence_attempt,execution_state,thread_id,created_at,updated_at,created_by)
    VALUES (?,?,'assignment',1,'node',1,1,'running',?,1,1,'seed')`, [attemptId, taskId, `thread-${campaignId}`]);
  const whole = (candidateBasis = basis) => port.run(`INSERT OR REPLACE INTO meta(key,value,created_at,updated_at,created_by)
    VALUES (?,?,1,1,'seed')`, [`pipeline:whole-check:${campaignId}`,
    JSON.stringify({ outcome: "pass", candidateHead: head, basis: candidateBasis, runId: campaignId, checks: [] })]);
  whole();
  return { at: { campaignId, attemptId, head, basis, round: 1 }, taskId, whole };
}
