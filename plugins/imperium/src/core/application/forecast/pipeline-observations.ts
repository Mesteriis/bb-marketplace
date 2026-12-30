import { z } from "zod";
import type { JournalFence } from "../../storage/journal-cut.ts";
import type { WaitChange } from "../../storage/pipeline-wait-events.ts";
import type { SqlReader } from "../../storage/sql-port.ts";

export type TaskObservation = { readonly taskId: string; readonly at: number; readonly kind: "submitted" | "returned" | "cancelled"; readonly nextAttemptId?: string };
type Observation = { readonly runId: string; readonly task?: TaskObservation; readonly wait?: WaitChange };
export interface ForecastJournal extends JournalFence {
  readonly visibilityKey: string;
  readonly tasks: ReadonlyMap<string, string>;
  readonly rows: readonly Observation[];
}

const ms = z.number().int().safe().nonnegative();
const Window = z.object({ reason: z.string(), since: ms, until: ms.nullable() });
const body = { runId: z.string(), before: Window.nullable(), after: Window.nullable(), gapSince: ms.optional() };
const Payload = z.union([
  z.object({ ...body, scope: z.literal("run"), kind: z.enum(["owner", "provider_limit"]), provider: z.string().optional() }),
  z.object({ ...body, scope: z.literal("card"), kind: z.enum(["owner", "seat_queue"]), cardId: z.string(), workId: z.string().optional(), round: ms }),
  z.object({ ...body, scope: z.literal("attempt"), kind: z.literal("bb_queue"), cardId: z.string(), attemptId: z.string(), round: ms }),
]);

interface Row {
  readonly at: number;
  readonly action: string;
  readonly run_id: string;
  readonly task_id: string | null;
  readonly to: string | null;
  readonly next_attempt_id: string | null;
  readonly body: string | null;
}

/** В срез попадают только закрытые формы, никаких текстов отчётов и вопросов. */
const READ = `WITH visible AS (
    SELECT e.* FROM event e JOIN json_each(?) o ON e.origin_node_id = json_extract(o.value, '$[0]')
    WHERE e.seq > ? AND e.seq <= ? AND e.origin_seq <= json_extract(o.value, '$[1]')
      AND e.source_ts <= ? AND e.received_ts <= ?
      AND e.action IN ('pipeline.wait_changed', 'task.transition', 'review.request', 'review.reject', 'task.cancel')
      AND e.result IN ('ok', 'accepted_pending')
  ), projected AS (
    SELECT e.seq, e.source_ts AS at, e.action, r.value AS run_id, NULL AS task_id, NULL AS "to", NULL AS next_attempt_id, e.payload_json AS body
    FROM visible e JOIN json_each(?) r ON r.value = json_extract(e.payload_json, '$.runId') WHERE e.action = 'pipeline.wait_changed'
    UNION ALL
    SELECT e.seq, e.source_ts, e.action, json_extract(t.value, '$[1]'), json_extract(t.value, '$[0]'),
      json_extract(e.payload_json, '$.to'), json_extract(e.payload_json, '$.new_attempt_id'), NULL
    FROM visible e JOIN json_each(e.entity_refs_json) f
    JOIN json_each(?) t ON json_extract(t.value, '$[0]') = json_extract(f.value, '$.id')
    WHERE e.action <> 'pipeline.wait_changed' AND json_extract(f.value, '$.type') = 'task'
  )
  SELECT at, action, run_id, task_id, "to", next_attempt_id, body FROM projected ORDER BY seq, task_id`;

function waitOf(row: Row, tasks: ReadonlyMap<string, string>): Observation | undefined {
  const parsed = Payload.safeParse(JSON.parse(row.body ?? "null"));
  if (!parsed.success) return undefined;
  const wait = parsed.data;
  if ("cardId" in wait && tasks.get(wait.cardId) !== row.run_id) return undefined;
  if ("workId" in wait && wait.workId !== undefined && tasks.get(wait.workId) !== row.run_id) return undefined;
  return { runId: row.run_id, wait: { ...wait, at: row.at } as WaitChange };
}

function taskOf(row: Row): Observation | undefined {
  const { task_id: taskId, at, next_attempt_id: next, run_id: runId } = row;
  if (taskId === null) return undefined;
  if (row.action === "task.cancel") return { runId, task: { taskId, at, kind: "cancelled" } };
  if (row.to === "review") return { runId, task: { taskId, at, kind: "submitted" } };
  if (row.action === "review.reject" || next !== null) return { runId, task: { taskId, at, kind: "returned", ...(next === null ? {} : { nextAttemptId: next }) } };
  return undefined;
}

function reusable(reader: SqlReader, previous: ForecastJournal, fence: JournalFence, visibilityKey: string, tasks: ReadonlyMap<string, string>): boolean {
  const { cut } = fence;
  if (previous.visibilityKey !== visibilityKey || previous.cut.seq > cut.seq || previous.cut.asOfMs > cut.asOfMs) return false;
  if (previous.cut.asOfMs < cut.asOfMs && previous.latestTs > previous.cut.asOfMs) return false;
  if (previous.anchor !== null && previous.anchor !== (previous.cut.seq === cut.seq ? fence.anchor :
    reader.get<{ id: string }>("SELECT id FROM event WHERE seq = ?", [previous.cut.seq])?.id)) return false;
  const origins = new Map(cut.origins);
  return previous.cut.origins.every(([node, last]) => (origins.get(node) ?? 0) >= last) && keepsTasks(previous.tasks, tasks);
}

function keepsTasks(previous: ReadonlyMap<string, string>, current: ReadonlyMap<string, string>): boolean {
  for (const [task, run] of previous) if (current.get(task) !== run) return false;
  return true;
}

export function readForecastJournal(reader: SqlReader, fence: JournalFence, runIds: readonly string[],
  tasks: ReadonlyMap<string, string>, previous?: ForecastJournal): ForecastJournal {
  const { cut } = fence;
  const visibilityKey = JSON.stringify(runIds);
  const prior = previous !== undefined && reusable(reader, previous, fence, visibilityKey, tasks) ? previous : undefined;
  const lower = prior?.cut.seq ?? 0;
  if (runIds.length === 0 || lower === cut.seq) return { ...fence, visibilityKey, tasks, rows: prior?.rows ?? [] };
  const rows = reader.all<Row>(READ, [JSON.stringify(cut.origins), lower, cut.seq, cut.asOfMs, cut.asOfMs, JSON.stringify(runIds), JSON.stringify([...tasks])]);
  const added = rows.flatMap(row => (row.action === "pipeline.wait_changed" ? waitOf(row, tasks) : taskOf(row)) ?? []);
  return { ...fence, visibilityKey, tasks, rows: [...prior?.rows ?? [], ...added] };
}
