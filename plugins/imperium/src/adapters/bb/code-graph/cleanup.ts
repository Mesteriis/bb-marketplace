import { dueGraphSourceChecks, reserveGraphSourceCheck, settleGraphSourceCheck,
  type GraphJob, type GraphSourceCheck } from "../../../core/storage/code-graph.ts";
import { dueHostGraphCleanups, queueHostGraphCleanups, settleHostGraphCleanup, type HostGraphCleanup } from "../../../core/storage/code-graph-cleanup.ts";
import { graphProjectSource, projectSourceKey } from "../pipeline-files.ts";
import { createHostsAdapter } from "../hosts.ts";
import type { TransportsContext } from "../imperium-start.ts";
import { codeGraphContract } from "./index.ts";

export function machineGraphCleanup({ bb, clock, nodeId, storage: { uow } }: TransportsContext, signal: AbortSignal) {
  const hosts = createHostsAdapter(bb.sdk);
  const active = new Set<string>();

  async function forget(job: HostGraphCleanup): Promise<void> {
    let removed = false;
    try {
      const client = bb.hosts.experimental_client({ contract: codeGraphContract });
      const reply = await client.call("codeGraphForget", { projectId: job.projectId },
        { hostId: job.hostId, timeoutMs: 125_000, signal });
      removed = reply.ok;
    } catch {
      // Недоступная машина остаётся в очереди до следующей попытки.
    }
    if (!signal.aborted) uow.run(tx => settleHostGraphCleanup(tx, job, removed, clock.now()), { immediate: true });
  }
  async function checkSource(check: GraphSourceCheck): Promise<void> {
    const source = await graphProjectSource(bb.sdk, check.bbProjectId, signal);
    if (source === undefined || signal.aborted || (source !== null && check.sourceGone === 0)) return;
    uow.run(tx => settleGraphSourceCheck(tx, check, source === null ? null : projectSourceKey(source), clock.now()), { immediate: true });
  }

  return {
    async scheduleProjectCleanup(job: GraphJob): Promise<void> {
      const goneHost = uow.read(reader => reader.get<{ host_id: string | null }>(
        "SELECT host_id FROM code_graph_job WHERE project_id=? AND source_gone=1", [job.projectId])?.host_id);
      const targets: string[] = [];
      if (goneHost != null) targets.push(goneHost);
      else {
        const known = await hosts.listHosts({ signal });
        if (!known.ok) throw new Error("Список машин для уборки графа недоступен");
        targets.push(...known.value.filter(host => host.osFamily === "macos" || host.osFamily === null).map(host => host.id));
      }
      const saved = uow.run(tx => {
        const previous = tx.get<{ host_id: string | null }>("SELECT host_id FROM code_graph_job WHERE project_id=?", [job.projectId])?.host_id;
        if (previous != null && !targets.includes(previous)) targets.push(previous);
        queueHostGraphCleanups(tx, job, targets);
      }, { immediate: true });
      if (!saved.ok) throw new Error("Очередь уборки недоступна");
    },
    tick(): void {
      if (signal.aborted) return;
      const now = clock.now();
      for (const check of uow.read(reader => dueGraphSourceChecks(reader, nodeId, now))) {
        const reserved = uow.run(tx => reserveGraphSourceCheck(tx, check, now), { immediate: true });
        if (reserved.ok && reserved.value) void checkSource(check).catch(() => undefined);
      }
      for (const job of uow.read(reader => dueHostGraphCleanups(reader, clock.now()))) {
        if (active.has(job.hostId)) continue;
        active.add(job.hostId);
        const done = () => { active.delete(job.hostId); };
        void forget(job).then(done, done);
      }
    },
  };
}
