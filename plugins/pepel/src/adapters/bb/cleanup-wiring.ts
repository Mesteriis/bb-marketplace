/**
 * Cleanup wiring: assembles the sources a cleanup plan lists (Docker, idle
 * threads' terminals, processes and PEPEL runtimes, BB storage), the service
 * that plans and applies it, and the "free memory" action. Without a command
 * runner (every test) no source is real and nothing outside the process runs.
 */
import { randomUUID } from "node:crypto";
import os from "node:os";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { readPepel, releasePepel } from "../../../lib/pepel";
import { planKill } from "../../../lib/kill";
import { isIdleThread } from "../../core/cleanup-plan";
import { createCleanupService } from "./cleanup-service";
import { createStorageSource, createTerminalsSource } from "./cleanup/bb-resources";
import { createFinishedSubthreadsSource } from "./cleanup/finished-subthreads";
import { createDockerSources } from "./cleanup/docker";
import { type MemoryFree, createMemoryFree } from "./cleanup/memory";
import type { CleanupSource, IdleThread } from "./cleanup/source";
import { createProcessesSource, createRuntimesSource } from "./cleanup/threads";
import type { KillWiring } from "./kill-wiring";
import { type RunCommand, resolveBb, resolveTool } from "./run-command";
import { RUNNING } from "./running-status";
import { listAllPages, readAllPages } from "./thread-pages";
import type { PepelSettings } from "./settings";

/** The injection points of HotspotDeps that the cleanup wiring reads. */
export interface CleanupDeps {
  readPepel?: typeof readPepel;
  releasePepel?: typeof releasePepel;
  cleanupSources?: readonly CleanupSource[];
  memoryFree?: MemoryFree;
}

export function createCleanupWiring(args: {
  bb: BbPluginApi;
  settings: PepelSettings;
  kill: KillWiring;
  deps: CleanupDeps;
  run: RunCommand | null;
}) {
  const { bb, settings, deps, run } = args;
  const { killDeps, planContext, makePlan, applyPlan } = args.kill;

  // Cleanup: a plan of what could go, then the ticked rows (src/adapters/bb/cleanup-service.ts).
  /** Threads with no turn, nothing in the background and no activity for the idle window. */
  async function idleThreads(): Promise<IdleThread[]> {
    const { idleMinutes } = await settings.get();
    const now = Date.now();
    const threads = await listAllPages((offset, limit) => bb.sdk.threads.list({ archived: false, limit, offset }));
    return threads.flatMap((thread) => {
      const activity = thread.activity;
      const busy =
        activity.activeBackgroundAgentCount + activity.activeBackgroundCommandCount +
        activity.activePlanModeCount + activity.activeWorkflowCount > 0;
      const updated = typeof thread.updatedAt === "number" ? thread.updatedAt : Date.parse(String(thread.updatedAt));
      const idle = isIdleThread(
        { running: RUNNING.has(thread.status), busy, lastActivityAt: Number.isFinite(updated) ? updated : null },
        now,
        idleMinutes,
      );
      return idle ? [{ id: thread.id, title: thread.title ?? thread.id }] : [];
    });
  }
  const pepelPath = resolveTool("pepel", os.homedir());
  function realCleanupSources(run: RunCommand): CleanupSource[] {
    const bbPath = resolveBb(process.env, os.homedir());
    return [
      ...createDockerSources(run, resolveTool("docker", os.homedir()), () => settings.get()),
      createTerminalsSource(run, bbPath, idleThreads),
      createProcessesSource({
        idleThreads,
        allowed: async () => (await settings.get()).allowKill,
        async preview(threadId) {
          const rows = await killDeps.readRows();
          const { targets } = planKill(rows, threadId, planContext(rows));
          return { targets: targets.map((target) => ({ pid: target.pid, name: target.name, key: target.key })) };
        },
        plan: (threadId) => makePlan(threadId),
        apply: (planId) => applyPlan(planId),
      }),
      createRuntimesSource({
        idleThreads,
        read: deps.readPepel ?? ((signal) => readPepel(signal, pepelPath)),
        release: deps.releasePepel ?? ((target, signal) => releasePepel(target, signal, pepelPath)),
        now: () => Date.now(),
      }),
      createStorageSource(run, bbPath),
      createFinishedSubthreadsSource({
        list: async () => {
          const { items, complete } = await readAllPages((offset, limit) => bb.sdk.threads.list({ archived: false, limit, offset }));
          return { threads: items, complete };
        },
        archive: (threadId) => bb.sdk.threads.archive({ threadId }),
        now: () => Date.now(),
        minutes: async () => (await settings.get()).finishedSubthreadMinutes,
      }),
    ];
  }
  const cleanup = createCleanupService({
    sources: deps.cleanupSources ?? (run === null ? [] : realCleanupSources(run)),
    now: () => Date.now(),
    newId: () => randomUUID(),
    info: (message) => bb.log.info(message),
  });
  const memoryFree: MemoryFree =
    deps.memoryFree ??
    (run === null
      ? { preview: async () => ({ available: false, text: "PEPEL is not installed." }), apply: async () => ({ ok: false, text: "PEPEL is not installed." }) }
      : createMemoryFree(run, pepelPath));

  return { cleanup, memoryFree };
}

export type CleanupWiring = ReturnType<typeof createCleanupWiring>;
