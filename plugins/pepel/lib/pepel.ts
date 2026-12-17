import { execFile } from "node:child_process";
import { z } from "zod";
import { runtimeReleaseOutcome } from "./contract";

const bytes = z.number().int().nonnegative();
const snapshot = z.object({
  running: z.boolean(),
  cliAvailable: z.boolean(),
  appBytes: bytes,
  runtimeBytes: bytes,
  threads: z.array(z.object({
    id: z.string(),
    title: z.string(),
    environmentID: z.string().nullish(),
    status: z.string(),
    busy: z.boolean(),
    environmentHasRuntime: z.boolean(),
  })),
  runtimes: z.array(z.object({
    bytes,
    threadIDs: z.array(z.string()),
    isMaintenance: z.boolean(),
  })),
});

export function readPepel(signal: AbortSignal, bin = "pepel"): Promise<unknown> {
  return new Promise((resolve) => {
    execFile(bin, ["bb", "--json"], { signal, timeout: 8_000, maxBuffer: 1024 * 1024 }, (error, stdout) => {
      if (error !== null) return resolve(null);
      try {
        resolve(JSON.parse(stdout));
      } catch {
        resolve(null);
      }
    });
  });
}

/** A read-only view. A candidate is a runtime PEPEL associated with exactly one quiet thread. */
export function pepelPreview(input: unknown, cleanupThread: string | null) {
  const result = snapshot.safeParse(input);
  if (!result.success || !result.data.running || !result.data.cliAvailable) return null;
  const { appBytes, runtimeBytes, runtimes, threads } = result.data;
  const byId = new Map(threads.map((thread) => [thread.id, thread]));
  // PEPEL must be looking at this BB: the asking thread is one of its threads.
  if (cleanupThread !== null && !byId.has(cleanupThread)) return null;

  const occupied = new Set(threads.flatMap((thread) =>
    thread.environmentID && (thread.status !== "idle" || thread.busy) ? [thread.environmentID] : [],
  ));
  const candidates = runtimes.flatMap((runtime) => {
    if (runtime.isMaintenance || runtime.bytes === 0 || runtime.threadIDs.length !== 1) return [];
    const thread = byId.get(runtime.threadIDs[0]!);
    if (!thread?.environmentID || !thread.environmentHasRuntime || occupied.has(thread.environmentID)) return [];
    return [{ threadId: thread.id, environmentId: thread.environmentID, title: thread.title.slice(0, 160), estimatedBytes: runtime.bytes }];
  });
  return { appBytes, runtimeBytes, candidates: candidates.sort((a, b) => b.estimatedBytes - a.estimatedBytes).slice(0, 8) };
}


export interface ReleaseTarget {
  threadId: string;
  environmentId: string;
  expiresAt: number;
}

export function releasePepel(target: ReleaseTarget, signal: AbortSignal, bin = "pepel"): Promise<z.infer<typeof runtimeReleaseOutcome>> {
  return new Promise((resolve) => {
    execFile(bin, ["bb", "release-in-chat", target.threadId, target.environmentId, String(target.expiresAt), "--json"], {
      signal, timeout: 125_000, maxBuffer: 16_384,
    }, (error, stdout) => {
      if (error !== null) return resolve("unavailable");
      try {
        const parsed = z.object({ outcome: runtimeReleaseOutcome }).safeParse(JSON.parse(stdout));
        resolve(parsed.success ? parsed.data.outcome : "unavailable");
      } catch {
        resolve("unavailable");
      }
    });
  });
}
