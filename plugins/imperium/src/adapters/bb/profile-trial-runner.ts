import { TRIAL_RECONCILE_MS, type ProfileTrial, type TrialUsage } from "../../core/domain/profile-trial.ts";
import { fitsTrialFormat } from "../../core/orchestration/dispatch/profile-trial.ts";
import type { ThreadSnapshot } from "../../core/ports/threads.ts";
import type { createTrialThreadsAdapter } from "./threads.ts";
import { activeTrial, deferLateTrial, finishLateTrial, finishTrial, finishTrialCleanup, nextLateTrial, pendingTrialCleanup, readTrial, updateTrial } from "../../core/storage/profile-trials.ts";
import { cleanerOf } from "../../core/storage/sanitizer.ts";
import type { Tx, UnitOfWork } from "../../core/storage/unit-of-work.ts";

export type TrialEvidence = (
  | { kind: "waiting" | "unproven" | "foreign" | "action" }
  | { kind: "completed"; response: string; validModel: boolean; endedAt: number }
) & { usage?: TrialUsage };

interface TrialPorts {
  readonly uow: UnitOfWork;
  readonly threads: ReturnType<typeof createTrialThreadsAdapter>;
  readonly pluginId: string;
  readonly evidence: (threadId: string, trial: ProfileTrial) => Promise<TrialEvidence>;
  readonly ownerWrote: (threadId: string) => Promise<boolean>;
  readonly safeToArchive: (threadId: string) => Promise<boolean>;
  now(): number;
  stopping(): boolean;
  ready(): boolean;
}

type Seen = Extract<TrialEvidence, { kind: "completed" }>;
type StopProgress = { done: true; seen: TrialEvidence | undefined } | { done: false };
const LATE_RECHECK_MS = 10_000;

function belongs(thread: ThreadSnapshot, trial: ProfileTrial): boolean {
  return thread.imperium.state === "trial" && thread.imperium.trialId === trial.id
    && thread.projectId === trial.projectId && (trial.threadId !== undefined || thread.providerId === trial.providerId)
    && thread.parentThreadId === null && thread.lifecycleOwnerThreadId === null
    && (trial.threadId === undefined || trial.threadId === thread.id);
}

const gone = (thread: ThreadSnapshot): boolean => thread.archivedAt !== null || thread.deletedAt !== null;
const inactive = (thread: ThreadSnapshot): boolean => thread.status === "error" || gone(thread);
const settled = (thread: ThreadSnapshot): boolean => thread.status === "idle" || inactive(thread);
const spent = (seen: TrialEvidence | undefined) => seen?.usage === undefined ? {} : { usage: seen.usage };

function resultOf(uow: UnitOfWork, trial: ProfileTrial, thread: ThreadSnapshot, seen: Seen): ProfileTrial {
  const clean = cleanerOf(uow);
  const response = clean?.text(seen.response.slice(0, 3_000)) ?? seen.response.slice(0, 3_000);
  const inTime = seen.endedAt <= trial.deadline;
  const answered = inTime && seen.validModel && thread.providerId === trial.providerId && thread.model === trial.modelId && fitsTrialFormat(seen.response) && fitsTrialFormat(response);
  return { ...trial, state: answered ? "answered" : inTime ? "failed" : "timeout", response: [...response].slice(0, 600).join(""),
    ...(seen.usage === undefined ? {} : { usage: seen.usage }) };
}

export function createTrialRunner(ports: TrialPorts) {
  const { uow, threads: port } = ports;
  let working = false;
  let spawning = false;

  /** После асинхронного чтения решение относится к той же записи. Отмена владельца имеет приоритет. */
  function apply(trial: ProfileTrial, fn: (tx: Tx, now: number) => void): void {
    if (ports.stopping()) return;
    uow.run((tx) => {
      const current = activeTrial(tx);
      if (current?.id !== trial.id || current.state !== trial.state || current.threadId !== trial.threadId) return;
      fn(tx, ports.now());
    });
  }

  async function spawn(trial: ProfileTrial, prompt: string): Promise<void> {
    spawning = true;
    try {
      if (ports.stopping()) return;
      const response = await port.launch(trial, prompt);
      if (ports.stopping()) return;
      if (response.ok && belongs(response.value, trial)) {
        // Отмена могла прийти пока BB создавал тред. Сохраняем его id, сохраняя решение об отмене.
        uow.run((tx) => {
          const latest = activeTrial(tx);
          if (latest?.id === trial.id) updateTrial(tx, { ...latest, threadId: response.value.id,
            state: latest.state === "stopping" ? "stopping" : "running" }, ports.now());
        });
      } else if (!response.ok && response.error.beforeCreation === true) {
        uow.run((tx) => {
          const latest = activeTrial(tx);
          if (latest?.id === trial.id) finishTrial(tx, { ...latest, state: latest.endReason ?? "failed" }, ports.now());
        });
      }
    } finally {
      spawning = false;
    }
  }

  async function findKnown(threadId: string, trial: ProfileTrial): Promise<ThreadSnapshot | "gone" | undefined> {
    const thread = await port.getThread({ threadId });
    if (!thread.ok) return thread.error.reason === "thread_not_found" ? "gone" : undefined;
    return belongs(thread.value, trial) ? thread.value : undefined;
  }

  async function findUnbound(trial: ProfileTrial): Promise<ThreadSnapshot | "absent" | undefined> {
    const list = await port.listThreads({ originPluginId: ports.pluginId, projectId: trial.projectId, hostId: trial.hostId, includeHidden: true });
    if (!list.ok) return undefined;
    const matches = list.value.filter((thread) => belongs(thread, trial));
    if (matches.length === 0) return "absent";
    if (matches.length !== 1) return undefined;
    const one = matches[0]!;
    const evidence = await ports.evidence(one.id, trial).catch(() => undefined);
    // Метка сама по себе не доказывает, что запрос запуска наш.
    if (!evidence || evidence.kind === "foreign" || evidence.kind === "unproven") return undefined;
    return one;
  }

  const find = (trial: ProfileTrial) => trial.threadId === undefined ? findUnbound(trial) : findKnown(trial.threadId, trial);

  const complete = (before: ProfileTrial, after: ProfileTrial) => apply(before, (tx, now) => finishTrial(tx, after, now));
  const stopping = (trial: ProfileTrial, endReason: ProfileTrial["endReason"]) =>
    apply(trial, (tx, now) => updateTrial(tx, { ...trial, state: "stopping", endReason }, now));

  async function askStop(thread: ThreadSnapshot): Promise<boolean> {
    if (thread.status === "stopping" || ports.stopping()) return false;
    const answer = await port.stopTrial(thread.id);
    return answer.ok && answer.value.status !== "unknown";
  }

  async function observeStop(trial: ProfileTrial, thread: ThreadSnapshot): Promise<StopProgress | undefined> {
    const seen = await ports.evidence(thread.id, trial).catch(() => undefined);
    if (inactive(thread) || seen?.kind === "foreign") return { done: true, seen };
    const queued = await port.listQueuedMessages({ threadId: thread.id });
    if (!queued.ok || queued.value.length > 0) return;
    if (thread.status === "idle" && (trial.stopAsked === true || seen?.kind === "completed")) {
      return { done: true, seen };
    }
    return await askStop(thread) ? { done: false } : undefined;
  }

  async function confirmStopping(trial: ProfileTrial, thread: ThreadSnapshot): Promise<void> {
    const progress = await observeStop(trial, thread);
    if (progress === undefined) return;
    if (progress.done) return complete(trial, { ...trial, state: trial.endReason ?? "failed", ...spent(progress.seen) });
    apply(trial, (tx, now) => updateTrial(tx, { ...trial, stopAsked: true }, now));
  }

  async function observeTurn(trial: ProfileTrial, thread: ThreadSnapshot): Promise<void> {
    const seen = await ports.evidence(thread.id, trial).catch(() => undefined);
    if (seen?.kind === "foreign") return complete(trial, { ...trial, state: "failed" });
    if (seen?.kind === "completed" && settled(thread)) return complete(trial, resultOf(uow, trial, thread, seen));
    if (inactive(thread)) return complete(trial, { ...trial, state: "failed", ...spent(seen) });
    if (seen?.kind === "action") return stopping(trial, "failed");
    if (ports.now() >= trial.deadline) return stopping(trial, "timeout");
  }

  function waitForThread(trial: ProfileTrial, absent: boolean): void {
    const now = ports.now();
    const firstAbsentAt = trial.firstAbsentAt ?? (absent ? now : undefined);
    if (absent && firstAbsentAt !== undefined && now >= firstAbsentAt + TRIAL_RECONCILE_MS) {
      return apply(trial, (tx, at) => {
        finishTrial(tx, { ...trial, state: trial.endReason ?? "timeout" }, at);
        deferLateTrial(tx, trial.id, at);
      });
    }
    const waiting = { ...trial, firstAbsentAt };
    if (trial.state !== "stopping" && now >= trial.deadline) return stopping(waiting, "timeout");
    if (firstAbsentAt !== trial.firstAbsentAt) apply(trial, (tx, at) => updateTrial(tx, waiting, at));
  }

  async function handle(trial: ProfileTrial): Promise<void> {
    const thread = await find(trial);
    if (thread === "gone") return complete(trial, { ...trial, state: trial.endReason ?? "failed" });
    if (thread === undefined || thread === "absent") return waitForThread(trial, thread === "absent");
    if (trial.threadId === undefined) {
      const state = trial.state === "checking" ? "running" : trial.state;
      return apply(trial, (tx, now) => updateTrial(tx, { ...trial, threadId: thread.id, state }, now));
    }
    if (trial.state === "stopping") return confirmStopping(trial, thread);
    return observeTurn(trial, thread);
  }

  async function reconcileLate(trial: ProfileTrial): Promise<void> {
    const thread = await find(trial);
    if (ports.stopping()) return;
    if (thread === "gone") {
      uow.run((tx) => finishLateTrial(tx, trial, ports.now()));
      return;
    }
    if (thread === undefined || thread === "absent") {
      uow.run((tx) => deferLateTrial(tx, trial.id, ports.now()));
      return;
    }
    const progress = await observeStop(trial, thread);
    if (ports.stopping()) return;
    const bound = { ...trial, threadId: thread.id, ...(progress?.done === false ? { stopAsked: true as const } : {}) };
    uow.run((tx) => {
      const now = ports.now();
      updateTrial(tx, bound, now);
      if (progress?.done === true) finishLateTrial(tx, bound, now);
      else deferLateTrial(tx, bound.id, now);
    });
  }

  async function archiveSettled(thread: ThreadSnapshot): Promise<boolean> {
    if (!settled(thread) || !await ports.safeToArchive(thread.id) || ports.stopping()) return false;
    const archived = await port.archiveTrial(thread.id);
    return archived.ok && archived.value.archived;
  }

  async function cleanup(id: string): Promise<void> {
    const trial = uow.read((reader) => readTrial(reader, id));
    if (trial?.threadId === undefined) return;
    const thread = await port.getThread({ threadId: trial.threadId });
    if (!thread.ok) {
      if (thread.error.reason === "thread_not_found") uow.run((tx) => finishTrialCleanup(tx, id));
      return;
    }
    if (!belongs(thread.value, trial)) return;
    const done = gone(thread.value) || await ports.ownerWrote(trial.threadId) || await archiveSettled(thread.value);
    if (done) uow.run((tx) => finishTrialCleanup(tx, id));
  }

  async function tick(): Promise<void> {
    if (working || spawning || ports.stopping() || !ports.ready()) return;
    working = true;
    try {
      const trial = uow.read(activeTrial);
      if (trial !== undefined) await handle(trial);
      const late = uow.read((reader) => nextLateTrial(reader, ports.now() - LATE_RECHECK_MS));
      if (late !== undefined) await reconcileLate(late);
      for (const id of uow.read(pendingTrialCleanup)) await cleanup(id);
    } finally {
      working = false;
    }
  }
  return { spawn, tick };
}
