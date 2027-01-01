import { z } from "zod";

export const appliedToolsetFiles = z.object({
  deny: z.array(z.string()), skills: z.array(z.string()), plugins: z.array(z.string()), servers: z.array(z.string()),
  settingsHash: z.string().optional(), links: z.array(z.object({ name: z.string(), path: z.string() })),
});
export type AppliedToolsetFiles = z.infer<typeof appliedToolsetFiles>;

export function settingsObject(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw Error("toolset_settings_invalid");
  return value as Record<string, unknown>;
}

function rows<T>(old: readonly T[], wanted: readonly T[], recorded: readonly string[], key: (value: T) => string) {
  const remaining = [...recorded];
  const foreign = old.filter(value => {
    const at = remaining.indexOf(key(value));
    if (at < 0) return true;
    remaining.splice(at, 1);
    return false;
  });
  const existing = new Set(foreign.map(key));
  const written = [...new Map(wanted.filter(value => !existing.has(key(value)))
    .map(value => [key(value), value])).values()];
  return { foreign, written: written.map(key), all: [...foreign, ...written] };
}

function options(old: unknown, wanted: unknown, recorded: readonly string[], marker: false | "off") {
  const foreign = Object.fromEntries(Object.entries(settingsObject(old ?? {})).filter(([key, value]) => value !== marker || !recorded.includes(key)));
  const written = Object.entries(settingsObject(wanted ?? {})).filter(([key]) => !Object.hasOwn(foreign, key));
  return { foreign, written: written.map(([key]) => key), all: { ...foreign, ...Object.fromEntries(written) } };
}

function denyList(value: unknown): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || !value.every(rule => typeof rule === "string")) throw Error("toolset_settings_invalid");
  return value;
}

function serverKey(row: unknown): string {
  const value = settingsObject(row);
  return Object.keys(value).length === 1 && typeof value.serverName === "string" ? value.serverName : JSON.stringify(row);
}

function setting(key: string, value: Record<string, unknown> | unknown[]) {
  const empty = Array.isArray(value) ? value.length === 0 : Object.keys(value).length === 0;
  return empty ? {} : { [key]: value };
}

function matches(rule: string, name: string) {
  if (!rule.includes("*")) return rule === name;
  return new RegExp("^" + rule.split("*").map(piece => piece.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join(".*") + "$", "u").test(name);
}

/** Совпавшее чужое значение остаётся чужим. При повторе удаляем только записанные нами запреты. */
export function replaceToolsetSettings(old: Record<string, unknown>, patch: object, previous?: AppliedToolsetFiles, wanted: readonly string[] = []) {
  const requested = settingsObject(patch);
  const { permissions: oldPermissions, skillOverrides, enabledPlugins, deniedMcpServers, ...rest } = old;
  const { deny: oldDeny, ...permissions } = settingsObject(oldPermissions ?? {});
  const deny = rows(denyList(oldDeny), denyList(settingsObject(requested.permissions ?? {}).deny), previous?.deny ?? [], name => name);
  const skills = options(skillOverrides, requested.skillOverrides, previous?.skills ?? [], "off");
  const plugins = options(enabledPlugins, requested.enabledPlugins, previous?.plugins ?? [], false);
  const servers = rows(Array.isArray(deniedMcpServers) ? deniedMcpServers : [],
    Array.isArray(requested.deniedMcpServers) ? requested.deniedMcpServers : [], previous?.servers ?? [], serverKey);
  const blockedServers = new Set(servers.foreign.map(row => settingsObject(row).serverName));
  const missing = wanted.filter(name => skills.foreign[name] === "off" || deny.foreign.some(rule => matches(rule, name))
    || (name.startsWith("mcp__") && blockedServers.has(name.split("__")[1])));
  return {
    settings: { ...rest, ...setting("skillOverrides", skills.all), ...setting("enabledPlugins", plugins.all),
      ...setting("deniedMcpServers", servers.all), permissions: { ...permissions, deny: deny.all } },
    applied: { deny: deny.written, skills: skills.written, plugins: plugins.written, servers: servers.written },
    missing,
  };
}
