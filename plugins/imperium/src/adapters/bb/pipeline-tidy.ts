import { activeRequestBinding, introductionBindingLost } from "../../core/storage/pipeline-introduction.ts";
import { z } from "zod";
import type { Machine } from "../../core/orchestration/pipeline/driver.ts";
import { recordLeftover, tidyProof, tidyTarget } from "../../core/orchestration/pipeline/tidy.ts";
import { rememberedEnvironment } from "../../core/orchestration/pipeline/thread-environment.ts";
import { reserveArchiveSlot } from "../../core/storage/tidy-intent.ts";
import type { UnitOfWork } from "../../core/storage/unit-of-work.ts";
import type { TransportsContext } from "./imperium-start.ts";
import { collectPipelineUsage } from "./pipeline-usage.ts";
import { tidyThread } from "./tidy-reconcile.ts";
import { projectMachine } from "./pipeline-ticks.ts";
import { createRequestBranch } from "./request-branch.ts";
import { backgroundWork, type TidyArchiveCheck } from "./threads.ts";

type BB = TransportsContext["bb"];
type Thread = Awaited<ReturnType<BB["sdk"]["threads"]["get"]>>;
const Request = z.object({
  source: z.enum(["spawn", "tell"]),
  initiator: z.enum(["agent", "system", "user"]),
  senderUserId: z.string().nullable().optional(),
});

export async function humanInput(sdk: BB["sdk"], threadId: string, signal: AbortSignal): Promise<boolean> {
  let afterSeq = 0;
  for (;;) {
    signal.throwIfAborted();
    const events = await sdk.threads.events.list({ threadId, types: ["client/turn/requested"], afterSeq, limit: 100, signal });
    for (const event of events) {
      const { source, initiator, senderUserId } = Request.parse(event.data);
      if (source === "tell" && (initiator === "user" || senderUserId != null)) return true;
    }
    if (events.length < 100) return false;
    const next = events.at(-1)!.seq;
    if (next <= afterSeq) throw new Error("Позиция истории треда не изменилась.");
    afterSeq = next;
  }
}

export const idleArchiveThread = (t: Thread): boolean =>
  (t.status === "idle" || t.status === "error") && t.queuedMessageCount === 0 && t.activeBackgroundAgentCount === 0;

const gone = (t: Thread): boolean => t.archivedAt !== null || t.deletedAt !== null;

function sameIdleThread(now: Thread, before: Thread): boolean {
  return idleArchiveThread(now) && now.environmentId === before.environmentId && now.updatedAt === before.updatedAt
    && now.workEnvironmentIds.length === before.workEnvironmentIds.length
    && now.workEnvironmentIds.every((id) => before.workEnvironmentIds.includes(id));
}

interface TidyDeps {
  readonly bb: BB;
  readonly uow: UnitOfWork;
  readonly nodeId: string;
  readonly enabled: () => Promise<boolean>;
  readonly now: () => number;
}

function binding(deps: TidyDeps, campaignId: string, threadId: string) {
  return deps.uow.read((reader) => {
    if (introductionBindingLost(reader, campaignId)) return undefined;
    const target = tidyTarget(reader, deps.nodeId, campaignId, threadId);
    if (target === undefined) return undefined;
    const row = activeRequestBinding(reader, campaignId, target.projectId, deps.nodeId);
    return { project: target.projectId, bbProject: row?.bb_project_id };
  });
}

function isOwned(bb: BB, thread: Thread | null, threadId: string, projectId: string): thread is Thread {
  return thread !== null && thread.id === threadId && !gone(thread) && thread.originPluginId === bb.pluginId && thread.projectId === projectId;
}

const Cascade = z.strictObject({
  threads: z.array(z.strictObject({ threadId: z.string().min(1), cascadeThreadIds: z.array(z.string().min(1)) })).length(1),
});

export async function archiveCascade(sdk: BB["sdk"], threadId: string, signal: AbortSignal) {
  const { threads: [row] } = Cascade.parse(await sdk.threads.experimental_listCascade({
    threadIds: [threadId], action: "archive", signal,
  }));
  return row?.threadId === threadId ? row.cascadeThreadIds : undefined;
}

/** Открытые зависимые треды архивируются только своим намерением и после своих проверок. */
async function checkCascade(deps: TidyDeps, campaignId: string, threadId: string, signal: AbortSignal) {
  try {
    const ids = await archiveCascade(deps.bb.sdk, threadId, signal);
    if (!ids) return "keep";
    if (new Set(ids).size !== ids.length) return "keep";
    const dependent = ids.filter((id) => id !== threadId);
    if (dependent.length === 0) return "archive";
    const ownsAll = deps.uow.read((reader) => dependent.every((id) => tidyTarget(reader, deps.nodeId, campaignId, id) !== undefined));
    return ownsAll ? "retry" : "keep";
  } catch {
    return "keep";
  }
}

export function tidyArchiveCheck(deps: TidyDeps): TidyArchiveCheck {
  const { bb, uow, nodeId, enabled, now } = deps;
  const branch = createRequestBranch(bb);
  const environmentOf = (thread: Thread) => thread.environmentId ?? uow.read((reader) => rememberedEnvironment(reader, thread.id));

  async function proof(campaignId: string, thread: Thread, machine: Machine, copyBranch: string | null) {
    const stored = uow.read((reader) => {
      const target = tidyTarget(reader, nodeId, campaignId, thread.id);
      return target === undefined ? undefined : tidyProof(reader, target);
    });
    const submitted = stored?.submission;
    const submission = submitted?.branch === copyBranch ? { ...submitted, accepted: submitted.accepted === 1 } : undefined;
    if (stored?.result === undefined) return { submission };
    const branches = await bb.sdk.projects.branches({ projectId: thread.projectId, hostId: machine.hostId, limit: 1 }).catch(() => undefined);
    const result = branches?.defaultBranch ? { defaultBranch: branches.defaultBranch, head: stored.result.head } : undefined;
    return { submission, result };
  }

  async function inspect(campaignId: string, thread: Thread, environmentId: string, machine: Machine, signal: AbortSignal) {
    const options = { timeoutMs: 15_000, signal };
    const copy = await branch.workspaceAt(environmentId, options);
    if (!copy.ok || machine.hostId !== copy.value.hostId) return "retry";
    const evidence = await proof(campaignId, thread, machine, copy.value.branch);
    const checked = await branch.inspectCardCopy({ ...machine, request: campaignId }, copy.value.path, options, evidence);
    if (!checked.ok) return "retry";
    const { files, unmerged } = checked.value;
    if (files === 0) return unmerged ? "keep" : "clean";
    const result = uow.run((tx) => recordLeftover(tx, nodeId, campaignId, thread.id, copy.value.path, files, now()));
    return result.ok ? "keep" : "retry";
  }

  /** После истории: свежий тред, Git именно его копии, затем каскад. */
  async function lastChecks(campaignId: string, before: Thread, environmentId: string | undefined, machine: Machine | undefined, signal: AbortSignal) {
    const fresh = await tidyThread(bb, before.id, signal);
    if (!isOwned(bb, fresh, before.id, before.projectId)) return "keep";
    if (!sameIdleThread(fresh, before) || environmentOf(fresh) !== environmentId) return "retry";
    if (environmentId !== undefined) {
      if (machine === undefined || signal.aborted) return "retry";
      const copy = await inspect(campaignId, fresh, environmentId, machine, signal);
      if (copy !== "clean") return copy;
    }
    return signal.aborted ? "retry" : checkCascade(deps, campaignId, fresh.id, signal);
  }

  async function afterHistory(campaignId: string, thread: Thread, environmentId: string | undefined, project: string, bbProject: string, signal: AbortSignal) {
    if (thread.workEnvironmentIds.some((id) => id !== environmentId)) return "retry";
    if (thread.environmentId !== null && await backgroundWork(bb.sdk, thread.environmentId, thread.id, signal, true)) return "retry";
    const machine = environmentId === undefined ? undefined : await projectMachine(bb, () => bbProject)(project);
    // Git отказал из-за настроек репозитория: чистоту копии не узнать — тред остаётся.
    if (machine !== undefined && "refused" in machine) return "retry";
    if (!await enabled() || signal.aborted) return "retry";
    return lastChecks(campaignId, thread, environmentId, machine, signal);
  }

  async function checkTarget(campaignId: string, threadId: string, signal: AbortSignal) {
    const bound = binding(deps, campaignId, threadId);
    if (bound === undefined) return "keep";
    if (bound.bbProject === undefined) return "retry";
    const thread = await tidyThread(bb, threadId, signal);
    if (!isOwned(bb, thread, threadId, bound.bbProject)) return "keep";
    if (!idleArchiveThread(thread)) return "retry";
    const environmentId = environmentOf(thread);
    if (await humanInput(bb.sdk, thread.id, signal)) return "keep";
    const usage = await collectPipelineUsage(deps, threadId, signal, thread);
    if (usage === "foreign") return "keep";
    if (usage === "retry" || signal.aborted) return "retry";
    return afterHistory(campaignId, thread, environmentId, bound.project, bound.bbProject, signal);
  }

  return async (campaignId, threadId, signal) => {
    if (!await enabled()) return "retry";
    const target = await checkTarget(campaignId, threadId, signal).catch(() => "retry" as const);
    if (target !== "archive") return target;
    if (signal.aborted) return "retry";
    const reserved = uow.run((tx) => !introductionBindingLost(tx, campaignId) && reserveArchiveSlot(tx, now()));
    return reserved.ok && reserved.value ? "archive" : "retry";
  };
}
