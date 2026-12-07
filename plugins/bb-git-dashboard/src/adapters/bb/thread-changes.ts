import type { BbPluginApi, ExperimentalPluginRpcHandlerContext } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { input } from "./thread-changes-contract.ts";
import { failureFor } from "../../core/workspace.ts";
import { hostContract } from "./host-contract.ts";

/** Makosh TreadChat (formerly GenUI) supplies a thread id. BB owns the path and the host on which to read it. */
export function threadChangesHandler(bb: BbPluginApi) {
  const host = bb.hosts.experimental_client({contract:hostContract});
  return async ({threadId,target}: z.infer<typeof input>, context: ExperimentalPluginRpcHandlerContext) => {
    const caller = context.experimental_caller;
    if (caller.kind !== "plugin" || caller.pluginId !== "makosh-treadchat") return failureFor(undefined,"ACCESS_DENIED");
    const thread = await bb.sdk.threads.get({threadId});
    if (thread.deletedAt !== null || !thread.environmentId) return failureFor(undefined,"NOT_FOUND");
    const env = await bb.sdk.environments.get({environmentId:thread.environmentId});
    if (!env.isGitRepo || !env.path || !env.hostId) return failureFor(undefined,"INVALID_WORKTREE");
    const options = {hostId:env.hostId, signal:context.experimental_signal};
    return host.call("readThreadChanges", {
      root:env.path, target, base:env.mergeBaseBranch ?? env.defaultBranch,
    }, options);
  };
}
