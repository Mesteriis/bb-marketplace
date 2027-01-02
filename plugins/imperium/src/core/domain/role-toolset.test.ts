import { expect, it } from "vitest";
import { claudeSettings, type InstalledTools, type RoleToolset } from "./role-toolset.ts";

const installed: InstalledTools = {
  skills: [
    { name: "go", plugin: null, path: "/user/go" },
    { name: "ux", plugin: null, path: "/project/ux" },
    { name: "test-driven-development", plugin: "superpowers@claude-plugins-official", path: "/superpowers/tdd" },
  ],
  plugins: ["bb-global-skills@inline", "superpowers@claude-plugins-official", "owner-guard@local"],
  servers: ["serena", "graph", "bb-bridge"],
};

const selected: RoleToolset = {
  strict: true, bridge: [], skills: ["go", "test-driven-development", "lost-skill"],
  servers: [{ pluginId: "tools", serverId: "graph" }, { pluginId: "tools", serverId: "lost-server" }],
  builtins: ["Read", "Write", "FutureBuiltin"],
};

it("настраивает Claude точными запретами и оставляет сдачу, охранный плагин и выбранные средства", () => {
  expect(claudeSettings(selected, installed, ["mcp__bb-bridge__imperium_result_report"])).toEqual({
    settings: {
      skillOverrides: { ux: "off" },
      enabledPlugins: { "bb-global-skills@inline": false, "superpowers@claude-plugins-official": false },
      deniedMcpServers: [{ serverName: "serena" }, { serverName: "graph" }],
      permissions: { deny: expect.arrayContaining([
        "AskUserQuestion", "NotebookEdit", "mcp__bb-bridge__i", "mcp__bb-bridge__imperiumx*", "mcp__bb-bridge___*", "mcp__bb-bridge__9*",
      ]) },
    },
    links: [{ name: "go", path: "/user/go" }, { name: "test-driven-development", path: "/superpowers/tdd" }],
    missing: ["lost-skill", "FutureBuiltin"],
  });
});

it("выбор одноимённого навыка использует первый путь из каталога", () => {
  const snapshot = { ...installed, skills: [...installed.skills, { name: "go", plugin: "bb-global-skills@inline", path: "/bb/go" }] };
  expect(claudeSettings({ strict: true, bridge: [], skills: ["go"], servers: [], builtins: ["Read"] }, snapshot, ["imperium_result_report"]).links).toEqual([{ name: "go", path: "/user/go" }]);
});

it("выключенная строгая настройка сохраняет обычный запуск", () => {
  expect(claudeSettings({ ...selected, strict: false }, installed, [])).toEqual({ settings: {}, links: [], missing: [] });
});


it("запрещает новые имена моста без каталога и разрешает Agent Plugins только выбранным ролям", () => {
  const ordinary = claudeSettings({ strict: true, bridge: [], skills: [], servers: [], builtins: [] }, installed, []);
  const bridge = claudeSettings(selected, installed, []);
  const denied = (value: typeof bridge, name: string) => {
    const { permissions } = value.settings as { permissions: { deny: string[] } };
    return permissions.deny.some(rule => rule.endsWith("*") ? name.startsWith(rule.slice(0, -1)) : name === rule);
  };
  const names = ["i", "imperiumx", "_under", "Upper", "9nine", "new_plugin_tool", "agent_plugins_call", "imperium_result_report"];
  expect(names.map(name => denied(ordinary, "mcp__bb-bridge__" + name))).toEqual([true, true, true, true, true, true, true, false]);
  expect(names.map(name => denied(bridge, "mcp__bb-bridge__" + name))).toEqual([true, true, true, true, true, true, false, false]);
});

it("добавляет разрешённый префикс и одно точное имя без разрешения его продолжений", () => {
  const { settings } = claudeSettings({ ...selected, bridge: ["git_dashboard_", "sql_query"] }, installed, []);
  const { permissions: { deny } } = settings as { permissions: { deny: string[] } };
  const names = ["git_dashboard_read", "git_dashboardx", "sql_query", "sql_query_more", "sql_other", "imperium_result_report"];
  expect(names.map(name => deny.some(rule => {
    const full = "mcp__bb-bridge__" + name;
    return rule.endsWith("*") ? full.startsWith(rule.slice(0, -1)) : full === rule;
  }))).toEqual([false, true, false, true, true, false]);
});

it("широкий префикс роли не открывает Agent Plugins без выбранного сервера", () => {
  const { settings } = claudeSettings({ strict: true, bridge: ["agent_"], skills: [], builtins: [], servers: [] }, installed, []);
  expect(settings).toMatchObject({ permissions: { deny: expect.arrayContaining(["mcp__bb-bridge__agent_plugins_*"]) } });
});

it("строгая роль сохраняет ToolSearch и закрывает невыбранные и общие инструменты", () => {
  const { settings } = claudeSettings({ strict: true, bridge: [], skills: [], builtins: ["Read", "Glob"], servers: [] }, installed, []);
  const { permissions: { deny } } = settings as { permissions: { deny: string[] } };
  expect(deny).toEqual(expect.arrayContaining(["Bash", "Edit", "Grep", "Skill", "Agent", "CronCreate", "EnterWorktree", "NotebookEdit", "PushNotification", "SendMessage"]));
  expect(deny).not.toContain("ToolSearch");
  expect(deny).not.toContain("Read");
  expect(deny).not.toContain("Glob");
  expect(deny).not.toContain("UnknownBuiltin");
});

it("выбор имени BB сохраняет исходный путь, а локальному навыку даёт короткое имя", () => {
  const found: InstalledTools = { ...installed, skills: [
    { name: "test-driven-development", plugin: null, path: "/other/tdd" },
    { name: "superpowers:test-driven-development", plugin: "superpowers", path: "/superpowers/tdd" },
  ] };
  const rendered = claudeSettings({
    strict: true, bridge: [], skills: ["superpowers:test-driven-development"], builtins: ["Skill"], servers: [],
  }, found, []);
  expect(rendered.links).toEqual([{ name: "test-driven-development", path: "/superpowers/tdd" }]);
  expect(rendered.missing).toEqual([]);
  expect(rendered.settings).toMatchObject({ skillOverrides: {}, enabledPlugins: { "superpowers@claude-plugins-official": false } });
});

it("выключает плагин навыков без hooks и отмечает оставшийся вместе с охраной навык", () => {
  const current: InstalledTools = { ...installed, skills: [
    { name: "plain:one", plugin: "plain", path: "/plain/one" },
    { name: "guard:two", plugin: "guard", path: "/guard/two" },
  ], plugins: ["plain@fixture", "guard@fixture"], skillPlugins: [
    { id: "plain@fixture", namespace: "plain", hooks: false },
    { id: "guard@fixture", namespace: "guard", hooks: true },
  ] };
  const rendered = claudeSettings({ strict: true, bridge: [], skills: [], builtins: [], servers: [] }, current, []);
  expect(rendered.settings).toMatchObject({ enabledPlugins: { "plain@fixture": false } });
  expect((rendered.settings as { enabledPlugins: object }).enabledPlugins).toEqual({ "plain@fixture": false });
  expect(rendered.missing).toEqual(["guard:two (оставлен вместе с хуками плагина)"]);
});
