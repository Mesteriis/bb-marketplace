import type { PluginBbSdk } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { operationError } from "../../core/application/errors.ts";
import { addedServers, proposedRoleResources, proposedRoleSave, ROLE_COPY_PAYLOAD } from "../../core/application/ops/role-resources.ts";
import { bridgeToolName, resourceName, serverPair, SERVER_STATES, type ResourceServer, type ResourceTool, type RoleResources, type ServerPair } from "../../core/domain/role-resources.ts";
import { readRoleSelection } from "../../core/storage/role-resources.ts";
import type { CallOptions } from "../../core/ports/errors.ts";
import { createHostReader } from "./host-read.ts";
import type { TransportsContext } from "./imperium-start.ts";
import { refused } from "./panel.ts";
import type { Prepared } from "./rpc.ts";
import { CODE_GRAPH_TOOL } from "../../core/domain/role-toolset-defaults.ts";
import { listWorkspaceSkills } from "./skills.ts";

const snapshot = z.object({
  plugins: z.array(z.object({
    id: resourceName, status: z.enum(["active", "error", "needs-approval"]), approval: z.enum(["pending", "approved", "disabled"]),
  })),
  mcpServers: z.array(serverPair.extend({ status: z.enum(SERVER_STATES), approved: z.union([z.literal(0), z.literal(1)]), enabled: z.boolean() })),
});
const read = createHostReader({ defaultTimeoutMs: 5_000 });

/** Снимок передаёт только проекцию полей. Список инструментов не запрашиваем. */
export async function listRoleServers(sdk: PluginBbSdk, options?: CallOptions): Promise<ResourceServer[] | null> {
  const answer = await read(options, (signal) => sdk.plugins.callRpc({
    pluginId: "agent-plugins", method: "snapshot", input: null, outputSchema: snapshot, signal,
  }));
  const parsed = snapshot.safeParse(answer.ok ? answer.value : undefined);
  if (!parsed.success) return null;
  const active = new Set(parsed.data.plugins.filter((plugin) => plugin.status === "active" && plugin.approval === "approved").map((plugin) => plugin.id));
  return parsed.data.mcpServers.map(({ pluginId, serverId, status, approved, enabled }) => ({
    pluginId, serverId, state: status, selectable: active.has(pluginId) && approved === 1 && enabled && (status === "idle" || status === "ready"),
  }));
}

export async function readRoleCatalog(sdk: PluginBbSdk, projectId?: string, signal?: AbortSignal): Promise<Pick<RoleResources, "skills" | "servers" | "serversAvailable"> & { skillsAvailable: boolean }> {
  const options = signal === undefined ? undefined : { signal };
  const [skills, servers] = await Promise.all([
    projectId === undefined ? null : listWorkspaceSkills(sdk, read, projectId, options),
    listRoleServers(sdk, options),
  ]);
  return { skills: skills ?? [], skillsAvailable: skills !== null, servers: servers ?? [], serversAvailable: servers !== null };
}

const personalProjects = z.array(z.object({ id: resourceName, kind: z.string() }));
const toolPlugins = z.object({ plugins: z.array(z.object({
  id: resourceName, name: resourceName.nullable(), enabled: z.boolean(),
  capabilities: z.array(z.object({ kind: z.string(), id: z.string() })),
})) });

export async function roleCatalogProject(sdk: PluginBbSdk, signal?: AbortSignal): Promise<string | undefined> {
  const answer = await read(signal && { signal }, signal => sdk.projects.list({ includePersonal: true, signal }));
  return answer.ok ? personalProjects.safeParse(answer.value).data?.find(project => project.kind === "personal")?.id : undefined;
}

export async function readBridgeTools(sdk: PluginBbSdk, signal?: AbortSignal): Promise<ResourceTool[] | undefined> {
  const answer = await read(signal && { signal }, signal => sdk.plugins.list({ signal }));
  const plugins = answer.ok ? toolPlugins.safeParse(answer.value).data?.plugins : undefined;
  if (!plugins) return undefined;
  const tools = new Map<string, ResourceTool>();
  for (const plugin of plugins.filter(plugin => plugin.enabled)) {
    for (const capability of plugin.capabilities.filter(capability => capability.kind === "agent-tool")) {
      const name = bridgeToolName.safeParse(capability.id).data;
      if (!name || (name.startsWith("imperium_") && name !== CODE_GRAPH_TOOL)) continue;
      tools.set(name, { name, pluginId: plugin.id, pluginName: plugin.name ?? plugin.id });
    }
  }
  return [...tools.values()].sort((a, b) => a.name.localeCompare(b.name));
}

function needsCatalog(context: TransportsContext, { name, payload }: { name: string; payload: unknown }): boolean {
  const selectedOf = (id: string) => context.storage.uow.read((reader) => readRoleSelection(reader, id));
  if (name === "role.save") {
    const next = proposedRoleSave(payload);
    return next.success && addedServers(next.data.selected.servers, selectedOf(next.data.roleId).servers).length > 0;
  }
  if (name === "role.copy") {
    const copy = ROLE_COPY_PAYLOAD.safeParse(payload);
    return copy.success && selectedOf(copy.data.roleId).servers.length > 0;
  }
  const next = proposedRoleResources(payload);
  return next.success && addedServers(next.data.servers, next.data.expected.servers).length > 0;
}

export function createRoleCatalog() {
  let allowed: readonly ServerPair[] = [];
  const prepare = (context: TransportsContext): Prepared => async (raw, evidence, cancelled) => {
    const seen = needsCatalog(context, raw as { name: string; payload: unknown }) ? await listRoleServers(context.bb.sdk) : null;
    if (cancelled()) return refused(operationError("catalog_unavailable", {}, { retryable: true }));
    allowed = (seen ?? []).filter((item) => item.selectable);
    try {
      return context.application.execute(raw, evidence);
    } finally {
      allowed = [];
    }
  };
  return { cell: () => allowed, prepare };
}
