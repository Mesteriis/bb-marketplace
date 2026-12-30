import type { SqlReader } from "./sql-port.ts";

export interface JournalCut {
  readonly asOfMs: number;
  readonly seq: number;
  readonly origins: readonly (readonly [string, number])[];
}

export function position(n: number) {
  if (!Number.isSafeInteger(n) || n < 0) throw new RangeError("Недопустимая граница журнала");
  return n;
}

/** Глобальные позиции только для внутреннего воспроизведения. Не выдавать как список доступных источников. */
export function captureJournalCut(reader: SqlReader, asOfMs: number): JournalCut {
  return captureJournalFence(reader, asOfMs).cut;
}

export interface JournalFence {
  readonly cut: JournalCut;
  readonly latestTs: number;
  readonly anchor: string | null;
}

type Top = { seq: number; id: string };

function continues(reader: SqlReader, top: Top, previous: JournalFence | undefined): previous is JournalFence {
  if (previous === undefined || previous.anchor === null || previous.cut.seq > top.seq) return false;
  return previous.anchor === (previous.cut.seq === top.seq ? top.id :
    reader.get<{ id: string }>("SELECT id FROM event WHERE seq = ?", [previous.cut.seq])?.id);
}

/** Курсор продвигают только новые seq. После замены журнала прежнюю границу не переиспользуем. */
export function captureJournalFence(reader: SqlReader, time: number, previous?: JournalFence): JournalFence {
  const asOfMs = position(time);
  const top = reader.get<Top>("SELECT seq, id FROM event ORDER BY seq DESC LIMIT 1");
  if (top === undefined) return { cut: { asOfMs, seq: 0, origins: [] }, latestTs: 0, anchor: null };
  const old = continues(reader, top, previous) ? previous : undefined;
  if (old?.cut.seq === top.seq) return { ...old, cut: { ...old.cut, asOfMs } };
  const sources = reader.all<{ origin_node_id: string; last: number; latest: number }>(
    `SELECT origin_node_id, MAX(origin_seq) AS last, MAX(MAX(source_ts, received_ts)) AS latest FROM event
     WHERE seq > ? AND seq <= ? GROUP BY origin_node_id ORDER BY origin_node_id COLLATE BINARY`, [old?.cut.seq ?? 0, top.seq],
  );
  const origins = new Map(old?.cut.origins);
  let latestTs = old?.latestTs ?? 0;
  for (const row of sources) {
    origins.set(row.origin_node_id, position(row.last));
    latestTs = Math.max(latestTs, row.latest);
  }
  return { cut: { asOfMs, seq: position(top.seq), origins: [...origins].sort(([a], [b]) => a < b ? -1 : a === b ? 0 : 1) },
    latestTs, anchor: top.id };
}
