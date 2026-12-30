import { activeRequestBinding } from "../../core/storage/pipeline-introduction.ts";
import { qualityHostContract } from "./quality-host.ts";
// К-Q3: право check.run берётся у той же политики, а ветка по умолчанию — из привязки проекта BB.
import type { Issue } from "../../core/application/transports/actor-resolution.ts";
import type { QualityDriverPort } from "../../core/orchestration/pipeline/quality-check.ts";
import { adapterError } from "../../core/ports/errors.ts";
import type { DecideQuality, QualityCore } from "../../core/ports/pipeline-quality.ts";
import type { TransportsContext } from "./imperium-start.ts";
import { metaSet } from "../../core/orchestration/dispatch/meta-marks.ts";
import { createQualityMeasure } from "./quality-measure.ts";

const missing = { ok: false, error: adapterError("AdapterRejected", "Ветка по умолчанию недоступна", { originalDetail: "default_branch_unavailable" }) } as const;

export function pipelineCheckAllowed(context: TransportsContext, issue: () => Issue): QualityDriverPort["allowed"] {
  const { permissions, clock, boundary } = context;
  return (reader, scope) => {
    const evidence = issue();
    if (!evidence.ok || boundary === undefined) return false;
    const found = boundary.establish(reader, evidence.evidence, scope);
    if (!found.ok || found.subject.denied !== undefined) return false;
    return permissions.forExecute({
      name: "check.run", action: "check.run", actor: found.subject.actor, reader, scope, attemptId: undefined, now: clock.now(),
    }).allowed === true;
  };
}

export function pipelineQualityPort(context: TransportsContext, issue: () => Issue, core: QualityCore, decide: DecideQuality, shutdown?: AbortSignal): QualityDriverPort {
  const { bb, storage, nodeId } = context;
  const port = createQualityMeasure(bb, core);
  const marker = "pipeline:performance-host:";
  async function defaultBranch(project: string, hostId: string, campaignId?: string) {
    const bound = storage.uow.read(reader => campaignId !== undefined ? activeRequestBinding(reader, campaignId, project, nodeId) : reader.get<{ bb_project_id: string }>(
      "SELECT bb_project_id FROM project_binding WHERE project_id = ? AND node_id = ? AND state = 'active'", [project, nodeId],
    ));
    if (bound === undefined) return undefined;
    const branches = await bb.sdk.projects.branches({ projectId: bound.bb_project_id, hostId, limit: 1 }).catch(() => undefined);
    return branches?.defaultBranch;
  }
  return {
    allowed: pipelineCheckAllowed(context, issue),
    async discover(project, input, campaignId) {
      const branch = await defaultBranch(project, input.hostId, campaignId);
      if (!branch || shutdown?.aborted) return undefined;
      const host = bb.hosts.experimental_client({ contract: qualityHostContract });
      const result = await host.call("qualityPerformancePlan", {
        repository: input.repository, branch: input.branch, defaultBranch: branch,
      }, { hostId: input.hostId, timeoutMs: 30_000, ...(shutdown ? { signal: shutdown } : {}) }).catch(() => undefined);
      return result?.ok ? result.plan : undefined;
    },
    async measure(project, input, control, campaignId) {
      const branch = await defaultBranch(project, input.hostId, campaignId);
      if (!branch) return missing;
      const cancellation = new AbortController();
      const signal = shutdown === undefined ? cancellation.signal : AbortSignal.any([shutdown, cancellation.signal]);
      let timer: ReturnType<typeof setInterval> | undefined;
      const checkStop = () => {
        try {
          if (!control?.stopped()) return;
        } catch {
          // После потери состояния продолжение замера небезопасно.
        }
        cancellation.abort();
        if (timer !== undefined) clearInterval(timer);
      };
      try {
        return await port.measure({ ...input, defaultBranch: branch }, {
          signal,
          ...(control === undefined ? {} : { performancePlan: control.plan }),
          performanceStarted() {
            if (control?.stopped() || signal.aborted) { cancellation.abort(); return; }
            storage.uow.run(tx => metaSet(tx, marker + input.hostId, input.hostId, context.clock.now(), "pipeline"));
            if (control === undefined) return;
            timer = setInterval(checkStop, 100);
          },
        });
      } finally {
        if (timer !== undefined) clearInterval(timer);
      }
    },
    async reconcilePerformance() {
      const hosts = storage.uow.read(reader => reader.all<{ value: string }>(
        "SELECT value FROM meta WHERE substr(key,1,length(?)) = ? ORDER BY key", [marker, marker],
      ));
      if (hosts.length === 0) return;
      const host = bb.hosts.experimental_client({ contract: qualityHostContract });
      await Promise.allSettled(hosts.map(({ value: hostId }) =>
        host.call("qualityPerformanceCleanup", {}, { hostId, timeoutMs: 20_000, ...(shutdown ? { signal: shutdown } : {}) })));
    },
    decide,
  };
}
