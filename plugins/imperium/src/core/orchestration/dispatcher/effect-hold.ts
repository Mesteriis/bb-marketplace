// Удержание эффектов при старте (P3D-01c, D677, D720). Пока сверка запуска не прошла, не исполняется ничего, кроме остановки
// своей подтверждённой попытки (принадлежность по-прежнему проверяет `guardStop`). После сверки держится только оставшееся с
// прошлого запуска, чей повтор опасен: остальное, включая всё созданное после старта, уходит без «Продолжить». Состояние —
// только в процессе: при каждом старте удержание включено, сохранённого значения, которое сняло бы его, нет.
import type { HeldEffects } from "../../ports/effects.ts";
import { canonicalJson, sha256Hex } from "../../storage/hash-chain.ts";
import { isStopRequest, readQueue, type OutboxRow } from "../../storage/outbox.ts";
import type { SqlReader } from "../../storage/sql-port.ts";
import type { IntentKind } from "./effect-classes.ts";

/** До сверки удерживаются всегда. Вместе с `STOP_KINDS` — ровно ключи `INTENT_KINDS`. */
export const ALWAYS_HELD_KINDS = ["thread.spawn", "thread.send", "thread.archive", "thread.get"] as const satisfies readonly IntentKind[];
/** Не удерживаются только как остановка своей попытки; в любом ином виде удержаны. */
export const STOP_KINDS = ["thread.stop", "node.send"] as const satisfies readonly IntentKind[];

const OWN_STOP_KEY = "attempt.stop:";

export type HoldCandidate = Pick<OutboxRow, "kind" | "dedupeKey" | "payload">;

/** Строка очереди со всем, по чему видно, опасен ли её повтор. */
export type QueuedRow = HoldCandidate & Pick<OutboxRow, "id" | "effectClass" | "attempts">;

/**
 * Повтор опасен: изменяющее действие, которое уже брали в выдачу, — не исключено, что хост его выполнил. Остановка, архив и
 * чтение повторяются без вреда, а ни разу не взятая строка ещё ничего не делала.
 */
const repeatDangerous = (row: QueuedRow): boolean => row.effectClass === "mutating" && row.attempts > 0;

function stopEnvelope(payload: unknown): boolean {
  return (payload as { envelope?: { kind?: unknown } } | null)?.envelope?.kind === "attempt.stop";
}

/** Удержана всякая строка, кроме остановки своей попытки; вид вне обоих перечней удержан. */
export function isHeldRow(row: HoldCandidate): boolean {
  if (!(STOP_KINDS as readonly string[]).includes(row.kind) || !row.dedupeKey.startsWith(OWN_STOP_KEY)) return true;
  return row.kind === "node.send" && !stopEnvelope(row.payload);
}

/**
 * Список, который подтверждает владелец: удержанные строки `pending` в порядке очереди (по возрастанию идентификатора) и его
 * отпечаток. Один для `status()` и `effects.release`; обязательства остановки — не эффект.
 */
export function heldList<T extends HoldCandidate & Pick<OutboxRow, "id">>(
  pending: readonly T[], holds: (row: T) => boolean = isHeldRow,
): Pick<HeldEffects, "ids" | "hash"> {
  const ids = pending.filter((row) => !isStopRequest(row) && holds(row)).map((row) => row.id);
  return { ids, hash: sha256Hex(canonicalJson(ids)) };
}

/** То же из базы, пока удержание включено: тем же предикатом, что и в `status()`, иначе отпечатки разойдутся. */
export function heldQueue(reader: SqlReader, holds: (row: QueuedRow) => boolean): HeldEffects {
  const { pending, unknown } = readQueue(reader);
  return { ...heldList(pending, holds), unknown };
}

export interface EffectHold {
  /** Удержание включено. */
  engaged(): boolean;
  /** Эту строку сейчас исполнять нельзя. */
  holds(row: QueuedRow): boolean;
  /** Изменяющие намерения без исхода, уже взятые в выдачу до старта. Берётся первый список. */
  inherit(ids: readonly string[]): void;
  /** Сверка запуска прошла. */
  reconciled(): void;
  release(): void;
  reset(): void;
}

export function createEffectHold(): EffectHold {
  let engaged = true;
  let checked = false;
  let left: ReadonlySet<string> | undefined;
  /** Список прошлого запуска не прочитан — оставшимся считается всё. */
  const kept = (row: QueuedRow): boolean => !checked || (left?.has(row.id) ?? repeatDangerous(row));
  return {
    engaged: () => engaged,
    holds: (row) => engaged && isHeldRow(row) && kept(row),
    inherit: (ids) => void (left ??= new Set(ids)),
    reconciled: () => void (checked = true),
    release: () => void (engaged = false),
    reset: () => { engaged = true; checked = false; left = undefined; },
  };
}
