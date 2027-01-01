import { execFileSync } from "node:child_process";
import { chmod, stat, mkdtemp, mkdir, readFile, readlink, rm, symlink, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { writeToolsetFiles } from "../src/adapters/bb/role-toolset-files.ts";
import { roleToolsetHandlers, rootLanguageSkill } from "../src/adapters/bb/role-toolset-host.ts";
import { createRoleToolsetLaunch } from "../src/adapters/bb/role-toolset-launch.ts";
import { createThreadsAdapter } from "../src/adapters/bb/threads.ts";
import { createFakeBb } from "./support/fake-bb.ts";

const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
async function gitCopies() {
  const root = await mkdtemp(join(tmpdir(), "toolset-git-"));
  const home = join(root, "owner"), first = join(root, "first"), second = join(root, "second"), skill = join(root, "skill");
  await mkdir(home);
  await mkdir(skill);
  git(home, "init", "-q");
  git(home, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "-qm", "base", "--allow-empty");
  git(home, "worktree", "add", "-q", "--detach", first);
  git(home, "worktree", "add", "-q", "--detach", second);
  return { first, second, skill, exclude: join(home, ".git/info/exclude"), close: () => rm(root, { recursive: true, force: true }) };
}

it("дополняет локальные настройки и при повторе не дублирует строки исключений и ссылки", async () => {
  const box = await mkdtemp(join(tmpdir(), "toolset-files-"));
  try {
    const worktree = join(box, "copy"), skill = join(box, "skill"), exclude = join(box, "exclude");
    await mkdir(join(worktree, ".claude"), { recursive: true });
    await mkdir(skill);
    await writeFile(exclude, "# Владелец\n");
    const file = join(worktree, ".claude/settings.local.json");
    await writeFile(file, JSON.stringify({ hooks: { Stop: [] }, permissions: { deny: ["Danger"], allow: ["Read"] } }));
    const settings = { permissions: { deny: ["NotebookEdit"] } };
    const links = [{ name: "fixture-skill", path: skill }];
    await writeToolsetFiles(worktree, exclude, settings, links);
    await writeToolsetFiles(worktree, exclude, settings, links);
    expect(JSON.parse(await readFile(file, "utf8"))).toEqual({ hooks: { Stop: [] }, permissions: { deny: ["Danger", "NotebookEdit"], allow: ["Read"] } });
    expect(await readlink(join(worktree, ".claude/skills/fixture-skill"))).toBe(skill);
    expect(await readFile(exclude, "utf8")).toBe("# Владелец\n# Imperium toolset\n/.claude/settings.local.json\n# Imperium toolset\n/.claude/settings.local.json.imperium-*\n# Imperium toolset\n/.claude/skills/fixture-skill\n!/.claude/skills/fixture-skill/\n");
  } finally { await rm(box, { recursive: true, force: true }); }
});

it("локальная ссылка хранит короткое имя навыка Superpowers", async () => {
  const box = await mkdtemp(join(tmpdir(), "toolset-namespaced-"));
  try {
    const worktree = join(box, "copy"), skill = join(box, "skill"), exclude = join(box, "exclude");
    await mkdir(worktree);
    await mkdir(skill);
    await writeToolsetFiles(worktree, exclude, {}, [{ name: "test-driven-development", path: skill }]);
    expect(await readlink(join(worktree, ".claude/skills/test-driven-development"))).toBe(skill);
    expect(await readFile(exclude, "utf8")).toContain("# Imperium toolset\n/.claude/skills/test-driven-development\n");
  } finally { await rm(box, { recursive: true, force: true }); }
});

it("общее исключение прячет ссылку, но не настоящий навык соседней копии", async () => {
  const box = await gitCopies();
  try {
    await writeFile(box.exclude, "# Imperium toolset\n/.claude/skills/tdd\n");
    await writeToolsetFiles(box.first, box.exclude, {}, [{ name: "tdd", path: box.skill }]);
    await mkdir(join(box.second, ".claude/skills/tdd"), { recursive: true });
    await writeFile(join(box.second, ".claude/skills/tdd/SKILL.md"), "Несданный текст");
    expect(git(box.first, "status", "--short", "-uall")).toBe("");
    expect(git(box.second, "status", "--short", "-uall")).toBe("?? .claude/skills/tdd/SKILL.md");
    expect(await roleToolsetHandlers.roleToolsetCopyClean({ cwd: box.second, heads: [git(box.second, "rev-parse", "HEAD")] },
      { signal: new AbortController().signal })).toEqual({ clean: false });
    expect(await readFile(box.exclude, "utf8")).toContain("/.claude/skills/tdd\n!/.claude/skills/tdd/\n");
  } finally { await box.close(); }
});

it("отказ Git игнорировать файл останавливает подготовку до записи обоих файлов", async () => {
  const box = await gitCopies();
  try {
    await writeFile(join(box.first, ".gitignore"), "!/.claude/settings.local.json\n");
    await expect(writeToolsetFiles(box.first, box.exclude, {}, [{ name: "tdd", path: box.skill }], async paths =>
      paths.every(path => { try { return git(box.first, "check-ignore", "--", path) === path; } catch { return false; } })))
      .rejects.toThrow("toolset_not_ignored");
    expect(git(box.first, "status", "--short", "-uall")).toBe("?? .gitignore");
    await expect(readFile(join(box.first, ".claude/settings.local.json"), "utf8")).rejects.toMatchObject({ code: "ENOENT" });
    await expect(readlink(join(box.first, ".claude/skills/tdd"))).rejects.toMatchObject({ code: "ENOENT" });
  } finally { await box.close(); }
});

it("игнорируемый несданный файл защищает копию, принятую сдачу игнорируемые файлы не задерживают", async () => {
  const box = await gitCopies();
  try {
    await writeFile(box.exclude, "/private-draft.txt\n");
    await writeFile(join(box.first, "private-draft.txt"), "Несданный текст");
    const heads = [git(box.first, "rev-parse", "HEAD")];
    const signal = new AbortController().signal;
    expect(await roleToolsetHandlers.roleToolsetCopyClean({ cwd: box.first, heads, accepted: false }, { signal })).toEqual({ clean: false });
    expect(await roleToolsetHandlers.roleToolsetCopyClean({ cwd: box.first, heads, accepted: true }, { signal })).toEqual({ clean: true });
  } finally { await box.close(); }
});

it("у сироты Git сверяет вершину с базовой веткой, а пропавшую базу отмечает", async () => {
  const box = await gitCopies();
  try {
    git(box.first, "branch", "starting-base");
    const signal = new AbortController().signal;
    expect(await roleToolsetHandlers.roleToolsetCopyClean({ cwd: box.first, heads: [], baseBranch: "starting-base" }, { signal })).toEqual({ clean: true });
    expect(await roleToolsetHandlers.roleToolsetCopyClean({ cwd: box.first, heads: [], baseBranch: "gone" }, { signal })).toEqual({ clean: false, reason: "toolset_cleanup_base_missing" });
  } finally { await box.close(); }
});

it("повтор заменяет только запреты плагина и называет закрытый владельцем Read", async () => {
  const box = await gitCopies();
  try {
    await mkdir(join(box.first, ".claude"));
    const at = join(box.first, ".claude/settings.local.json");
    await writeFile(at, JSON.stringify({ permissions: { deny: ["Read", "Write"] }, skillOverrides: { owner: "off" } }));
    const first = await writeToolsetFiles(box.first, box.exclude, {
      permissions: { deny: ["Read", "Bash"] }, skillOverrides: { tdd: "off" }, deniedMcpServers: [{ serverName: "old" }],
    }, []);
    const second = await writeToolsetFiles(box.first, box.exclude, { permissions: { deny: ["Edit"] } }, [], undefined, first?.applied, ["Read"]);
    expect(JSON.parse(await readFile(at, "utf8"))).toEqual({ permissions: { deny: ["Read", "Write", "Edit"] }, skillOverrides: { owner: "off" } });
    expect(second?.missing).toEqual(["Read"]);
  } finally { await box.close(); }
});

it("у проекта без карты язык читается по манифесту в корне копии", async () => {
  const box = await gitCopies();
  try {
    await mkdir(join(box.first, "sub"));
    await writeFile(join(box.first, "sub/go.mod"), "module nested");
    expect(await rootLanguageSkill(box.first)).toBeUndefined();
    await writeFile(join(box.first, "Cargo.toml"), "[package]");
    expect(await rootLanguageSkill(box.first)).toBe("rust");
  } finally { await box.close(); }
});

it("уборка без принятой сдачи пропускает только наши неизменённые служебные файлы", async () => {
  const box = await gitCopies();
  try {
    const { applied } = await writeToolsetFiles(box.first, box.exclude, {}, [{ name: "tdd", path: box.skill }]);
    const input = { cwd: box.first, heads: [git(box.first, "rev-parse", "HEAD")], applied };
    const signal = new AbortController().signal;
    expect(await roleToolsetHandlers.roleToolsetCopyClean(input, { signal })).toEqual({ clean: true });
    await writeFile(join(box.first, ".claude/settings.local.json"), '{"добавлено":"владельцем"}');
    expect(await roleToolsetHandlers.roleToolsetCopyClean(input, { signal })).toEqual({ clean: false });
  } finally { await box.close(); }
});

async function fakeClaude(directory: string) {
  const home = join(directory, "home"), bin = join(home, ".local/bin");
  await mkdir(bin, { recursive: true });
  const output = '{"type":"system","subtype":"init","claude_code_version":"2.1.358","tools":[],"skills":[],"mcp_servers":[]}';
  const claude = join(bin, "claude");
  await writeFile(claude, "#!/bin/sh\nprintf '%s\\n' '" + output + "'\n", { mode: 0o700 });
  vi.stubEnv("HOME", home);
}

it("главный тред stopAtOnce запускается в подготовленной копии с пустым набором роли", async () => {
  const box = await gitCopies();
  try {
    await fakeClaude(box.skill);
    const fake = createFakeBb();
    const launch = createRoleToolsetLaunch({
      create: async () => ({ id: "main-copy", path: box.first, status: "ready" }),
      get: async () => undefined, find: async () => undefined, occupied: async () => false,
      head: async () => git(box.first, "rev-parse", "HEAD"), skills: async () => [],
      prepare: (_host, input, signal) => roleToolsetHandlers.prepareRoleToolset(input, { signal }),
      clean: async () => false, remove: async () => {}, load: () => undefined, save: () => {}, list: () => [],
      forget: () => {}, role: () => undefined, observe: () => {}, now: () => 1,
    });
    const port = createThreadsAdapter(fake.sdk, undefined, "imperium", undefined, launch.prepare);
    const result = await port.spawnThread({
      projectId: "p1", providerId: "claude-code", model: "sonnet", title: "Заявка", prompt: "Начало",
      metadata: { kind: "main", clusterId: "c1", runId: "r1" }, stopAtOnce: true,
      environment: { type: "host", hostId: "h1", workspace: { type: "managed-worktree", baseBranch: { kind: "default" } } },
    });
    expect(result.ok).toBe(true);
    expect(fake.calls.find(call => call.method === "threads.spawn")?.args).toMatchObject({
      environment: { type: "reuse", environmentId: "main-copy" },
    });
    const settings = JSON.parse(await readFile(join(box.first, ".claude/settings.local.json"), "utf8"));
    expect(settings.permissions.deny).toEqual(expect.arrayContaining(["Read", "NotebookEdit"]));
    expect(settings.permissions.deny).not.toContain("ToolSearch");
    expect(git(box.first, "status", "--short", "-uall")).toBe("");
  } finally { vi.unstubAllEnvs(); await box.close(); }
});

it("prepareRoleToolset пишет файлы в чистой копии и отказывает при отрицании в .gitignore", async () => {
  const box = await gitCopies();
  try {
    await fakeClaude(box.skill);
    await writeFile(join(box.skill, "SKILL.md"), "# Навык");
    const input = {
      cwd: box.first, selected: { strict: true, bridge: [], skills: ["tdd"], servers: [], builtins: ["Read"] },
      skills: [{ name: "tdd", path: box.skill, plugin: null }], legacyBuiltins: false,
    };
    const signal = new AbortController().signal;
    expect(await roleToolsetHandlers.prepareRoleToolset(input, { signal })).toMatchObject({ missing: [] });
    expect(JSON.parse(await readFile(join(box.first, ".claude/settings.local.json"), "utf8"))).toMatchObject({
      permissions: { deny: expect.arrayContaining(["NotebookEdit"]) },
    });
    expect(await readlink(join(box.first, ".claude/skills/tdd"))).toBe(box.skill);
    expect(git(box.first, "status", "--short", "-uall")).toBe("");
    await writeFile(join(box.second, ".gitignore"), "!/.claude/settings.local.json\n");
    await expect(roleToolsetHandlers.prepareRoleToolset({ ...input, cwd: box.second }, { signal })).rejects.toThrow("toolset_not_ignored");
    await expect(readFile(join(box.second, ".claude/settings.local.json"))).rejects.toMatchObject({ code: "ENOENT" });
  } finally { vi.unstubAllEnvs(); await box.close(); }
});

it("при замене запрета оставляет добавленное владельцем одинаковое вхождение", async () => {
  const box = await gitCopies();
  try {
    const { applied } = await writeToolsetFiles(box.first, box.exclude, {
      permissions: { deny: ["Bash"] }, deniedMcpServers: [{ serverName: "old" }],
    }, []);
    const file = join(box.first, ".claude/settings.local.json");
    await writeFile(file, JSON.stringify({
      permissions: { deny: ["Bash", "Write", "Bash"] }, deniedMcpServers: [{ serverName: "old" }, { serverName: "old" }],
    }));
    await writeToolsetFiles(box.first, box.exclude, {}, [], undefined, applied);
    expect(JSON.parse(await readFile(file, "utf8"))).toEqual({ permissions: { deny: ["Write", "Bash"] }, deniedMcpServers: [{ serverName: "old" }] });
  } finally { await box.close(); }
});

it("обновление общего exclude сохраняет права и CRLF", async () => {
  const box = await gitCopies();
  try {
    await writeFile(box.exclude, "# мой комментарий\r\n# Imperium toolset\r\n/.claude/skills/tdd\r\n");
    await chmod(box.exclude, 0o640);
    await writeToolsetFiles(box.first, box.exclude, {}, [{ name: "tdd", path: box.skill }]);
    expect((await stat(box.exclude)).mode & 0o777).toBe(0o640);
    expect(await readFile(box.exclude, "utf8")).toBe("# мой комментарий\r\n# Imperium toolset\r\n/.claude/skills/tdd\r\n!/.claude/skills/tdd/\r\n# Imperium toolset\r\n/.claude/settings.local.json\r\n# Imperium toolset\r\n/.claude/settings.local.json.imperium-*\r\n");
  } finally { await box.close(); }
});

it("после обрыва перед записью в журнал копия узнаёт свои файлы, но не чужие правки и коммиты", async () => {
  const box = await gitCopies();
  try {
    await fakeClaude(box.skill);
    await writeFile(join(box.skill, "SKILL.md"), "# Навык");
    const signal = new AbortController().signal;
    await roleToolsetHandlers.prepareRoleToolset({
      cwd: box.first, selected: { strict: true, bridge: [], skills: ["tdd"], servers: [], builtins: ["Read"] },
      skills: [{ name: "tdd", path: box.skill, plugin: null }], legacyBuiltins: false,
    }, { signal });
    const clean = (cwd: string, heads: string[] = []) => roleToolsetHandlers.roleToolsetCopyClean({ cwd, heads }, { signal });
    const settings = join(box.first, ".claude/settings.local.json"), ours = await readFile(settings, "utf8");
    expect(await clean(box.first)).toEqual({ clean: true });
    expect(await clean(box.first, [git(box.first, "rev-parse", "HEAD")])).toEqual({ clean: true });
    await writeFile(settings + ".imperium-оборвано", ours);
    expect(await clean(box.first)).toEqual({ clean: true });
    await writeFile(settings, '{"владелец":true}');
    expect(await clean(box.first)).toEqual({ clean: false });
    await writeFile(settings, ours);
    await symlink(box.second, join(box.first, ".claude/skills/чужой"));
    expect(await clean(box.first)).toEqual({ clean: false });
    await unlink(join(box.first, ".claude/skills/чужой"));
    git(box.first, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "-qm", "чужая работа", "--allow-empty");
    expect(await clean(box.first)).toEqual({ clean: false });
    git(box.first, "tag", "own", "HEAD~1");
    git(box.first, "switch", "-qc", "own");
    expect(await clean(box.first)).toEqual({ clean: false });
  } finally { vi.unstubAllEnvs(); await box.close(); }
});

it("проба Claude не повторяется при смене .claude.json и доделывается после срока первого пуска", async () => {
  const box = await gitCopies();
  try {
    await fakeClaude(box.skill);
    const bin = join(box.skill, "home/.local/bin/claude"), log = join(box.skill, "calls");
    const body = await readFile(bin, "utf8");
    await writeFile(bin, body.replace("\n", `\necho x >> '${log}'\nsleep 1\n`));
    const input = { cwd: box.first, selected: { strict: true, bridge: [], skills: [], servers: [], builtins: ["Read"] }, skills: [], legacyBuiltins: false };
    await expect(roleToolsetHandlers.prepareRoleToolset(input, { signal: AbortSignal.timeout(300) })).rejects.toThrow();
    await writeFile(join(box.skill, "home/.claude.json"), "{}");
    await roleToolsetHandlers.prepareRoleToolset(input, { signal: new AbortController().signal });
    await writeFile(join(box.skill, "home/.claude.json"), '{"mcpServers":{}}');
    await roleToolsetHandlers.prepareRoleToolset(input, { signal: new AbortController().signal });
    expect(await readFile(log, "utf8")).toBe("x\n");
  } finally { vi.unstubAllEnvs(); await box.close(); }
});
