import { execFile } from "node:child_process";
import { z } from "zod";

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

export function readPepel(signal: AbortSignal): Promise<unknown> {
  return new Promise((resolve) => {
    execFile("pepel", ["bb", "--json"], { signal, timeout: 8_000, maxBuffer: 1024 * 1024 }, (error, stdout) => {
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
export function pepelPreview(input: unknown, cleanupThread: string) {
  const result = snapshot.safeParse(input);
  if (!result.success || !result.data.running || !result.data.cliAvailable) return null;
  const { appBytes, runtimeBytes, runtimes, threads } = result.data;
  const byId = new Map(threads.map((thread) => [thread.id, thread]));
  if (!byId.has(cleanupThread)) return null;

  const occupied = new Set(threads.flatMap((thread) =>
    thread.environmentID && (thread.status !== "idle" || thread.busy) ? [thread.environmentID] : [],
  ));
  const candidates = runtimes.flatMap((runtime) => {
    if (runtime.isMaintenance || runtime.bytes === 0 || runtime.threadIDs.length !== 1) return [];
    const thread = byId.get(runtime.threadIDs[0]!);
    if (!thread?.environmentID || !thread.environmentHasRuntime || occupied.has(thread.environmentID)) return [];
    return [{ threadId: thread.id, title: thread.title.slice(0, 160), estimatedBytes: runtime.bytes }];
  });
  return { appBytes, runtimeBytes, candidates: candidates.sort((a, b) => b.estimatedBytes - a.estimatedBytes).slice(0, 8) };
}
