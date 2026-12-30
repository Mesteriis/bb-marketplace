import { randomUUID } from "node:crypto";
import type { ExperimentalHostWorkerLease } from "@get-bb/plugin-sdk/host";
import { refuse } from "./request-branch-git.ts";

export const MERGE_CALL_MS = 120_000;
export const MERGE_WAIT_MS = MERGE_CALL_MS + 30_000;

type Target = { readonly repository: string; readonly request: string };
type Permit = Target & { readonly deadline: number; readonly release: () => void };

/** Разрешение начинается на машине Git до отправки команды, поэтому доставка не продлевает его срок. */
export function mergePermits(now = () => performance.now()) {
  const permits = new Map<string, Permit>();
  return {
    reserve(target: Target, duration: number, retain?: ExperimentalHostWorkerLease, lifecycle?: AbortSignal): string {
      const ticket = randomUUID();
      const release = () => {
        clearTimeout(timer);
        lifecycle?.removeEventListener("abort", release);
        if (permits.delete(ticket)) void retain?.dispose().catch(() => undefined);
      };
      const timer = setTimeout(release, duration);
      timer.unref?.();
      lifecycle?.addEventListener("abort", release, { once: true });
      permits.set(ticket, { ...target, deadline: now() + duration, release });
      return ticket;
    },
    use(target: Target, ticket: string, remaining: number, signal: AbortSignal): () => void {
      const permit = permits.get(ticket);
      if (permit === undefined || permit.repository !== target.repository || permit.request !== target.request) return refuse("merge_window_closed");
      permit.release();
      const until = Math.min(permit.deadline, now() + remaining);
      return () => { if (signal.aborted || now() >= until) refuse("merge_window_closed"); };
    },
  };
}
