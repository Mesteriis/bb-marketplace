import type { ServerPair } from "./role-resources.ts";
import { ROLE_BUILTINS } from "./role-toolset-defaults.ts";

export interface InstalledTools {
  skills: { name: string; plugin: string | null; path: string }[];
  plugins: string[];
  skillPlugins?: { id: string; namespace: string; hooks: boolean }[];
  servers: string[];
}

export interface RoleToolset {
  skills: string[];
  servers: ServerPair[];
  builtins: string[];
  /** Имя с завершающим «_» разрешает префикс, остальные имена совпадают целиком. */
  bridge: string[];
  strict: boolean;
}

// Для карточек эти функции доступны через поручение и инструменты Империума. ToolSearch нужен мосту BB.
const ALWAYS_DENY = [
  // Форма посреди хода останавливает карточку: вопрос исполнитель сдаёт отчётом `blocked`.
  "AskUserQuestion", "EnterPlanMode", "ExitPlanMode",
  "Agent", "Task", "TaskStop", "CronCreate", "CronDelete", "CronList", "EnterWorktree", "ExitWorktree", "ListAgents", "Monitor",
  "NotebookEdit", "PushNotification", "ReportFindings", "ScheduleWakeup", "SendMessage", "Workflow",
] as const;
const SKILL_PLUGINS = new Set(["bb-global-skills@inline", "superpowers@claude-plugins-official"]);
const BRIDGE = "bb-bridge";
const PREFIX = `mcp__${BRIDGE}__`;
const TOOL_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-";
export const isRoleCodeGraph = ({ pluginId, serverId }: ServerPair): boolean => pluginId === "imperium" && serverId === "code-graph";

function bridgeDeny(prefixes: readonly string[], exact: readonly string[]): string[] {
  const starts = new Map<string, Set<string>>();
  for (const prefix of [...prefixes, ...exact]) {
    for (let index = 0; index < prefix.length; index++) {
      const start = prefix.slice(0, index);
      const next = starts.get(start) ?? new Set<string>();
      next.add(prefix[index]!);
      starts.set(start, next);
    }
  }
  for (const name of exact) if (!starts.has(name)) starts.set(name, new Set());
  return [...starts].filter(([start]) => !prefixes.some(prefix => start.startsWith(prefix))).flatMap(([start, next]) => [
    ...(exact.includes(start) ? [] : [PREFIX + start]),
    ...[...TOOL_ALPHABET].filter(letter => !next.has(letter)).map(letter => PREFIX + start + letter + "*"),
  ]);
}

export const roleSkillLocalName = (name: string): string => name.slice(name.lastIndexOf(":") + 1);

function skillSettings(names: readonly string[], installed: InstalledTools) {
  const links = new Map<string, string>();
  const missing: string[] = [];
  for (const name of names) {
    const match = installed.skills.find(skill => skill.name === name);
    const localName = roleSkillLocalName(name);
    const previous = links.get(localName);
    if (!match || (previous !== undefined && previous !== match.path)) missing.push(name);
    else links.set(localName, match.path);
  }
  const skillOverrides = Object.fromEntries(installed.skills.filter(({ name, plugin }) => plugin === null && !links.has(name))
    .map(({ name }) => [name, "off"]));
  return { skillOverrides, links: [...links].map(([name, path]) => ({ name, path })), missing };
}

function pluginSettings(installed: InstalledTools) {
  const withSkills = (installed.skillPlugins ?? []).filter(({ namespace }) =>
    installed.skills.some(skill => skill.name.startsWith(namespace + ":")));
  const disabled = new Set([...installed.plugins.filter(name => SKILL_PLUGINS.has(name)),
    ...withSkills.filter(plugin => !plugin.hooks).map(plugin => plugin.id)]);
  const guarded = withSkills.filter(plugin => plugin.hooks && !disabled.has(plugin.id));
  const missing = installed.skills.filter(skill => guarded.some(plugin => skill.name.startsWith(plugin.namespace + ":")))
    .map(skill => skill.name + " (оставлен вместе с хуками плагина)");
  return { enabledPlugins: Object.fromEntries([...disabled].map(name => [name, false])), missing };
}

export function claudeSettings(toolset: RoleToolset, installed: InstalledTools, own: readonly string[]): {
  settings: object; links: { name: string; path: string }[]; missing: string[];
} {
  if (!toolset.strict) return { settings: {}, links: [], missing: [] };
  const extensions = toolset.bridge.filter(name => /^[A-Za-z0-9_-]+$/u.test(name));
  const prefixes = ["imperium_", ...extensions.filter(name => name.endsWith("_"))];
  const agentPlugins = toolset.servers.some(server => !isRoleCodeGraph(server));
  if (agentPlugins) prefixes.push("agent_plugins_");
  // Не расширяем профиль произвольной строкой и не записываем настройку, запрещающую сдачу.
  if (own.some(name => !prefixes.some(prefix => (name.startsWith(PREFIX) ? name.slice(PREFIX.length) : name).startsWith(prefix)))) {
    throw Error("own_tool_prefix");
  }
  const skills = skillSettings(toolset.skills, installed);
  const deniedMcpServers = installed.servers.filter(name => name !== BRIDGE).map(serverName => ({ serverName }));
  const plugins = pluginSettings(installed);
  const builtins = new Set<string>(ROLE_BUILTINS);
  const deniedBuiltins = [...ALWAYS_DENY, ...ROLE_BUILTINS.filter(name => !toolset.builtins.includes(name))];
  const deniedBridge = bridgeDeny(prefixes, extensions.filter(name => !name.endsWith("_")));
  if (!agentPlugins) deniedBridge.push(PREFIX + "agent_plugins_*");
  return {
    settings: { skillOverrides: skills.skillOverrides, enabledPlugins: plugins.enabledPlugins, deniedMcpServers,
      permissions: { deny: [...new Set([...deniedBuiltins, ...deniedBridge])] } },
    links: skills.links,
    missing: [...new Set([...skills.missing, ...plugins.missing, ...toolset.builtins.filter(name => !builtins.has(name))])],
  };
}
