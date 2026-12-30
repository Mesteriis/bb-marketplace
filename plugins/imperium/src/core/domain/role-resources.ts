import { z } from "zod";

export const ROLE_RESOURCE_LIMIT = 8;
export const resourceName = z.string().min(1).max(128).regex(/^[^\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+$/u)
  .refine((value) => value === value.trim());

export const serverPair = z.object({ pluginId: resourceName, serverId: resourceName });
export type ServerPair = z.output<typeof serverPair>;

export const sameServer = (a: ServerPair, b: ServerPair): boolean => a.pluginId === b.pluginId && a.serverId === b.serverId;
export const serverKey = ({ pluginId, serverId }: ServerPair): string => JSON.stringify([pluginId, serverId]);
export const skillNames = z.array(resourceName).max(ROLE_RESOURCE_LIMIT).refine((items) => new Set(items).size === items.length);

export const roleSelection = z.strictObject({
  skills: skillNames,
  servers: z.array(serverPair.strict()).max(ROLE_RESOURCE_LIMIT)
    .refine((items) => new Set(items.map(serverKey)).size === items.length),
});
export type RoleSelection = z.output<typeof roleSelection>;

export function mapServerNames(servers: readonly ServerPair[], clean: (text: string) => string): ServerPair[] {
  return servers.map(({ pluginId, serverId }) => ({ pluginId: clean(pluginId), serverId: clean(serverId) }));
}

export function mapResourceNames(selection: RoleSelection, clean: (text: string) => string): RoleSelection {
  const servers = mapServerNames(selection.servers, clean);
  return { skills: [...new Set(selection.skills.map(clean))], servers: [...new Map(servers.map((server) => [serverKey(server), server])).values()] };
}

export const EMPTY_ROLE_SELECTION: RoleSelection = { skills: [], servers: [] };
export const SERVER_STATES = ["idle", "ready", "error", "disabled", "needs-approval", "needs-auth"] as const;
export type ResourceServer = ServerPair & { state: (typeof SERVER_STATES)[number]; selectable: boolean };
export interface ResourceSkill {
  readonly name: string;
  readonly scope: string;
  readonly pluginId: string | null;
}

export interface RoleResources {
  readonly roleId: string;
  readonly selected: RoleSelection;
  readonly skills: readonly ResourceSkill[];
  readonly servers: readonly ResourceServer[];
  readonly serversAvailable: boolean;
}
