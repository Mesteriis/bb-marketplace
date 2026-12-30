import { z } from "zod";
import { UsageInteger, UsageSnapshotSchema, type UsageSnapshot } from "../domain/thread-usage.ts";
import type { SqlReader } from "./sql-port.ts";

export const MAIN_USAGE_PREFIX = "pipeline:usage:main:";
export const attemptKey = (id: string) => `usage:v1:${id}`;
const mainPrefix = (id: string) => `${MAIN_USAGE_PREFIX}${id}:`;
export const mainKey = (id: string, thread: string) => mainPrefix(id) + thread;

const Stored = z.object({
  v: z.literal(1), snapshot: UsageSnapshotSchema.nullable(), unavailable: z.boolean(),
  promptBytes: UsageInteger.nullable(), round: UsageInteger.nullable(), archivedThrough: UsageInteger.nullable().optional(),
});
export type StoredUsage = z.output<typeof Stored>;
export const EMPTY_USAGE_RECORD: StoredUsage = { v: 1, snapshot: null, unavailable: false, promptBytes: null, round: null };

export function decodeUsage(json: string | null, threadId: string | null): StoredUsage | undefined {
  if (json === null) return undefined;
  try {
    const value = Stored.parse(JSON.parse(json));
    return value.snapshot === null || value.snapshot.threadId === threadId ? value : undefined;
  } catch {
    return undefined;
  }
}

interface AttemptRow {
  bundleId: string | null;
  inlineItems: number | null;
  referenceItems: number | null;
  inlineBytes: number | null;
  usage: string | null;
}

function readAttemptRow(reader: SqlReader, id: string): AttemptRow | undefined {
  return reader.get<AttemptRow>(
    `SELECT bundle_id AS bundleId, items_inline AS inlineItems, items_by_ref AS referenceItems, bytes_inline AS inlineBytes, usage_json AS usage
     FROM context_measure WHERE id = ? AND attempt_id = ?`, [attemptKey(id), id],
  );
}

export function readAttemptUsage(reader: SqlReader, id: string, threadId: string | null) {
  const row = readAttemptRow(reader, id);
  if (row === undefined) return undefined;
  const { usage, ...packet } = row;
  const saved = decodeUsage(usage, threadId);
  return saved === undefined ? undefined : { ...packet, ...saved };
}

export function readMainUsage(reader: SqlReader, campaignId: string): StoredUsage[] {
  const prefix = mainPrefix(campaignId);
  const through = reader.get<{ ended_at: number | null }>("SELECT ended_at FROM pipeline_run WHERE campaign_id = ?", [campaignId])?.ended_at ?? null;
  return reader.all<{ key: string; value: string }>(
    "SELECT key,value FROM meta WHERE substr(key,1,?) = ? ORDER BY key", [prefix.length, prefix],
  ).flatMap(({ key, value }) => {
    const stored = decodeUsage(value, key.slice(prefix.length));
    return stored === undefined ? [] : [{ ...stored, snapshot: usageAtClose(stored.snapshot, through) }];
  });
}

export interface UsageFact {
  readonly round: number | null;
  readonly snapshot: UsageSnapshot | null;
  readonly unavailable: boolean;
  readonly shared: boolean;
}

export interface UsageFacts {
  readonly attempts: ReadonlyMap<string, UsageFact>;
  readonly mains: readonly (UsageFact & { readonly threadId: string })[];
}

interface UsageRow {
  id: string;
  threadId: string | null;
  json: string | null;
  shared: 0 | 1;
  main: 0 | 1;
}

/** Только факты разрешённой заявки. При двойной привязке наружу выходит один признак, без чужих идентификаторов. */
export function readUsageFacts(reader: SqlReader, campaignId: string, closedAt: number | null): UsageFacts {
  const prefix = mainPrefix(campaignId);
  const rows = reader.all<UsageRow>(`
    SELECT a.id, a.thread_id AS threadId, m.usage_json AS json,
      EXISTS(SELECT 1 FROM execution_attempt other
        WHERE other.thread_node_id = a.thread_node_id AND other.thread_id = a.thread_id AND other.id <> a.id)
      OR EXISTS(SELECT 1 FROM pipeline_run r WHERE r.main_thread = a.thread_id) AS shared,
      0 AS main
    FROM pipeline_card c JOIN execution_attempt a ON a.task_id = c.task_id
    LEFT JOIN context_measure m ON m.id = 'usage:v1:' || a.id AND m.attempt_id = a.id
    WHERE c.campaign_id = ?
    UNION ALL
    SELECT key, substr(key, ?), value, 0, 1 FROM meta WHERE substr(key,1,?) = ?
    ORDER BY 1`, [campaignId, prefix.length + 1, prefix.length, prefix]);
  const attempts = new Map<string, UsageFact>();
  const mains: (UsageFact & { threadId: string })[] = [];
  for (const row of rows) {
    const saved = decodeUsage(row.json, row.threadId) ?? EMPTY_USAGE_RECORD;
    if (row.main && row.threadId !== null) {
      mains.push({ ...saved, threadId: row.threadId, snapshot: usageAtClose(saved.snapshot, closedAt), shared: false });
    } else {
      attempts.set(row.id, { ...saved, snapshot: usageAtClose(saved.snapshot, closedAt), shared: row.shared === 1 });
    }
  }
  return { attempts, mains };
}

/** Срез уже сохранённого снимка, пока журнал дочитывается заново с верхней границей времени. */
export function usageAtClose(snapshot: UsageSnapshot | null, through: number | null): UsageSnapshot | null {
  if (snapshot === null || through === null || (snapshot.at ?? 0) <= through) return snapshot;
  const within = <T extends { at: number }>(reading: T | null): T | null =>
    reading !== null && reading.at <= through ? reading : null;
  return {
    ...snapshot, cursor: 0, at: null, active: null, boundary: null,
    tokens: within(snapshot.tokens), window: within(snapshot.window), model: within(snapshot.model),
    turns: snapshot.turns.filter(({ at }) => at <= through), gaps: ["missing"],
  };
}
