import { enqueue } from "../../storage/outbox.ts";
import { saveLeftover } from "../../storage/pipeline-tidy.ts";
import type { SqlReader } from "../../storage/sql-port.ts";
import { TIDY_BATCH, TIDY_MINUTE, TIDY_PREFIX } from "../../storage/tidy-intent.ts";
import type { Tx } from "../../storage/unit-of-work.ts";
import { metaGet, metaSet } from "../dispatch/meta-marks.ts";
import { touchRun } from "./store.ts";

const LAST_BATCH = "pipeline:tidy:last-batch";
const CHECKED = "pipeline:tidy:checked-v2:";

interface Target {
  readonly campaignId: string;
  readonly projectId: string;
  readonly threadId: string;
  readonly cardId: string;
  readonly no: number;
}

/** Номер проверяющей берём у её предмета. Родитель заявки никогда не становится целью уборки. */
const TARGET_COLUMNS = "r.campaign_id AS campaignId, t.project_id AS projectId, a.thread_id AS threadId, v.task_id AS cardId, v.no AS no";
const TARGETS = `
  FROM pipeline_run r JOIN pipeline_card c ON c.campaign_id = r.campaign_id
  JOIN task t ON t.id = c.task_id AND t.campaign_id = r.campaign_id
  JOIN execution_attempt a ON a.task_id = t.id
  JOIN pipeline_card v ON v.task_id = CASE WHEN c.kind = 'verify' THEN c.subject_task_id ELSE c.task_id END
    AND v.campaign_id = c.campaign_id AND v.kind <> 'verify' AND v.no IS NOT NULL`;
const OWN = `r.state IN ('done', 'stopped') AND a.thread_node_id = ? AND a.thread_id IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM pipeline_run parent WHERE parent.main_thread = a.thread_id)
  AND NOT EXISTS (SELECT 1 FROM execution_attempt other
    WHERE other.thread_id = a.thread_id AND other.thread_node_id = a.thread_node_id AND other.task_id <> a.task_id)`;

export function tidyTarget(reader: SqlReader, nodeId: string, campaignId: string, threadId: string): Target | undefined {
  return reader.get<Target>(`SELECT DISTINCT ${TARGET_COLUMNS} ${TARGETS} WHERE ${OWN} AND r.campaign_id = ? AND a.thread_id = ?`, [nodeId, campaignId, threadId]);
}

export const MERGED_CARD = "json_extract(c.merge_json, '$.outcome') = 'merged' AND json_extract(c.merge_json, '$.round') = c.round";

export function tidyProof(reader: SqlReader, target: Target) {
  const submission = reader.get<{ branch: string; head: string; accepted: number | null }>(
    `SELECT head_branch AS branch, head_commit AS head, (${MERGED_CARD}) AS accepted
      FROM pipeline_card c WHERE task_id = ? AND head_branch IS NOT NULL AND head_commit IS NOT NULL`, [target.cardId],
  );
  const result = reader.get<{ head: string }>(
    "SELECT result_head AS head FROM pipeline_run WHERE campaign_id = ? AND state = 'done' AND result = 'merged' AND result_head IS NOT NULL",
    [target.campaignId],
  );
  return { submission, result };
}

/** Берём до десяти тредов. Последняя выдача хранится в базе вместе с её сроком и исходом. */
export function queueTidy(tx: Tx, deps: { readonly nodeId: string; readonly now: number; newId(): string }): number | undefined {
  const last = metaGet(tx, LAST_BATCH);
  const wait = last === undefined ? 0 : Number(last) + TIDY_MINUTE - deps.now;
  if (wait > 0) return wait;
  const candidates = tx.all<Pick<Target, "campaignId" | "threadId"> & { previous: string | null }>(
    `SELECT DISTINCT ${TARGET_COLUMNS}, m.value AS previous ${TARGETS}
    LEFT JOIN meta m ON m.key = ? || a.thread_id
    LEFT JOIN outbox old ON old.id = m.value
    LEFT JOIN meta checked ON checked.key = ? || a.thread_id
    LEFT JOIN meta leftover ON leftover.key = 'pipeline:tidy:left:' || r.campaign_id || ':' || a.thread_id
    WHERE ${OWN} AND checked.key IS NULL AND (m.key IS NULL OR (
      old.state = 'done' AND old.last_error IS NULL AND leftover.key IS NULL
      AND v.head_commit IS NOT NULL AND v.head_branch IS NOT NULL
    ))
    ORDER BY campaignId, threadId LIMIT ?`, [TIDY_PREFIX, CHECKED, deps.nodeId, TIDY_BATCH],
  );
  for (const { campaignId, threadId, previous } of candidates) {
    const id = deps.newId();
    enqueue(tx, {
      id, kind: "thread.archive", effectClass: "idempotent", payload: { threadId, campaignId },
      dedupeKey: TIDY_PREFIX + (previous === null ? threadId : `recheck:${threadId}`), createdAt: deps.now, createdBy: "pipeline", origin: { kind: "internal", step: "tidy", nodeId: deps.nodeId },
    });
    metaSet(tx, TIDY_PREFIX + threadId, id, deps.now, "pipeline");
    // У старых строк done причины keep не было: подходящие проверяются ещё раз, включая проверку BB.
    metaSet(tx, CHECKED + threadId, id, deps.now, "pipeline");
  }
  if (candidates.length > 0) metaSet(tx, LAST_BATCH, String(deps.now), deps.now, "pipeline");
  return candidates.length === TIDY_BATCH ? TIDY_MINUTE : undefined;
}

export function recordLeftover(tx: Tx, nodeId: string, campaignId: string, threadId: string, path: string, files: number, now: number): void {
  const target = tidyTarget(tx, nodeId, campaignId, threadId);
  if (target === undefined) return;
  saveLeftover(tx, campaignId, threadId, { cardId: target.cardId, no: target.no, path, files }, now);
  touchRun(tx, campaignId);
}
