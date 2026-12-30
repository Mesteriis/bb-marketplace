// ADR-0015 §2.2, §3.1. Все чтения одного снимка выполняются в одной Tx.
// Это внутренние данные ядра. Состав разрешённых задач задаёт вызывающий
// после проверки области. Проекция payload и слияние потоков здесь не выполняются.
import type { EventConfidence } from "../../domain/index.ts";
import type { Tx } from "../../storage/unit-of-work.ts";

import { position, type JournalCut } from "../../storage/journal-cut.ts";
export { captureJournalCut } from "../../storage/journal-cut.ts";

interface JournalRow {
  id: string;
  seq: number;
  origin_node_id: string;
  origin_seq: number;
  source_ts: number;
  received_ts: number;
  confidence: EventConfidence;
  action: string;
  result: string;
  reason: string | null;
  entity_refs_json: string | null;
  payload_json: string | null;
}

function bounds(cut: JournalCut) {
  const seen = new Set<string>();
  for (const [origin, last] of cut.origins) {
    if (!origin || seen.has(origin)) throw new RangeError("Пустой или повторный источник журнала");
    seen.add(origin);
    position(last);
  }
  return [JSON.stringify(cut.origins), position(cut.seq), position(cut.asOfMs), cut.asOfMs];
}

const visible = `JOIN json_each(?) AS o ON e.origin_node_id = json_extract(o.value, '$[0]')
  WHERE e.origin_seq <= json_extract(o.value, '$[1]')
    AND e.seq <= ? AND e.source_ts <= ? AND e.received_ts <= ?`;

/** Сырые потоки с создания. Разрывы, повторы ходов и противоречия часов нужны Rust для проверки покрытия. */
// Вызывающий доказывает доступ ко всей регистрации в этой же Tx. Одна
// ссылка на задачу не даёт прав на прочие ссылки, причину или payload.
export function readJournal(tx: Tx, cut: JournalCut, allowedSeqs: ReadonlySet<number>): JournalRow[] {
  const permitted = Array.from(allowedSeqs, position);
  if (permitted.length === 0) return [];
  return tx.all<JournalRow>(
    `SELECT e.id, e.seq, e.origin_node_id, e.origin_seq, e.source_ts, e.received_ts,
            e.confidence, e.action, e.result, e.reason, e.entity_refs_json, e.payload_json
     FROM event AS e
     JOIN json_each(?) AS allowed ON e.seq = allowed.value
     ${visible}
     ORDER BY e.origin_node_id COLLATE BINARY, e.origin_seq`, [JSON.stringify(permitted), ...bounds(cut)],
  );
}

interface Stage {
  readonly project: string;
  readonly stage: string;
  readonly round: number;
}

// Индекс наблюдений из доверенной проекции того же снимка, без длительностей.
// seq указывает на регистрацию в event. id наблюдения может отличаться от event.id.
interface Observation extends Stage {
  readonly task: string;
  readonly id: string;
  readonly seq: number;
}

interface Cursor {
  id: string;
  received_ts: number;
}

function historyPage(tx: Tx, params: readonly (number | string)[], cursor: Cursor | undefined, limit: number) {
  return tx.all<Cursor & { seq: number; registrations: number }>(
    `WITH candidates AS (
       SELECT json_extract(value, '$[0]') AS id, json_extract(value, '$[1]') AS seq FROM json_each(?)
     ), observations AS (
       SELECT c.id, MAX(e.received_ts) AS received_ts, MAX(e.seq) AS seq, COUNT(DISTINCT e.seq) AS registrations
       FROM candidates c JOIN event e ON e.seq = c.seq
       ${visible}
       GROUP BY c.id
     )
     SELECT id, received_ts, seq, registrations FROM observations
     WHERE (? IS NULL OR (received_ts, id COLLATE BINARY) < (?, ?))
     ORDER BY received_ts DESC, id COLLATE BINARY DESC LIMIT ?`,
    [...params, cursor?.received_ts ?? null, cursor?.received_ts ?? null, cursor?.id ?? null, limit],
  );
}

function registrations(scope: Stage & { tasks: ReadonlySet<string> }, rows: readonly Observation[]) {
  const candidates = [];
  for (const row of rows) {
    if (!scope.tasks.has(row.task) || row.project !== scope.project) continue;
    if (row.stage !== scope.stage || row.round !== scope.round) continue;
    if (!row.id) throw new RangeError("Пустой идентификатор наблюдения");
    candidates.push([row.id, position(row.seq)]);
  }
  return JSON.stringify(candidates);
}

type HistoryScope = Stage & { tasks: ReadonlySet<string> };
type Registration = Cursor & { seq: number };

/** Обойти в той же Tx до выхода из единицы работы. Курсор не зависит от правок выданной страницы. */
export function* historyPages(
  tx: Tx, cut: JournalCut, scope: HistoryScope, rows: readonly Observation[], pageSize: number,
): Generator<Registration[], void> {
  if (!Number.isSafeInteger(pageSize) || pageSize < 1) throw new RangeError("Недопустимый размер страницы");
  const params = [registrations(scope, rows), ...bounds(cut)];
  let cursor: Cursor | undefined;
  let remaining = 2000;
  while (remaining > 0) {
    const limit = Math.min(pageSize, remaining);
    const page = historyPage(tx, params, cursor, limit);
    const last = page.at(-1);
    if (!last) return;
    cursor = { id: last.id, received_ts: last.received_ts };
    remaining -= page.length;
    yield page.map(({ id, received_ts, seq, registrations }) => {
      if (registrations !== 1) throw new RangeError("Конфликт регистраций наблюдения");
      return { id, received_ts, seq };
    });
    if (page.length < limit) return;
  }
}

/** Окно до классификации Rust. Ни тип, ни размер, ни исход не влияют на отбор. */
export function readHistoryWindow(tx: Tx, cut: JournalCut, scope: HistoryScope, rows: readonly Observation[]) {
  return [...historyPages(tx, cut, scope, rows, 256)].flat();
}
