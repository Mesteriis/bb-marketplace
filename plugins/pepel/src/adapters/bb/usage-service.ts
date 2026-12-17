/**
 * The usage summary: who uses what in BB right now. Collected when someone
 * asks, never on a timer, so reading it is the only load it adds.
 */
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { type PluginUsage, pluginRows } from "../../core/usage-plugins";
import { type ProcessInput, roleUsage } from "../../core/usage-processes";
import { type StackSample, stackMarkdown } from "../../core/usage-stacks-text";
import { type ThreadUsage, type UsageSnapshot, stamp, usageMarkdown, withoutTitles } from "../../core/usage-text";
import { readContextEvent, readTokenEvent } from "../../core/usage-tokens";
import { type StackResult, type StackSampler, fileStamp, sampleFailure } from "./stack-sampler";
import type { StoredSnapshot, UsageStore } from "./usage-store";

/** Threads asked for tokens: the ones touched within this window, newest first, up to the cap. */
export const ACTIVE_WINDOW_MS = 24 * 3_600_000;
export const MAX_THREADS = 40;
/** How many threads `listThreads` asks BB for; a full page may not be all of them. */
export const THREAD_PAGE = 200;
/** Event reads in flight at once, so a collect does not flood BB's server. */
const CONCURRENCY = 6;

export interface UsageSources {
  /** Every process on the machine; BB's own are picked out by role. */
  readProcesses(): Promise<ProcessInput[]>;
  /** BB's plugin counters, or null when they cannot be read. */
  readPlugins(): Promise<PluginUsage[] | null>;
  /** Threads that are not archived. */
  listThreads(): Promise<{ id: string; title: string | null; updatedAt: number | null }[]>;
  /** What each thread's processes use at the latest reading. */
  threadLoad(): Promise<{ threadId: string; cpu: number; memBytes: number | null }[]>;
  /** The payload of the thread's newest event of that kind, or null when it has none. */
  latestEvent(threadId: string, kind: "tokens" | "context"): Promise<unknown>;
}

export interface UsageServiceOptions {
  store: UsageStore;
  sources: UsageSources;
  /** Null where stack samples cannot be taken (tests, no command runner). */
  stacks: StackSampler | null;
  exportDir: string;
  now(): number;
  /** Time zone of the dates in exported text; the machine's own when left out. */
  timeZone?: string;
}

async function mapLimited<T, R>(items: readonly T[], limit: number, map: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  async function worker(): Promise<void> {
    while (next < items.length) {
      const index = next;
      next += 1;
      results[index] = await map(items[index]);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;

export function createUsageService(options: UsageServiceOptions) {
  const { store, sources } = options;

  function view(stored: StoredSnapshot, before: StoredSnapshot | undefined): UsageSnapshot {
    return {
      ...stored,
      previousAt: before?.at ?? null,
      plugins: stored.plugins === null ? null : pluginRows(stored.plugins, before?.plugins ?? null),
    };
  }

  function latest(): UsageSnapshot | null {
    const [newest, before] = store.latestTwo();
    return newest === undefined ? null : view(newest, before);
  }

  async function readThreads(now: number): Promise<{ threads: ThreadUsage[]; notes: string[] }> {
    const [listed, load] = await Promise.all([sources.listThreads().catch(() => []), sources.threadLoad().catch(() => [])]);
    const titles = new Map(listed.map((thread) => [thread.id, thread.title]));
    const loads = new Map(load.map((entry) => [entry.threadId, entry]));
    const recent = listed
      .filter((thread) => thread.updatedAt !== null && thread.updatedAt >= now - ACTIVE_WINDOW_MS)
      .sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
    // A thread with running processes is listed first, whatever its age.
    const ids = [...new Set([...load.map((entry) => entry.threadId), ...recent.map((thread) => thread.id)])];
    const kept = ids.slice(0, MAX_THREADS);
    let failed = 0;
    const threads = await mapLimited(kept, CONCURRENCY, async (threadId): Promise<ThreadUsage> => {
      const events = await Promise.all([sources.latestEvent(threadId, "tokens"), sources.latestEvent(threadId, "context")]).catch(() => {
        failed += 1;
        return null;
      });
      return {
        threadId,
        title: titles.get(threadId) ?? null,
        cpu: loads.get(threadId)?.cpu ?? null,
        memBytes: loads.get(threadId)?.memBytes ?? null,
        tokens: events === null ? null : readTokenEvent(events[0]),
        context: events === null ? null : readContextEvent(events[1]),
      };
    });
    threads.sort((a, b) => (b.cpu ?? -1) - (a.cpu ?? -1) || (b.tokens?.totalTokens ?? -1) - (a.tokens?.totalTokens ?? -1));
    const notes = [`Tokens and context are read for threads active in the last 24 hours, ${MAX_THREADS} at most.`];
    const dropped = ids.length - kept.length;
    if (dropped > 0) notes.push(`${plural(dropped, "more thread")} ${dropped === 1 ? "was" : "were"} active in that time and ${dropped === 1 ? "is" : "are"} not listed.`);
    if (listed.length >= THREAD_PAGE) notes.push(`BB listed ${listed.length} threads, which is all it lists at once; threads beyond them are not covered.`);
    if (failed > 0) notes.push(`Tokens could not be read for ${plural(failed, "thread")}.`);
    return { threads, notes };
  }

  async function collect(): Promise<UsageSnapshot> {
    const at = options.now();
    const [processes, plugins, threads] = await Promise.all([
      sources.readProcesses().then(roleUsage, () => []),
      sources.readPlugins().catch(() => null),
      readThreads(at),
    ]);
    store.save({ at, processes, plugins, threads: threads.threads, notes: threads.notes });
    return latest() as UsageSnapshot;
  }

  return {
    collect,
    latest,
    stackSamples: (): StackSample[] => store.stacks(),
    async sample(pid: number): Promise<StackResult> {
      if (options.stacks === null) return { ok: false, error: "Stack samples are not available here." };
      try {
        const result = await options.stacks.sample(pid);
        if (result.ok) store.saveStack(result.sample);
        return result;
      } catch (error) {
        return { ok: false, error: sampleFailure(error) };
      }
    },
    /**
     * Writes the newest snapshot and the stack samples as Markdown and JSON.
     * Thread titles are left out unless asked for; command lines, paths and
     * the reports' own paths are never in what is written. The copy with
     * titles has its own file names, so it never replaces an anonymous one.
     */
    async export(input: { titles: boolean }): Promise<{ markdown: string; json: string }> {
      const full = latest() ?? (await collect());
      const snapshot = input.titles ? full : withoutTitles(full);
      const stacks = store.stacks().map(({ path: _path, ...sample }) => sample);
      const lines = usageMarkdown(snapshot, { timeZone: options.timeZone });
      for (const sample of stacks) lines.push("", ...stackMarkdown({ ...sample, path: "" }, stamp(sample.at, options.timeZone)));
      await mkdir(options.exportDir, { recursive: true });
      const base = join(options.exportDir, `usage-${fileStamp(snapshot.at)}${input.titles ? "-titles" : ""}`);
      await writeFile(`${base}.md`, `${lines.join("\n")}\n`);
      await writeFile(`${base}.json`, `${JSON.stringify({ snapshot, stacks }, null, 2)}\n`);
      return { markdown: `${base}.md`, json: `${base}.json` };
    },
  };
}

export type UsageService = ReturnType<typeof createUsageService>;
