import { z } from "zod";
import { metaGet, metaSet } from "../../core/orchestration/dispatch/meta-marks.ts";
import { rememberedEnvironment } from "../../core/orchestration/pipeline/thread-environment.ts";
import type { TidyRefJob } from "../../core/orchestration/pipeline/tidy-refs.ts";
import type { UnitOfWork } from "../../core/storage/unit-of-work.ts";
import type { TransportsContext } from "./imperium-start.ts";
import { BRANCH_NAME } from "./request-branch-git.ts";
import { createRequestBranch } from "./request-branch.ts";
import { tidyThread } from "./tidy-reconcile.ts";

type BB = TransportsContext["bb"];
type Job = Extract<TidyRefJob, { kind: "attempt" }>;
interface Repo {
  readonly hostId: string;
  readonly repository: string;
  readonly defaultBranch: string;
}

const Environment = z.object({
  id: z.string().min(1), projectId: z.string(), hostId: z.string(), heldBy: z.string().nullable(),
  status: z.literal("destroyed"), branchName: z.string().regex(BRANCH_NAME),
  workspaceProvisionType: z.string().nullable(), managed: z.boolean(), isWorktree: z.boolean(),
});
const Pin = z.strictObject({
  hostId: z.string(), repository: z.string(), bbProject: z.string(),
  branch: z.string().regex(BRANCH_NAME), head: z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/),
});

const worktree = (env: z.infer<typeof Environment>) =>
  env.workspaceProvisionType === "managed-worktree" || (env.managed && env.isWorktree);

const namedFor = (branch: string, threadId: string): boolean =>
  branch === threadId || branch.endsWith(`/${threadId}`) || branch.endsWith(`-${threadId}`);

function ownedBranch(raw: unknown, job: Job, repo: Repo, remembered?: string): string | undefined {
  const env = Environment.safeParse(raw).data;
  if (env === undefined || env.projectId !== job.bbProject || env.hostId !== repo.hostId) return undefined;
  if (!worktree(env)) return undefined;
  if (remembered !== undefined && env.id !== remembered) return undefined;
  if (env.heldBy === `thread:${job.threadId}` || (remembered !== undefined && env.heldBy === null)) return env.branchName;
  return undefined;
}

async function attemptBranch(bb: BB, job: Job, repo: Repo, signal: AbortSignal, remembered?: string): Promise<string | undefined> {
  if (remembered !== undefined) {
    const stored = await bb.sdk.environments.get({ environmentId: remembered, signal }).catch(() => undefined);
    const branch = ownedBranch(stored, job, repo, remembered);
    if (branch !== undefined) return branch;
  }
  const rows = await bb.sdk.environments.list({
    heldBy: `thread:${job.threadId}`, status: "destroyed", projectId: job.bbProject, hostId: repo.hostId, limit: 2, signal,
  });
  if (rows.length === 1) return ownedBranch(rows[0], job, repo, remembered);
  if (rows.length > 0 || remembered !== undefined) return undefined;
  return branchFromThread(bb, job, repo, signal);
}

async function branchFromThread(bb: BB, job: Job, repo: Repo, signal: AbortSignal): Promise<string | undefined> {
  const thread = await tidyThread(bb, job.threadId, signal);
  if (thread?.id !== job.threadId || thread.projectId !== job.bbProject || thread.originPluginId !== bb.pluginId) return undefined;
  const id = thread.environmentId;
  if (!id) return undefined;
  const env = await bb.sdk.environments.get({ environmentId: id, signal });
  return ownedBranch(env, job, repo, id);
}

function storedTip(raw: string, job: Job, repo: Repo) {
  const pin = Pin.safeParse(JSON.parse(raw)).data;
  if (!pin || !namedFor(pin.branch, job.threadId)) return "keep" as const;
  return pin.hostId === repo.hostId && pin.repository === repo.repository && pin.bbProject === job.bbProject ? pin : "keep" as const;
}

/** После ожидания открытой копии сверяем прежний SHA: новый коммит может уже входить в основную ветку. */
export async function attemptTip(
  bb: BB, uow: UnitOfWork, job: Job, repo: Repo, now: () => number, signal: AbortSignal,
): Promise<Pick<z.infer<typeof Pin>, "branch" | "head"> | "keep" | "retry"> {
  const key = `${job.mark}:tip`;
  const old = uow.read((reader) => metaGet(reader, key));
  if (old !== undefined) return storedTip(old, job, repo);
  const remembered = uow.read((reader) => rememberedEnvironment(reader, job.threadId));
  const branch = await attemptBranch(bb, job, repo, signal, remembered);
  if (branch === undefined) return "retry";
  if (!namedFor(branch, job.threadId)) return "keep";
  const found = await createRequestBranch(bb).tidyAttemptHead({ ...repo, request: job.campaignId }, branch, { signal, timeoutMs: 15_000 });
  if (!found.ok || signal.aborted) return "retry";
  if (found.value === null) return "keep";
  const pin = { hostId: repo.hostId, repository: repo.repository, bbProject: job.bbProject, branch, head: found.value };
  const saved = uow.run((tx) => {
    if (metaGet(tx, key) !== undefined) return false;
    metaSet(tx, key, JSON.stringify(pin), now(), "pipeline");
    return true;
  });
  return saved.ok && saved.value ? pin : "retry";
}
