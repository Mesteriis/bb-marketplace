/**
 * The wire contract between the server and the app bundle.
 *
 * `app.tsx` imports only the inferred types (`import type`), so zod never
 * reaches the frontend bundle.
 */
import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { episodeViewSchema, sampleViewSchema, timelinePointSchema } from "./schemas";
import { WATCH_REASONS } from "./signals";
import { limitChangeSchema } from "../src/adapters/bb/limit-store";
import { CLEANUP_KINDS } from "../src/core/cleanup-plan";
import { BB_ROLES } from "../src/core/usage-processes";

export const RANGES = ["24h", "7d"] as const;
/** The sparklines' window: one hour in 30 two-minute buckets. */
export const RECENT_MS = 60 * 60_000;
export const RECENT_BUCKETS = 30;
export type Range = (typeof RANGES)[number];

/** A BB thread id; anything else from the frontend is refused before it reaches the SDK. */
export const threadIdSchema = z.string().regex(/^thr_[a-z0-9]{8,64}$/);
/** A process's pid and start time (lib/procs.ts, ProcessRow.key), as the drill-down's rows carry it. */
export const processKeySchema = z.string().regex(/^\d{1,10}@[A-Za-z0-9: ]{1,40}$/);

const killProcessSchema = z.object({
  pid: z.number(),
  name: z.string(),
  /** Share of the whole machine, 0–100. */
  cpu: z.number(),
});

/** Every process the plan found in the thread: what it will signal, and what it spares and why. */
export const killPlanSchema = z.object({
  /** Opaque and short-lived; the only thing `killApply` accepts. */
  planId: z.string(),
  expiresAt: z.number(),
  threadId: z.string(),
  title: z.string().nullable(),
  targets: z.array(killProcessSchema.extend({ command: z.string(), key: z.string().nullable() })),
  excluded: z.array(killProcessSchema.extend({ reason: z.string() })),
  /**
   * Null for the whole thread. For one process: which, and why nothing is
   * targeted when it no longer can be (`reason`); `name` is null when no
   * process has that identity now.
   */
  selected: z.object({ pid: z.number(), name: z.string().nullable(), reason: z.string().nullable() }).nullable(),
});

export const killResultSchema = z.object({
  threadId: z.string(),
  terminated: z.number(),
  killed: z.number(),
  refused: z.number(),
  outcomes: z.array(
    killProcessSchema.extend({
      result: z.enum(["terminated", "killed", "gone", "refused", "failed"]),
      detail: z.string().nullable(),
    }),
  ),
});

export const runtimeReleaseOutcome = z.enum([
  "released", "retained", "not-loaded", "unsupported", "cancelled", "expired", "unavailable",
]);

export const limitStatusSchema = z.object({
  /** False when `bb concurrency-limit` cannot be read or the host cannot be told apart. */
  available: z.boolean(),
  hostId: z.string().nullable(),
  /** The host's limit: its override, or the automatic limit while it has none. */
  limit: z.number().nullable(),
  automatic: z.number().nullable(),
  /** Whether the rule moves the limit. */
  auto: z.boolean(),
  hold: z.object({ limit: z.number(), until: z.number() }).nullable(),
  min: z.number(),
  max: z.number(),
  last: limitChangeSchema.nullable(),
  /** Threads running a turn now, the ones the limit counts; null when BB's threads cannot be listed. */
  running: z.array(z.object({ threadId: z.string(), title: z.string().nullable() })).nullable(),
});

const cleanupRowSchema = z.object({
  id: z.string(),
  kind: z.enum(CLEANUP_KINDS),
  title: z.string(),
  detail: z.string().nullable(),
  bytes: z.number().nullable(),
  preselected: z.boolean(),
  /** Why the row is listed but cannot be removed. */
  skipped: z.string().nullable(),
  fingerprint: z.string(),
});
const kindReportSchema = z.object({
  kind: z.enum(CLEANUP_KINDS),
  /** Why this kind cannot be read at all; null when it can. */
  unavailable: z.string().nullable(),
  /** Something to read before ticking rows of this kind. */
  note: z.string().optional(),
  rows: z.array(cleanupRowSchema),
});

const tokenUsageSchema = z.object({
  totalTokens: z.number(),
  inputTokens: z.number(),
  cachedInputTokens: z.number(),
  outputTokens: z.number(),
  lastCallTokens: z.number(),
});
const contextUsageSchema = z.object({
  usedTokens: z.number().nullable(),
  windowTokens: z.number().nullable(),
  percent: z.number().nullable(),
  compactAtTokens: z.number().nullable(),
  estimated: z.boolean(),
});
/** Who uses what in BB at one moment (src/adapters/bb/usage-service.ts). */
const usageSnapshotSchema = z.object({
  at: z.number(),
  /** When the snapshot the plugins' growth is measured from was taken. */
  previousAt: z.number().nullable().optional(),
  processes: z.array(
    z.object({
      role: z.enum(BB_ROLES),
      count: z.number(),
      /** Percent of one core. */
      cpuPercent: z.number(),
      rssBytes: z.number(),
      cpuMs: z.number().nullable(),
      /** The role's busiest process: what `usageSample` takes. */
      topPid: z.number(),
    }),
  ),
  /** Null when BB's plugin list could not be read. */
  plugins: z
    .array(
      z.object({
        id: z.string(),
        name: z.string(),
        status: z.string(),
        count: z.number(),
        /** Time callers waited, in ms; not processor time. */
        totalMs: z.number(),
        maxMs: z.number(),
        errorCount: z.number(),
        averageMs: z.number(),
        delta: z.object({ count: z.number(), totalMs: z.number(), errorCount: z.number() }).nullable(),
      }),
    )
    .nullable(),
  threads: z.array(
    z.object({
      threadId: z.string(),
      title: z.string().nullable(),
      /** Share of the whole machine, 0–100. */
      cpu: z.number().nullable(),
      memBytes: z.number().nullable(),
      tokens: tokenUsageSchema.nullable(),
      context: contextUsageSchema.nullable(),
    }),
  ),
  notes: z.array(z.string()),
});
const stackSampleSchema = z.object({
  at: z.number(),
  role: z.enum(BB_ROLES),
  pid: z.number(),
  seconds: z.number(),
  top: z.array(z.object({ symbol: z.string(), library: z.string().nullable(), count: z.number(), waiting: z.boolean() })),
  busySamples: z.number(),
  waitingSamples: z.number(),
  /** The full report, on the server's machine. */
  path: z.string(),
});
const usageViewSchema = z.object({ snapshot: usageSnapshotSchema.nullable(), stacks: z.array(stackSampleSchema) });

export const rpcContract = defineRpcContract({
  /** The last usage snapshot and stack samples. Reads nothing new. */
  usageLatest: { input: z.null(), output: usageViewSchema },
  /** Takes a new usage snapshot. */
  usageCollect: { input: z.null(), output: usageViewSchema },
  /** Samples the stacks of one of BB's own processes for ten seconds. Never throws: a refusal is `ok: false`. */
  usageSample: {
    input: z.object({ pid: z.number().int().min(1).max(2_147_483_647) }).strict(),
    output: z.discriminatedUnion("ok", [
      z.object({ ok: z.literal(true), sample: stackSampleSchema }),
      z.object({ ok: z.literal(false), error: z.string() }),
    ]),
  },
  /** Writes the last snapshot and stack samples to files on the server's machine. */
  usageExport: {
    input: z.object({ titles: z.boolean() }).strict(),
    output: z.object({ markdown: z.string(), json: z.string() }),
  },
  /** What could be removed now. Removes nothing. */
  cleanupPlan: {
    input: z.null(),
    output: z.object({ planId: z.string(), expiresAt: z.number(), reports: z.array(kindReportSchema) }),
  },
  /** Removes the ticked rows of a shown plan that are still the ones shown. */
  cleanupApply: {
    input: z.object({ planId: z.uuid(), rowIds: z.array(z.string().max(400)).max(500) }).strict(),
    output: z.object({
      expired: z.boolean(),
      results: z.array(z.object({ id: z.string(), ok: z.boolean(), detail: z.string().nullable() })),
      stale: z.array(z.string()),
    }),
  },
  /** What `pepel free` would do, in its own words. */
  memoryFreePreview: { input: z.null(), output: z.object({ available: z.boolean(), text: z.string() }) },
  memoryFreeApply: { input: z.null(), output: z.object({ ok: z.boolean(), text: z.string() }) },
  limitStatus: { input: z.null(), output: limitStatusSchema },
  /** Pin the limit for some hours; the rule stays out until then. */
  limitHold: {
    input: z.object({ limit: z.number().int().min(0).max(999), hours: z.union([z.literal(1), z.literal(2), z.literal(4), z.literal(8)]) }).strict(),
    output: limitStatusSchema,
  },
  limitRelease: { input: z.null(), output: limitStatusSchema },
  limitAuto: { input: z.object({ enabled: z.boolean() }).strict(), output: limitStatusSchema },
  status: {
    input: z.null(),
    output: z.object({
      /** The newest reading: live when one is fresher than the last stored sample. */
      latest: sampleViewSchema.nullable(),
      open: episodeViewSchema.nullable(),
      /** The last hour in RECENT_BUCKETS equal buckets, oldest first, for the metric sparklines. */
      recent: z.array(timelinePointSchema),
      cpuThreshold: z.number(),
      sampleIntervalSeconds: z.number(),
      /** The OS process monitor the server's machine can open, and that machine's name; null when there is none. */
      monitor: z.object({ app: z.string(), host: z.string() }).nullable(),
    }),
  },
  /** What the footer popover adds to `status`: recent episodes, which top threads run a turn, and whether kill is allowed. */
  overview: {
    input: z.null(),
    output: z.object({
      episodes: z.array(episodeViewSchema),
      running: z.record(z.string(), z.boolean()),
      allowKill: z.boolean(),
    }),
  },
  /**
   * A visible window's heartbeat. Live readings run while any window has
   * called this within the lease, and stop when every lease lapses.
   */
  watch: {
    // Null from a window still running a bundle from before reasons existed.
    input: z.object({ reason: z.enum(WATCH_REASONS) }).strict().nullable(),
    output: z.object({ leaseMs: z.number(), liveIntervalMs: z.number() }),
  },
  /**
   * With `process`, the thread's plan narrowed to that process and the
   * targets it started (lib/kill.ts, narrowPlan).
   */
  killPlan: {
    input: z.object({ threadId: threadIdSchema, process: processKeySchema.optional() }).strict(),
    output: killPlanSchema,
  },
  /** Which processes a thread's kill would target now, by key, so the drill-down offers Kill only on those. Signals nothing and mints no plan. */
  killTargets: {
    input: z.object({ threadId: threadIdSchema }).strict(),
    output: z.object({ keys: z.array(z.string()) }),
  },
  killApply: {
    input: z.object({ planId: z.string().uuid() }).strict(),
    output: killResultSchema,
  },
  stopTurn: {
    input: z.object({ threadId: threadIdSchema }).strict(),
    output: z.object({ ok: z.literal(true) }),
  },
  /** Opens the OS process monitor on the server's machine (lib/monitor.ts). Never throws: a failure is `ok: false`. */
  openMonitor: {
    input: z.null(),
    output: z.discriminatedUnion("ok", [
      z.object({ ok: z.literal(true), app: z.string() }),
      z.object({ ok: z.literal(false), app: z.string().nullable(), error: z.string() }),
    ]),
  },
  timeline: {
    input: z.object({ range: z.enum(RANGES) }).strict(),
    output: z.object({
      from: z.number(),
      to: z.number(),
      bucketMs: z.number(),
      points: z.array(timelinePointSchema),
      episodes: z.array(episodeViewSchema),
      /** Thread-limit changes in the window, newest first. */
      limits: z.array(limitChangeSchema),
    }),
  },
});

export type { EpisodeView as Episode, SampleView as Sample, TimelinePoint } from "./schemas";
export type Status = z.infer<(typeof rpcContract)["status"]["output"]>;
export type Timeline = z.infer<(typeof rpcContract)["timeline"]["output"]>;
export type Overview = z.infer<(typeof rpcContract)["overview"]["output"]>;
export type UsageView = z.infer<typeof usageViewSchema>;
export type UsageSnapshotView = z.infer<typeof usageSnapshotSchema>;
export type StackSampleView = z.infer<typeof stackSampleSchema>;
export type CleanupPlanView = z.infer<(typeof rpcContract)["cleanupPlan"]["output"]>;
export type CleanupOutcomeView = z.infer<(typeof rpcContract)["cleanupApply"]["output"]>;
export type CleanupRowView = z.infer<typeof cleanupRowSchema>;
export type LimitStatusView = z.infer<typeof limitStatusSchema>;
export type LimitChangeView = z.infer<typeof limitChangeSchema>;
export type KillPlanView = z.infer<typeof killPlanSchema>;
export type KillResultView = z.infer<typeof killResultSchema>;
