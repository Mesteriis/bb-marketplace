import { experimental_PluginRpcRefusal, type PluginKvStorage } from "@get-bb/plugin-sdk";
import { z } from "zod";
import type { Permission, ResourceRef } from "../../core/model.ts";
import { ResourcePath, isAncestorOrSelf, samePath } from "../../core/path.ts";
import { AgentGrant, type GrantKey } from "../../core/wire/rpc.ts";

const key = "agent-grants";
const exclusionsKey = "agent-grant-exclusions";
const grantsSchema = z.array(AgentGrant).max(256);
/**
 * A wildcard grant (`endpoint: "*"`) that must stop covering one endpoint until the owner gives that very row
 * again: after a profile's target changed, the old grant must not reach the new target (plan 2b, task 5).
 */
const exclusionsSchema = z.array(z.strictObject({ endpoint: z.string().max(80), threadId: z.string().max(64), scope: ResourcePath })).max(1024);
type Exclusion = z.infer<typeof exclusionsSchema>[number];
/** A grant row as the checks see it: a wildcard row lists the endpoints it no longer covers. */
export type EffectiveGrant = AgentGrant & { except?: readonly string[] };

export function createAgentGrants(kv: PluginKvStorage) {
  let pending: Promise<unknown> = Promise.resolve();
  async function list(): Promise<AgentGrant[]> {
    return grantsSchema.safeParse(await kv.get(key)).data ?? [];
  }
  async function exclusions(): Promise<Exclusion[]> {
    return exclusionsSchema.safeParse(await kv.get(exclusionsKey)).data ?? [];
  }

  function update(operation: (state: { grants: AgentGrant[]; exclusions: Exclusion[] }) => { grants: AgentGrant[]; exclusions: Exclusion[] }): Promise<void> {
    const revision = pending.then(async () => {
      const next = operation({ grants: await list(), exclusions: await exclusions() });
      if (next.grants.length > 256 || Buffer.byteLength(JSON.stringify(next.grants)) > 256 * 1024
        || next.exclusions.length > 1024) {
        throw new experimental_PluginRpcRefusal({ code: "invalid", message: "Agent grant storage limit exceeded" });
      }
      await kv.set(key, next.grants);
      await kv.set(exclusionsKey, next.exclusions);
    });
    pending = revision.catch(() => {});
    return revision;
  }

  function sameRow(grant: { threadId: string; endpoint: string; scope: ResourcePath }, row: GrantKey) {
    return grant.threadId === row.threadId && grant.endpoint === row.endpoint && samePath(grant.scope, row.scope, true);
  }
  const without = (grants: AgentGrant[], row: GrantKey) => grants.filter((grant) => !sameRow(grant, row));

  return {
    list,
    // Setting a wildcard row again is the owner's new decision: it covers the excluded endpoints again.
    set: (row: AgentGrant) => update(({ grants, exclusions }) => ({
      grants: [...without(grants, row), row],
      exclusions: row.endpoint === "*" ? exclusions.filter((item) => !sameRow({ ...item, endpoint: "*" }, row)) : exclusions,
    })),
    revoke: (row: GrantKey) => update(({ grants, exclusions }) => ({ grants: without(grants, row), exclusions })),
    /** Removes the explicit rows of an endpoint and stops every wildcard row from covering it. */
    revokeEndpoint: (endpoint: string) => update(({ grants, exclusions }) => {
      const wildcards = grants.filter((grant) => grant.endpoint === "*");
      const added = wildcards
        .filter((grant) => !exclusions.some((item) => item.endpoint === endpoint && sameRow({ ...item, endpoint: "*" }, grant)))
        .map(({ threadId, scope }) => ({ endpoint, threadId, scope }));
      return { grants: grants.filter((grant) => grant.endpoint !== endpoint), exclusions: [...exclusions, ...added] };
    }),
    /** The endpoint no longer exists: its rows and exclusions go. */
    forgetEndpoint: (endpoint: string) => update(({ grants, exclusions }) => ({
      grants: grants.filter((grant) => grant.endpoint !== endpoint),
      exclusions: exclusions.filter((item) => item.endpoint !== endpoint),
    })),
    async forThread(threadId: string): Promise<EffectiveGrant[]> {
      await pending;
      const [rows, excluded] = await Promise.all([list(), exclusions()]);
      return rows.filter((grant) => grant.threadId === threadId || grant.threadId === "*").map((grant) => {
        if (grant.endpoint !== "*") return grant;
        const except = excluded.filter((item) => sameRow({ ...item, endpoint: "*" }, grant)).map(({ endpoint }) => endpoint);
        return except.length ? { ...grant, except } : grant;
      });
    },
  };
}

/** Does this row cover that endpoint? A wildcard row does not cover the endpoints it lists as excepted. */
export function coversEndpoint(row: EffectiveGrant, endpoint: string): boolean {
  return row.endpoint === endpoint || row.endpoint === "*" && !row.except?.includes(endpoint);
}

export function covers(grants: readonly EffectiveGrant[], ref: ResourceRef, permission: Permission): boolean {
  return grants.some((row) => coversEndpoint(row, ref.endpoint)
    && row.permissions.includes(permission) && isAncestorOrSelf(row.scope, ref.path, true));
}
