import { nextDue } from "./reconcile-policy.ts";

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
  readDue(): { unknown: readonly { dispatchId: string; settleAt?: number }[]; bound: readonly string[]; sendUnknown: readonly string[] };
  reconcile: Action;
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
  let lastGuardAt = -Infinity;
  /** Идёт проход; пока он идёт, просьба о новом откладывается до его конца. */
  let running = false;
  let again = false;
  async function invoke(action: Action, id: string) {
    if (stopped) return;
    try { return await action(id); }
    catch (error) { deps.log("dispatch.reconcile_failed", id, error); }
  }
  async function cycle() {
    running = true;
    again = false;
    const now = deps.clock.now();
    let next = now + interval;
    try {
      const due = deps.readDue();
      const schedule = (settleAt?: number) => nextDue({ now, guardEveryMs: interval, lastGuardAt, sendUnknown: due.sendUnknown, settleAt });
      const plan = schedule();
      if (plan.runGuard) {
        lastGuardAt = now;
        for (const id of due.bound) {
          await invoke(deps.recheckBoundModel, id);
          await invoke(deps.guardDuplicates, id);
        }
      }
      next = lastGuardAt + interval;
      for (const item of due.unknown) {
        const { reconcileAt } = schedule(item.settleAt);
        if (reconcileAt === undefined || reconcileAt <= now) next = nextDeadline(await invoke(deps.reconcile, item.dispatchId), now, next);
        else next = Math.min(next, reconcileAt);
      }
      for (const id of plan.reconcileSend) next = nextDeadline(await invoke(deps.reconcileSend, id), now, next);
    } catch (error) { deps.log("dispatch.reconcile_failed", "driver", error); }
    running = false;
    if (!stopped) cancel = deps.clock.schedule(again ? 0 : Math.max(0, next - deps.clock.now()), () => { void cycle(); });
  }
  void cycle();
  return {
    stop() { stopped = true; cancel?.(); },
    /** Появилось что сверять: проход сразу, а не в свой срок. */
    poke() {
      if (stopped) return;
      if (running) return void (again = true);
      cancel?.();
      void cycle();
    },
  };
}
