// Блокировка A2 после неверных подписей (ADR-0011 §2.3 п.3): каждые 5 неверных подряд — блокировка 15 минут, следующая серия
// вдвое дольше (30, 60 минут, потолок 1 час). Счётчик ведётся по ключу строки: пара «ключ|канал» (подписи) или «unlock|ключ» (коды). Счётчик — накопленное число неверных с последнего успеха.
import { appendEvent } from "../../storage/journal.ts";
import type { SqlReader } from "../../storage/sql-port.ts";
import type { Tx } from "../../storage/unit-of-work.ts";

export const LOCKOUT_THRESHOLD = 5;
const BASE_MS = 15 * 60_000;
/** Потолок блокировки — 1 час (T301, S-01): длинная блокировка превращала бы лишние подписи в отказ в обслуживании. */
const MAX_MS = 60 * 60_000;

/** Длительность блокировки, которую вызывает именно это число неверных (0 — блокировки нет). */
export function lockoutDurationMs(failures: number): number {
  if (failures <= 0 || failures % LOCKOUT_THRESHOLD !== 0) return 0;
  const series = failures / LOCKOUT_THRESHOLD;
  return Math.min(BASE_MS * 2 ** Math.min(series - 1, 30), MAX_MS);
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

/** Записывает неверную подпись; пятая подряд (и каждая пятая после) включает блокировку. Вызывать внутри единицы работы. */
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
