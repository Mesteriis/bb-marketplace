import { z } from "zod";
import { ROLE_SERVER_LIMIT, bridgeNames, mapResourceNames, mapServerNames, resourceName, roleSelection, sameServer, serverKey, skillNames, type RoleSelection, type ServerPair } from "../../domain/role-resources.ts";
import { roleTexts } from "../../domain/role-versions.ts";
import { defaultRoleToolset, ROLE_CODE_GRAPH, roleBuiltins } from "../../domain/role-toolset-defaults.ts";
import { canonicalJson } from "../../storage/hash-chain.ts";
import { isBuiltinRole } from "../../storage/profiles.ts";
import { roleResourcesKey } from "../../storage/role-resources.ts";
import { canonicalRoleSelection as canonical, createRoleVersion, readRoleVersion, saveRoleVersion } from "../../storage/role-versions.ts";
import { cleanerOf } from "../../storage/sanitizer.ts";
import type { OperationContext, OperationHandler } from "../registry.ts";
import { reject } from "./codes.ts";
import type { OperationDef } from "./register.ts";
import { copyRoleIdentity, requireRev, type RosterDeps } from "./roster.ts";
import { parsePayload } from "./shared.ts";

const pair = z.strictObject({ plugin_id: resourceName, server_id: resourceName })
  .transform(({ plugin_id, server_id }) => ({ pluginId: plugin_id, serverId: server_id }));
const selection = z.strictObject({
  skills: skillNames,
  servers: z.array(pair).max(ROLE_SERVER_LIMIT).refine((items) => new Set(items.map(serverKey)).size === items.length),
});
const body = selection.extend({ role_id: resourceName, expected: selection });

// Схема транспорта проверяет форму. Преобразование пар применяется в операции к исходному телу.
const wireSelection = z.strictObject({ skills: z.array(z.string()), servers: z.array(z.strictObject({ plugin_id: z.string(), server_id: z.string() })) });
export const ROLE_RESOURCES_PAYLOAD = wireSelection.extend({ role_id: resourceName, expected: wireSelection });

export const ROLE_SAVE_PAYLOAD = z.strictObject({
  roleId: resourceName, expectedVersion: z.int().positive(),
  duties: z.string(), instructions: z.string(), selected: wireSelection,
  strict: z.boolean().optional(), builtins: z.array(z.string()).optional(), bridge: z.array(z.string()).optional(),
});
export const ROLE_COPY_PAYLOAD = z.strictObject({ roleId: resourceName, expectedVersion: z.int().positive().optional() });

const save = ROLE_SAVE_PAYLOAD.extend({ selected: selection, builtins: roleBuiltins.optional(), bridge: bridgeNames.optional() });
export const proposedRoleSave = (raw: unknown) => save.safeParse(raw);

export function addedServers(next: readonly ServerPair[], previous: readonly ServerPair[]): ServerPair[] {
  return next.filter((item) => !previous.some((before) => sameServer(item, before)));
}

export const proposedRoleResources = (raw: unknown) => body.safeParse(raw);

const currentVersion = (ctx: OperationContext, id: string) => readRoleVersion(ctx.tx, id) ?? reject("role_not_found");
const stamp = (ctx: OperationContext) => ({ at: ctx.now, by: ctx.actor.id });
const journal = ({ roleId, version, hash }: ReturnType<typeof currentVersion>) => ({ role_id: roleId, version, hash });

function checkServers(selected: RoleSelection, previous: RoleSelection, approved: readonly ServerPair[]): void {
  for (const item of addedServers(selected.servers, previous.servers)) {
    if (!sameServer(item, ROLE_CODE_GRAPH) && !approved.some((row) => sameServer(item, row))) {
      reject("server_not_approved", { plugin_id: item.pluginId, server_id: item.serverId });
    }
  }
}

function cleanSelection(ctx: OperationContext, selection: RoleSelection): RoleSelection {
  const clean = cleanerOf(ctx.tx);
  const mapped = mapResourceNames(selection, (text) => clean?.text(text) ?? text);
  const checked = roleSelection.safeParse(mapped);
  return checked.success ? canonical(checked.data) : reject("invalid_payload", { field: "selected" });
}

function updateRoleResources(allowed: () => readonly ServerPair[]): OperationHandler {
  return (ctx) => {
    const { role_id, expected, ...selected } = parsePayload(body, ctx);
    requireRev(ctx, "forbidden");
    const previous = currentVersion(ctx, role_id);
    if (canonicalJson(cleanSelection(ctx, expected)) !== canonicalJson(cleanSelection(ctx, previous.selected))) reject("settings_changed");
    checkServers(selected, previous.selected, allowed());
    const next = cleanSelection(ctx, selected);
    const toolsetOrigin = previous.toolsetOrigin === "default" && canonicalJson(next) !== canonicalJson(previous.selected) ? "owner" as const : previous.toolsetOrigin;
    const current = saveRoleVersion(ctx.tx, previous, { duties: previous.duties, instructions: previous.instructions, selected: next, toolsetOrigin }, stamp(ctx));
    return { entityRefs: [{ type: "setting", id: roleResourcesKey(role_id), rev: 0 }], newRev: current.version, payload: journal(current) };
  };
}

export function checkedRoleText(ctx: OperationContext, field: keyof typeof roleTexts.shape, text: string): string {
  const plain = text.replace(/\r\n?/g, "\n").replace(/[\x00-\x08\x0b-\x1f\x7f]/g, "").trim();
  if (!roleTexts.shape[field].safeParse(plain).success) reject("invalid_payload", { field });
  const clean = cleanerOf(ctx.tx)?.text(plain) ?? plain;
  if (!roleTexts.shape[field].safeParse(clean).success) reject("invalid_payload", { field });
  return clean;
}

function saveRole(allowed: () => readonly ServerPair[]): OperationHandler {
  return (ctx) => {
    const { roleId, expectedVersion, selected, duties, instructions, strict, builtins, bridge } = parsePayload(save, ctx);
    requireRev(ctx, "forbidden");
    const previous = currentVersion(ctx, roleId);
    if (previous.version !== expectedVersion) reject("settings_changed");
    checkServers(selected, previous.selected, allowed());
    const next = cleanSelection(ctx, selected);
    const settings = { strict: strict ?? previous.strict, builtins: builtins?.slice().sort() ?? previous.builtins, bridge: bridge?.slice().sort() ?? previous.bridge };
    const current = saveRoleVersion(ctx.tx, previous, {
      duties: checkedRoleText(ctx, "duties", duties), instructions: checkedRoleText(ctx, "instructions", instructions),
      selected: next, ...settings, toolsetOrigin: originFor(previous, next, settings),
    }, stamp(ctx));
    return { entityRefs: [{ type: "agent_role", id: roleId, rev: current.version }], newRev: current.version, payload: journal(current) };
  };
}

function originFor(previous: ReturnType<typeof currentVersion>, selected: RoleSelection,
  settings: { strict?: boolean | undefined; builtins?: string[] | undefined; bridge?: string[] | undefined }) {
  const current = { ...selected, ...settings };
  const before = { ...previous.selected, strict: previous.strict, builtins: previous.builtins, bridge: previous.bridge };
  if (canonicalJson(current) === canonicalJson(before)) return previous.toolsetOrigin;
  const defaults = defaultRoleToolset(previous.typicalRoleId ?? previous.roleId);
  return defaults && canonicalJson(current) === canonicalJson(defaults) ? "default" : "owner";
}

function copyRole(deps: RosterDeps, allowed: () => readonly ServerPair[]): OperationHandler {
  return (ctx) => {
    const { roleId, expectedVersion } = parsePayload(ROLE_COPY_PAYLOAD, ctx);
    requireRev(ctx, "forbidden");
    const source = currentVersion(ctx, roleId);
    if (expectedVersion !== undefined && source.version !== expectedVersion) reject("settings_changed");
    const builtin = isBuiltinRole(ctx.tx, roleId);
    const { id, ...identity } = copyRoleIdentity(deps, ctx, roleId, builtin);
    const approved = [...allowed(), ROLE_CODE_GRAPH];
    const clean = cleanerOf(ctx.tx);
    const skippedServers = mapServerNames(addedServers(source.selected.servers, approved), (text) => clean?.text(text) ?? text);
    const servers = source.selected.servers.filter((item) => approved.some((row) => sameServer(item, row)));
    const copy = createRoleVersion(ctx.tx, {
      ...identity, roleId: id, version: 1,
      duties: checkedRoleText(ctx, "duties", source.duties), instructions: checkedRoleText(ctx, "instructions", source.instructions),
      selected: cleanSelection(ctx, { skills: source.selected.skills, servers }),
      strict: source.strict, builtins: source.builtins, bridge: source.bridge, toolsetOrigin: source.toolsetOrigin,
      typicalRoleId: builtin ? roleId : source.typicalRoleId, copiedFrom: { roleId, version: source.version, skippedServers },
    }, stamp(ctx));
    return {
      entityRefs: [{ type: "agent_role", id, rev: 1 }], newRev: 1,
      payload: { ...journal(copy), source_role_id: roleId, source_version: source.version },
    };
  };
}

export function roleVersionOperations(deps: RosterDeps, allowed: () => readonly ServerPair[]): readonly OperationDef[] {
  const common = ["invalid_payload", "scope_mismatch", "role_not_found", "settings_changed"] as const;
  return [
    { name: "role.resources.set", handler: updateRoleResources(allowed), errors: [...common, "server_not_approved"] },
    { name: "role.save", handler: saveRole(allowed), errors: [...common, "server_not_approved"] },
    { name: "role.copy", handler: copyRole(deps, allowed), errors: [...common, "role_name_taken", "rights_outside_template"] },
  ];
}
