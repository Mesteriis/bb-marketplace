/**
 * The agent tools: `hotspot_history`, `pepel_limit_status` and `pepel_usage`.
 * All three are read-only and bounded; nothing here signals a process, stops a
 * turn or changes the limit.
 */
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { clampText } from "../../../lib/report";
import { WHEN_HELP, resolveWindow } from "./history-text";

/** Output ceiling for the agent tools (characters). */
const TOOL_MAX_CHARS = 8_000;

export function registerAgentTools(args: {
  bb: BbPluginApi;
  historyText: (options: { from: number; to: number; limit: number; culprits: number; summary: boolean }) => Promise<string>;
  limitText: () => Promise<string>;
  usageText: (refresh: boolean, maxRows: number) => Promise<string>;
}): string[] {
  const { bb, historyText, limitText, usageText } = args;

  const names: string[] = [];
  const registerTool = <Schema extends z.ZodType>(tool: Parameters<typeof bb.agents.registerTool<Schema>>[0]) => {
    bb.agents.registerTool(tool);
    names.push(tool.name);
  };

  registerTool({
    name: "hotspot_history",
    description:
      "Why was the Mac hot or slow, and which BB thread caused it? Returns recorded hot episodes " +
      "(thermal pressure above nominal or sustained high CPU) overlapping a time window, each " +
      "with its culprit threads ranked by CPU, plus a summary of CPU, memory used, swap, memory " +
      "pressure, thermal level and the busiest threads (CPU and peak memory) across the whole " +
      "window. Read-only; output is bounded.",
    instructions:
      "When the user asks why their Mac was hot, loud or slow at some time, call hotspot_history " +
      "with a window around that time (e.g. since \"15:00\", until \"16:00\") before guessing.",
    presentation: {
      label: { pending: "Reading Hotspot history", completed: "Read Hotspot history" },
    },
    parameters: z.object({
      since: z.string().max(40).default("24h").describe(`Window start: ${WHEN_HELP}. Default 24h.`),
      until: z.string().max(40).optional().describe(`Window end, same forms as since. Default now.`),
      limit: z.number().int().min(1).max(20).default(5).describe("Most episodes to list (1–20)."),
    }),
    async execute({ since, until, limit }) {
      const window = resolveWindow(since, until, Date.now());
      if ("error" in window) {
        return { content: [{ type: "text", text: window.error ?? "" }], isError: true };
      }
      const text = await historyText({ ...window, limit, culprits: 5, summary: true });
      return clampText(text, TOOL_MAX_CHARS);
    },
  });

  registerTool({
    name: "pepel_limit_status",
    description:
      "The subthread limit of the machine BB's server runs on, and why it is what it is: the current limit " +
      "(it counts only threads that have a parent; main threads are never held), the host's own overall " +
      "ceiling, whether Makosh Pepel adjusts the limit to the load, a hold the user set, the latest " +
      "changes with their reasons, and the main threads (a main thread with all its subthreads) with " +
      "their priority, share of the limit, places used and threads waiting, and the threads waiting for a " +
      "place with the reason and how long. Read-only: it cannot change the limit or a priority, or archive a thread.",
    instructions:
      "Call pepel_limit_status when asked how many threads may run at once, why threads are queued, or why " +
      "the limit changed. To change the limit the user uses the Makosh Pepel popover.",
    presentation: {
      label: { pending: "Reading the thread limit", completed: "Read the thread limit" },
    },
    parameters: z.object({}),
    async execute() {
      return clampText(await limitText(), TOOL_MAX_CHARS);
    },
  });

  registerTool({
    name: "pepel_usage",
    description:
      "Who uses what in BB on the machine its server runs on: BB's own processes by role (window, server, host " +
      "daemon, plugin workers…) with CPU and memory, each plugin's handler calls, time and errors with the growth " +
      "since the previous snapshot, and each recently active thread's CPU, memory, tokens and context fill. " +
      "Also lists stack samples the user took from the Makosh Pepel page. Read-only: it cannot take a stack " +
      "sample, export a file or stop anything.",
    instructions:
      "Call pepel_usage when asked what in BB eats CPU, memory, tokens or context, or which plugin or thread is " +
      "the heavy one. Pass refresh: true for a new snapshot (taken at most once a minute); without it the last one is returned.",
    presentation: {
      label: { pending: "Reading BB usage", completed: "Read BB usage" },
    },
    parameters: z.object({
      refresh: z.boolean().default(false).describe("Take a new snapshot instead of returning the last one."),
    }),
    async execute({ refresh }) {
      return clampText(await usageText(refresh, 15), TOOL_MAX_CHARS);
    },
  });
  return names;
}
