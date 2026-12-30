import { readJson } from "./json-read.ts";
import type { SqlReader } from "./sql-port.ts";

export const REQUIREMENT_CHOICE_TEXT = "Существенный выбор по требованиям";
export const CHANGE_CHOICE_TEXT = "Существенный выбор по изменению заявки";
export const requirementChoiceKey = (runId: string) => `pipeline:requirement-choice:${runId}`;

export function productQuestionKind(row: { options_json: string | null; created_by: string; text: string }) {
  const options = readJson(row.options_json) as { productChoice?: unknown } | undefined;
  if (options?.productChoice === "requirements" || options?.productChoice === "change") return options.productChoice;
  // В уже сохранённых формах вид был задан фиксированным заголовком конвейера.
  if (row.created_by !== "pipeline") return undefined;
  if (row.text === REQUIREMENT_CHOICE_TEXT) return "requirements";
  if (row.text === CHANGE_CHOICE_TEXT) return "change";
  return undefined;
}

export const OPEN_REQUIREMENT_CHOICES = `SELECT wanted.id AS runId,q.created_at AS since,
    json_extract(m.value,'$.revision.taskId') AS taskId,json_extract(m.value,'$.revision.round') AS round,
    json_extract(m.value,'$.revision.head') AS head
  FROM wanted JOIN meta m ON m.key='pipeline:requirement-choice:' || wanted.id
  JOIN question q ON q.campaign_id=wanted.id AND q.id=CASE WHEN json_valid(m.value) THEN json_extract(m.value,'$.id') END
  JOIN pipeline_run r ON r.campaign_id=wanted.id
  WHERE q.status='open' AND r.state IN ('running','paused','waiting_owner')`;

export const OPEN_CHANGE_CHOICES = `SELECT c.campaign_id AS runId,q.created_at AS since
  FROM wanted JOIN change_request c ON c.campaign_id=wanted.id JOIN question q ON q.campaign_id=c.campaign_id
  AND q.id=CASE WHEN json_valid(c.impact_json) THEN json_extract(c.impact_json,'$.proposal.questionId') END
  JOIN pipeline_run r ON r.campaign_id=wanted.id
  WHERE c.state='awaiting_decision' AND q.status='open' AND r.state IN ('running','paused','waiting_owner')`;

const WANTED = "WITH wanted(id) AS (SELECT value FROM json_each(?))";

export function readActiveChangeChoices(reader: SqlReader, runIds: readonly string[]): ReadonlyMap<string, number> {
  return new Map(reader.all<{ runId: string; since: number }>(`${WANTED} SELECT runId, MIN(since) AS since
    FROM (${OPEN_CHANGE_CHOICES}) GROUP BY runId`, [JSON.stringify(runIds)]).map(row => [row.runId, row.since]));
}

export function hasOpenProductQuestion(reader: SqlReader, runId: string): boolean {
  return reader.get(`WITH wanted(id) AS (SELECT ?) SELECT 1 FROM (
    SELECT runId FROM (${OPEN_REQUIREMENT_CHOICES}) UNION ALL SELECT runId FROM (${OPEN_CHANGE_CHOICES})
  ) LIMIT 1`, [runId]) !== undefined;
}
