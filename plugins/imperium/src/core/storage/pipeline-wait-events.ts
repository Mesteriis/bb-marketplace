import { isFinishStartedPause } from "../domain/pipeline-launch.ts";
import { appendEvent } from "./journal.ts";
import type { SqlReader } from "./sql-port.ts";
import { tryWriteObservation, type Tx } from "./unit-of-work.ts";

export interface WaitWindow {
  readonly reason: string;
  readonly since: number;
  readonly until: number | null;
}

type WaitScope =
  | { readonly runId: string; readonly scope: "run"; readonly kind: "owner" | "provider_limit"; readonly provider?: string }
  | { readonly runId: string; readonly scope: "card"; readonly kind: "owner" | "seat_queue"; readonly cardId: string; readonly round: number; readonly workId?: string }
  | { readonly runId: string; readonly scope: "attempt"; readonly kind: "bb_queue"; readonly cardId: string; readonly attemptId: string; readonly round: number };

export type WaitChange = WaitScope & {
  readonly at: number;
  readonly before: WaitWindow | null;
  readonly after: WaitWindow | null;
  /** С этого момента до новой границы у прежнего ожидания потерян конец. */
  readonly gapSince?: number;
};

const runPrefix = (runId: string): string => `forecast:wait:${JSON.stringify(runId)}:`;
const cardPrefix = (runId: string, cardId: string | null): string => `${runPrefix(runId)}${JSON.stringify(cardId)}:`;
const key = (scope: WaitScope): string => cardPrefix(scope.runId, "cardId" in scope ? scope.cardId : null) + JSON.stringify([
  scope.kind, "attemptId" in scope ? scope.attemptId : null, "provider" in scope ? scope.provider : null,
  scope.kind === "owner" && "round" in scope ? scope.round : null, "workId" in scope ? scope.workId ?? null : null,
]);

type OpenWait = WaitChange & { after: WaitWindow };

function rememberWindow(tx: Tx, change: WaitChange): void {
  const id = key(change);
  if (change.after === null) {
    tx.run("DELETE FROM meta WHERE key = ?", [id]);
    return;
  }
  tx.run(`INSERT INTO meta (key, value, created_at, updated_at, created_by) VALUES (?, ?, ?, ?, 'pipeline')
    ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    [id, JSON.stringify(change), change.at, change.at]);
}

function append(tx: Tx, change: WaitChange): void {
  if (sameWindow(change.before, change.after)) return;
  const node = tx.get<{ value: string }>("SELECT value FROM meta WHERE key = 'node_id'")?.value;
  if (!node) return;
  const next = tx.get<{ seq: number }>("SELECT COALESCE(MAX(origin_seq), 0) + 1 AS seq FROM event WHERE origin_node_id = ?", [node])!.seq;
  const id = `pipeline.wait:${JSON.stringify([node, next])}`;
  appendEvent(tx, { id, originNodeId: node, originSeq: next, sourceTs: change.at, receivedTs: change.at, confidence: "observed",
    actor: { kind: "system", id: "pipeline" }, action: "pipeline.wait_changed", correlationId: id, result: "ok",
    entityRefs: [{ type: "pipeline_run", id: change.runId, rev: 0 }], payload: withGap(tx, change) });
  rememberWindow(tx, change);
}

function sameWindow(a: WaitWindow | null, b: WaitWindow | null): boolean {
  return a?.reason === b?.reason && a?.since === b?.since && a?.until === b?.until;
}

export function recordWait(tx: Tx, change: WaitChange): void {
  if (!sameWindow(change.before, change.after)) tryWriteObservation(tx, () => append(tx, change));
}

type Mark = { wait_reason: string | null; wait_since: number | null; wait_params_json?: string | null };
type CardMark = Mark & { campaign_id: string; round: number; asked_round: number | null; subject_task_id: string | null };

function ownerWindow(mark: Mark | undefined): WaitWindow | null {
  if (!mark?.wait_reason || mark.wait_since == null) return null;
  const { until, text } = waitingParams(mark);
  const reason = mark.wait_reason === "permission_pending" && typeof text === "string" ? "permission_unread" : mark.wait_reason;
  return { reason, since: mark.wait_since, until: typeof until === "number" ? until : null };
}

function waitingParams(mark: Mark | undefined): { until?: unknown; text?: unknown; task?: unknown } {
  return mark?.wait_params_json ? JSON.parse(mark.wait_params_json) : {};
}

export const runMark = (reader: SqlReader, runId: string) => reader.get<Mark>(
  "SELECT wait_reason, wait_since, wait_params_json FROM pipeline_run WHERE campaign_id = ?", [runId]);

export const cardMark = (reader: SqlReader, cardId: string) => reader.get<CardMark>(
  "SELECT campaign_id, wait_reason, wait_since, wait_params_json, round, asked_round, subject_task_id FROM pipeline_card WHERE task_id = ?", [cardId]);

export function noteRunWait(tx: Tx, runId: string, before: Mark | undefined, at: number): void {
  tryWriteObservation(tx, () => {
    const after = runMark(tx, runId);
    changedOwnerWait(tx, { runId, scope: "run", kind: "owner" }, at, ownerWindow(before),
      isFinishStartedPause(after?.wait_reason ?? null) ? null : ownerWindow(after));
  });
}

function cardWindow(mark: CardMark | undefined): WaitWindow | null {
  if (mark?.asked_round !== mark?.round && mark?.wait_reason !== "run_stalled") return null;
  return ownerWindow(mark);
}

export function noteCardWait(tx: Tx, cardId: string, before: CardMark | undefined, at: number): void {
  if (before === undefined) return;
  tryWriteObservation(tx, () => {
    const after = cardMark(tx, cardId);
    const target = cardOwnerScope(before, cardId);
    if (after?.round === before.round && key(cardOwnerScope(after, cardId)) === key(target)) {
      return changedOwnerWait(tx, target, at, cardWindow(before), cardWindow(after));
    }
    changedOwnerWait(tx, target, at, cardWindow(before), null);
    if (after) changedOwnerWait(tx, cardOwnerScope(after, cardId), at, null, cardWindow(after));
  });
}

function changedOwnerWait(tx: Tx, scope: WaitScope, at: number, before: WaitWindow | null, after: WaitWindow | null): void {
  if (sameWindow(before, after)) return;
  const observed = openWait(tx, scope)?.after ?? null;
  const closing = after === null || sameWindow(before, observed) ? observed : null;
  append(tx, { ...scope, at, before: closing, after });
}

function cardOwnerScope(mark: CardMark, cardId: string): Extract<WaitScope, { scope: "card" }> {
  const { task } = waitingParams(mark);
  return { runId: mark.campaign_id, scope: "card", kind: "owner", cardId, round: mark.round,
    ...(typeof task === "string" && task !== cardId ? { workId: task } : {}) };
}

/** Только наблюдавшееся начало годится в пару с закрытием. Старую метку без события не достраиваем. */
function openWait(reader: SqlReader, scope: WaitScope): OpenWait | undefined {
  const row = reader.get<{ value: string }>("SELECT value FROM meta WHERE key = ?", [key(scope)]);
  return row === undefined ? undefined : JSON.parse(row.value) as OpenWait;
}

function withGap(tx: Tx, change: WaitChange): WaitChange {
  if (change.after === null) return change;
  const previous = openWait(tx, change)?.after;
  if (previous === undefined || sameWindow(previous, change.before)) return change;
  if (previous.until !== null && previous.until <= change.after.since) return change;
  return { ...change, before: null, gapSince: Math.min(previous.since, change.at) };
}

function toggleWait(tx: Tx, scope: Exclude<WaitScope, { scope: "run" }>, entering: boolean, at: number): void {
  const opened = openWait(tx, scope);
  if (entering) {
    if (opened === undefined || !("round" in opened) || opened.round !== scope.round || opened.after.since !== at) {
      append(tx, { ...scope, at, before: null, after: { reason: scope.kind, since: at, until: null } });
    }
  } else if (opened !== undefined) {
    append(tx, { ...opened, at, before: opened.after, after: null });
  }
}

export function noteSeatWaits(tx: Tx, runId: string, before: readonly string[] | string | undefined, after: readonly string[], at: number): void {
  tryWriteObservation(tx, () => {
    const old = new Set(typeof before === "string" ? JSON.parse(before) as string[] : before);
    const next = new Set(after);
    if (old.size === next.size && [...old].every(id => next.has(id))) return;
    for (const cardId of new Set([...old, ...next])) {
      if (old.has(cardId) === next.has(cardId)) continue;
      const round = cardMark(tx, cardId)?.round;
      if (round === undefined) continue;
      const scope = { runId, scope: "card", kind: "seat_queue", cardId, round } as const;
      toggleWait(tx, scope, next.has(cardId), at);
    }
  });
}

export function noteAttemptWait(tx: Tx, runId: string, attemptId: string, queued: boolean, at: number): void {
  tryWriteObservation(tx, () => {
    const card = tx.get<{ id: string; round: number }>(`SELECT c.task_id AS id, c.round FROM execution_attempt a
      JOIN pipeline_card c ON c.task_id = a.task_id WHERE a.id = ? AND c.campaign_id = ?`, [attemptId, runId]);
    if (card === undefined) return;
    const scope = { runId, scope: "attempt", kind: "bb_queue", cardId: card.id, attemptId, round: card.round } as const;
    toggleWait(tx, scope, queued, at);
  });
}

function closeObserved(tx: Tx, runId: string, at: number, cardId?: string, workId?: string): void {
  const prefix = cardId === undefined ? runPrefix(runId) : cardPrefix(runId, cardId);
  const rows = tx.all<{ value: string }>("SELECT value FROM meta WHERE key >= ? AND key < ? ORDER BY key", [prefix, prefix.slice(0, -1) + ";"]);
  for (const row of rows) {
    const change = JSON.parse(row.value) as OpenWait;
    if (workId !== undefined && (change.scope !== "card" || change.workId !== workId)) continue;
    append(tx, { ...change, at, before: change.after, after: null });
  }
}

export function closeWaits(tx: Tx, runId: string, at: number): void {
  tryWriteObservation(tx, () => closeObserved(tx, runId, at));
}

export function closeCardWaits(tx: Tx, cardId: string, at: number): void {
  tryWriteObservation(tx, () => {
    const card = cardMark(tx, cardId);
    if (card === undefined) return;
    closeObserved(tx, card.campaign_id, at, cardId);
    if (card.subject_task_id !== null) closeObserved(tx, card.campaign_id, at, card.subject_task_id, cardId);
  });
}
