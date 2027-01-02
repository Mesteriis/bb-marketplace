import { constants } from "node:fs";
import { access, lstat, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { delimiter, dirname, isAbsolute, join, resolve } from "node:path";
import { z } from "zod";
import { claudeSettings, roleSkillLocalName, type InstalledTools } from "../../core/domain/role-toolset.ts";
import { projectLanguageSkill, ROLE_BUILTINS } from "../../core/domain/role-toolset-defaults.ts";
import { ContractInput, Strings, roleToolsetContract } from "./role-toolset-contract.ts";
import { createGitLaunch, workspaceGit } from "./projects-repo-facts-host.ts";
import { BRANCH_NAME, projectCodeRef } from "./project-code-ref.ts";
import { IN_PROGRESS } from "./request-branch-git.ts";
import { appliedToolsetFiles, type AppliedToolsetFiles } from "./role-toolset-settings.ts";
import { isSkillLinkName, ownedToolsetPaths, toolsetText, writeToolsetFiles } from "./role-toolset-files.ts";

const Settings = z.object({ mcpServers: z.record(z.string(), z.unknown()).optional(),
  projects: z.record(z.string(), z.object({ mcpServers: z.record(z.string(), z.unknown()).optional() })).optional() });
const Plugins = z.object({ plugins: z.record(z.string(), z.array(z.object({ installPath: z.string() }))) });
const Init = z.object({ type: z.literal("system"), subtype: z.literal("init"), claude_code_version: z.string(),
  tools: Strings, skills: Strings.default([]), mcp_servers: z.array(z.object({ name: z.string() })) });
type Probe = z.infer<typeof Init>;
const run = createGitLaunch();

// Настройки проверены опытом на этой версии; Claude обновляется сам, поэтому новее — тоже годится.
const CHECKED_CLAUDE = [2, 1, 358] as const;
export function knownClaude(version: string): boolean {
  const parts = /^(\d+)\.(\d+)\.(\d+)/u.exec(version)?.slice(1).map(Number);
  if (!parts) return false;
  const at = CHECKED_CLAUDE.findIndex((value, index) => parts[index] !== value);
  return at === -1 || parts[at]! > CHECKED_CLAUDE[at]!;
}

async function json(path: string): Promise<unknown> {
  const text = await toolsetText(path);
  return text === undefined ? undefined : JSON.parse(text);
}

let probeCache: { key: string; answer: Promise<Probe>; stop: AbortController; ready: boolean } | undefined;
/** Ответ зависит только от самой программы: каталог пробы пустой. Не успели к сроку пуска — ответ достанется следующему. */
async function claudeProbe(signal: AbortSignal, warming = false): Promise<Probe> {
  const home = homedir();
  const candidates = [join(home, ".local/bin/claude"), ...((process.env.PATH ?? "").split(delimiter).filter(Boolean).map(path => join(path, "claude")))];
  let command: string | undefined;
  for (const path of candidates) {
    if (await access(path, constants.X_OK).then(() => true, () => false)) { command = path; break; }
  }
  if (!command) throw Error("toolset_claude_unavailable");
  const file = await realpath(command);
  const { mtimeMs, ctimeMs, ino, size } = await lstat(file);
  signal.throwIfAborted();
  const key = [file, mtimeMs, ctimeMs, ino, size].join("\0");
  if (probeCache?.key !== key || probeCache.stop.signal.aborted) {
    const stop = new AbortController();
    const answer = runClaudeProbe(command, stop.signal);
    const probe = { key, answer, stop, ready: false };
    probeCache = probe;
    void answer.then(() => { probe.ready = true; }, () => undefined);
    answer.catch(() => { if (probeCache?.answer === answer) probeCache = undefined; });
  }
  const probe = probeCache;
  return new Promise((resolve, reject) => {
    const finish = () => signal.removeEventListener("abort", late);
    const late = () => {
      finish();
      // Срок конкретного пуска ограничивает ожидание. Срок и выгрузка фонового прогрева прерывают саму пробу.
      if (warming && !probe.ready) probe.stop.abort();
      reject(Error("toolset_claude_unavailable"));
    };
    signal.addEventListener("abort", late, { once: true });
    probe.answer.then(value => { if (!signal.aborted) { finish(); resolve(value); } },
      error => { if (!signal.aborted) { finish(); reject(error); } });
  });
}

async function runClaudeProbe(command: string, signal: AbortSignal): Promise<Probe> {
  const isolated = await mkdtemp(join(tmpdir(), "imperium-claude-init-"));
  try {
    signal.throwIfAborted();
    const answer = await run(["-p", "List tools", "--verbose", "--output-format", "stream-json", "--no-session-persistence",
      "--setting-sources", "user,project,local"], { command, cwd: isolated, env: { HOME: isolated, CLAUDE_CONFIG_DIR: isolated },
      timeoutMs: 30_000, signal });
    for (const line of answer.stdout.split("\n")) {
      try {
        const parsed = Init.safeParse(JSON.parse(line));
        if (parsed.success && knownClaude(parsed.data.claude_code_version)) return parsed.data;
      } catch { /* Служебный вывод провайдера не уходит в карточку. */ }
    }
    throw Error("toolset_claude_unavailable");
  } finally { await rm(isolated, { recursive: true, force: true }); }
}

async function pluginHasHooks(path: string): Promise<boolean> {
  if (!isAbsolute(path)) return true;
  try {
    const manifest = z.object({ hooks: z.unknown().optional() }).parse(await json(join(path, ".claude-plugin/plugin.json")) ?? {});
    const conventional = await lstat(join(path, "hooks/hooks.json")).then(() => true, error => {
      if (error.code !== "ENOENT") throw error;
      return false;
    });
    return conventional || manifest.hooks !== undefined;
  } catch { return true; }
}

export async function rootLanguageSkill(cwd: string): Promise<string | undefined> {
  const manifests = await Promise.all(["go.mod", "tsconfig.json", "pyproject.toml", "Cargo.toml"].map(async name =>
    (await lstat(join(cwd, name)).catch(() => undefined))?.isFile() ? name : undefined));
  return projectLanguageSkill(manifests.flatMap(name => name ?? []));
}

async function readUserTools(signal: AbortSignal) {
  const home = homedir();
  const [probe, manifest, config] = await Promise.all([
    claudeProbe(signal), json(join(home, ".claude/plugins/installed_plugins.json")), json(join(home, ".claude.json")),
  ]);
  const plugins = Plugins.safeParse(manifest).data?.plugins ?? {};
  return { probe, config: Settings.safeParse(config).data, plugins };
}

async function worktree(path: string) {
  const git = await workspaceGit(path);
  if (!git || !git.env.GIT_COMMON_DIR || await realpath(path) !== git.cwd || !(await lstat(join(git.cwd, ".git"))).isFile()) {
    throw Error("toolset_workspace_unavailable");
  }
  return git;
}

type Workspace = Awaited<ReturnType<typeof worktree>>;
const gitRead = (git: Workspace, args: string[], signal: AbortSignal, input?: string, env: Record<string, string> = git.env) =>
  run([...git.prefix, ...args], { ...git, timeoutMs: 4000, signal, input, env });

async function prepareRoleToolset({ cwd, selected, skills, legacyBuiltins, previous, languageFallback }: z.infer<typeof ContractInput>, { signal }: { signal: AbortSignal }) {
  const git = await worktree(cwd);
  const [head, directory, tracked, user, projectMcp] = await Promise.all([
    gitRead(git, ["rev-parse", "HEAD"], signal),
    gitRead(git, ["rev-parse", "--absolute-git-dir"], signal),
    gitRead(git, ["ls-files", "-z", "--", ".claude"], signal),
    readUserTools(signal),
    json(join(cwd, ".mcp.json")),
  ]);
  if (head.code !== 0 || !/^[a-f0-9]{40,64}$/u.test(head.stdout.trim()) || tracked.code !== 0 || directory.code !== 0) throw Error("toolset_workspace_unavailable");
  const gitDir = directory.stdout.trim();
  const language = languageFallback ? await rootLanguageSkill(cwd) : undefined;
  if (language && !selected.skills.includes(language)) selected = { ...selected, skills: [...selected.skills, language] };
  const config = Settings.safeParse(projectMcp).data;
  const original = dirname(git.env.GIT_COMMON_DIR!);
  const skillPlugins = await Promise.all(Object.entries(user.plugins).flatMap(([id, entries]) => {
    const namespace = id.split("@")[0]!;
    if (!skills.some(skill => skill.name.startsWith(namespace + ":"))) return [];
    return [Promise.all(entries.map(item => pluginHasHooks(item.installPath))).then(flags =>
      ({ id, namespace, hooks: entries.length === 0 || flags.some(Boolean) }))];
  }));
  const snapshot: InstalledTools = {
    skills,
    skillPlugins,
    plugins: [...new Set(["bb-global-skills@inline", ...Object.keys(user.plugins)])],
    servers: [...new Set([...Object.keys(user.config?.mcpServers ?? {}), ...Object.keys(user.config?.projects?.[original]?.mcpServers ?? {}),
      ...Object.keys(config?.mcpServers ?? {}), "bb", ...user.probe.mcp_servers.map(server => server.name)])],
  };
  const available = await Promise.all(snapshot.skills.map(async skill => {
    if (!selected.skills.includes(skill.name)) return skill;
    if (!isSkillLinkName(roleSkillLocalName(skill.name))) return undefined;
    return await access(join(skill.path, "SKILL.md"), constants.R_OK).then(() => skill, () => undefined);
  }));
  snapshot.skills = available.flatMap(skill => skill ?? []);
  const rendered = claudeSettings({ ...selected, builtins: legacyBuiltins ? [...ROLE_BUILTINS] : selected.builtins }, snapshot, ["imperium_result_report"]);
  const trackedPaths = tracked.stdout.split("\0");
  if (trackedPaths.includes(".claude/settings.local.json")) {
    throw Error("toolset_tracked_settings");
  }
  signal.throwIfAborted();
  // Встроенные навыки известны из init. Ссылки выбраны только из снимка BB.
  const linked = new Set(rendered.links.map(({ name }) => name));
  const hidden = Object.fromEntries(user.probe.skills.filter(name => !linked.has(name)).map(name => [name, "off"]));
  const options = rendered.settings as { skillOverrides: Record<string, string> };
  const written = await writeToolsetFiles(cwd, resolve(git.env.GIT_COMMON_DIR!, "info/exclude"),
    { ...options, skillOverrides: { ...hidden, ...options.skillOverrides } }, rendered.links, async paths => {
      const { GIT_LITERAL_PATHSPECS: _literal, ...env } = git.env;
      const result = await gitRead(git, ["check-ignore", "-z", "--stdin"], signal, paths.join("\0") + "\0", env);
      return result.code === 0 && result.stdout.split("\0").filter(Boolean).length === paths.length;
    }, previous ?? await readMark(gitDir), [...selected.builtins, ...linked, "ToolSearch", "mcp__bb-bridge__imperium_result_report",
      ...selected.bridge.map(name => "mcp__bb-bridge__" + name)],
    applied => writeFile(markFile(gitDir), JSON.stringify(applied), { mode: 0o600 }));
  return { baseHead: head.stdout.trim(), missing: [...new Set([...rendered.missing, ...written.missing])], applied: written.applied };
}

const markFile = (gitDir: string) => join(gitDir, "imperium-toolset.json");
async function readMark(gitDir: string): Promise<AppliedToolsetFiles | undefined> {
  return appliedToolsetFiles.safeParse(await json(markFile(gitDir)).catch(() => undefined)).data;
}

/** Базы копии никто не записал: чистой она считается, только если каждый её коммит есть в другой ветке. */
async function nothingNew(git: Workspace, signal: AbortSignal): Promise<boolean> {
  const own = await gitRead(git, ["symbolic-ref", "-q", "HEAD"], signal);
  const extra = await gitRead(git, ["rev-list", "-n", "1", "HEAD", "--not",
    ...(own.code === 0 ? ["--exclude=" + own.stdout.trim().replace(/^refs\/heads\//u, "")] : []), "--branches", "--remotes", "--tags"], signal);
  return extra.code === 0 && !extra.stdout.trim();
}

async function roleToolsetCopyClean({ cwd, heads, baseBranch, accepted = false, applied }: z.infer<typeof roleToolsetContract.roleToolsetCopyClean.input>, { signal }: { signal: AbortSignal }) {
  const git = await worktree(cwd);
  if (heads.length === 0 && baseBranch) {
    const name = baseBranch?.replace(/^refs\/heads\//u, "");
    const ref = name && BRANCH_NAME.test(name) && projectCodeRef(name);
    const base = ref && await gitRead(git, ["rev-parse", "--verify", "--quiet", "--end-of-options", ref + "^{commit}"], signal);
    if (!base || base.code !== 0 || !/^[a-f0-9]{40,64}$/u.test(base.stdout.trim())) return { clean: false, reason: "toolset_cleanup_base_missing" as const };
    heads = [base.stdout.trim()];
  }
  const directory = await gitRead(git, ["rev-parse", "--absolute-git-dir"], signal);
  if (directory.code !== 0 || !directory.stdout.trim()) return { clean: false };
  for (const mark of IN_PROGRESS) {
    const present = await lstat(join(directory.stdout.trim(), mark)).then(() => true, error => {
      if (error.code !== "ENOENT") throw error;
      return false;
    });
    if (present) return { clean: false };
  }
  const [status, current, index] = await Promise.all([
    gitRead(git, ["status", "--porcelain=v1", "-z", "--untracked-files=all", "--ignore-submodules=dirty", ...(accepted ? [] : ["--ignored"])], signal),
    gitRead(git, ["rev-parse", "HEAD"], signal),
    gitRead(git, ["ls-files", "-v", "--stage", "-z"], signal),
  ]);
  const fullyVisible = index.code === 0 && !index.stdout.split("\0").some(entry => /^[a-zS] |^. 160000 /u.test(entry));
  const owned = accepted ? [] : (await Promise.all([applied, await readMark(directory.stdout.trim())].map(one => ownedToolsetPaths(cwd, one)))).flat();
  const unchanged = status.stdout.split("\0").filter(Boolean).every(entry => entry.startsWith("!! ") && owned.includes(entry.slice(3)));
  return { clean: fullyVisible && status.code === 0 && unchanged && current.code === 0 && (heads.length ? heads.includes(current.stdout.trim()) : await nothingNew(git, signal)) };
}

async function warmClaudeProbe(_input: object, { signal }: { signal: AbortSignal }) {
  await claudeProbe(signal, true);
  return { warmed: true } as const;
}

export const roleToolsetHandlers = { prepareRoleToolset, roleToolsetCopyClean, warmClaudeProbe };
