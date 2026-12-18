/**
 * The app's RPC handlers, grouped by what they act on: usage, cleanup, the
 * thread limit and the kill action. `server.ts` spreads the groups into the one
 * `bb.rpc.register` call, beside the handlers that read the sampler's state.
 */
import { PluginCliError, type BbPluginApi, type PluginRpcHandlers } from "@get-bb/plugin-sdk";
import { LIMIT_CHANGED } from "../../../lib/signals";
import type { rpcContract } from "../../../lib/contract";
import type { CleanupWiring } from "./cleanup-wiring";
import type { KillWiring } from "./kill-wiring";
import type { LimitWiring } from "./limit-wiring";
import type { PepelSettings } from "./settings";
import type { UsageWiring } from "./usage-wiring";

type Handlers = Partial<PluginRpcHandlers<typeof rpcContract>>;

/** Usage summary: read, collect, stack sample, export. */
export function usageHandlers(args: { bb: BbPluginApi; usage: UsageWiring }) {
  const { bb } = args;
  const { usage, usageView } = args.usage;
  return {
    usageLatest: async () => usageView(),
    async usageCollect() {
      await usage.collect();
      return usageView();
    },
    async usageSample({ pid }) {
      const result = await usage.sample(pid);
      bb.log.info(`stack sample of pid ${pid} from the app: ${result.ok ? result.sample.role : `refused (${result.error})`}`);
      return result;
    },
    async usageExport({ titles }) {
      const files = await usage.export({ titles });
      bb.log.info(`usage exported ${titles ? "with" : "without"} thread titles`);
      return files;
    },
  } satisfies Handlers;
}

/** Cleanup plan and apply, and the free-memory action. */
export function cleanupHandlers(args: { bb: BbPluginApi; cleanup: CleanupWiring }) {
  const { bb } = args;
  const { cleanup, memoryFree } = args.cleanup;
  return {
    cleanupPlan: () => cleanup.plan(),
    cleanupApply: ({ planId, rowIds }) => cleanup.apply(planId, rowIds),
    memoryFreePreview: () => memoryFree.preview(),
    async memoryFreeApply() {
      const result = await memoryFree.apply();
      bb.log.info(`memory free from the app: ${result.ok ? "done" : "failed"}`);
      return result;
    },
  } satisfies Handlers;
}

/** The thread limit: status, priorities, hold, release, auto. */
export function limitHandlers(args: { bb: BbPluginApi; settings: PepelSettings; limit: LimitWiring }) {
  const { bb, settings } = args;
  const { limiter, families, recheckQueue, limitView, limitCall } = args.limit;
  return {
    limitStatus: async () => limitView(await limiter.status()),
    async prioritySet({ threadId, priority }) {
      const result = families.setPriority(threadId, priority);
      if (result === "unknown_thread") throw new PluginCliError(`No known thread ${threadId}.`, { code: "unknown_thread" });
      if (result === "not_a_main_thread") {
        throw new PluginCliError(`Thread ${threadId} is a subthread; only a main thread takes a priority.`, { code: "not_a_main_thread" });
      }
      bb.log.info(`priority of ${threadId} set to ${priority} from the app`);
      recheckQueue();
      bb.realtime.publish(LIMIT_CHANGED, null);
      return limitView(await limiter.status());
    },
    limitHold: ({ limit, hours }) =>
      limitCall(async () => {
        const status = await limiter.hold(limit, hours);
        bb.log.info(`subthread limit held at ${limit} for ${hours} h from the app`);
        bb.realtime.publish(LIMIT_CHANGED, null);
        return limitView(status);
      }),
    async limitRelease() {
      const status = await limiter.release();
      bb.realtime.publish(LIMIT_CHANGED, null);
      return limitView(status);
    },
    async limitAuto({ enabled }) {
      await settings.experimental_set({ autoLimit: enabled });
      bb.log.info(`automatic subthread limit turned ${enabled ? "on" : "off"} from the app`);
      bb.realtime.publish(LIMIT_CHANGED, null);
      return limitView(await limiter.status());
    },
  } satisfies Handlers;
}

/** Kill plans and stopping a running turn. */
export function killHandlers(args: { bb: BbPluginApi; kill: KillWiring }) {
  const { bb } = args;
  const { makePlan, killTargets, applyPlan, threadTitle, isRunning } = args.kill;
  return {
    killPlan: ({ threadId, process: key }) => makePlan(threadId, key === undefined ? undefined : { key }),
    killTargets: ({ threadId }) => killTargets(threadId),
    killApply: ({ planId }) => applyPlan(planId),
    async stopTurn({ threadId }) {
      await threadTitle(threadId);
      if (!(await isRunning(threadId))) {
        throw new PluginCliError(`Thread ${threadId} is not running a turn.`, { code: "not_running" });
      }
      await bb.sdk.threads.stop({ threadId });
      bb.log.info(`stopped the running turn of ${threadId} from the footer popover`);
      return { ok: true as const };
    },
  } satisfies Handlers;
}
