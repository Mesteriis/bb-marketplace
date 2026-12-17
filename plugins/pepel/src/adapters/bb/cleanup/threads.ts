/**
 * What idle threads still hold: their work processes (the same plan and
 * rules as the popover's "Kill processes") and their agent runtimes, which
 * only PEPEL can release and only after macOS confirms the owner is there.
 */
import { type ReleaseTarget, pepelPreview } from "../../../../lib/pepel";
import type { CleanupRow } from "../../../core/cleanup-plan";
import type { CleanupSource, IdleThread } from "./source";

const MAX_THREADS = 40;
const THREAD_ID = /^thr_[a-z0-9]{8,64}$/;
/** How long PEPEL may wait for the owner's confirmation. */
const RELEASE_WINDOW_MS = 120_000;

interface KillPlanLike {
  planId: string;
  targets: readonly { pid: number; name: string; key: string | null }[];
}

export interface ProcessesDeps {
  idleThreads(): Promise<IdleThread[]>;
  /** The setting that turns every kill off. */
  allowed(): Promise<boolean>;
  /** What the thread's kill would target now; mints no plan. */
  preview(threadId: string): Promise<Pick<KillPlanLike, "targets">>;
  /** The thread's kill plan, as the popover builds it. */
  plan(threadId: string): Promise<KillPlanLike>;
  apply(planId: string): Promise<{ terminated: number; killed: number; refused: number }>;
}

const fingerprint = (plan: Pick<KillPlanLike, "targets">) => plan.targets.map((target) => target.key ?? String(target.pid)).sort().join(",");

export function createProcessesSource(deps: ProcessesDeps): CleanupSource {
  return {
    kind: "processes",
    async collect() {
      if (!(await deps.allowed())) {
        return { kind: "processes", unavailable: "Killing thread processes is turned off (setting allowKill).", rows: [] };
      }
      let threads: IdleThread[];
      try {
        threads = (await deps.idleThreads()).slice(0, MAX_THREADS);
      } catch {
        return { kind: "processes", unavailable: "BB's threads could not be listed.", rows: [] };
      }
      const rows: CleanupRow[] = [];
      for (const thread of threads) {
        const plan = await deps.preview(thread.id).catch(() => null);
        if (plan === null || plan.targets.length === 0) continue;
        const names = plan.targets.slice(0, 4).map((target) => target.name).join(", ");
        const more = plan.targets.length > 4 ? `, +${plan.targets.length - 4} more` : "";
        rows.push({
          id: `processes:${thread.id}`,
          kind: "processes",
          title: thread.title,
          detail: `${plan.targets.length} ${plan.targets.length === 1 ? "process" : "processes"}: ${names}${more}`,
          bytes: null,
          preselected: false,
          skipped: null,
          fingerprint: fingerprint(plan),
        });
      }
      return { kind: "processes", unavailable: null, rows };
    },
    async apply(row) {
      const threadId = row.id.slice("processes:".length);
      if (!row.id.startsWith("processes:") || !THREAD_ID.test(threadId)) return { ok: false, detail: "Not a thread this plan listed." };
      try {
        // A plan of its own, made now: the kill re-checks every process before signalling it.
        const plan = await deps.plan(threadId);
        if (fingerprint(plan) !== row.fingerprint) return { ok: false, detail: "The thread's processes changed; check again." };
        const result = await deps.apply(plan.planId);
        const stopped = `${result.terminated + result.killed} stopped`;
        return result.refused === 0 ? { ok: true, detail: stopped } : { ok: false, detail: `${stopped}, ${result.refused} refused` };
      } catch (error) {
        return { ok: false, detail: error instanceof Error ? error.message.slice(0, 300) : "The kill failed." };
      }
    },
  };
}

export interface RuntimesDeps {
  idleThreads(): Promise<IdleThread[]>;
  /** `pepel bb --json`, or null when PEPEL is missing. */
  read(signal: AbortSignal): Promise<unknown>;
  release(target: ReleaseTarget, signal: AbortSignal): Promise<string>;
  now(): number;
}

export function createRuntimesSource(deps: RuntimesDeps): CleanupSource {
  async function candidates() {
    const view = pepelPreview(await deps.read(AbortSignal.timeout(10_000)).catch(() => null), null);
    if (view === null) return null;
    const idle = new Set((await deps.idleThreads()).map((thread) => thread.id));
    return view.candidates.filter((candidate) => idle.has(candidate.threadId));
  }
  return {
    kind: "runtimes",
    async collect() {
      const found = await candidates().catch(() => null);
      if (found === null) return { kind: "runtimes", unavailable: "PEPEL is not installed, or does not see this BB.", rows: [] };
      return {
        kind: "runtimes",
        unavailable: null,
        rows: found.map((candidate) => ({
          id: `runtime:${candidate.threadId}`,
          kind: "runtimes" as const,
          title: candidate.title,
          detail: "Agent runtime; PEPEL asks macOS to confirm.",
          bytes: candidate.estimatedBytes,
          preselected: false,
          skipped: null,
          fingerprint: candidate.environmentId,
        })),
      };
    },
    async apply(row) {
      const threadId = row.id.slice("runtime:".length);
      if (!row.id.startsWith("runtime:") || !THREAD_ID.test(threadId)) return { ok: false, detail: "Not a runtime this plan listed." };
      try {
        const target = { threadId, environmentId: row.fingerprint, expiresAt: deps.now() + RELEASE_WINDOW_MS };
        const outcome = await deps.release(target, AbortSignal.timeout(RELEASE_WINDOW_MS + 5_000));
        return outcome === "released" ? { ok: true, detail: null } : { ok: false, detail: outcome };
      } catch {
        return { ok: false, detail: "unavailable" };
      }
    },
  };
}
