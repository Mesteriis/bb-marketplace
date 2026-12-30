import { INTRODUCTION_BINDING_MATCH } from "./pipeline-introduction.ts";
import type { UsageSnapshot } from "../domain/thread-usage.ts";
import { putMeta } from "./meta.ts";
import {
  attemptKey, decodeUsage, EMPTY_USAGE_RECORD, MAIN_USAGE_PREFIX, mainKey, readAttemptUsage, usageAtClose, type StoredUsage,
} from "./pipeline-usage-read.ts";
import { cleanerOf, type Cleaner } from "./sanitizer.ts";
import type { SqlReader } from "./sql-port.ts";
import type { Tx } from "./unit-of-work.ts";

const AUTHOR = "pipeline";

export interface UsageTarget {
  readonly nodeId: string;
  readonly campaignId: string;
  readonly projectId: string | null;
  readonly threadId: string;
  readonly attemptId: string | null;
  readonly through: number | null;
}

const TARGETS = `WITH local(node) AS (VALUES (?)), targets AS (
  SELECT a.thread_id AS threadId, a.id AS attemptId, r.campaign_id AS campaignId, r.ended_at AS through, b.bb_project_id AS projectId
  FROM execution_attempt a JOIN pipeline_card c ON c.task_id = a.task_id
  JOIN task t ON t.id = c.task_id AND t.campaign_id = c.campaign_id
  JOIN pipeline_run r ON r.campaign_id = c.campaign_id
  LEFT JOIN project_binding b ON b.project_id = t.project_id AND b.node_id = (SELECT node FROM local) AND b.state = 'active' AND ${INTRODUCTION_BINDING_MATCH}
  WHERE a.thread_node_id = (SELECT node FROM local) AND a.thread_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM execution_attempt other WHERE other.thread_node_id = (SELECT node FROM local) AND other.thread_id = a.thread_id AND other.id <> a.id
  ) AND NOT EXISTS (SELECT 1 FROM pipeline_run owner WHERE owner.main_thread = a.thread_id)
  UNION ALL
  SELECT r.main_thread, NULL, r.campaign_id, r.ended_at, b.bb_project_id
  FROM pipeline_run r JOIN campaign c ON c.id = r.campaign_id
  LEFT JOIN project_binding b ON b.project_id = c.project_id AND b.node_id = (SELECT node FROM local) AND b.state = 'active' AND ${INTRODUCTION_BINDING_MATCH}
  WHERE r.main_thread IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM execution_attempt a WHERE a.thread_node_id = (SELECT node FROM local) AND a.thread_id = r.main_thread
  )
)`;

export function usageTarget(reader: SqlReader, nodeId: string, threadId: string): UsageTarget | undefined {
  const rows = reader.all<Omit<UsageTarget, "nodeId">>(`${TARGETS} SELECT * FROM targets WHERE threadId = ? LIMIT 2`, [nodeId, threadId]);
  return rows.length === 1 ? { ...rows[0]!, nodeId } : undefined;
}

export function usageBackfill(reader: SqlReader, nodeId: string, after: string, limit: number): string[] {
  return reader.all<{ threadId: string }>(
    `${TARGETS}, candidates AS (
      SELECT t.*, coalesce(a.usage_json, m.value) AS saved FROM targets t
      LEFT JOIN context_measure a ON a.id = 'usage:v1:' || t.attemptId AND a.attempt_id = t.attemptId
      LEFT JOIN meta m ON t.attemptId IS NULL AND m.key = ? || t.campaignId || ':' || t.threadId
    )
    SELECT DISTINCT threadId FROM candidates WHERE threadId > ? AND projectId IS NOT NULL
      AND NOT (CASE WHEN json_valid(saved) THEN
        json_extract(saved, '$.v') IS 1 AND json_extract(saved, '$.snapshot.threadId') IS threadId
        AND json_type(saved, '$.archivedThrough') IS NOT NULL AND json_extract(saved, '$.archivedThrough') IS through
        ELSE 0 END)
    ORDER BY threadId LIMIT ?`, [nodeId, MAIN_USAGE_PREFIX, after, limit],
  ).map(({ threadId }) => threadId);
}

export function readPipelineUsage(reader: SqlReader, target: UsageTarget): StoredUsage | undefined {
  const { attemptId, campaignId, threadId } = target;
  if (attemptId !== null) return readAttemptUsage(reader, attemptId, threadId);
  const row = reader.get<{ value: string }>("SELECT value FROM meta WHERE key = ?", [mainKey(campaignId, threadId)]);
  return decodeUsage(row?.value ?? null, threadId);
}

type Packet = { readonly items: readonly { readonly included: "inline" | "by_ref" }[]; readonly inlineBytes: number };

export function recordUsagePacket(tx: Tx, attemptId: string, taskId: string, bundleId: string, packet: Packet, promptBytes: number, now: number): void {
  const card = tx.get<{ round: number }>("SELECT round FROM pipeline_card WHERE task_id = ?", [taskId]);
  if (card === undefined) return;
  const inline = packet.items.filter(({ included }) => included === "inline").length;
  const value: StoredUsage = { ...EMPTY_USAGE_RECORD, round: card.round, promptBytes };
  tx.run(
    `INSERT INTO context_measure (id, attempt_id, bundle_id, items_inline, items_by_ref, bytes_inline, usage_json, at, created_at, updated_at, created_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO NOTHING`,
    [attemptKey(attemptId), attemptId, bundleId, inline, packet.items.length - inline, packet.inlineBytes, JSON.stringify(value), now, now, now, AUTHOR],
  );
}

function store(tx: Tx, target: UsageTarget, value: StoredUsage, now: number): boolean {
  const json = JSON.stringify(value);
  const { attemptId, threadId, campaignId } = target;
  if (attemptId === null) {
    putMeta(tx, mainKey(campaignId, threadId), json, { now, createdBy: AUTHOR });
    return true;
  }
  return tx.run(
    `INSERT INTO context_measure (id, attempt_id, usage_json, at, created_at, updated_at, created_by) VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET usage_json = excluded.usage_json, at = excluded.at, updated_at = excluded.updated_at
     WHERE context_measure.attempt_id = excluded.attempt_id AND CASE WHEN json_valid(context_measure.usage_json)
       THEN json_type(context_measure.usage_json, '$.snapshot.threadId') IS NULL
         OR json_extract(context_measure.usage_json, '$.snapshot.threadId') = ?
       ELSE 1 END`,
    [attemptKey(attemptId), attemptId, json, value.snapshot?.at ?? now, now, now, AUTHOR, threadId],
  ).changes === 1;
}

function usableBoundary<T extends { session: string; turn?: string }>(clean: Cleaner, point: T | null): T | null {
  if (point === null) return null;
  const [session, turn] = clean.record([point.session, point.turn ?? null]);
  return session === point.session && turn === (point.turn ?? null) ? point : null;
}

function cleanUsage(tx: Tx, snapshot: UsageSnapshot): UsageSnapshot {
  const clean = cleanerOf(tx);
  if (clean === undefined) return snapshot;
  const { active, boundary, tokens, window, model, turns, gaps } = snapshot;
  const safeActive = usableBoundary(clean, active);
  const safeBoundary = usableBoundary(clean, boundary);
  // После очистки идентификаторы могут совпасть. По такой границе разность показаний не считаем.
  const safeGaps = safeActive !== active || safeBoundary !== boundary ? [...new Set([...gaps, "invalid_reading" as const])] : gaps;
  return {
    ...snapshot, active: safeActive, boundary: safeBoundary, gaps: safeGaps,
    tokens: tokens && { ...tokens, session: clean.record(tokens.session), turn: clean.record(tokens.turn) },
    window: window && { ...window, model: clean.record(window.model) },
    model: model && { ...model, original: clean.record(model.original), fallback: clean.record(model.fallback) },
    turns: turns.map((point) => ({ ...point, turn: clean.record(point.turn) })),
  };
}

function visible(value: StoredUsage | undefined): string | undefined {
  if (value?.snapshot == null) return undefined;
  const { tokens, window, model, active, turns, gaps } = value.snapshot;
  return JSON.stringify({ unavailable: value.unavailable, tokens, window, model, currentTurn: active?.turn, turns, gaps });
}

const later = <T extends { seq: number }>(before: T | null, after: T | null): T | null =>
  (after?.seq ?? -1) > (before?.seq ?? -1) ? after : before;

/** Поля могут дойти до записи разными чтениями одного журнала. */
function mergeUsage(before: UsageSnapshot | null, after: UsageSnapshot): UsageSnapshot {
  if (before === null) return after;
  const source = before.cursor >= after.cursor ? before : after;
  const turns = new Map(after.turns.map((turn) => [turn.seq, turn]));
  for (const turn of before.turns) turns.set(turn.seq, turn);
  return {
    ...source, at: before.at === null ? after.at : Math.max(before.at, after.at ?? 0),
    tokens: later(before.tokens, after.tokens), window: later(before.window, after.window), model: later(before.model, after.model),
    turns: [...turns.values()].sort((a, b) => a.seq - b.seq).slice(-20),
    gaps: [...new Set([...before.gaps, ...after.gaps])],
  };
}

const storedValue = ({ v, promptBytes, round, snapshot, unavailable, archivedThrough }: StoredUsage): StoredUsage =>
  ({ v, promptBytes, round, snapshot, unavailable, archivedThrough });

/** Снимок активной заявки мог включать события, которые пришли после её завершения. */
export function usageThrough(snapshot: UsageSnapshot | null, through: number | null): UsageSnapshot | null {
  return through !== null && (snapshot?.at ?? 0) > through ? null : snapshot;
}

const sameTarget = (current: UsageTarget | undefined, target: UsageTarget): boolean =>
  current?.campaignId === target.campaignId && current.attemptId === target.attemptId &&
  current.projectId === target.projectId && current.through === target.through;

export function savePipelineUsage(
  tx: Tx, target: UsageTarget, after: UsageSnapshot, unavailable: boolean, now: number, archived = false,
): "changed" | "unchanged" | "stale" {
  const current = usageTarget(tx, target.nodeId, target.threadId);
  if (!sameTarget(current, target) || after.threadId !== target.threadId || usageThrough(after, target.through) === null) return "stale";
  const before = readPipelineUsage(tx, target);
  const cut = usageThrough(before?.snapshot ?? null, target.through);
  const base = cut ?? (after.tokens === null ? usageAtClose(before?.snapshot ?? null, target.through) : null);
  const value: StoredUsage = {
    v: 1, promptBytes: before?.promptBytes ?? null, round: before?.round ?? null,
    snapshot: cleanUsage(tx, mergeUsage(base, after)), unavailable: before?.unavailable === true || unavailable,
    archivedThrough: archived || (unavailable && before?.archivedThrough === target.through) ? target.through : undefined,
  };
  if (before !== undefined && JSON.stringify(storedValue(before)) === JSON.stringify(value)) return "unchanged";
  if (!store(tx, target, value, now)) return "stale";
  return visible(before) === visible(value) ? "unchanged" : "changed";
}

/** Возврат из архива снимает отметку даже при временном отказе дочитать журнал. */
export function reopenPipelineUsage(tx: Tx, target: UsageTarget, now: number): void {
  if (!sameTarget(usageTarget(tx, target.nodeId, target.threadId), target)) return;
  const before = readPipelineUsage(tx, target);
  if (before?.archivedThrough !== undefined) {
    const snapshot = before.snapshot && cleanUsage(tx, before.snapshot);
    store(tx, target, { ...storedValue(before), snapshot, archivedThrough: undefined }, now);
  }
}
