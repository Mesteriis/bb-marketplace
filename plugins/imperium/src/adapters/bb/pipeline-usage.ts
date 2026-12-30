import { emptyUsage, UsageInteger, type UsageSnapshot } from "../../core/context/measure/usage.ts";
import type { DispatchOutcome } from "../../core/orchestration/dispatcher/dispatcher.ts";
import { touchRun } from "../../core/orchestration/pipeline/store.ts";
import { putMeta } from "../../core/storage/meta.ts";
import { readPipelineUsage, reopenPipelineUsage, savePipelineUsage, usageBackfill, usageTarget, usageThrough, type UsageTarget } from "../../core/storage/pipeline-usage.ts";
import type { UnitOfWork } from "../../core/storage/unit-of-work.ts";
import { classifyHostError } from "./dto-mapping.ts";
import { createEventsPort } from "./events.ts";
import type { TransportsContext } from "./imperium-start.ts";
import { readThreadUsage } from "./pipeline-thread-reads.ts";
import { backgroundWork } from "./threads.ts";

type BB = TransportsContext["bb"];
type Thread = Awaited<ReturnType<BB["sdk"]["threads"]["get"]>>;
interface Deps {
  readonly bb: BB;
  readonly uow: UnitOfWork;
  readonly nodeId: string;
  now(): number;
}

const HOST_MS = 15_000;
const BACKFILL_BATCH = 5;
const EVENTS = ["experimental_thread.events", "thread.idle", "thread.failed", "experimental_thread.settled", "thread.archived", "thread.unarchived", "thread.deleted"] as const;
const unavailable = (error: unknown) => classifyHostError(error, { mutating: false, op: "thread" }).reason === "thread_not_found";
const matches = (bb: BB, target: UsageTarget, thread: Thread) =>
  thread.id === target.threadId && thread.projectId === target.projectId && thread.originPluginId === bb.pluginId;

function lookup({ uow, nodeId }: Deps, threadId: string) {
  return uow.read((reader) => {
    const target = usageTarget(reader, nodeId, threadId);
    return target === undefined ? undefined : { target, before: readPipelineUsage(reader, target)?.snapshot ?? null };
  });
}

function persist(deps: Deps, target: UsageTarget, snapshot: UsageSnapshot, gone: boolean, signal: AbortSignal, archived = false): "saved" | "retry" {
  if (signal.aborted) return "retry";
  const saved = deps.uow.run((tx) => {
    const result = savePipelineUsage(tx, target, snapshot, gone, deps.now(), archived);
    if (result === "changed") touchRun(tx, target.campaignId);
    return result;
  }, { immediate: true });
  return saved.ok && saved.value !== "stale" ? "saved" : "retry";
}

export async function collectPipelineUsage(
  deps: Deps, threadId: string, signal: AbortSignal, observed?: Thread,
): Promise<"saved" | "retry" | "foreign"> {
  try {
    const found = lookup(deps, threadId);
    if (found === undefined) return "foreign";
    const { target, before } = found;
    if (target.projectId === null || signal.aborted) return "retry";
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(HOST_MS)]);
    const from = usageThrough(before, target.through) ?? emptyUsage(threadId);
    return await collect(deps, target, from, deadline, observed);
  } catch {
    return "retry";
  }
}

async function collect(deps: Deps, target: UsageTarget, from: UsageSnapshot, signal: AbortSignal, observed?: Thread) {
  const { sdk } = deps.bb;
  try {
    const thread = observed ?? await sdk.threads.get({ threadId: target.threadId, signal });
    if (!matches(deps.bb, target, thread)) return "foreign";
    if (thread.deletedAt !== null) return persist(deps, target, from, true, signal);
    const snapshot = await readThreadUsage(sdk, thread.providerId ?? "", from, signal, target.through ?? undefined);
    return persist(deps, target, snapshot, false, signal, thread.archivedAt !== null);
  } catch (error) {
    return unavailable(error) ? persist(deps, target, from, true, signal) : "retry";
  }
}

const quiet = (thread: Thread) => (thread.status === "idle" || thread.status === "error") &&
  thread.activeBackgroundAgentCount === 0 && thread.queuedMessageCount === 0;
const same = (before: Thread, after: Thread) => quiet(after) && after.updatedAt === before.updatedAt && after.environmentId === before.environmentId;

async function afterUsage(deps: Deps, target: UsageTarget, before: Thread, signal: AbortSignal) {
  const { sdk } = deps.bb;
  const fresh = await sdk.threads.get({ threadId: target.threadId, signal });
  if (!matches(deps.bb, target, fresh) || fresh.deletedAt !== null) return "keep";
  if (!same(before, fresh)) return "retry";
  const env = fresh.environmentId;
  return env !== null && await backgroundWork(sdk, env, fresh.id, signal, true) ? "retry" : "archive";
}

/** Ветка выдачи без заявки может архивировать дубликат, либо тред уже записанной попытки. */
export function usageArchiveCheck(deps: Deps) {
  return async (threadId: string, signal: AbortSignal): Promise<"keep" | "retry" | "archive"> => {
    try {
      const bound = lookup(deps, threadId);
      if (bound === undefined) return "archive";
      const { sdk } = deps.bb;
      const before = await sdk.threads.get({ threadId, signal });
      if (!matches(deps.bb, bound.target, before) || before.deletedAt !== null) return "keep";
      if (!quiet(before) || await collectPipelineUsage(deps, threadId, signal, before) !== "saved") return "retry";
      return await afterUsage(deps, bound.target, before, signal);
    } catch (error) {
      return unavailable(error) ? "keep" : "retry";
    }
  };
}

export function watchPipelineUsage(deps: Deps, log: (error: unknown) => void) {
  const stop = new AbortController();
  const pending = new Set<string>();
  const port = createEventsPort({ events: deps.bb.events, now: deps.now, log });
  let running = false;

  async function drain(): Promise<void> {
    try {
      for (const id of pending) {
        if (stop.signal.aborted) break;
        pending.delete(id);
        await collectPipelineUsage(deps, id, stop.signal);
      }
    } finally {
      running = false;
    }
  }

  function notice(threadId: string): void {
    if (stop.signal.aborted) return;
    pending.add(threadId);
    if (running) return;
    running = true;
    queueMicrotask(() => void drain().catch(log));
  }

  const offs = EVENTS.flatMap((name) => {
    const on = port.on(name, (event) => {
      const found = lookup(deps, event.threadId);
      if (found === undefined) return;
      if (name === "thread.unarchived") deps.uow.run((tx) => reopenPipelineUsage(tx, found.target, deps.now()));
      if (name === "experimental_thread.events") {
        const seq = UsageInteger.safeParse(Number(event.observedRev));
        const cursor = found.before?.cursor;
        if (seq.success && cursor !== undefined && seq.data <= cursor) return;
      }
      notice(event.threadId);
    });
    return on.ok ? [on.value] : [];
  });
  deps.bb.onDispose(() => {
    stop.abort();
    pending.clear();
    for (const off of offs) off();
  });
  return notice;
}

export function noticeUsageSpawn(notice: (threadId: string) => void, outcome: DispatchOutcome): void {
  if (outcome.status !== "done") return;
  const { value } = outcome;
  if (typeof value !== "object" || value === null || !("id" in value) || typeof value.id !== "string") return;
  notice(value.id);
}

/** Пять тредов за проход. Временный отказ вернётся в обходе после замыкания курсора. */
export function pipelineUsageBackfill(deps: Deps, signal: AbortSignal, interval: number, log: (error: unknown) => void) {
  const key = `pipeline:usage:backfill:${deps.nodeId}`;
  let due = 0;
  let running = false;
  async function pass(): Promise<void> {
    const ids = deps.uow.read((reader) => {
      const after = reader.get<{ value: string }>("SELECT value FROM meta WHERE key = ?", [key])?.value ?? "";
      return usageBackfill(reader, deps.nodeId, after, BACKFILL_BATCH);
    });
    for (const id of ids) {
      if (signal.aborted) return;
      await collectPipelineUsage(deps, id, signal);
    }
    if (!signal.aborted) deps.uow.run((tx) => putMeta(tx, key, ids.length < BACKFILL_BATCH ? "" : ids.at(-1)!, { now: deps.now(), createdBy: "pipeline" }));
  }
  return () => {
    if (signal.aborted || running || deps.now() < due) return;
    running = true;
    due = deps.now() + interval;
    void pass().catch(log).finally(() => { running = false; });
  };
}
