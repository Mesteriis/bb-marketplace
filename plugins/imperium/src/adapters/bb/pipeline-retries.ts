// Ревью hot2 и hot3: после отказа host дальше некому двигать дело — выдача очереди и сверка идут по командам и событиям.
// Такт конвейера будит выдачу в срок повтора, а напоминание с неизвестным исходом отдаёт сверке: дошло ли, решают события
// треда. Паузы и предел — политики ядра; каждая попытка записи будится один раз, поэтому холостого цикла нет.
import { hasArchiveSlot, TIDY_PREDICATE, TIDY_RANGE } from "../../core/storage/tidy-intent.ts";
import type { SqlReader } from "../../core/storage/sql-port.ts";

/** Записи надзора и конвейера, чей срок повтора настал. */
const DUE = "SELECT id, attempts FROM outbox WHERE state = 'pending' AND attempts > 0 AND next_at <= ? AND (" +
  "(dedupe_key >= 'watch.' AND dedupe_key < 'watch/') OR (dedupe_key >= 'main:quiet:' AND dedupe_key < 'main:quiet;'))";
/** Напоминания, чья доставка неизвестна. */
const LOST = "SELECT id, attempts FROM outbox WHERE state = 'unknown' AND kind = 'thread.send' AND dedupe_key >= 'watch.remind:' AND dedupe_key < 'watch.remind;'";

const DUE_TIDY = `SELECT id, attempts FROM outbox WHERE state = 'pending' AND (next_at IS NULL OR next_at <= ?)
  AND ${TIDY_PREDICATE} ORDER BY COALESCE(next_at, 0), id LIMIT 1`;

type Row = { readonly id: string; readonly attempts: number };

/** Есть ли среди записей такая, чью нынешнюю попытку ещё не видели. */
function unseen(): (rows: readonly Row[]) => boolean {
  const seen = new Map<string, number>();
  return (rows) => {
    const fresh = rows.filter((row) => seen.get(row.id) !== row.attempts);
    for (const row of fresh) seen.set(row.id, row.attempts);
    return fresh.length > 0;
  };
}

export function retryWaker(read: <T>(work: (reader: SqlReader) => T) => T, now: () => number, wake: () => void, recheck: () => void): () => void {
  const due = unseen();
  const lost = unseen();
  let previousTidy: Row | undefined;
  return () => {
    if (lost(read((reader) => reader.all<Row>(LOST)))) recheck();
    const at = now();
    const tidy = read((reader) => hasArchiveSlot(reader, at) ? reader.get<Row>(DUE_TIDY, [at, ...TIDY_RANGE]) : undefined);
    const freshTidy = tidy !== undefined && (tidy.id !== previousTidy?.id || tidy.attempts !== previousTidy.attempts);
    previousTidy = tidy;
    if (due(read((reader) => reader.all<Row>(DUE, [at]))) || freshTidy) wake();
  };
}
