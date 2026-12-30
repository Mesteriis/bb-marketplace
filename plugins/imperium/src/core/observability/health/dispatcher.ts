import { MAX_TEAM_LIMIT, TEAM_CAPACITY } from "../../domain/team-capacity.ts";
import type { DispatcherWork, ProbeState } from "../../ports/dispatcher-health.ts";
import type { OutboxRow } from "../../storage/outbox.ts";
import { FROZEN_SPAWN, frozenLaunchScope } from "../../storage/frozen-launch.ts";
import { LAUNCH_ATTEMPT_READY, LAUNCH_PHASE_READY, OCCUPIES_SEAT, SEAT_MATCH, SEAT_QUEUE_PREFIX } from "../../storage/pipeline-seats.ts";
import { OUTSIDE_SEAT_PREFIX } from "../../storage/pipeline-wait-clock.ts";
import { OPEN_CHANGE_CHOICES, OPEN_REQUIREMENT_CHOICES } from "../../storage/product-question-read.ts";
import { ACTIVE_PROFILE_TRIAL } from "../../storage/profile-trials.ts";
import type { UnitOfWork } from "../../storage/unit-of-work.ts";

export interface DispatcherSample {
  readonly work: DispatcherWork;
  readonly command: string | null;
  readonly signal: string | null;
}

// Одна служебная запись проверяет возможность фиксации. RETURNING за тот же запрос читает заявки и головы очередей.
type Command = Pick<OutboxRow, "id" | "kind" | "effectClass" | "dedupeKey" | "payload" | "attempts" | "state">;

function capOf({ key, defaultLimit }: (typeof TEAM_CAPACITY)[keyof typeof TEAM_CAPACITY]): string {
  return `coalesce((SELECT CASE WHEN value GLOB '[1-${MAX_TEAM_LIMIT}]' THEN CAST(value AS INTEGER) ELSE 0 END
     FROM meta WHERE key = '${key}'), ${defaultLimit})`;
}

// Берём готовность из последней очереди прохода, а занятость пересчитываем по тем же попыткам, что и при пуске.
const SEAT_WAIT = `wanted(id) AS (
  SELECT campaign_id FROM pipeline_run WHERE state = 'running' AND paused_at IS NOT NULL
), product_wait AS (
  SELECT runId FROM (${OPEN_REQUIREMENT_CHOICES}) UNION ALL SELECT runId FROM (${OPEN_CHANGE_CHOICES})
), ready_for_seat AS (
  SELECT w.id AS campaign_id, c.kind = 'verify' AS review
  FROM wanted w
  JOIN meta m ON m.key = '${SEAT_QUEUE_PREFIX}' || w.id
  JOIN json_each(CASE WHEN json_valid(m.value) THEN m.value ELSE '[]' END) j
  JOIN pipeline_card c ON c.campaign_id = w.id AND c.task_id = j.value
  JOIN task t ON t.id = c.task_id
  LEFT JOIN execution_attempt a ON a.id = t.current_attempt_id
  WHERE EXISTS (SELECT 1 FROM meta mark WHERE mark.key = '${OUTSIDE_SEAT_PREFIX}' || w.id)
    AND ${LAUNCH_PHASE_READY} AND ${LAUNCH_ATTEMPT_READY} AND t.availability = 'runnable' AND c.wait_reason IS NULL
    AND NOT EXISTS (SELECT 1 FROM limits l WHERE l.campaign_id = w.id AND l.provider = a.provider_id)
    AND NOT ${frozenLaunchScope("t.campaign_id", "t.project_id", "(SELECT value FROM meta WHERE key = 'node_id')")}
), free_seats AS (
  SELECT ${capOf(TEAM_CAPACITY.executors)} > (
      count(*) FILTER (WHERE ${SEAT_MATCH.author})
      + EXISTS (SELECT 1 FROM meta m JOIN meta trial ON trial.key = 'profile-trial:' || m.value WHERE m.key = '${ACTIVE_PROFILE_TRIAL}')
    ) AS author,
    ${capOf(TEAM_CAPACITY.reviewers)} > count(*) FILTER (WHERE ${SEAT_MATCH.review}) AS review
  FROM execution_attempt a LEFT JOIN pipeline_card c ON c.task_id = a.task_id
  WHERE EXISTS (SELECT 1 FROM ready_for_seat) AND ${OCCUPIES_SEAT}
)`;

const PROBE = `WITH limits AS (
  SELECT r.campaign_id, json_extract(m.value, '$.provider') AS provider
  FROM pipeline_run r JOIN meta m
  ON m.key >= 'watch:limit:' || r.campaign_id || ':' AND m.key < 'watch:limit:' || r.campaign_id || ';'
  WHERE r.state = 'running' AND json_valid(m.value) AND json_extract(m.value, '$.until') > ?
), ${SEAT_WAIT}, runs AS (
  SELECT CASE
    WHEN merging_head IS NOT NULL THEN 'runnable'
    WHEN state = 'paused' THEN 'paused'
    WHEN wait_reason IN ('limit_time', 'limit_cards') THEN 'limit'
    WHEN state = 'waiting_owner' OR (wait_reason IS NOT NULL AND wait_reason <> 'run_stalled') THEN 'owner'
    WHEN EXISTS (SELECT 1 FROM product_wait p WHERE p.runId = r.campaign_id) THEN 'owner'
    WHEN EXISTS (
      SELECT 1 FROM ready_for_seat q CROSS JOIN free_seats f WHERE q.campaign_id = r.campaign_id
        AND CASE q.review WHEN 1 THEN f.review ELSE f.author END
    ) THEN 'runnable'
    WHEN paused_at IS NOT NULL AND state = 'running' THEN 'seat'
    WHEN EXISTS (SELECT 1 FROM limits l WHERE l.campaign_id = r.campaign_id)
      AND NOT EXISTS (
        SELECT 1 FROM task t JOIN execution_attempt a ON a.id = t.current_attempt_id
        WHERE t.campaign_id = r.campaign_id
          AND a.execution_state IN ('queued', 'dispatching', 'running', 'awaiting_input', 'stop_requested')
          AND t.phase IN ('work', 'review') AND NOT EXISTS (
            SELECT 1 FROM limits l WHERE l.campaign_id = r.campaign_id AND l.provider = a.provider_id
          )
      ) THEN 'limit'
    ELSE 'runnable' END AS activity,
    EXISTS (SELECT 1 FROM limits l WHERE l.campaign_id = r.campaign_id) AS provider_limit,
    wait_reason = 'run_stalled' OR EXISTS (
      SELECT 1 FROM pipeline_card c WHERE c.campaign_id = r.campaign_id AND c.wait_reason = 'run_stalled'
    ) AS stalled
  FROM pipeline_run r WHERE state IN ('running', 'waiting_owner', 'paused')
)
INSERT INTO health_check (name, state, observed_at, created_at, updated_at, created_by)
VALUES ('dispatcher.storage', 'ok', ?, ?, ?, 'pipeline')
ON CONFLICT(name) DO UPDATE SET observed_at = excluded.observed_at, updated_at = excluded.updated_at
RETURNING
  (SELECT json_object(
    'runnable', count(*) FILTER (WHERE activity = 'runnable'),
    'owner', count(*) FILTER (WHERE activity = 'owner'),
    'seat', count(*) FILTER (WHERE activity = 'seat'),
    'limit', count(*) FILTER (WHERE activity = 'limit' OR provider_limit),
    'paused', count(*) FILTER (WHERE activity = 'paused'),
    'stalled', count(*) FILTER (WHERE stalled)) FROM runs) AS work,
  (SELECT json_group_array(json_object(
    'id', id, 'kind', kind, 'effectClass', effect_class, 'dedupeKey', dedupe_key,
    'payload', CASE WHEN kind = 'node.send' AND json_valid(payload_json) THEN json(payload_json) END,
    'attempts', attempts, 'state', state
  )) FROM (
    SELECT * FROM outbox WHERE state = 'inflight'
    UNION ALL SELECT * FROM outbox o WHERE state = 'pending' AND kind <> 'request_stop'
      AND (next_at IS NULL OR next_at <= ?) AND NOT (${FROZEN_SPAWN})
    ORDER BY state, next_at, id LIMIT ?
  )) AS commands,
  (SELECT id FROM inbox WHERE source = 'bb' AND processed_at IS NULL ORDER BY received_ts LIMIT 1) AS signal`;

export function sampleDispatcher(uow: UnitOfWork, now: number, holds?: (row: Command) => boolean): { state: ProbeState; sample?: DispatcherSample } {
  try {
    const saved = uow.run(
      (tx) => tx.get<{ work: string; commands: string; signal: string | null }>(PROBE, [now, now, now, now, now, holds === undefined ? 1 : -1]),
      { observation: true },
    );
    if (!saved.ok) return { state: saved.error.code === "safe_mode" ? "read_only" : "unavailable" };
    if (!saved.value) return { state: "unavailable" };
    const { work, commands, signal } = saved.value;
    const first = (JSON.parse(commands) as Command[]).find((row) => row.state === "inflight" || !holds?.(row));
    const command = first === undefined ? null : `${first.state}:${first.id}:${first.attempts}`;
    return { state: "ok", sample: { work: JSON.parse(work) as DispatcherWork, command, signal } };
  } catch {
    return { state: "unavailable" };
  }
}
