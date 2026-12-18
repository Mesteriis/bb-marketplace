/**
 * Killing a thread's processes and stopping its turn: plan, show, then apply by
 * plan id only (lib/kill.ts holds the rules). The popover, the CLI and the
 * cleanup source all go through the handle this returns; the `allowKill`
 * setting gates every path.
 */
import { randomUUID } from "node:crypto";
import os from "node:os";
import { PluginCliError, type BbPluginApi } from "@get-bb/plugin-sdk";
import type { KillPlanView, KillResultView } from "../../../lib/contract";
import {
  type KillPlan,
  type KillRow,
  type PlanContext,
  type Signal,
  applyKill,
  narrowPlan,
  planKill,
  readKillRows,
} from "../../../lib/kill";
import { displayCommand } from "../../../lib/proc-name";
import { systemProcessSource } from "../../../lib/procs";
import type { PepelSettings } from "./settings";
import { RUNNING } from "./running-status";
import type { ThreadDirectory } from "../../../lib/threads";

/** How long a kill plan can be applied after it is shown. */
const PLAN_TTL_MS = 2 * 60_000;
const MAX_PLANS = 20;

/** Resolves after `ms`. */
const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** A process and its ancestors in `rows`: the chain that is running Hotspot. */
function ancestry(rows: readonly KillRow[], pid: number): Set<number> {
  const byPid = new Map(rows.map((row) => [row.pid, row] as const));
  const chain = new Set<number>([pid]);
  for (let row = byPid.get(pid); row !== undefined && row.ppid > 0 && !chain.has(row.ppid); row = byPid.get(row.ppid)) {
    chain.add(row.ppid);
  }
  return chain;
}

/** What tests may inject for the kill action. */
export interface KillDeps {
  readRows: () => Promise<KillRow[]>;
  signal: (pid: number, signal: Signal) => void;
  sleep?: (ms: number) => Promise<void>;
  /** The plugin server's pid; its ancestors are BB. */
  selfPid?: number;
}

export function createKillWiring(args: {
  bb: BbPluginApi;
  settings: PepelSettings;
  directory: ThreadDirectory;
  kill: KillDeps | undefined;
}) {
  const { bb, settings, directory } = args;
  const killDeps = args.kill ?? {
    readRows: () => readKillRows(systemProcessSource),
    signal: (pid: number, signal: Signal) => process.kill(pid, signal),
  };
  const selfPid = args.kill?.selfPid ?? process.pid;
  const cores = Math.max(1, os.cpus().length);
  const machineShare = (cpuPercent: number) => Math.round((cpuPercent / cores) * 10) / 10;

  const plans = new Map<string, { plan: KillPlan; context: PlanContext; expiresAt: number }>();

  async function requireKillAllowed(): Promise<void> {
    if (!(await settings.get()).allowKill) {
      throw new PluginCliError("Killing thread processes is turned off (setting allowKill).", {
        code: "kill_disabled",
        hint: "bb plugin config makosh-pepel set allowKill true",
      });
    }
  }

  async function threadTitle(threadId: string): Promise<string | null> {
    const known = await directory.resolve([threadId]);
    if (!known.has(threadId)) {
      throw new PluginCliError(`No BB thread ${threadId}.`, { code: "thread_not_found" });
    }
    return known.get(threadId) ?? null;
  }

  function planContext(rows: readonly KillRow[]): PlanContext {
    return { uid: process.getuid?.() ?? -1, selfPids: ancestry(rows, selfPid) };
  }

  /**
   * The thread's plan, or with `select` the plan narrowed to one process:
   * by key from the popover, or by pid from the CLI, which takes that pid's
   * start time from the same table the plan is made from.
   */
  async function makePlan(threadId: string, select?: { key: string } | { pid: number }): Promise<KillPlanView> {
    await requireKillAllowed();
    const title = await threadTitle(threadId);
    const rows = await killDeps.readRows();
    const context = planContext(rows);
    const whole = planKill(rows, threadId, context);
    const pidRow = select !== undefined && "pid" in select ? rows.find((row) => row.pid === select.pid) : undefined;
    const key =
      select === undefined ? null : "key" in select ? select.key : (pidRow?.key ?? `${select.pid}@`);
    const plan = key === null ? whole : narrowPlan(whole, rows, key);
    const now = Date.now();
    for (const [id, entry] of plans) if (entry.expiresAt <= now) plans.delete(id);
    while (plans.size >= MAX_PLANS) plans.delete(plans.keys().next().value as string);
    const planId = randomUUID();
    const expiresAt = now + PLAN_TTL_MS;
    plans.set(planId, { plan, context, expiresAt });
    return {
      planId,
      expiresAt,
      threadId,
      title,
      targets: plan.targets.map((target) => ({
        pid: target.pid,
        name: target.name,
        cpu: machineShare(target.cpuPercent),
        command: displayCommand(target.argv),
        key: target.key,
      })),
      excluded: plan.excluded.map((entry) => ({
        pid: entry.pid,
        name: entry.name,
        cpu: machineShare(entry.cpuPercent),
        reason: entry.reason,
      })),
      selected: plan.selected,
    };
  }

  /** The keys of what the thread's plan would target now; plans nothing to apply. */
  async function killTargets(threadId: string): Promise<{ keys: string[] }> {
    await requireKillAllowed();
    const rows = await killDeps.readRows();
    const plan = planKill(rows, threadId, planContext(rows));
    return { keys: plan.targets.flatMap((target) => (target.key === null ? [] : [target.key])) };
  }

  async function applyPlan(planId: string): Promise<KillResultView> {
    await requireKillAllowed();
    const entry = plans.get(planId);
    // One use per plan: a second click cannot replay it.
    plans.delete(planId);
    if (entry === undefined || entry.expiresAt <= Date.now()) {
      throw new PluginCliError("That kill plan expired or was already used. Review a fresh plan.", {
        code: "plan_expired",
      });
    }
    const result = await applyKill(entry.plan, {
      readRows: killDeps.readRows,
      context: entry.context,
      signal: killDeps.signal,
      sleep: killDeps.sleep ?? wait,
      log: (message) => bb.log.info(message),
    });
    return {
      ...result,
      outcomes: result.outcomes.map((outcome) => ({ ...outcome, cpu: machineShare(outcome.cpuPercent) })),
    };
  }

  async function isRunning(threadId: string): Promise<boolean> {
    try {
      const thread = await bb.sdk.threads.get({ threadId });
      return RUNNING.has(thread.status);
    } catch {
      return false;
    }
  }

  return { killDeps, planContext, makePlan, killTargets, applyPlan, isRunning, threadTitle };
}

export type KillWiring = ReturnType<typeof createKillWiring>;
