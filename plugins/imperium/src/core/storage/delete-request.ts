import { forgetMapRefreshRequest } from "./project-map-refresh.ts";
import { TERMINAL_ATTEMPT_STATES } from "../domain/attempt-machine.ts";
import { deletionScope, eraseRequestRows } from "./delete-request-scope.ts";
import { REQUEST_TABLES } from "./delete-request-owners.ts";
import { markRunDeletion } from "./pipeline-seq.ts";
import { forgetReviewIdeaPrints } from "./review-ideas.ts";
import type { SqlReader } from "./sql-port.ts";
import type { Tx } from "./unit-of-work.ts";
import { CARD_ABSENCE } from "./uncertain-card-launch.ts";

const KEPT = [
  "_bb_migrations", "adapter_capability", "agent_profile", "agent_profile_revision", "agent_profile_revision_source", "agent_role",
  "code_graph", "code_graph_cleanup", "code_graph_clock", "code_graph_job", "approval_lockout", "cluster", "cluster_node", "epoch_history", "event", "executor_identity", "health_check", "health_event",
  "host_environment", "knowledge_item", "knowledge_revision", "lease", "mcp_binding", "mcp_connection",
  "node_capability_snapshot", "node_key", "owner_credential", "pipeline", "pipeline_version", "project", "project_binding", "project_map", "project_passport", "project_rule", "project_scheme",
  "release_candidate", "retry_policy", "skill_binding", "sqlite_sequence", "team", "team_membership", "tool_grant",
  "tool_grant_stale", "upstream_candidate", "upstream_component", "upstream_decision",
];
export const requestDeletionTables = [
  ...KEPT, ...REQUEST_TABLES, "approval", "outbox_origin", "check_run_basis",
  "campaign", "command_log", "inbox", "meta", "outbox", "permission_grant", "special_assignment",
];

const refused = <T extends string>(code: T) => ({ ok: false as const, code });

const CLOSED_FOR_DELETION = `r.state IN ('done','stopped') OR (
  r.campaign_id IS NULL
  AND NOT EXISTS (SELECT 1 FROM task t WHERE t.campaign_id=c.id AND t.phase NOT IN ('accepted','cancelled','archived'))
  AND (c.state IN ('completed','cancelled') OR (
    EXISTS (SELECT 1 FROM task t WHERE t.campaign_id=c.id)
    AND NOT EXISTS (SELECT 1 FROM task t WHERE t.campaign_id=c.id AND t.phase NOT IN ('cancelled','archived'))
  ))
)`;

function position(reader: SqlReader, id: string) {
  return reader.get<{ title: string; closed: number | null; merging: string | null; cards: number }>(`
    SELECT c.title,(${CLOSED_FOR_DELETION}) AS closed,r.merging_head AS merging,
      (SELECT count(*) FROM task t WHERE t.campaign_id=c.id) AS cards
    FROM campaign c LEFT JOIN pipeline_run r ON r.campaign_id=c.id WHERE c.id=?`, [id]);
}

function attemptAlive(reader: SqlReader, id: string): boolean {
  return !!reader.get(`SELECT 1 FROM execution_attempt a JOIN task t ON t.id=a.task_id WHERE t.campaign_id=?
    AND a.execution_state NOT IN (SELECT value FROM json_each(?)) LIMIT 1`, [id, JSON.stringify(TERMINAL_ATTEMPT_STATES)]);
}

/** У закрытой карточки с подтверждённым отсутствием остался только поиск запоздалого треда. */
const LATE_WATCH_ONLY = `d.state = 'unknown' AND d.thread_id IS NULL
  AND EXISTS (SELECT 1 FROM pipeline_card WHERE task_id = a.task_id)
  AND ${CARD_ABSENCE}
  AND NOT EXISTS (SELECT 1 FROM event e JOIN json_each(e.entity_refs_json) ref
    WHERE e.correlation_id = d.correlation_id AND e.action IN ('dispatch.thread_candidate','dispatch.metadata_anomaly','dispatch.binding_conflict')
      AND json_extract(ref.value,'$.type') = 'remote_dispatch' AND json_extract(ref.value,'$.id') = d.dispatch_id)`;

function unresolvedDispatch(reader: SqlReader, id: string): boolean {
  return !!reader.get(`SELECT 1 FROM remote_dispatch d JOIN execution_attempt a ON a.id=d.attempt_id
    JOIN task t ON t.id=a.task_id WHERE t.campaign_id=? AND d.state IN ('spawning', 'unknown') AND NOT (${LATE_WATCH_ONLY}) LIMIT 1`, [id]);
}

function threadsOf(reader: SqlReader, id: string): string[] {
  return reader.all<{ thread: string }>(`
    WITH wanted(id) AS (VALUES (?))
    SELECT main_thread AS thread FROM pipeline_run WHERE campaign_id= (SELECT id FROM wanted) AND main_thread IS NOT NULL
    UNION SELECT thread_id FROM coordinator_session WHERE campaign_id= (SELECT id FROM wanted) AND thread_id IS NOT NULL
    UNION SELECT a.thread_id FROM execution_attempt a JOIN task t ON t.id=a.task_id WHERE t.campaign_id= (SELECT id FROM wanted) AND a.thread_id IS NOT NULL
    UNION SELECT d.thread_id FROM remote_dispatch d JOIN execution_attempt a ON a.id=d.attempt_id
      JOIN task t ON t.id=a.task_id WHERE t.campaign_id= (SELECT id FROM wanted) AND d.thread_id IS NOT NULL
    ORDER BY thread`, [id]).flatMap(({ thread }) => thread === "" ? [] : [thread]);
}

const UNSETTLED_EFFECTS = new Set(["pending", "inflight", "unknown"]);

function stopHasNoThread(reader: SqlReader, effect: string, campaign: string): boolean {
  // absent_confirmed допускает повторный запуск. Закрыты только состояния без дальнейших переходов.
  return reader.get(`WITH stop AS (
      SELECT CASE WHEN json_valid(payload_json) THEN payload_json END AS body FROM outbox WHERE id=?
    )
    SELECT 1 FROM stop JOIN execution_attempt a ON a.id=json_extract(stop.body,'$.attempt_id')
    JOIN task t ON t.id=a.task_id AND t.id=json_extract(stop.body,'$.task_id')
    WHERE t.campaign_id=? AND a.assignment_id=json_extract(stop.body,'$.assignment_id')
      AND COALESCE(a.thread_id,'')='' AND a.execution_state IN (SELECT value FROM json_each(?))
      AND NOT EXISTS (SELECT 1 FROM remote_dispatch d WHERE d.attempt_id=a.id
        AND d.state NOT IN ('rejected','duplicate_fenced','terminal') AND NOT (${LATE_WATCH_ONLY}))`, [effect, campaign, JSON.stringify(TERMINAL_ATTEMPT_STATES)]) !== undefined;
}

function hasUnsettledEffects(reader: SqlReader, scope: ReturnType<typeof deletionScope>): boolean {
  // Выдача треда и отправка на узел проверяются самостоятельно, даже если обязательство остановки уже пусто.
  return scope.effects.some(({ id, kind, state }) => UNSETTLED_EFFECTS.has(state)
    && (kind !== "request_stop" || !stopHasNoThread(reader, id, scope.campaign))
    && (kind !== "thread.spawn" || state !== "unknown" || !reader.get(`
      SELECT 1 FROM outbox o JOIN remote_dispatch d ON o.dedupe_key = 'dispatch:spawn:' || d.dispatch_id
      JOIN execution_attempt a ON a.id = d.attempt_id JOIN task t ON t.id = a.task_id
      WHERE o.id = ? AND t.campaign_id = ? AND ${LATE_WATCH_ONLY}`, [id, scope.campaign])));
}

function check(reader: SqlReader, id: string, selected: ReadonlySet<string>) {
  const row = position(reader, id);
  if (!row) return refused("not_found");
  if (!row.closed) return refused("run_not_closed");
  if (row.merging !== null) return refused("merge_pending");
  if (attemptAlive(reader, id)) return refused("attempt_alive");
  if (unresolvedDispatch(reader, id)) return refused("effect_unsettled");
  const scope = deletionScope(reader, id, selected);
  if (scope.conflict) return refused("foreign_request_rows");
  if (hasUnsettledEffects(reader, scope)) return refused("effect_unsettled");
  return { ok: true as const, row, scope };
}

export function describeRequestDeletion(reader: SqlReader, id: string, selected = new Set([id])) {
  const found = check(reader, id, selected);
  return found.ok ? { ok: true as const, title: found.row.title, cards: found.row.cards, threads: threadsOf(reader, id) } : found;
}

/** Вызывающий держит одну транзакцию до конца очистки. */
export function deleteRequest(tx: Tx, id: string, { now, actor, selected = new Set([id]) }: { now: number; actor: string; selected?: ReadonlySet<string> }) {
  const found = check(tx, id, selected);
  if (!found.ok) return found.code === "not_found" ? { ok: true as const } : found;
  markRunDeletion(tx, now, actor);
  forgetMapRefreshRequest(tx, id, { now, actor });
  forgetReviewIdeaPrints(tx, id);
  eraseRequestRows(tx, found.scope, now, actor);
  tx.run("DELETE FROM campaign WHERE id=?", [id]);
  return { ok: true as const };
}

export type DeletionCandidate = {
  id: string; project: string | null; projectTitle: string; title: string; cards: number; state: string; createdAt: number;
};

export function deletionCandidates(reader: SqlReader, ids: readonly string[] | null, onlyClosed = true): DeletionCandidate[] {
  const selected = ids === null ? null : JSON.stringify(ids);
  return reader.all<DeletionCandidate>(`SELECT c.id,c.project_id AS project,c.title,COALESCE(p.name,c.project_id,'Без проекта') AS projectTitle,
    COALESCE(r.state,c.state) AS state,c.created_at AS createdAt,
    (SELECT count(*) FROM task t WHERE t.campaign_id=c.id) AS cards
    FROM campaign c LEFT JOIN pipeline_run r ON r.campaign_id=c.id LEFT JOIN project p ON p.id=c.project_id
    WHERE (? IS NULL OR c.id IN (SELECT value FROM json_each(?))) AND (?=0 OR (${CLOSED_FOR_DELETION}))
    ORDER BY c.updated_at DESC,c.id`, [selected, selected, Number(onlyClosed)]);
}
