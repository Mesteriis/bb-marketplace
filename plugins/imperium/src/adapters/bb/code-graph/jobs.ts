import { createCodeGraphJobs, recoverGraphJobs } from "../../../core/application/code-graph-jobs.ts";
import { graphBuilderEnabled, graphProjectBinding } from "./settings.ts";
import { createHostReader } from "../host-read.ts";
import { graphMapsWithoutJob, queueGraphForMaps } from "../../../core/storage/code-graph.ts";
import { hostGraphCleanupPending } from "../../../core/storage/code-graph-cleanup.ts";
import { projectCodeBranch } from "../project-code-ref.ts";
import { repoFactsContract } from "../projects-repo-facts-host.ts";
import { machineGraphCleanup } from "./cleanup.ts";
import type { TransportsContext } from "../imperium-start.ts";
import { graphProjectSource } from "../pipeline-files.ts";
import { requestBranchContract } from "../request-branch-host.ts";
import { machineGraphBuilders } from "./index.ts";

const READ_MS = 15_000;
const bounded = createHostReader({ defaultTimeoutMs: READ_MS });

export function graphJobsOnMachine(context: TransportsContext, newId: () => string, signal: AbortSignal) {
  const { bb, clock, nodeId, storage: { uow } } = context;
  const recovered = uow.run(recoverGraphJobs, { immediate: true });
  if (!recovered.ok) throw new Error(recovered.error.code);
  const cleanup = machineGraphCleanup(context, signal);
  const jobs = createCodeGraphJobs({
    uow, now: clock.now, newId, enabled: graphBuilderEnabled, forgetProject: cleanup.scheduleProjectCleanup,
    builders: machineGraphBuilders(bb, async () => [], signal),
    async resolve({ projectId }) {
      if (signal.aborted) return undefined;
      const binding = uow.read(reader => graphProjectBinding(reader, nodeId, projectId));
      if (binding == null) return binding;
      const source = await graphProjectSource(bb.sdk, binding.project, signal);
      if (source == null) return source;
      if (uow.read(reader => hostGraphCleanupPending(reader, projectId, source.hostId))) return undefined;
      const result = await bounded({ signal }, async inner => {
        const branch = await projectCodeBranch(bb.sdk, binding.project, source.hostId, inner);
        const options = { hostId: source.hostId, timeoutMs: READ_MS, signal: inner };
        if (branch === undefined) {
          const client = bb.hosts.experimental_client({ contract: repoFactsContract });
          const answer = await client.call("collectRepoFacts", { path: source.path }, options);
          return answer.ok && answer.headCommit !== null ? { bindingId: binding.id, source, commit: answer.headCommit } : undefined;
        }
        const client = bb.hosts.experimental_client({ contract: requestBranchContract });
        const head = await client.call("tidyAttemptHead", { repository: source.path, request: "code-graph", branch }, options);
        return head.ok && head.head !== null ? { bindingId: binding.id, source, commit: head.head } : undefined;
      });
      return result.ok ? result.value : undefined;
    },
    async within(ms, work) {
      const timer = AbortSignal.timeout(ms);
      const answer = await work(AbortSignal.any([signal, timer]));
      return timer.aborted ? undefined : answer;
    },
  });
  return {
    async tick(): Promise<void> {
      if (signal.aborted) return;
      if (uow.read(reader => graphMapsWithoutJob(reader, nodeId).length) > 0) {
        uow.run(tx => queueGraphForMaps(tx, nodeId, clock.now()), { immediate: true });
      }
      cleanup.tick();
      await jobs.tick();
      cleanup.tick();
    },
  };
}
