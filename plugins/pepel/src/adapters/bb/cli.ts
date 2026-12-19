/**
 * The `bb makosh-pepel` CLI: kill, cleanup, usage, limit, status and episodes.
 * Every command prints what the app shows; only `kill --yes` signals a process,
 * and only from an interactive terminal.
 */
import { PluginCliError, type BbPluginApi, cliCommand, defineCli } from "@get-bb/plugin-sdk";
import { threadIdSchema } from "../../../lib/contract";
import type { DetectorState, Episode } from "../../../lib/episodes";
import { checkInteractiveCaller } from "../../../lib/kill";
import {
  clampText,
  describeEpisode,
  describeKillPlan,
  describeKillResult,
  describeSample,
} from "../../../lib/report";
import type { EpisodeView, Sample, SampleView } from "../../../lib/schemas";
import type { createStore } from "../../../lib/store";
import { describeCleanup } from "./cleanup-text";
import type { CleanupWiring } from "./cleanup-wiring";
import { WHEN_HELP, type resolveWindow as ResolveWindow } from "./history-text";
import type { KillWiring } from "./kill-wiring";
import type { LimitStore } from "./limit-store";
import type { LimitWiring } from "./limit-wiring";
import type { UsageWiring } from "./usage-wiring";

/** Output ceiling for the CLI (characters). */
const CLI_MAX_CHARS = 32_000;

export function registerCli(args: {
  bb: BbPluginApi;
  kill: Pick<KillWiring, "killDeps" | "makePlan" | "applyPlan">;
  cleanup: CleanupWiring["cleanup"];
  usage: UsageWiring;
  limit: Pick<LimitWiring, "limiter" | "limitText">;
  limitStore: LimitStore;
  /** What `status` shows: a fresh reading, its view, and the open episode. */
  status: {
    readNow: () => Promise<Sample | null>;
    view: (sample: Sample) => Promise<SampleView>;
    viewEpisodes: (episodes: Episode[], limit: number) => Promise<EpisodeView[]>;
    detector: Pick<DetectorState, "open">;
  };
  /** What `episodes` reads. */
  history: {
    store: ReturnType<typeof createStore>;
    historyText: (options: { from: number; to: number; limit: number; culprits: number; summary: boolean }) => Promise<string>;
    resolveWindow: typeof ResolveWindow;
  };
}): void {
  const { bb, cleanup, limitStore } = args;
  const { killDeps, makePlan, applyPlan } = args.kill;
  const { usage, usageView, usageText } = args.usage;
  const { limiter, limitText } = args.limit;
  const { readNow, view, viewEpisodes, detector } = args.status;
  const { store, historyText, resolveWindow } = args.history;

  bb.cli.register(
    defineCli({
      name: "makosh-pepel",
      summary: "What loads the Mac, which BB thread causes it, and the thread limit",
      commands: {
        kill: cliCommand({
          summary: "Plan (and with --yes, apply) killing a thread's work processes (dev servers, builds, test runners), or with --pid one of them",
          positionals: [{ name: "threadId", description: "The thread whose processes to stop (thr_…)", required: true }],
          options: {
            pid: {
              type: "integer",
              min: 1,
              max: 2_147_483_647,
              description: "Only this process and the targets it started; nothing the thread's plan spares",
            },
            yes: { type: "boolean", description: "Apply the plan: SIGTERM, then SIGKILL after 5 s for survivors" },
            json: { type: "boolean", description: "Emit JSON" },
          },
          async run(input) {
            const threadId = threadIdSchema.safeParse(input.positionals.threadId);
            if (!threadId.success) {
              throw new PluginCliError(`"${input.positionals.threadId}" is not a thread id.`, {
                code: "invalid_thread",
                hint: "Pass an id like thr_abc12345; `bb makosh-pepel status` lists the busiest threads.",
              });
            }
            const pid = input.options.pid;
            const plan = await makePlan(threadId.data, pid === undefined ? undefined : { pid });
            if (!input.options.yes || plan.targets.length === 0) {
              if (input.options.json) return { exitCode: 0, stdout: JSON.stringify({ plan, applied: null }) };
              const lines = describeKillPlan(plan);
              if (plan.targets.length > 0) lines.push("", "Nothing was signalled. Run again with --yes to apply.");
              return { exitCode: 0, stdout: clampText(lines.join("\n"), CLI_MAX_CHARS) };
            }
            // Kills from the CLI need a person at a terminal; agents' shells
            // are refused here, and the popover is the one-click path.
            const caller = checkInteractiveCaller(await killDeps.readRows(), threadId.data);
            if (!caller.ok) {
              throw new PluginCliError(`Refusing --yes: ${caller.reason}.`, {
                code: "not_interactive",
                hint: "Kill from the Makosh Pepel popover in the BB sidebar footer, or run this command yourself in a terminal. Without --yes it only prints the plan.",
              });
            }
            const applied = await applyPlan(plan.planId);
            if (input.options.json) return { exitCode: 0, stdout: JSON.stringify({ plan, applied }) };
            const lines = [...describeKillPlan(plan), "", ...describeKillResult(applied)];
            return { exitCode: 0, stdout: clampText(lines.join("\n"), CLI_MAX_CHARS) };
          },
        }),
        cleanup: cliCommand({
          summary: "What a cleanup could remove now: Docker cache and images, idle threads' terminals, processes and runtimes, BB storage, finished subthreads. Removes and archives nothing",
          options: { json: { type: "boolean", description: "Emit JSON" } },
          async run(input) {
            const { reports } = await cleanup.plan();
            if (input.options.json) return { exitCode: 0, stdout: JSON.stringify({ reports }) };
            return { exitCode: 0, stdout: clampText(describeCleanup(reports).join("\n"), CLI_MAX_CHARS) };
          },
        }),
        usage: cliCommand({
          summary: "Who uses what in BB now: its processes by role, plugins' handler time, threads' CPU, memory, tokens and context",
          options: {
            export: { type: "boolean", description: "Write the summary to Markdown and JSON files and print their paths" },
            titles: { type: "boolean", description: "With --export: include thread titles (left out by default)" },
            json: { type: "boolean", description: "Emit JSON" },
          },
          async run(input) {
            await usage.collect();
            if (input.options.export) {
              const files = await usage.export({ titles: input.options.titles === true });
              if (input.options.json) return { exitCode: 0, stdout: JSON.stringify(files) };
              const titles = input.options.titles === true ? "Thread titles are included." : "Thread titles are left out. Add --titles to include them.";
              return { exitCode: 0, stdout: `Wrote ${files.markdown}\nWrote ${files.json}\n${titles}` };
            }
            if (input.options.json) return { exitCode: 0, stdout: JSON.stringify(usageView()) };
            return { exitCode: 0, stdout: clampText(await usageText(false, 40), CLI_MAX_CHARS) };
          },
        }),
        limit: cliCommand({
          summary: "The subthread limit, the host's overall ceiling, whether the limit follows the load, its latest changes, each main thread's priority and share, and the threads waiting for a place",
          options: { json: { type: "boolean", description: "Emit JSON" } },
          async run(input) {
            if (input.options.json) {
              const status = await limiter.status();
              return { exitCode: 0, stdout: JSON.stringify({ ...status, changes: limitStore.changes(0, Date.now(), 20) }) };
            }
            return { exitCode: 0, stdout: clampText(await limitText(), CLI_MAX_CHARS) };
          },
        }),
        status: cliCommand({
          summary: "Now: thermal level, CPU, memory, load, busiest threads and processes",
          options: { json: { type: "boolean", description: "Emit JSON" } },
          async run(input) {
            const now = await readNow();
            const latest = now === null ? null : await view(now);
            const [open] = detector.open === null ? [null] : await viewEpisodes([detector.open], 5);
            if (input.options.json) {
              const trimmed = open === null ? null : { ...open, others: open.others.slice(0, 5) };
              return { exitCode: 0, stdout: JSON.stringify({ latest, open: trimmed }) };
            }
            if (latest === null) {
              return { exitCode: 0, stdout: "No samples yet. The first arrives within one interval of loading." };
            }
            const lines = describeSample(latest);
            lines.push("", open === null ? "Not in a hot episode." : "Hot episode in progress:");
            if (open !== null) lines.push(...describeEpisode(open, 5));
            return { exitCode: 0, stdout: clampText(lines.join("\n"), CLI_MAX_CHARS) };
          },
        }),
        episodes: cliCommand({
          summary: "Hot episodes with their culprit threads, newest first",
          options: {
            since: {
              type: "string",
              default: "24h",
              description: `Window start: ${WHEN_HELP}`,
              aliases: ["from"],
            },
            until: { type: "string", description: "Window end, same forms as --since (default now)", aliases: ["to"] },
            limit: { type: "integer", min: 1, max: 50, default: 10, description: "Most episodes to list (1–50)" },
            json: { type: "boolean", description: "Emit JSON (top 5 culprits per episode)" },
          },
          async run(input) {
            const { since, until, limit, json } = input.options;
            const window = resolveWindow(since, until, Date.now());
            if ("error" in window) {
              throw new PluginCliError(window.error ?? "invalid window", {
                code: "invalid_time",
                hint: "Try `bb makosh-pepel episodes --since 24h` or `--since 15:00 --until 16:00`.",
              });
            }
            if (json) {
              const episodes = (await viewEpisodes(store.episodes(window.from, window.to, limit), 5)).map(
                (episode) => ({ ...episode, others: episode.others.slice(0, 5) }),
              );
              return { exitCode: 0, stdout: JSON.stringify({ ...window, episodes }) };
            }
            const text = await historyText({ ...window, limit, culprits: 3, summary: false });
            return { exitCode: 0, stdout: clampText(text, CLI_MAX_CHARS) };
          },
        }),
      },
    }),
  );
}
