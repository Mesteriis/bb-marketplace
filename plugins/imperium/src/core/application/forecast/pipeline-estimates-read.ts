import { z } from "zod";
import type { JournalFence } from "../../storage/journal-cut.ts";
import type { SqlReader } from "../../storage/sql-port.ts";
import type { ForecastEstimateVersion } from "./pipeline-view.ts";

const seconds = z.number().int().min(1).max(31_536_000);
const triple = z.tuple([seconds, seconds, seconds]).refine(([lo, mid, hi]) => lo <= mid && mid <= hi);
const Version = z.object({
  stage_key: z.string(), planTaskId: z.string(), planRound: z.number().int().positive(), role: z.string(), author: z.string().optional(),
  cards: z.array(z.object({ planPosition: z.string(), estimate: z.object({
    author: triple, verify: z.array(triple).nullable(), finish: triple.nullable(),
  }).nullable() })),
});
const Actor = z.object({ id: z.string() });

export interface EstimateSlice {
  readonly runId: string;
  readonly fence: JournalFence;
  readonly versions: readonly ForecastEstimateVersion[];
}

function reuseOf(reader: SqlReader, runId: string, fence: JournalFence, previous?: EstimateSlice): EstimateSlice | undefined {
  if (!previous || previous.runId !== runId || previous.fence.cut.seq > fence.cut.seq) return undefined;
  const old = previous.fence;
  if (old.cut.asOfMs > fence.cut.asOfMs || (old.cut.asOfMs < fence.cut.asOfMs && old.latestTs > old.cut.asOfMs)) return undefined;
  const anchor = old.cut.seq === fence.cut.seq ? fence.anchor : reader.get<{ id: string }>("SELECT id FROM event WHERE seq = ?", [old.cut.seq])?.id;
  return old.anchor === anchor ? previous : undefined;
}

function readRow(row: { payload_json: string | null; actor_json: string | null; source_ts: number }): ForecastEstimateVersion[] {
  try {
    const body = Version.safeParse(JSON.parse(row.payload_json ?? "null"));
    const actor = Actor.safeParse(JSON.parse(row.actor_json ?? "null"));
    if (!body.success || !actor.success) return [];
    const { planTaskId, planRound, stage_key: stageKey, role, author, cards } = body.data;
    const common = { planTaskId, planRound, stageKey, role: author ?? role, at: row.source_ts, actorId: actor.data.id };
    return cards.map(({ planPosition: planKey, estimate }) => ({
      ...common, planKey, author: estimate?.author ?? null, verify: estimate?.verify ?? null, finish: estimate?.finish ?? null,
    }));
  } catch {
    return [];
  }
}

/** Версии оценок только для открытой и уже разрешённой заявки. На тёплом чтении берётся хвост seq. */
export function estimateSlice(reader: SqlReader, runId: string, fence: JournalFence, previous?: EstimateSlice): EstimateSlice {
  const prior = reuseOf(reader, runId, fence, previous);
  const oldSeq = prior?.fence.cut.seq ?? 0;
  const { seq, asOfMs } = fence.cut;
  if (oldSeq === seq) return { runId, fence, versions: prior?.versions ?? [] };
  const rows = reader.all<{ payload_json: string | null; actor_json: string | null; source_ts: number }>(
    `SELECT payload_json, actor_json, source_ts FROM event
      WHERE seq > ? AND seq <= ? AND source_ts <= ? AND received_ts <= ?
        AND action = 'pipeline.plan_estimated' AND result = 'ok'
        AND CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.runId') END = ?
      ORDER BY seq DESC LIMIT 2000`, [oldSeq, seq, asOfMs, asOfMs, runId],
  );
  return { runId, fence, versions: [...prior?.versions ?? [], ...rows.reverse().flatMap(readRow)].slice(-2_000) };
}
