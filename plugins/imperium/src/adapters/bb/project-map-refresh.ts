import { executorLimit } from "../../core/application/team/team-limits.ts";
import type { Inventory } from "../../core/domain/introduction.ts";
import { planMapRefresh, unassignedMapFiles } from "../../core/domain/project-map-refresh.ts";
import { advanceMapWithoutReports, startMapRefresh } from "../../core/orchestration/pipeline/project-map-refresh.ts";
import { pipelineRunsPort } from "../../core/orchestration/pipeline/run-port.ts";
import { readCards, readRun } from "../../core/orchestration/pipeline/store.ts";
import { prepareMapRefreshContract } from "../../core/planning/project-map-refresh.ts";
import { readIntroductionOptions } from "../../core/storage/pipeline-introduction.ts";
import { occupiedPlaces, seatHolders } from "../../core/storage/pipeline-seats.ts";
import { advanceProjectMap, markStaleParts, readProjectMap } from "../../core/storage/project-map.ts";
import {
  activeMapRefreshes, cancelProjectMapRefresh, mapRefreshCurrent, mapRefreshMayRun, nextMapRefresh, runningMapRefresh, settleMapRefresh, settlePendingMapRefresh,
} from "../../core/storage/project-map-refresh.ts";
import type { SqlReader } from "../../core/storage/sql-port.ts";
import { createHostReader } from "./host-read.ts";
import type { TransportsContext } from "./imperium-start.ts";
import { introductionSource, type ProjectSource } from "./pipeline-files.ts";
import { inventoryContract } from "./project-inventory.ts";
import { observeProjectMap } from "./rpc-project-map.ts";

interface Binding { id: string; rev: number; bbProjectId: string }
function currentBinding(reader: SqlReader, projectId: string, nodeId: string, id: string): Binding | undefined {
  return reader.get<Binding>(
    `SELECT id,rev,bb_project_id AS bbProjectId FROM project_binding
     WHERE project_id=? AND node_id=? AND id=? AND state='active' AND ref_state='ok'`,
    [projectId, nodeId, id],
  );
}

const INVENTORY_MS = 12_000;
const bounded = createHostReader({ defaultTimeoutMs: INVENTORY_MS });

async function readInventory(context: TransportsContext, bbProjectId: string, sourceKey: string,
  source: ProjectSource, commit: string, signal: AbortSignal): Promise<Inventory | null | undefined> {
  const result = await bounded({ signal }, async bound => {
    if (context.stopping() || bound.aborted) return undefined;
    const client = context.bb.hosts.experimental_client({ contract: inventoryContract });
    const raw = await client.call("readProjectInventory", { path: source.path, commit }, { hostId: source.hostId, timeoutMs: INVENTORY_MS, signal: bound })
      .catch(() => undefined);
    const confirmed = await introductionSource(context.bb.sdk, bbProjectId, sourceKey, bound);
    if (confirmed == null) return confirmed;
    const reply = inventoryContract.readProjectInventory.output.safeParse(raw);
    return reply.success && reply.data.ok && reply.data.value.commit === commit ? reply.data.value : undefined;
  });
  return result.ok ? result.value : undefined;
}

function failedRun(reader: SqlReader, run: NonNullable<ReturnType<typeof readRun>>, now: number): boolean {
  return run.state === "waiting_owner" || (run.state === "running" &&
    ((run.deadline_at !== null && run.deadline_at <= now) || readCards(reader, run.campaign_id).some(card => card.wait_reason !== null)));
}

/** Хостовые чтения идут после обычного распределения мест и не держат его такт. */
export async function refreshProjectMapWork(context: TransportsContext, newId: () => string, signal: AbortSignal): Promise<void> {
  const stopped = () => context.stopping() || signal.aborted;
  if (stopped()) return;
  const { uow } = context.storage;
  const enqueued = uow.read(reader => reader.get(`SELECT 1 FROM meta WHERE key GLOB 'project-map-refresh:*'
    UNION ALL SELECT 1 FROM pipeline_run r JOIN meta m ON m.key='pipeline:map-refresh-plan:' || r.campaign_id
    WHERE r.state IN ('running','paused','waiting_owner') LIMIT 1`) !== undefined);
  if (!enqueued) return;
  const { nodeId, clock } = context;
  const stamp = () => ({ actor: "pipeline", now: clock.now() });
  const picked = uow.run(tx => {
    const by = stamp();
    const occupied = new Set(seatHolders(tx, "", "author").map(attempt => attempt.runId));
    let orphanWorking = false;
    for (const { id } of tx.all<{ id: string }>(`SELECT r.campaign_id AS id FROM pipeline_run r
      JOIN meta m ON m.key='pipeline:map-refresh-plan:' || r.campaign_id
      WHERE r.state IN ('running','paused','waiting_owner')`)) {
      if (mapRefreshMayRun(tx, id)) continue;
      if (occupied.has(id)) orphanWorking = true;
      else pipelineRunsPort.stop(tx, id, by);
    }
    for (const { projectId, runId } of activeMapRefreshes(tx)) {
      const run = readRun(tx, runId);
      const bindingId = readIntroductionOptions(tx, runId)?.bindingId;
      if (run === undefined || run.state === "stopped" || run.state === "done") settleMapRefresh(tx, projectId, runId, false, by);
      else if (!occupied.has(runId)) {
        if (bindingId === undefined || currentBinding(tx, projectId, nodeId, bindingId) === undefined || readProjectMap(tx, projectId) === undefined) {
          pipelineRunsPort.stop(tx, runId, by);
          cancelProjectMapRefresh(tx, projectId);
        } else if (failedRun(tx, run, by.now)) {
          pipelineRunsPort.stop(tx, runId, by);
          settleMapRefresh(tx, projectId, runId, true, by);
        }
      }
    }
    const job = nextMapRefresh(tx, by.now);
    if (orphanWorking || job === undefined || occupiedPlaces(tx) >= executorLimit(tx)) return undefined;
    const map = readProjectMap(tx, job.projectId);
    const binding = map?.bindingId == null ? undefined : currentBinding(tx, job.projectId, nodeId, map.bindingId);
    if (map?.sourceKey == null || binding === undefined) {
      cancelProjectMapRefresh(tx, job.projectId);
      return undefined;
    }
    return { job, map, binding, sourceKey: map.sourceKey };
  });
  if (!picked.ok || picked.value === undefined) return;
  const { job, map, binding, sourceKey } = picked.value;

  const failed = () => {
    if (!stopped()) uow.run(tx => settlePendingMapRefresh(tx, job, true, stamp()));
  };
  try {
    const changes = await observeProjectMap(context, { bbProjectId: binding.bbProjectId, commit: map.commit, sourceKey }, stopped, signal);
    const inventory = changes == null || changes.head === map.commit || changes.changedPaths?.length === 0 || stopped()
      ? undefined : await readInventory(context, binding.bbProjectId, sourceKey, changes.source, changes.head, signal);
    if (stopped()) return;

    const written = uow.run(tx => {
      if (!mapRefreshCurrent(tx, job)) return false;
      const current = readProjectMap(tx, job.projectId);
      const bound = current?.bindingId == null ? undefined : currentBinding(tx, job.projectId, nodeId, current.bindingId);
      const by = stamp();
      if (current === undefined || bound === undefined) {
        cancelProjectMapRefresh(tx, job.projectId);
        return false;
      }
      if (current.commit !== map.commit || current.createdAt !== map.createdAt || current.sourceKey !== sourceKey
          || bound.id !== binding.id || bound.rev !== binding.rev) return false;
      if (changes === null || inventory === null) {
        cancelProjectMapRefresh(tx, job.projectId);
        return false;
      }
      if (changes !== undefined && changes.head === map.commit) {
        markStaleParts(tx, job.projectId, changes.head, []);
        settlePendingMapRefresh(tx, job, false, by);
        return false;
      }
      if (changes?.changedPaths?.length === 0) {
        advanceProjectMap(tx, job.projectId, changes.head, current.map, unassignedMapFiles(current.map.unread));
        settlePendingMapRefresh(tx, job, false, by);
        return false;
      }
      if (changes === undefined || inventory === undefined) {
        settlePendingMapRefresh(tx, job, true, by);
        return false;
      }
      const plan = planMapRefresh(current.map, inventory, changes.changedPaths);
      if (plan.selected.length === 0) {
        advanceMapWithoutReports(tx, job.projectId, changes.head, current, plan);
        settlePendingMapRefresh(tx, job, false, by);
        return false;
      }
      if (runningMapRefresh(tx) || occupiedPlaces(tx) >= executorLimit(tx)) return false;
      startMapRefresh(tx, { by, job, inventory, bindingId: binding.id, sourceKey,
        work: { ...plan, base: map.commit, createdAt: map.createdAt } },
      runId => prepareMapRefreshContract(tx, runId, { nodeId, now: by.now, newId }));
      return true;
    });
    if (!written.ok) failed();
  } catch (error) {
    failed();
    throw error;
  }
}
