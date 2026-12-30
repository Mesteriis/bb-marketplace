// Пауза после неверных подписей (D1204): после каждых пяти неверных подряд — 30 секунд, без удвоения и долгих блокировок.
// Счётчик ведётся по ключу строки «ключ|канал» и копится с последнего успеха.
import { appendEvent } from "../../storage/journal.ts";
import type { SqlReader } from "../../storage/sql-port.ts";
import type { Tx } from "../../storage/unit-of-work.ts";

export const LOCKOUT_THRESHOLD = 5;
export const LOCKOUT_MS = 30_000;

/** Длительность паузы, которую вызывает именно это число неверных (0 — паузы нет). */
export function lockoutDurationMs(failures: number): number {
  return failures > 0 && failures % LOCKOUT_THRESHOLD === 0 ? LOCKOUT_MS : 0;
}

interface Row { readonly until: number | null; readonly failures: number }
const read = (reader: SqlReader, key: string): Row | undefined => reader.get<Row>("SELECT until, failures FROM approval_lockout WHERE id = ?", [key]);

/** До какого момента A2 заблокирован; `undefined` — блокировки нет. */
export function activeLockout(reader: SqlReader, key: string, now: number): number | undefined {
  const until = read(reader, key)?.until;
  return until !== null && until !== undefined && until > now ? until : undefined;
}

export interface FailureOutcome {
  readonly failures: number;
  readonly lockedUntil: number | undefined;
}

/** Записывает неверную подпись; пятая подряд (и каждая пятая после) включает паузу. Вызывать внутри единицы работы. */
export function recordFailure(tx: Tx, key: string, now: number, createdBy: string): FailureOutcome {
  const failures = (read(tx, key)?.failures ?? 0) + 1;
  const duration = lockoutDurationMs(failures);
  const lockedUntil = duration > 0 ? now + duration : undefined;
  const prior = read(tx, key)?.until ?? null;
  tx.run(
    "INSERT INTO approval_lockout (id, until, failures, created_at, updated_at, created_by) VALUES (?, ?, ?, ?, ?, ?) " +
      "ON CONFLICT(id) DO UPDATE SET until = excluded.until, failures = excluded.failures, updated_at = excluded.updated_at",
    [key, lockedUntil ?? prior, failures, now, now, createdBy],
  );
  return { failures, lockedUntil };
}

/** Успешная проверка сбрасывает счётчик. */
export function resetFailures(tx: Tx, key: string, now: number): void {
  tx.run("UPDATE approval_lockout SET failures = 0, until = NULL, updated_at = ? WHERE id = ?", [now, key]);
}

export interface FailureEvent {
  readonly eventId: string;
  readonly originNodeId: string;
  readonly now: number;
  readonly correlationId: string;
  readonly actor: { readonly kind: string; readonly id: string };
  readonly reason: string;
  readonly outcome: FailureOutcome;
}

/** Событие `approval.failed`: только причина и счётчик, без подписи и содержимого доказательства. */
export function appendFailureEvent(tx: Tx, e: FailureEvent): void {
  appendEvent(tx, {
    id: e.eventId, originNodeId: e.originNodeId, sourceTs: e.now, receivedTs: e.now, confidence: "observed",
    actor: { kind: e.actor.kind, id: e.actor.id }, action: "approval.failed", correlationId: e.correlationId, entityRefs: [], result: "rejected",
    payload: { reason: e.reason, failures: e.outcome.failures, ...(e.outcome.lockedUntil === undefined ? {} : { locked_until: e.outcome.lockedUntil }) },
  });
}
