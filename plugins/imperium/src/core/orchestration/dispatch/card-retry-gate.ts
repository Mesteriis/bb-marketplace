import { queueStop } from "../pipeline/requeue.ts";
import { turnOver } from "../stop/previous.ts";
import type { ThreadSnapshot } from "../../ports/threads.ts";
import { priorLaunchKey } from "../../storage/uncertain-card-launch.ts";
import type { AbortSignalLike } from "../../ports/errors.ts";
import { SPAWN_DEFERRED, SPAWN_RETRY_BLOCKED, SPAWN_RECHECK } from "../../ports/threads.ts";
import type { OutboxRow } from "../../storage/outbox.ts";
import type { SqlReader } from "../../storage/sql-port.ts";
import type { Tx } from "../../storage/unit-of-work.ts";
import { CARD_DECISION_LIMIT_MS, conflictingThreadOwner } from "./card-launch.ts";
import { eventCandidateIds } from "./duplicate-guard.ts";
import { metaGet } from "./meta-marks.ts";
import { intentOf, metadataMismatch, readDispatch, type DispatchRow } from "./registry.ts";
import type { ReconcileDeps } from "./reconcile.ts";
import { countReadFailure, noteReadSuccess, type FailureDeps } from "./read-failures.ts";

export function retrySource(reader: SqlReader, attempt: string): string | undefined {
  return metaGet(reader, priorLaunchKey(attempt)) ?? reader.get<{ id: string }>(`
    SELECT d.dispatch_id AS id FROM execution_attempt a JOIN execution_attempt p ON p.task_id = a.task_id AND p.attempt_no < a.attempt_no
    JOIN remote_dispatch d ON d.attempt_id = p.id AND d.side = 'executor'
    WHERE a.id = ? AND (d.state = 'unknown' OR (d.state = 'bound' AND EXISTS (
      SELECT 1 FROM event e JOIN json_each(e.entity_refs_json) ref
      WHERE e.correlation_id = d.correlation_id AND e.action = 'dispatch.unknown'
        AND json_extract(ref.value,'$.type') = 'remote_dispatch' AND json_extract(ref.value,'$.id') = d.dispatch_id
    ))) AND EXISTS (SELECT 1 FROM pipeline_card WHERE task_id = a.task_id) ORDER BY p.attempt_no DESC LIMIT 1`, [attempt])?.id;
}

function priorDispatches(reader: SqlReader, attempt: string, reuse: string | undefined) {
  return reuse !== undefined ? [reuse] : reader.all<{ id: string }>(`
    SELECT d.dispatch_id AS id FROM execution_attempt a JOIN execution_attempt p ON p.task_id = a.task_id AND p.attempt_no < a.attempt_no
    JOIN remote_dispatch d ON d.attempt_id = p.id AND d.side = 'executor'
    WHERE a.id = ? AND d.state NOT IN ('registered', 'rejected') ORDER BY p.attempt_no, d.dispatch_id`, [attempt]).map(row => row.id);
}

function retryFacts(reader: SqlReader, row: DispatchRow, nodeId: string) {
  const attempt = reader.get<{ rev: number; thread: string | null; state: string }>(
    "SELECT rev, thread_id AS thread, execution_state AS state FROM execution_attempt WHERE id = ?", [row.attempt_id]);
  const stopped = attempt?.state === "stopped" ? attempt.thread ?? row.thread_id : null;
  const ids = new Set([attempt?.thread, row.thread_id, ...eventCandidateIds(reader, row, nodeId)]
    .filter((id): id is string => id != null));
  const acceptedStops = new Set(reader.all<{ thread: string }>(`
    SELECT json_extract(payload_json, '$.threadId') AS thread FROM outbox
    WHERE kind = 'thread.stop' AND state = 'done' AND (dedupe_key = ? OR dedupe_key GLOB ?)`,
    [`watch.stop:${row.attempt_id}`, `watch.stop:${row.attempt_id}:*`]).map(stop => stop.thread));
  return { row, rev: attempt?.rev, stopped, ids, acceptedStops };
}

type ProjectReading = Required<Pick<ReconcileDeps, "threads" | "projectAbsence">>;
type Verdict = (tx: Tx) => string | undefined;

/** Повтор получает право на выдачу только в транзакции взятия outbox, после свежего полного чтения. */
export function cardRetryGate(deps: FailureDeps & Pick<ReconcileDeps, "pluginId">,
  readProject: (projectId: string, signal: AbortSignalLike, budgetMs: number) => ProjectReading, eventReadRevision: () => number = () => 0) {
  return (intent: OutboxRow): ((signal: AbortSignalLike) => Promise<Verdict>) | undefined => {
    const meta = (intent.payload as { metadata?: { attemptId?: string; dispatchId?: string }; projectId?: string } | undefined);
    const attempt = meta?.metadata?.attemptId;
    if (attempt === undefined) return undefined;
    const dispatchId = meta?.metadata?.dispatchId;
    const previous = deps.uow.read(rd => retrySource(rd, attempt));
    // Прежняя схема повтора запуска вне карточки использует то же намерение.
    const reuse = previous === undefined && intent.attempts > 0 && dispatchId !== undefined
      && intent.dedupeKey === `dispatch:spawn:${dispatchId}`
      && deps.uow.read(rd => metaGet(rd, `dispatch_retried:${dispatchId}`) !== undefined) ? dispatchId : undefined;
    const source = reuse ?? previous;
    if (source === undefined) return undefined;
    const snapshot = (reader: SqlReader) => priorDispatches(reader, attempt, reuse).flatMap(id => {
      const row = readDispatch(reader, id);
      return row === undefined ? [] : [retryFacts(reader, row, deps.nodeId)];
    });
    return async (signal) => {
      const seenEvents = eventReadRevision();
      const before = deps.uow.read(snapshot);
      const projectId = meta?.projectId ?? deps.uow.read(rd => intentOf(rd, source).projectId);
      if (projectId === undefined || before.length === 0) return () => SPAWN_RETRY_BLOCKED;
      const deadline = deps.clock.now() + CARD_DECISION_LIMIT_MS;
      const remaining = () => Math.min(CARD_DECISION_LIMIT_MS, deadline - deps.clock.now());
      const relevant = new Map(before.map(fact => [fact.row.dispatch_id, fact]));
      const active = new Map<string, { row: DispatchRow; ours: boolean }>();
      const gone = new Set<string>();
      const quiet = new Map<string, DispatchRow>();
      const observe = (thread: ThreadSnapshot, fact: ReturnType<typeof retryFacts>) => {
        if (thread.deletedAt !== null || (thread.archivedAt !== null && turnOver(thread.status))) gone.add(thread.id);
        else if (turnOver(thread.status) && (thread.id === fact.stopped || fact.acceptedStops.has(thread.id))) quiet.set(thread.id, fact.row);
        // Останавливается только архивированный тред с целыми метаданными этого пуска; остальное решает владелец.
        else active.set(thread.id, { row: fact.row, ours: thread.archivedAt !== null
          && thread.projectId === projectId && metadataMismatch(thread.imperium, fact.row) === null });
      };
      const load = async () => {
        if (remaining() <= 0) return undefined;
        const reading = readProject(projectId, signal, remaining());
        const proof = await reading.projectAbsence();
        if (!proof.ok || remaining() <= 0) return undefined;
        const listed = await reading.threads.listThreads({ projectId, originPluginId: deps.pluginId, includeHidden: true });
        if (!listed.ok) return undefined;
        for (const thread of listed.value) {
          const info = thread.imperium;
          const id = info.state === "dispatch" ? info.value.dispatchId
            : info.state === "invalid" && typeof info.raw === "object" && info.raw !== null
              ? (info.raw as { dispatchId?: string }).dispatchId : undefined;
          const fact = id === undefined ? undefined : relevant.get(id);
          if (fact) observe(thread, fact);
        }
        return { reading, ...proof.value };
      };
      const unreadable = () => {
        if (!signal.aborted) countReadFailure(deps, source, { code: "project_list_incomplete", scope: "retry" });
        return () => SPAWN_RECHECK;
      };
      const first = await load();
      if (!first) return unreadable();
      let complete = first.canRetry;
      if (!complete && active.size === 0) {
        const second = await load();
        if (!second || (!second.canRetry && (first.fingerprint === undefined || second.fingerprint !== first.fingerprint))) return unreadable();
        complete = true;
      }
      if (active.size === 0) for (const fact of before) {
        for (const id of fact.ids) {
          if (gone.has(id) || quiet.has(id)) continue;
          const timeoutMs = Math.min(20_000, remaining());
          if (timeoutMs <= 0) return unreadable();
          const seen = await first.reading.threads.getThread({ threadId: id }, { signal, timeoutMs });
          if (seen.ok) observe(seen.value, fact);
          else {
            if (seen.error.reason !== "thread_not_found" || signal.aborted || remaining() <= 0) return unreadable();
            const archived = await first.reading.threads.listThreads({ threadIds: [id], archived: true, includeHidden: true },
              { signal, timeoutMs: Math.min(20_000, remaining()) });
            if (!archived.ok) return unreadable();
            const thread = archived.value.find(thread => thread.id === id);
            if (thread === undefined) gone.add(id);
            else observe(thread, fact);
          }
        }
      }
      if (signal.aborted) return () => SPAWN_RECHECK;
      if (remaining() <= 0 || seenEvents !== eventReadRevision()) return unreadable();
      if (complete && !noteReadSuccess(deps, source, "retry").ok) return () => SPAWN_RECHECK;
      return tx => {
        if (seenEvents !== eventReadRevision()) return SPAWN_RECHECK;
        const after = snapshot(tx);
        if (after.length !== before.length || (reuse === undefined && retrySource(tx, attempt) !== source)) return SPAWN_RECHECK;
        let blocked = false;
        for (const [thread, { row, ours }] of active) {
          if (conflictingThreadOwner(tx, deps, row, thread) || !ours) blocked = true;
          else queueStop(tx, { attempt: row.attempt_id, node: deps.nodeId, thread }, deps.clock.now());
        }
        if (!blocked && active.size !== 0) return SPAWN_RECHECK;
        for (const [thread, row] of quiet) {
          if (conflictingThreadOwner(tx, deps, row, thread)) blocked = true;
        }
        if (blocked || after.some(fact => [...fact.ids].some(id => !gone.has(id)
          && !(quiet.has(id) && (id === fact.stopped || fact.acceptedStops.has(id)))))) return SPAWN_RETRY_BLOCKED;
        if (after.some((fact, i) => fact.row.dispatch_id !== before[i]?.row.dispatch_id
          || fact.row.rev !== before[i]?.row.rev || fact.rev !== before[i]?.rev)) return SPAWN_RECHECK;
        if (reuse !== undefined) return after[0]?.row.state === "spawning" && metaGet(tx, `dispatch_retried:${source}`) !== undefined
          ? undefined : SPAWN_DEFERRED;
        const current = tx.get(`SELECT 1 FROM execution_attempt a JOIN task t ON t.current_attempt_id = a.id
          JOIN remote_dispatch d ON d.attempt_id = a.id AND d.side = 'executor'
          WHERE a.id = ? AND a.execution_state = 'dispatching' AND a.thread_id IS NULL AND d.thread_id IS NULL AND d.state = 'spawning'`, [attempt]);
        return current === undefined ? SPAWN_DEFERRED : undefined;
      };
    };
  };
}
