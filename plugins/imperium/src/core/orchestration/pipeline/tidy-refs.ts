import { INTRODUCTION_BINDING_LOST } from "../../domain/introduction.ts";
import { INTRODUCTION_BINDING_MATCH } from "../../storage/pipeline-introduction.ts";
import { TIDY_BATCH, TIDY_MINUTE } from "../../storage/tidy-intent.ts";
import type { Tx } from "../../storage/unit-of-work.ts";
import { metaGet, metaSet } from "../dispatch/meta-marks.ts";
import { MERGED_CARD } from "./tidy.ts";

const LAST_BATCH = "pipeline:tidy-refs:last-batch";
const BACKOFF = 10 * TIDY_MINUTE;
const MAX_ATTEMPTS = 6;

interface TidyRefContext {
  readonly mark: string;
  readonly campaignId: string;
  readonly project: string;
  readonly bbProject: string;
  readonly resultHead: string | null;
}

interface KnownTip {
  readonly branch: string;
  readonly head: string;
}

export type TidyRefJob = TidyRefContext & (
  | (KnownTip & { readonly kind: "card"; readonly accepted: number | null })
  | (KnownTip & { readonly kind: "request" })
  | { readonly kind: "attempt"; readonly threadId: string }
);

const BINDING = `JOIN project_binding b ON b.node_id = ? AND b.state = 'active'
  AND r.wait_reason IS NOT '${INTRODUCTION_BINDING_LOST}' AND ${INTRODUCTION_BINDING_MATCH}`;
const RESULT = "CASE WHEN r.result = 'merged' THEN r.result_head END";
const REFS = `
  SELECT 'pipeline:tidy-refs:card:' || c.task_id || ':' || c.head_branch || ':' || c.head_commit AS mark,
    'card' AS kind, r.campaign_id AS campaignId, t.project_id AS project, b.bb_project_id AS bbProject,
    c.head_branch AS branch, c.head_commit AS head, (${MERGED_CARD}) AS accepted, ${RESULT} AS resultHead, NULL AS threadId
  FROM pipeline_run r JOIN pipeline_card c ON c.campaign_id = r.campaign_id
  JOIN task t ON t.id = c.task_id AND t.campaign_id = r.campaign_id
  ${BINDING} AND b.project_id = t.project_id
  WHERE r.state IN ('done', 'stopped') AND c.head_branch IS NOT NULL AND c.head_commit IS NOT NULL
  UNION ALL
  SELECT 'pipeline:tidy-refs:request:' || r.campaign_id || ':' || r.result_head,
    'request', r.campaign_id, c.project_id, b.bb_project_id, r.branch, r.result_head, NULL, r.result_head, NULL
  FROM pipeline_run r JOIN campaign c ON c.id = r.campaign_id
  ${BINDING} AND b.project_id = c.project_id
  WHERE r.state = 'done' AND r.result = 'merged' AND r.result_head IS NOT NULL AND r.branch = 'imperium/' || r.campaign_id
  UNION ALL
  SELECT 'pipeline:tidy-refs:attempt:' || a.id, 'attempt', r.campaign_id, t.project_id, b.bb_project_id,
    NULL, NULL, NULL, ${RESULT}, a.thread_id
  FROM pipeline_run r JOIN pipeline_card c ON c.campaign_id = r.campaign_id
  JOIN task t ON t.id = c.task_id AND t.campaign_id = r.campaign_id
  JOIN execution_attempt a ON a.task_id = c.task_id
  ${BINDING} AND b.project_id = t.project_id AND a.thread_node_id = b.node_id
  WHERE r.state IN ('done', 'stopped') AND a.thread_id IS NOT NULL AND (
    c.kind = 'verify' OR EXISTS (SELECT 1 FROM execution_attempt newer WHERE newer.task_id = a.task_id AND newer.attempt_no > a.attempt_no)
  )
  AND NOT EXISTS (SELECT 1 FROM pipeline_run parent WHERE parent.main_thread = a.thread_id)
  AND NOT EXISTS (SELECT 1 FROM execution_attempt other
    WHERE other.thread_id = a.thread_id AND other.thread_node_id = a.thread_node_id AND other.task_id <> a.task_id)`;

/** Место порции и число проверок попытки записываются до Git. После перезапуска действует записанный срок повтора. */
export function reserveRefJobs(tx: Tx, nodeId: string, now: number): TidyRefJob[] {
  const last = metaGet(tx, LAST_BATCH);
  if (last !== undefined && Number(last) + TIDY_MINUTE > now) return [];
  const selected = tx.all<TidyRefJob>(
    `SELECT j.* FROM (${REFS}) j LEFT JOIN meta m ON m.key = j.mark
      WHERE m.key IS NULL OR (m.value <> 'done' AND CAST(m.value AS INTEGER) <= ?)
      ORDER BY CASE WHEN m.key IS NULL THEN 0 ELSE 1 END, CAST(m.value AS INTEGER), j.kind = 'attempt', j.kind, j.mark LIMIT ?`,
    [nodeId, nodeId, nodeId, now, TIDY_BATCH],
  );
  if (selected.length > 0) metaSet(tx, LAST_BATCH, String(now), now, "pipeline");
  for (const job of selected) {
    if (job.kind !== "attempt") continue;
    const attempts = attemptCount(metaGet(tx, job.mark)) + 1;
    saveRetry(tx, job, now, attempts);
  }
  return selected;
}

export function finishRefJob(tx: Tx, job: TidyRefJob, now: number, retry: boolean): void {
  if (!retry || job.kind !== "attempt") {
    metaSet(tx, job.mark, retry ? String(now + BACKOFF) : "done", now, "pipeline");
    return;
  }
  const mark = metaGet(tx, job.mark);
  if (mark !== "done") saveRetry(tx, job, now, attemptCount(mark));
}

const attemptCount = (mark: string | undefined) => Number(/^\d+:(\d+)$/.exec(mark ?? "")?.[1] ?? 0);

function saveRetry(tx: Tx, job: TidyRefJob, now: number, attempts: number): void {
  // Срок идёт первым, чтобы SQL одинаково сортировал новые отметки и старые числовые сроки.
  const value = attempts >= MAX_ATTEMPTS ? "done" : `${now + BACKOFF * 2 ** (attempts - 1)}:${attempts}`;
  metaSet(tx, job.mark, value, now, "pipeline");
}
