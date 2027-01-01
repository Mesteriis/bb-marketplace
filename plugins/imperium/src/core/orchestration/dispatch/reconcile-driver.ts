import { nextDue } from "./reconcile-policy.ts";
import type { DueWork, DueSpawn } from "./start-reads.ts";

type ActionResult = void | { ok: false; error: unknown } | { ok: true; value: unknown };
type Action = (id: string) => ActionResult | Promise<ActionResult>;

function nextDeadline(result: ActionResult, now: number, fallback: number) {
  const value = result?.ok ? result.value : undefined;
  if (!value || typeof value !== "object" || !("settleAt" in value)) return fallback;
  const at = value.settleAt;
  return typeof at === "number" && at > now ? Math.min(fallback, at) : fallback;
}
interface DriverDeps {
  clock: { now(): number; schedule(delay: number, run: () => void): () => void };
  guardEveryMs?: number;
  readDue(): DueWork;
  reconcile: Action;
  reconcileProject?: (projectId: string) => Action;
  reportUnread?: Action;
  reconcileSend: Action;
  guardDuplicates: Action;
  recheckBoundModel: Action;
  log(action: "dispatch.reconcile_failed", id: string, error: unknown): void;
}

export function startReconcileDriver(deps: DriverDeps) {
  const interval = deps.guardEveryMs ?? 60_000;
  if (!Number.isFinite(interval) || interval <= 0) throw new RangeError("guardEveryMs");
  let stopped = false;
  let cancel: (() => void) | undefined;
  let wakeAt = Infinity;
  let lastGuardAt = -Infinity;
  let guarding = false;
  const nextRead = new Map<string, number>();
  const projectReads = new Set<string>();
  let sending = false;
  let sendAgain = false;
  let nextSendAt = -Infinity;
  async function invoke(action: Action, id: string) {
    if (stopped) return;
    try { return await action(id); }
    catch (error) { deps.log("dispatch.reconcile_failed", id, error); }
  }
  async function guard(bound: readonly string[]) {
    guarding = true;
    try {
      for (const id of bound) {
        await invoke(deps.recheckBoundModel, id);
        await invoke(deps.guardDuplicates, id);
      }
    } finally { guarding = false; }
  }
  function arm(at: number) {
    if (stopped || at >= wakeAt) return;
    cancel?.();
    wakeAt = at;
    cancel = deps.clock.schedule(Math.max(0, at - deps.clock.now()), () => {
      wakeAt = Infinity;
      cycle();
    });
  }
  async function sends(ids: readonly string[], now: number) {
    sending = true;
    nextSendAt = now + interval;
    try {
      for (const id of ids) {
        const result = await invoke(deps.reconcileSend, id);
        nextSendAt = Math.min(nextSendAt, nextDeadline(result, now, now + interval));
      }
    } finally {
      sending = false;
      if (sendAgain) {
        sendAgain = false;
        nextSendAt = deps.clock.now();
      }
      arm(nextSendAt);
    }
  }
  async function readSpawn(item: DueSpawn, action: Action, now: number) {
    const result = await invoke(action, item.dispatchId);
    if (stopped || nextRead.get(item.dispatchId) !== Infinity) return;
    const at = deps.clock.now();
    const fallback = Math.max(at, now + (item.cadenceMs ?? interval));
    const expiry = item.expiresAt !== undefined && item.expiresAt > now ? Math.max(at, item.expiresAt) : Infinity;
    const retryAt = Math.min(expiry, nextDeadline(result, at, fallback));
    nextRead.set(item.dispatchId, retryAt);
    arm(retryAt);
  }
  async function readProject(projectId: string, items: readonly DueSpawn[], now: number) {
    projectReads.add(projectId);
    try {
      const action = deps.reconcileProject?.(projectId) ?? deps.reconcile;
      await Promise.all(items.map(item => readSpawn(item, action, now)));
    } catch (error) {
      for (const { dispatchId } of items) nextRead.delete(dispatchId);
      deps.log("dispatch.reconcile_failed", projectId, error);
    } finally {
      projectReads.delete(projectId);
      if (items.every(item => nextRead.has(item.dispatchId))) arm(deps.clock.now());
    }
  }
  function cycle(poke = false) {
    if (stopped) return;
    const now = deps.clock.now();
    try {
      const due = deps.readDue();
      const schedule = (settleAt?: number) => nextDue({ now, guardEveryMs: interval, lastGuardAt, sendUnknown: due.sendUnknown, settleAt });
      const plan = schedule();
      if (plan.runGuard) {
        lastGuardAt = now;
        if (!guarding) void guard(due.bound);
      }
      const current = new Set(due.unknown.map(item => item.dispatchId));
      for (const id of nextRead.keys()) if (!current.has(id)) nextRead.delete(id);
      const projects = new Map<string, DueSpawn[]>();
      for (const item of due.unknown) {
        const { dispatchId, settleAt, reportAt, projectId } = item;
        if (reportAt !== undefined && deps.reportUnread !== undefined) {
          if (reportAt <= now) void invoke(deps.reportUnread, dispatchId);
          else arm(reportAt);
        }
        if (item.reportOnly) continue;
        const { reconcileAt } = schedule(settleAt);
        const at = Math.max(reconcileAt ?? now, nextRead.get(dispatchId) ?? now);
        if (at > now) {
          arm(at);
          continue;
        }
        if (projectId !== undefined && projectReads.has(projectId)) continue;
        nextRead.set(dispatchId, Infinity);
        if (projectId === undefined) void readSpawn(item, deps.reconcile, now);
        else {
          const batch = projects.get(projectId);
          if (batch) batch.push(item);
          else projects.set(projectId, [item]);
        }
      }
      for (const [projectId, items] of projects) void readProject(projectId, items, now);
      if (sending) sendAgain ||= poke;
      else if (plan.reconcileSend.length > 0) {
        if (poke || nextSendAt <= now) void sends(plan.reconcileSend, now);
        else arm(nextSendAt);
      }
    } catch (error) { deps.log("dispatch.reconcile_failed", "driver", error); }
    arm(Number.isFinite(lastGuardAt) ? lastGuardAt + interval : now + interval);
  }
  cycle();
  return {
    stop() { stopped = true; cancel?.(); },
    /** Появилось что сверять: проход сразу, а не в свой срок. */
    poke() {
      cycle(true);
    },
    pokeSpawn() {
      cycle();
    },
  };
}
