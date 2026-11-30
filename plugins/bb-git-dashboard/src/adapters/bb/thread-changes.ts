import type { BbPluginApi, ExperimentalPluginRpcHandlerContext } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { reviewDiffSchema } from "../../core/code-review/diff.ts";
import { failure, failureFor, id } from "../../core/workspace.ts";
import { hostContract } from "./host-contract.ts";

const input = z.object({threadId:id, target:z.discriminatedUnion("kind", [
  z.object({kind:z.literal("commit"), sha:z.string().regex(/^[a-f0-9]{7,64}$/i)}),
  z.object({kind:z.literal("branch")}), z.object({kind:z.literal("uncommitted")}),
])});
export const threadChangesContract = {input, output:z.discriminatedUnion("ok", [failure,
  z.object({ok:z.literal(true), branch:z.string().nullable(), head:z.string().nullable(),
    base:z.string().nullable(), value:reviewDiffSchema}),
])};

/** GenUI supplies a thread id. BB owns the path and the host on which to read it. */
export function threadChangesHandler(bb: BbPluginApi) {
  const host = bb.hosts.experimental_client({contract:hostContract});
  return async ({threadId,target}: z.infer<typeof input>, context: ExperimentalPluginRpcHandlerContext) => {
    const caller = context.experimental_caller;
    if (caller.kind !== "plugin" || caller.pluginId !== "genui") return failureFor(undefined,"ACCESS_DENIED");
    const thread = await bb.sdk.threads.get({threadId});
    if (thread.deletedAt !== null || !thread.environmentId) return failureFor(undefined,"NOT_FOUND");
    const env = await bb.sdk.environments.get({environmentId:thread.environmentId});
    if (!env.isGitRepo || !env.path || !env.hostId) return failureFor(undefined,"INVALID_WORKTREE");
    const options = {hostId:env.hostId, signal:context.experimental_signal};
    const copy = await host.call("validate",{root:env.path},options);
    if (!copy.ok) return copy;
    const location = {root:copy.root,identity:copy.identity};
    const status = await host.call("git",{...location,action:{kind:"status"}},options);
    if (!status.ok) return status;
    const {head=null,branch=null} = status.value;
    const base = env.mergeBaseBranch ?? env.defaultBranch;
    const query = target.kind !== "branch" ? target : head === null || (base && branch === base)
      ? {kind:"uncommitted" as const} : {kind:"all" as const,base:base ?? undefined};
    const diff = await host.call("reviewDiff",{...location,target:query,ignoreWhitespace:false},options);
    if (!diff.ok) return diff;
    return {ok:true as const, head, branch, base:diff.target.kind === "all" ? diff.target.base : base, value:diff.value};
  };
}
