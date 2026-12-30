import { activeRequestBinding, introductionBindingId, introductionBindingLost } from "../../core/storage/pipeline-introduction.ts";
import type { DriverPorts } from "../../core/orchestration/pipeline/driver.ts";
import { finishRefJob, reserveRefJobs, type TidyRefJob } from "../../core/orchestration/pipeline/tidy-refs.ts";
import type { UnitOfWork } from "../../core/storage/unit-of-work.ts";
import type { TransportsContext } from "./imperium-start.ts";
import { createRequestBranch } from "./request-branch.ts";
import { holdRequestWork } from "./request-work-lock.ts";
import { attemptTip } from "./pipeline-tidy-attempt.ts";

interface RefDeps {
  readonly bb: TransportsContext["bb"];
  readonly uow: UnitOfWork;
  readonly nodeId: string;
  readonly now: () => number;
  readonly enabled: () => Promise<boolean>;
  readonly signal: AbortSignal;
  machine(project: string, bbProject: string): ReturnType<DriverPorts["machine"]>;
}

async function locate(deps: RefDeps, job: TidyRefJob) {
  const { bb, signal } = deps;
  const machine = await deps.machine(job.project, job.bbProject);
  if (machine === undefined || "refused" in machine || signal.aborted) return undefined;
  const { defaultBranch } = await bb.sdk.projects.branches({ projectId: job.bbProject, hostId: machine.hostId, limit: 1 });
  return defaultBranch ? { hostId: machine.hostId, repository: machine.repository, defaultBranch } : undefined;
}

async function tidyInput(deps: RefDeps, job: TidyRefJob, repo: NonNullable<Awaited<ReturnType<typeof locate>>>) {
  const { kind, resultHead } = job;
  const { defaultBranch } = repo;
  const result = resultHead === null ? {} : { resultHead };
  if (kind === "request") return { kind, defaultBranch, head: job.head };
  if (kind === "card") return { kind, branch: job.branch, defaultBranch, head: job.head, accepted: job.accepted === 1, ...result };
  const tip = await attemptTip(deps.bb, deps.uow, job, repo, deps.now, deps.signal);
  return typeof tip === "string" ? tip : { kind, defaultBranch, branch: tip.branch, head: tip.head, ...result };
}

async function tidyRef(deps: RefDeps, job: TidyRefJob, repo: Awaited<ReturnType<typeof locate>>) {
  if (repo === undefined) return "retry";
  const { bb, signal } = deps;
  const input = await tidyInput(deps, job, repo);
  if (typeof input === "string") return input === "keep" ? "done" : input;
  if (!await deps.enabled() || signal.aborted) return "pause";
  if (!deps.uow.read(reader => introductionBindingId(reader, job.campaignId) === undefined ||
    (!introductionBindingLost(reader, job.campaignId) &&
      activeRequestBinding(reader, job.campaignId, job.project, deps.nodeId)?.bb_project_id === job.bbProject))) return "retry";
  const { hostId, repository } = repo;
  const tidy = await createRequestBranch(bb).tidyRequestRef({ hostId, repository, request: job.campaignId }, input, { timeoutMs: 15_000, signal });
  return !tidy.ok || tidy.value === "in_use" ? "retry" : "done";
}

export async function tidyRefs(deps: RefDeps): Promise<void> {
  if (!await deps.enabled() || deps.signal.aborted) return;
  const batch = deps.uow.run((tx) => reserveRefJobs(tx, deps.nodeId, deps.now()));
  if (!batch.ok) throw new Error(batch.error.code);
  const repos = new Map<string, Awaited<ReturnType<typeof locate>>>();
  for (const job of batch.value) {
    if (deps.signal.aborted) return;
    const release = holdRequestWork(deps.uow, [job.campaignId]);
    if (!release) continue;
    try {
      if (!deps.uow.read(rd => rd.get("SELECT 1 FROM pipeline_run WHERE campaign_id=?", [job.campaignId]))) continue;
      if (!repos.has(job.bbProject)) repos.set(job.bbProject, await locate(deps, job).catch(() => undefined));
      const outcome = await tidyRef(deps, job, repos.get(job.bbProject)).catch(() => "retry");
      if (outcome === "pause" || deps.signal.aborted) return;
      const saved = deps.uow.run((tx) => finishRefJob(tx, job, deps.now(), outcome === "retry"));
      if (!saved.ok) throw new Error(saved.error.code);
    } finally { release(); }
  }
}
