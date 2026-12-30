import type { SqlReader } from "./sql-port.ts";
import type { Tx } from "./unit-of-work.ts";

export const TIDY_PREFIX = "pipeline:tidy:delivery:";
export const TIDY_PREDICATE = "kind = 'thread.archive' AND dedupe_key >= ? AND dedupe_key < ?";
export const TIDY_RANGE = [TIDY_PREFIX, "pipeline:tidy:delivery;"] as const;
export const TIDY_MINUTE = 60_000;
export const TIDY_BATCH = 10;
export const TIDY_ATTEMPTS = 3;

export function isTidyIntent(row: { readonly kind: string; readonly dedupeKey: string }): boolean {
  return row.kind === "thread.archive" && row.dedupeKey.startsWith(TIDY_PREFIX);
}

const ARCHIVES = "pipeline:tidy:archives";

function recentArchives(reader: SqlReader, now: number): number[] | undefined {
  const value = reader.get<{ value: string }>("SELECT value FROM meta WHERE key = ?", [ARCHIVES])?.value ?? "[]";
  try {
    const times: unknown = JSON.parse(value);
    if (!Array.isArray(times) || !times.every(Number.isSafeInteger)) return undefined;
    return times.filter((at: number) => at > now - TIDY_MINUTE);
  } catch {
    // Порченый счётчик удерживает только уборку.
    return undefined;
  }
}

export const hasArchiveSlot = (reader: SqlReader, now: number): boolean =>
  (recentArchives(reader, now)?.length ?? TIDY_BATCH) < TIDY_BATCH;

/** Бронь перед самым вызовом BB. Потеря ответа и перезапуск не возвращают место. */
export function reserveArchiveSlot(tx: Tx, now: number): boolean {
  const times = recentArchives(tx, now);
  if (times === undefined || times.length >= TIDY_BATCH) return false;
  tx.run(
    "INSERT INTO meta (key, value, created_at, updated_at, created_by) VALUES (?, ?, ?, ?, 'pipeline')"
    + " ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
    [ARCHIVES, JSON.stringify([...times, now]), now, now],
  );
  return true;
}
