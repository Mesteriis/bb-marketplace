import type { AbortSignalLike } from "../../core/ports/errors.ts";
import type { SqlReader } from "../../core/storage/sql-port.ts";
import { refusal } from "../../core/orchestration/dispatch/registry.ts";
import type { ReconcileDeps } from "../../core/orchestration/dispatch/reconcile.ts";
import { listProjectCandidates, type ThreadsSdk } from "./threads.ts";

export function projectReading(threads: ThreadsSdk, deps: Pick<ReconcileDeps, "threads" | "pluginId">, projectId: string,
  controls: ReadonlySet<string>, known: ReadonlySet<string>, signal: AbortSignalLike, probe?: string, budgetMs?: number): Required<Pick<ReconcileDeps, "threads" | "projectAbsence">> {
  let snapshot: ReturnType<typeof listProjectCandidates> | undefined;
  const load = () => snapshot ??= listProjectCandidates({ threads }, deps.pluginId, projectId, controls, known, signal, probe, budgetMs);
  return {
    threads: {
      ...deps.threads,
      async listThreads(filter, options) {
        if (filter.projectId !== projectId || filter.originPluginId !== deps.pluginId || filter.threadIds !== undefined || filter.hostId !== undefined) {
          return deps.threads.listThreads(filter, options);
        }
        const result = await load();
        return result.ok ? { ok: true, value: result.value.threads } : result;
      },
    },
    async projectAbsence() {
      const result = await load();
      if (!result.ok || result.value.incomplete) {
        return refusal("host_read_failed", result.ok ? "project_list_incomplete" : result.error.code);
      }
      const { canRetry, fingerprint } = result.value;
      return { ok: true, value: { canRetry, ...(fingerprint === undefined ? {} : { fingerprint }) } };
    },
  };
}

export function projectControls(rd: SqlReader, projectId: string) {
  const dispatches = rd.all<{ thread: string | null; main: string | null; parent: string | null }>(`
    SELECT d.thread_id AS thread, r.main_thread AS main, json_extract(o.payload_json,'$.parentThreadId') AS parent
    FROM outbox o JOIN remote_dispatch d ON o.dedupe_key = 'dispatch:spawn:' || d.dispatch_id
    JOIN execution_attempt a ON a.id = d.attempt_id JOIN task t ON t.id = a.task_id
    LEFT JOIN pipeline_run r ON r.campaign_id = t.campaign_id
    WHERE o.kind = 'thread.spawn' AND json_extract(o.payload_json,'$.projectId') = ?
      AND d.state IN ('bound','unknown','spawning','terminal')`, [projectId]);
  const bound = rd.all<{ id: string }>(`
    SELECT a.thread_id AS id FROM execution_attempt a JOIN task t ON t.id = a.task_id
    JOIN campaign c ON c.id = t.campaign_id JOIN project_binding b ON b.project_id = c.project_id
    WHERE b.bb_project_id = ? AND a.thread_id IS NOT NULL AND a.thread_node_id = b.node_id
    UNION SELECT r.main_thread FROM pipeline_run r JOIN campaign c ON c.id = r.campaign_id
    JOIN project_binding b ON b.project_id = c.project_id WHERE b.bb_project_id = ? AND r.main_thread IS NOT NULL`, [projectId, projectId]);
  const controls = new Set([...dispatches.flatMap(row => [row.thread, row.main].filter(id => id !== null)), ...bound.map(row => row.id)]);
  return { controls, probe: dispatches.find(row => row.parent !== null)?.parent ?? undefined };
}

const eventReadFailures = new WeakMap<ThreadsSdk, number>();

export const eventReadRevision = (sdk: ThreadsSdk): number => eventReadFailures.get(sdk) ?? 0;
export const noteEventReadFailure = (sdk: ThreadsSdk): void => { eventReadFailures.set(sdk, eventReadRevision(sdk) + 1); };
