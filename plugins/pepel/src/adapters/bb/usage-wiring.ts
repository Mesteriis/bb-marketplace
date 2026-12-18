/**
 * Usage wiring: the usage summary (who uses what in BB), collected when asked,
 * with its readers (BB's processes and plugin counters, thread list, token and
 * context events, stack samples) and the text form the agent tool and the CLI
 * print. Without a command runner (every test) processes and plugin counters
 * read as absent and stack samples are refused.
 */
import { join } from "node:path";
import os from "node:os";
import type Database from "better-sqlite3";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { readProcesses, systemProcessSource } from "../../../lib/procs";
import type { Sample } from "../../../lib/schemas";
import { parsePluginList } from "../../core/usage-plugins";
import { stackMarkdown } from "../../core/usage-stacks-text";
import { stamp, usageMarkdown } from "../../core/usage-text";
import { parseJson } from "./cleanup/source";
import { type RunCommand, resolveBb } from "./run-command";
import { type StackSampler, createStackSampler } from "./stack-sampler";
import { THREAD_PAGE, type UsageSources, createUsageService } from "./usage-service";
import { createUsageStore } from "./usage-store";

/** The injection points of HotspotDeps that the usage wiring reads. */
export interface UsageDeps {
  usage?: Partial<Pick<UsageSources, "readProcesses" | "readPlugins">> & {
    stacks?: StackSampler | null;
    dir?: string;
    now?: () => number;
  };
}

export function createUsageWiring(args: {
  bb: BbPluginApi;
  db: Database.Database;
  deps: UsageDeps;
  run: RunCommand | null;
  /** A fresh-enough reading of the machine, for each thread's current load. */
  readNow: () => Promise<Sample | null>;
}) {
  const { bb, db, deps, run, readNow } = args;
  // The usage summary: who uses what in BB, collected when asked (src/adapters/bb/usage-service.ts).
  const TOKEN_EVENT = "thread/tokenUsage/updated";
  const CONTEXT_EVENT = "thread/contextWindowUsage/updated";
  const usageDir = deps.usage?.dir ?? join(bb.server.experimental_dataDir, "plugins", "makosh-pepel", "usage");
  const readAllProcesses = deps.usage?.readProcesses ?? (run === null ? async () => [] : () => readProcesses(systemProcessSource));
  const usageStore = createUsageStore(db);
  const usageNow = deps.usage?.now ?? (() => Date.now());
  /** An agent's refresh within this of the last snapshot returns that snapshot: the page compares against it. */
  const TOOL_REFRESH_MS = 60_000;
  const usage = createUsageService({
    store: usageStore,
    sources: {
      readProcesses: readAllProcesses,
      readPlugins:
        deps.usage?.readPlugins ??
        (async () => {
          if (run === null) return null;
          const result = await run(resolveBb(process.env, os.homedir()), ["plugin", "list", "--json"], { timeoutMs: 30_000 });
          return result.code === 0 ? parsePluginList(parseJson(result.stdout)) : null;
        }),
      async listThreads() {
        const threads = await bb.sdk.threads.list({ archived: false, limit: THREAD_PAGE });
        return threads.map((thread) => {
          const updated = typeof thread.updatedAt === "number" ? thread.updatedAt : Date.parse(String(thread.updatedAt));
          return { id: thread.id, title: thread.title ?? null, updatedAt: Number.isFinite(updated) ? updated : null };
        });
      },
      async threadLoad() {
        const now = await readNow();
        return (now?.threads ?? []).map((thread) => ({ threadId: thread.threadId, cpu: thread.cpu, memBytes: thread.memBytes }));
      },
      async latestEvent(threadId, kind) {
        const [event] = await bb.sdk.threads.events.list({
          threadId,
          types: [kind === "tokens" ? TOKEN_EVENT : CONTEXT_EVENT],
          order: "desc",
          limit: "1",
        });
        return (event as { data?: unknown } | undefined)?.data ?? null;
      },
    },
    stacks:
      deps.usage?.stacks !== undefined
        ? deps.usage.stacks
        : run === null
          ? null
          : createStackSampler({
              platform: process.platform,
              uid: typeof process.getuid === "function" ? process.getuid() : null,
              // Apart from the exports: a full report names the user's directories.
              dir: join(usageDir, "stacks"),
              run,
              readProcesses: readAllProcesses,
              now: () => Date.now(),
            }),
    exportDir: usageDir,
    now: usageNow,
  });
  const usageView = () => ({ snapshot: usage.latest(), stacks: usage.stackSamples() });
  /** The summary as text: the last snapshot, or a new one when there is none or `refresh` asks. */
  async function usageText(refresh: boolean, maxRows: number): Promise<string> {
    const last = usage.latest();
    const reuse = last !== null && (!refresh || usageNow() - last.at < TOOL_REFRESH_MS);
    const snapshot = reuse ? last : await usage.collect();
    const lines = usageMarkdown(snapshot, { maxRows });
    for (const sample of usage.stackSamples()) lines.push("", ...stackMarkdown(sample, stamp(sample.at, undefined)));
    return lines.join("\n");
  }

  return { usage, usageStore, usageView, usageText };
}

export type UsageWiring = ReturnType<typeof createUsageWiring>;
