/**
 * The plugin's settings: what the user can change in BB's plugin settings, with
 * the bounds the server enforces. The server reads them through the returned
 * handle; nothing here reads the host except `bb.settings.define`.
 */
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";

export function defineSettings(bb: BbPluginApi) {
  return bb.settings.define({
    sampleIntervalSeconds: {
      type: "number",
      label: "Sample interval (seconds)",
      experimental_schema: z.number().int().min(15).max(3600),
      default: 60,
    },
    retentionDays: {
      type: "number",
      label: "Keep history for (days)",
      experimental_schema: z.number().int().min(1).max(30),
      default: 7,
    },
    cpuThreshold: {
      type: "number",
      label: "CPU threshold (% of all cores)",
      experimental_schema: z.number().min(10).max(100),
      default: 80,
    },
    toast: {
      type: "boolean",
      label: "Show a toast when an episode starts",
      default: true,
    },
    autoLimit: {
      type: "boolean",
      label: "Move the subthread limit with the load",
      default: true,
    },
    limitMin: {
      type: "number",
      label: "Lowest thread limit the rule may set",
      experimental_schema: z.number().int().min(0).max(64),
      default: 2,
    },
    limitMax: {
      type: "number",
      label: "Highest thread limit the rule may set",
      experimental_schema: z.number().int().min(1).max(64),
      default: 12,
    },
    foreignSharePercent: {
      type: "number",
      label: "Do not lower the limit for load when BB causes less than this % of the CPU use",
      experimental_schema: z.number().min(0).max(100),
      default: 30,
    },
    limitHostId: {
      type: "string",
      label: "Host whose running subthreads the limit counts and whose built-in limit is the ceiling (only needed with several hosts)",
      default: "",
    },
    idleMinutes: {
      type: "number",
      label: "A thread counts as idle for cleanup after this many minutes without activity",
      experimental_schema: z.number().int().min(5).max(1440),
      default: 60,
    },
    finishedSubthreadMinutes: {
      type: "number",
      label: "Minutes a subthread must be idle before cleanup lists it as finished",
      experimental_schema: z.number().int().min(5).max(10080),
      default: 30,
    },
    dockerUnusedDays: {
      type: "number",
      label: "Cleanup keeps Docker build cache used within this many days (0 removes all unused)",
      experimental_schema: z.number().int().min(0).max(365),
      default: 7,
    },
    allowKill: {
      type: "boolean",
      label: "Offer \"Kill processes\" for a thread (footer popover and bb makosh-pepel kill)",
      default: true,
    },
    heavyWeight: {
      type: "boolean",
      label: "Count a subthread that keeps a whole core busy as two places",
      default: true,
    },
    agentInstructions: {
      type: "boolean",
      label: "Tell agents about the subthread limit and Makosh Pepel's tools",
      default: true,
    },
  });
}

export type PepelSettings = ReturnType<typeof defineSettings>;
