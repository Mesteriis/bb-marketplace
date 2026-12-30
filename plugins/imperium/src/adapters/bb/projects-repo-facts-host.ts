import { BRANCH_NAME, projectCodeRef } from "./project-code-ref.ts";
// P3C-09: host-часть фактов репозитория. Репозиторий считается враждебным, а команды идут на рабочей машине владельца: всё,
// что лежит в каталоге проекта, может быть подготовлено так, чтобы git выполнил чужую команду либо прочёл чужие данные.
// Команды и окружение ограничены. Настройки, которые нельзя безопасно перекрыть, проверяются до запуска команд репозитория.
import * as processSdk from "@get-bb/plugin-sdk/process";
import { isUtf8 } from "node:buffer";
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { access, lstat, mkdtemp, open, readdir, realpath, rm, stat, type FileHandle } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { z } from "zod";
import { REPO_CONFIG_FILES, REPO_CONFIG_ISSUES, REPO_REFUSALS, REPO_SETTING_NAME, storedAddress, type RepoRefusal } from "../../core/application/projects/repo-refusals.ts";

import { blockedSetting, configHelpSections, configOn, configSection, hasSectionPolicy, LOCAL_GIT_OVERRIDES, type GitSetting } from "./repo-config-policy.ts";

type Reason = RepoRefusal["refused"];
type ConfigDetails = Omit<RepoRefusal, "refused">;
type ConfigFile = NonNullable<ConfigDetails["configFile"]>;
type ObjectFormat = "sha1" | "sha256";

const COMMIT = /^[0-9a-f]{40}([0-9a-f]{24})?$/;
const COMMIT_OBJECT = /^[0-9a-f]{40}([0-9a-f]{24})?\^\{commit\}$/;
const COMMIT_TREE = /^[0-9a-f]{40}([0-9a-f]{24})?\^\{tree\}$/;
const ID_LENGTH: Readonly<Record<ObjectFormat, number>> = { sha1: 40, sha256: 64 };

const commit = z.string().regex(COMMIT);
export const hostConfigDetails = {
  setting: z.string().regex(REPO_SETTING_NAME).optional(),
  configFile: z.enum(REPO_CONFIG_FILES).optional(),
  configIssue: z.enum(REPO_CONFIG_ISSUES).optional(),
};
export const HostRepoRefusalSchema = z.strictObject({ ok: z.literal(false), reason: z.enum(REPO_REFUSALS), ...hostConfigDetails });

export const HostRepoAnswerSchema = z.discriminatedUnion("ok", [
  z.strictObject({
    ok: z.literal(true), objectFormat: z.enum(["sha1", "sha256"]), headCommit: commit.nullable(), roots: z.array(commit), incomplete: z.boolean(),
    sourceRef: z.string().nullable(), emptyTree: z.boolean().optional(),
    anchor: z.strictObject({ commit, present: z.boolean(), ancestor: z.boolean(), commonHistory: z.literal(true).optional(), roots: z.array(commit) }).optional(),
  }),
  HostRepoRefusalSchema,
]);
export type HostRepoAnswer = z.infer<typeof HostRepoAnswerSchema>;
type HostFacts = Extract<HostRepoAnswer, { ok: true }>;
type Anchor = NonNullable<HostFacts["anchor"]>;

export const repoFactsContract = {
  collectRepoFacts: {
    input: z.strictObject({ path: z.string(), anchorCommit: z.string().optional(), checkTree: z.boolean().optional(), branch: z.string().regex(BRANCH_NAME).optional() }),
    output: HostRepoAnswerSchema,
  },
};

export class RepoGitRefused extends Error {
  constructor(readonly reason: Reason, readonly details: ConfigDetails = {}) {
    super(reason);
  }
}

function refuse(reason: Reason, details?: ConfigDetails): never {
  throw new RepoGitRefused(reason, details);
}

// ── Какой git: один абсолютный путь на сбор, найденный до первого запуска. `PATH` не читается вовсе — в нём бывают
// относительные записи, и тогда по имени запускается файл из самого репозитория. ──

export const GIT_DIRECTORIES: readonly string[] = ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin"];

const within = (path: string, root: string): boolean => path === root || path.startsWith(root.endsWith("/") ? root : `${root}/`);

/** Настоящий путь `git` из названного каталога; ни каталог, ни сама программа не лежат внутри репозитория. */
async function gitIn(directory: string, repository: string): Promise<string | undefined> {
  if (!isAbsolute(directory)) return undefined;
  try {
    const found = await realpath(join(directory, "git"));
    if (within(await realpath(directory), repository) || within(found, repository)) return undefined;
    await access(found, constants.X_OK);
    return (await stat(found)).isFile() ? found : undefined;
  } catch {
    return undefined;
  }
}

export async function findGit(directories: readonly string[], repository: string): Promise<string> {
  for (const directory of directories) {
    const found = await gitIn(directory, repository);
    if (found !== undefined) return found;
  }
  return refuse("git_failed");
}

// ── Запуск git: закрытое окружение, общие аргументы, закрытый перечень подкоманд. ──

export interface LaunchOptions {
  /** Абсолютный путь программы. */
  readonly command: string;
  readonly cwd: string;
  readonly env: Record<string, string>;
  readonly timeoutMs: number;
  readonly signal?: AbortSignal | undefined;
  readonly input?: string | undefined;
  readonly stdoutFd?: number;
  readonly raw?: boolean;
}
export interface GitResult {
  readonly code: number;
  readonly stdout: string;
  readonly utf8?: boolean;
  readonly bytes?: Buffer;
}
export type GitLaunch = (args: readonly string[], options: LaunchOptions) => Promise<GitResult>;

export const MAX_GIT_OUTPUT_BYTES = 4 * 1024 * 1024;

/** Вся группа процесса: потомки git не переживают отмену и предел. */
function killGroup(pid: number | undefined): void {
  if (pid === undefined) return;
  try {
    process.kill(-pid, "SIGKILL");
  } catch {
    // группы уже нет
  }
}

type Child = ReturnType<typeof processSdk.experimental_spawnHostProcess>;
type Run = Pick<LaunchOptions, "timeoutMs" | "signal">;

/** Пределы одного процесса и его вывод. Снятый процесс отвечает причиной снятия, а не тем, что успел напечатать. */
function outcome(child: Child, { timeoutMs, signal, raw }: Run & Pick<LaunchOptions, "raw">): Promise<GitResult> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let stopped: Reason | undefined;
    const stop = (reason: Reason) => {
      stopped ??= reason;
      killGroup(child.pid);
      // Вывода не ждём: его мог унаследовать потомок, ушедший в свою группу.
      child.stdout?.destroy();
    };
    const cancel = () => stop("host_no_answer");
    const timer = setTimeout(() => stop("git_timeout"), timeoutMs);
    const settle = (code: number | null) => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", cancel);
      if (stopped !== undefined || code === null) {
        reject(new RepoGitRefused(stopped ?? "git_failed"));
        return;
      }
      const output = Buffer.concat(chunks);
      resolve(raw ? { code, stdout: "", bytes: output } : { code, stdout: output.toString("utf8"), utf8: isUtf8(output) });
    };
    signal?.addEventListener("abort", cancel, { once: true });
    if (signal?.aborted === true) cancel();
    child.stdout?.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_GIT_OUTPUT_BYTES) stop("git_output_too_large");
      else chunks.push(chunk);
    });
    child.on("error", () => settle(null));
    child.on("close", settle);
  });
}

/**
 * Разбирается только стандартный вывод: поток ошибок не открывается. Аргументы — массивом, без оболочки. Процесс идёт
 * своей группой (`detached`), чтобы снятие получали и его потомки.
 */
export function createGitLaunch(spawn: typeof processSdk.experimental_spawnHostProcess = processSdk.experimental_spawnHostProcess): GitLaunch {
  return async (args, { command, cwd, env, timeoutMs, signal, input, stdoutFd, raw }) => {
    // Подпрограммы — из каталога самого git: своя запись `PATH` стоит раньше тех, что добавляет обёртка SDK.
    const child = spawn(command, args, {
      cwd, env: { ...env, PATH: dirname(command) }, stdio: [input === undefined ? "ignore" : "pipe", stdoutFd ?? "pipe", "ignore"], detached: true,
    });
    const result = outcome(child, { timeoutMs, signal, raw });
    if (input !== undefined) {
      // При досрочном выходе git исход по-прежнему определяется кодом и выводом команды.
      child.stdin?.on("error", () => {});
      child.stdin?.end(input);
    }
    return result;
  };
}

/** Всё окружение git: переменные демона не передаются (обёртка SDK добавляет только `PATH` и прокси). */
export function gitEnv(real: string): Record<string, string> {
  return {
    GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_SYSTEM: "/dev/null", GIT_CONFIG_GLOBAL: "/dev/null", GIT_GRAFT_FILE: "/dev/null",
    GIT_ALLOW_PROTOCOL: "none", GIT_NO_LAZY_FETCH: "1", GIT_NO_REPLACE_OBJECTS: "1", GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0",
    GIT_PAGER: "cat", GIT_EDITOR: ":", GIT_ASKPASS: "", GIT_CEILING_DIRECTORIES: dirname(real), LC_ALL: "C",
  };
}

/** Каталог задаётся явно: поиска репозитория вверх по каталогам нет. */
export function commonArgs(real: string): string[] {
  return [
    `--git-dir=${real}/.git`, "-C", real, `--work-tree=${real}`, ...localGitArgs(),
  ];
}

export function localGitArgs(): string[] {
  return ["--no-pager", "--no-replace-objects", "--no-optional-locks", "--no-lazy-fetch",
    ...LOCAL_GIT_OVERRIDES.flatMap((value) => ["-c", value])];
}

const branchCommitRef = (arg: string): boolean => arg.startsWith("refs/heads/") && arg.endsWith("^{commit}") &&
  BRANCH_NAME.test(arg.slice("refs/heads/".length, -"^{commit}".length));

type ReadArg = string | RegExp | ((arg: string) => boolean);

/** Закрытый перечень читающих подкоманд с фиксированными аргументами. */
const READS: ReadonlyArray<ReadonlyArray<ReadArg>> = [
  ["rev-parse", "--show-object-format"],
  ["rev-parse", "--is-shallow-repository"],
  ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"],
  ["rev-parse", "--verify", "--quiet", branchCommitRef],
  ["rev-list", "--max-parents=0", COMMIT],
  ["cat-file", "-e", COMMIT_OBJECT],
  ["cat-file", "-s", COMMIT_TREE],
  ["merge-base", "--is-ancestor", COMMIT, COMMIT],
  ["merge-base", COMMIT, COMMIT],
  ["config", "--get", "remote.origin.url"],
  ["ls-tree", "-rlz", "--full-tree", COMMIT],
  ["diff", "--name-only", "-z", "--no-renames", "--no-ext-diff", "--no-textconv", "--ignore-submodules=none", COMMIT, COMMIT, "--"],
  ["diff-index", "--cached", "--quiet", "--no-ext-diff", "--no-textconv", "--ignore-submodules=none", COMMIT, "--"],
  ["status", "--porcelain=v1", "-z", "--untracked-files=normal", "--ignore-submodules=all", "--no-renames"],
];

const shaped = (args: readonly string[], shape: readonly ReadArg[]): boolean =>
  args.length === shape.length && shape.every((part, i) => {
    const arg = args[i]!;
    if (typeof part === "string") return arg === part;
    return typeof part === "function" ? part(arg) : part.test(arg);
  });

export type RepoGit = (args: readonly string[], blobIds?: readonly string[]) => Promise<GitResult>;

const COMMAND_MS = 10_000;
const TOTAL_MS = 30_000;

/** Рабочий каталог команды — нейтральный: репозиторий назван только аргументами. */
export function createRepoGit(launch: GitLaunch, real: string, command: string): RepoGit {
  return async (args, blobIds) => {
    const batch = blobIds !== undefined;
    if (batch ? !shaped(args, ["cat-file", "--batch"]) || !blobIds.every((id) => COMMIT.test(id)) : !READS.some((shape) => shaped(args, shape))) {
      return refuse("git_failed");
    }
    const input = batch ? { input: blobIds.join("\n") + "\n", raw: true } : {};
    return launch([...commonArgs(real), ...args], { command, cwd: "/", env: gitEnv(real), timeoutMs: COMMAND_MS, ...input });
  };
}

// ── Шаги 1 и 2: раскладка репозитория. ──

async function statOf(path: string) {
  try {
    return await lstat(path);
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT" ? undefined : refuse("repo_layout_not_allowed");
  }
}

/** Подключают чужие объекты: переменной и параметра, отключающих заёмные каталоги, у git нет. */
const BORROWING = ["commondir", "objects/info/alternates", "objects/info/http-alternates"];

async function entriesOf(directory: string) {
  try {
    return await readdir(directory, { withFileTypes: true });
  } catch (error) {
    // Каталог убрала уборка мусора git между чтениями; всё прочее — отказ.
    return (error as NodeJS.ErrnoException).code === "ENOENT" ? [] : refuse("repo_layout_not_allowed");
  }
}

/** Символической ссылкой внутрь `.git` подставляются чужие объекты и ссылки, поэтому их там нет ни одной. */
async function requireNoLinks(git: string, withinBudget: () => void): Promise<void> {
  const pending = [git];
  for (let directory = pending.pop(); directory !== undefined; directory = pending.pop()) {
    withinBudget();
    for (const entry of await entriesOf(directory)) {
      if (entry.isSymbolicLink()) refuse("repo_layout_not_allowed");
      if (entry.isDirectory()) pending.push(join(directory, entry.name));
    }
  }
}

async function requireLayout(real: string, withinBudget: () => void): Promise<void> {
  const git = join(real, ".git");
  const [dir, config, head, objects] = await Promise.all([git, join(git, "config"), join(git, "HEAD"), join(git, "objects")].map(statOf));
  if (!dir?.isDirectory() || !config?.isFile() || !head?.isFile() || !objects?.isDirectory()) refuse("repo_layout_not_allowed");
  for (const name of BORROWING) if ((await statOf(join(git, name))) !== undefined) refuse("repo_layout_not_allowed");
  await requireNoLinks(git, withinBudget);
}

async function realRepository(path: string, withinBudget: () => void): Promise<string> {
  if (!isAbsolute(path)) return refuse("source_path_invalid");
  let real: string;
  try {
    real = await realpath(path);
  } catch {
    return refuse("repo_layout_not_allowed");
  }
  await requireLayout(real, withinBudget);
  return real;
}

// ── Чтение файлов репозитория. ──

/** Не больше `limit` байт открытого файла; длиннее — `tooBig`, даже если файл вырос после `stat`. */
async function contentOf(handle: FileHandle, limit: number, tooBig: () => never): Promise<Buffer> {
  const info = await handle.stat();
  if (!info.isFile()) return refuse("repo_layout_not_allowed");
  // Читается на байт больше предела: переполнение видно и у файла, выросшего во время чтения.
  const buffer = Buffer.alloc(limit + 1);
  let length = 0;
  for (let read = -1; read !== 0 && length < buffer.length; length += read) {
    read = (await handle.read(buffer, length, buffer.length - length, length)).bytesRead;
  }
  return length > limit ? tooBig() : buffer.subarray(0, length);
}

/**
 * Открытие не ждёт писателя FIFO и не идёт по ссылке, а тип и размер берутся у открытого дескриптора: подменённое между
 * проверкой и чтением сбор не вешает и наружу не уводит. `undefined` — файла нет.
 */
async function readRegular(path: string, limit: number, tooBig: () => never): Promise<Buffer | undefined> {
  let handle: FileHandle;
  try {
    handle = await open(path, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT" ? undefined : refuse("repo_layout_not_allowed");
  }
  try {
    return await contentOf(handle, limit, tooBig);
  } finally {
    await handle.close();
  }
}

// ── Шаг 3: проверка настроек до запуска команд в репозитории. ──

const MAX_CONFIG = 1_048_576;

const settingsFile = (path: string, configFile: ConfigFile): Promise<Buffer | undefined> =>
  readRegular(path, MAX_CONFIG, () => refuse("repo_config_not_allowed", { configFile, configIssue: "too_large" }));

const digest = (content: Buffer | undefined): string => (content === undefined ? "" : createHash("sha256").update(content).digest("hex"));

type ConfigDirectory = <T>(run: (cwd: string, env: Record<string, string>) => Promise<T>) => Promise<T>;

/** Git видит только явно указанный файл настроек. Служебный каталог и поиск репозитория отключены. */
export const configWithoutScratch: ConfigDirectory = run => run("/", { ...gitEnv("/"), GIT_DIR: "/dev/null" });

const inEmptyConfigDirectory: ConfigDirectory = async run => {
  const cwd = await realpath(await mkdtemp(join(tmpdir(), "imperium-git-")));
  try {
    return await run(cwd, gitEnv(cwd));
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
};

/** Git разбирает только указанный файл, без подключения других настроек. */
async function listSettings(launch: GitLaunch, command: string, path: string, configFile: ConfigFile, directory: ConfigDirectory): Promise<GitSetting[]> {
  return directory(async (cwd, env) => {
    const args = ["config", "--no-includes", "--file", path, "--list", "-z"];
    const { code, stdout } = await launch(args, { command, cwd, env, timeoutMs: COMMAND_MS });
    if (code !== 0) return refuse("repo_config_not_allowed", { configFile, configIssue: "unreadable" });
    return stdout.split("\0").filter((record) => record !== "").map((record) => {
      const at = record.indexOf("\n");
      return at < 0 ? [record, null] : [record.slice(0, at), record.slice(at + 1)];
    });
  });
}

type GitSections = ReadonlySet<string> | undefined;
type ReadConfigHelp = () => Promise<GitSections>;

const gitSections = new Map<string, Promise<GitSections>>();

function knownGitSections(launch: GitLaunch, command: string, directory: ConfigDirectory): Promise<GitSections> {
  const cached = gitSections.get(command);
  if (cached !== undefined) return cached;
  const pending = directory(async (cwd, env) => {
    const { code, stdout } = await launch([...localGitArgs(), "help", "--config"], {
      command, cwd, env, timeoutMs: COMMAND_MS,
    });
    return code === 0 ? configHelpSections(stdout) : undefined;
  }).catch(() => undefined).then((sections) => {
    if (sections === undefined) gitSections.delete(command);
    return sections;
  });
  gitSections.set(command, pending);
  return pending;
}

/** Справка общая для запросов; отмена и срок ограничивают только ожидание вызывающего. */
function boundedConfigHelp(launch: GitLaunch, command: string, left: () => number, signal?: AbortSignal, directory = inEmptyConfigDirectory): ReadConfigHelp {
  return async () => {
    const ms = left();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let onAbort: (() => void) | undefined;
    const stopped = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new RepoGitRefused("git_timeout")), ms);
      onAbort = () => reject(new RepoGitRefused("host_no_answer"));
      signal?.addEventListener("abort", onAbort, { once: true });
    });
    try {
      return await Promise.race([knownGitSections(launch, command, directory), stopped]);
    } finally {
      clearTimeout(timer);
      if (onAbort !== undefined) signal?.removeEventListener("abort", onAbort);
    }
  };
}

async function isForeignSection(key: string, readHelp: ReadConfigHelp): Promise<boolean> {
  const section = configSection(key);
  if (hasSectionPolicy(section)) return false;
  // В рабочем репозитории формы команд не вызывают git-lfs, git credential и credential-*.
  return (await readHelp())?.has(section) === false;
}

type LocatedSettings = Map<string, { value: string | null; configFile: ConfigFile }>;

async function requireAllowed(settings: LocatedSettings, readHelp: ReadConfigHelp, log: (line: string) => void): Promise<void> {
  for (const [key, { value, configFile }] of settings) {
    const setting = blockedSetting([key, value]);
    if (setting === undefined) continue;
    if (await isForeignSection(key, readHelp)) continue;
    const named = REPO_SETTING_NAME.test(setting) ? setting : undefined;
    log(named === undefined ? "repo_config_not_allowed" : `repo_config_not_allowed: ${named.toLowerCase()}`);
    refuse("repo_config_not_allowed", { ...(named === undefined ? {} : { setting: named }), configFile });
  }
}

async function loadSettings(
  path: string, configFile: ConfigFile, launch: GitLaunch, command: string, settings: LocatedSettings, directory: ConfigDirectory,
): Promise<string> {
  const content = await settingsFile(path, configFile);
  if (content === undefined) return "";
  for (const [key, value] of await listSettings(launch, command, path, configFile, directory)) settings.set(key, { value, configFile });
  return digest(content);
}

export async function checkCopySettings(
  path: string, launch: GitLaunch, command: string, readHelp?: ReadConfigHelp, directory = inEmptyConfigDirectory,
): Promise<void> {
  const settings: LocatedSettings = new Map();
  await loadSettings(path, "config.worktree рабочей копии", launch, command, settings, directory);
  await requireAllowed(settings, readHelp ?? (() => knownGitSections(launch, command, directory)), () => undefined);
}

async function checkedSettings(real: string, launch: GitLaunch, command: string, readHelp: ReadConfigHelp, log: (line: string) => void,
  directory = inEmptyConfigDirectory) {
  const settings: LocatedSettings = new Map();
  const main = await loadSettings(join(real, ".git", "config"), ".git/config", launch, command, settings, directory);
  const worktree = settings.get("extensions.worktreeconfig");
  const withTree = worktree !== undefined && configOn(worktree.value);
  const tree = withTree ? await loadSettings(join(real, ".git", "config.worktree"), ".git/config.worktree", launch, command, settings, directory) : undefined;
  await requireAllowed(settings, readHelp, log);
  const expected = tree === undefined ? main : `${main}:${tree}`;
  return {
    originFile: settings.get("remote.origin.url")?.configFile ?? ".git/config" as const,
    current: async () => (await settingsDigest(real, withTree)) === expected,
  };
}

async function settingsDigest(real: string, withTree: boolean): Promise<string> {
  const main = digest(await settingsFile(join(real, ".git", "config"), ".git/config"));
  return withTree ? `${main}:${digest(await settingsFile(join(real, ".git", "config.worktree"), ".git/config.worktree"))}` : main;
}

/** Связанная копия должна указывать на служебный каталог основного репозитория и иметь обратную запись. */
async function workspaceLocation(path: string) {
  if (!isAbsolute(path)) return refuse("source_path_invalid");
  const cwd = await realpath(path);
  const dotgit = join(cwd, ".git");
  const entry = await statOf(dotgit);
  if (entry?.isDirectory()) return { cwd, repository: cwd, gitDir: dotgit };
  if (!entry?.isFile()) return refuse("repo_layout_not_allowed");
  return linkedWorkspace(cwd, dotgit);
}

async function linkedWorkspace(cwd: string, dotgit: string) {
  const named = /^gitdir: (.+)\n?$/.exec(await refsText(dotgit))?.[1];
  if (named === undefined || !isAbsolute(named)) return refuse("repo_layout_not_allowed");
  const gitDir = await realpath(named);
  const worktrees = dirname(gitDir);
  const common = dirname(worktrees);
  if (basename(worktrees) !== "worktrees" || basename(common) !== ".git") return refuse("repo_layout_not_allowed");
  const back = (await refsText(join(gitDir, "gitdir"))).trim();
  if (!isAbsolute(back) || await realpath(back) !== dotgit) return refuse("repo_layout_not_allowed");
  if ((await refsText(join(gitDir, "commondir"))).trim() !== "../..") return refuse("repo_layout_not_allowed");
  return { cwd, repository: dirname(common), gitDir };
}

/** Git для чтения и восстановления копии после команд проверки подчиняется тем же ограничениям. */
export async function workspaceGit(path: string) {
  try {
    const { cwd, repository, gitDir } = await workspaceLocation(path);
    const left = deadlineOf({ limits: { totalMs: TOTAL_MS } });
    await requireLayout(repository, left);
    const command = await findGit(GIT_DIRECTORIES, repository);
    const run = createGitLaunch();
    const launch: GitLaunch = (args, options) => run(args, { ...options, timeoutMs: Math.min(options.timeoutMs, left()) });
    const readHelp = boundedConfigHelp(run, command, left);
    const settings = await checkedSettings(repository, launch, command, readHelp, () => undefined);
    if (repository !== cwd) await checkCopySettings(join(gitDir, "config.worktree"), launch, command, readHelp);
    if (!(await settings.current())) return undefined;
    const prefix = [`--git-dir=${gitDir}`, `--work-tree=${cwd}`, "-C", cwd, ...localGitArgs()];
    const env = { ...gitEnv(cwd), GIT_COMMON_DIR: join(repository, ".git"), GIT_LITERAL_PATHSPECS: "1", PATH: dirname(command) };
    return { command, prefix, env, cwd };
  } catch {
    return undefined;
  }
}

// ── Шаг 4: читающие команды. ──

function idOf(value: string, length: number): string {
  return value.length === length && COMMIT.test(value) ? value : refuse("commit_id_malformed");
}

const line = (stdout: string): string => stdout.replace(/\n$/, "");

async function objectFormat(git: RepoGit): Promise<ObjectFormat> {
  const { code, stdout } = await git(["rev-parse", "--show-object-format"]);
  const format = line(stdout);
  return code === 0 && (format === "sha1" || format === "sha256") ? format : refuse("git_failed");
}

async function headCommit(git: RepoGit, length: number, ref: string): Promise<string | null> {
  const { code, stdout } = await git(["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]);
  if (code === 1) return null;
  return code === 0 ? idOf(line(stdout), length) : refuse("git_failed");
}

const MAX_REFS = 4 * 1024 * 1024;

/** Текст файла ссылок; нет файла — пустая строка; не файл или слишком велик — отказ раскладки. */
async function refsText(path: string): Promise<string> {
  return (await readRegular(path, MAX_REFS, () => refuse("repo_layout_not_allowed")))?.toString("utf8") ?? "";
}

/**
 * Код 1 git даёт и у пустого репозитория, и у ветки с пропавшим объектом или мусором в ссылке. Пуст только тот, у кого
 * названной веткой `HEAD` ссылки нет вовсе; всё прочее — порча.
 */
async function requireUnborn(real: string): Promise<void> {
  const name = /^ref: (refs\/heads\/\S+)\n?$/.exec(await refsText(join(real, ".git", "HEAD")))?.[1];
  if (name === undefined || name.split("/").includes("..")) return refuse("git_failed");
  if ((await statOf(join(real, ".git", name))) !== undefined) return refuse("git_failed");
  const packed = await refsText(join(real, ".git", "packed-refs"));
  if (packed.split("\n").some((record) => record.endsWith(` ${name}`))) refuse("git_failed");
}

async function shallow(git: RepoGit): Promise<boolean> {
  const { code, stdout } = await git(["rev-parse", "--is-shallow-repository"]);
  const answer = line(stdout);
  return code === 0 && (answer === "true" || answer === "false") ? answer === "true" : refuse("git_failed");
}

/** Корни от коммита; `undefined` — у какого-то коммита нет родительского объекта. */
async function rootsOf(git: RepoGit, from: string): Promise<string[] | undefined> {
  const { code, stdout } = await git(["rev-list", "--max-parents=0", from]);
  return code === 0 ? line(stdout).split("\n").filter((id) => id !== "").map((id) => idOf(id, from.length)) : undefined;
}

interface History {
  readonly roots: string[];
  readonly incomplete: boolean;
}

async function history(git: RepoGit, head: string | null): Promise<History> {
  const cut = await shallow(git);
  if (cut) return { roots: [], incomplete: true };
  const roots = head === null ? [] : await rootsOf(git, head);
  return roots === undefined ? { roots: [], incomplete: true } : { roots, incomplete: false };
}

async function isAncestor(git: RepoGit, anchor: string, head: string, incomplete: boolean): Promise<boolean> {
  const { code } = await git(["merge-base", "--is-ancestor", anchor, head]);
  if (code === 0 || code === 1) return code === 0;
  return incomplete ? false : refuse("git_failed");
}

/** Существование проверяется раньше признака предка: от отсутствующего коммита ничего не читается. */
async function anchorFacts(git: RepoGit, anchor: string, head: string | null, incomplete: boolean): Promise<Anchor> {
  const present = (await git(["cat-file", "-e", `${anchor}^{commit}`])).code === 0;
  if (!present) return { commit: anchor, present, ancestor: false, roots: [] };
  const ancestor = head !== null && (await isAncestor(git, anchor, head, incomplete));
  const base = !ancestor && !incomplete && head !== null ? await git(["merge-base", anchor, head]) : undefined;
  if (base !== undefined && base.code !== 0 && base.code !== 1) refuse("git_failed");
  // История неполна — корни не отдаются и от опорного коммита.
  return { commit: anchor, present, ancestor, ...(base?.code === 0 ? { commonHistory: true as const } : {}),
    roots: incomplete ? [] : ((await rootsOf(git, anchor)) ?? []) };
}

// Проход с конца по указателю: регулярное выражение с `+$` на длинной серии `/` квадратично.
function withoutSuffix(path: string): string {
  let end = path.length;
  for (;;) {
    if (path[end - 1] === "/") end -= 1;
    else if (end >= 4 && path.startsWith(".git", end - 4)) end -= 4;
    else return path.slice(0, end);
  }
}

/**
 * Формы адреса и снятие учётных данных — правило ядра (`storedAddress`); здесь добавляются строчные схема и имя узла и
 * сняты завершающие `/` и `.git`. `undefined` — адрес не из перечня форм.
 */
export function normalizeRemote(url: string): string | undefined {
  const address = storedAddress(url);
  if (address === undefined) return undefined;
  if (address.startsWith("/")) return withoutSuffix(address);
  const scheme = /^[a-z]+:\/\//i.exec(address)?.[0];
  if (scheme === undefined) {
    const colon = address.startsWith("[") ? address.indexOf("]:") + 1 : address.indexOf(":");
    return `${address.slice(0, colon).toLowerCase()}:${withoutSuffix(address.slice(colon + 1))}`;
  }
  const slash = address.indexOf("/", scheme.length);
  const at = slash < 0 ? address.length : slash;
  return `${address.slice(0, at).toLowerCase()}${withoutSuffix(address.slice(at))}`;
}

/** `null` — только «адреса нет»; всё, что прочитать или разобрать нельзя, — отказ. */
async function originUrl(git: RepoGit, configFile: ConfigFile): Promise<string | null> {
  const { code, stdout } = await git(["config", "--get", "remote.origin.url"]);
  if (code === 1) return null;
  if (code !== 0) return refuse("git_failed");
  const url = line(stdout);
  return url === "" ? null : (normalizeRemote(url) ?? refuse("repo_config_not_allowed", { setting: "remote.origin.url", configFile }));
}

async function read(git: RepoGit, real: string, anchorCommit: string | undefined, originFile: ConfigFile, branch: string | undefined): Promise<HostFacts> {
  const format = await objectFormat(git);
  const length = ID_LENGTH[format];
  if (anchorCommit !== undefined) idOf(anchorCommit, length);
  const ref = projectCodeRef(branch);
  const head = await headCommit(git, length, ref);
  if (head === null) {
    if (branch !== undefined) refuse("git_failed");
    await requireUnborn(real);
  }
  const { roots, incomplete } = await history(git, head);
  const anchor = anchorCommit === undefined ? undefined : await anchorFacts(git, anchorCommit, head, incomplete);
  const sourceRef = await originUrl(git, originFile);
  // Текущий коммит читается первым и повторно последним.
  if ((await headCommit(git, length, ref)) !== head) refuse("repo_changed_during_read");
  return { ok: true, objectFormat: format, headCommit: head, roots, incomplete, sourceRef, ...(anchor === undefined ? {} : { anchor }) };
}

export interface CollectDeps {
  readonly launch?: GitLaunch;
  readonly configDirectory?: ConfigDirectory;
  /** Каталоги, в которых ищется git. */
  readonly gitDirectories?: readonly string[];
  /** Диагностика: код отказа и имя ключа настроек, без значений, путей и адресов. */
  readonly log?: (line: string) => void;
  readonly now?: () => number;
  readonly limits?: { readonly commandMs: number; readonly totalMs: number };
  readonly signal?: AbortSignal;
}

/** Остаток времени всего сбора; отменённый вызов и истёкший срок — отказ. */
function deadlineOf({ now = Date.now, limits, signal }: Pick<CollectDeps, "now" | "signal"> & { readonly limits: { readonly totalMs: number } }): () => number {
  const deadline = now() + limits.totalMs;
  return () => {
    if (signal?.aborted === true) return refuse("host_no_answer");
    const left = deadline - now();
    return left <= 0 ? refuse("git_timeout") : left;
  };
}

const MAX_COLLECTIONS = 4;
const collecting = new Set<string>();
const waiting: (() => void)[] = [];

/** Ждёт освобождения места, отмены вызова либо конца срока — что раньше. */
function turn(ms: number, signal: AbortSignal | undefined): Promise<void> {
  return new Promise((resolve) => {
    const wake = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", wake);
      const at = waiting.indexOf(wake);
      if (at >= 0) waiting.splice(at, 1);
      resolve();
    };
    const timer = setTimeout(wake, ms);
    signal?.addEventListener("abort", wake, { once: true });
    waiting.push(wake);
  });
}

/**
 * Не больше одного сбора на проект и `MAX_COLLECTIONS` всего: каждый сбор — процессы git. Лишний ждёт очереди, но не
 * дольше своего срока: `left` отказывает отменённому и опоздавшему.
 */
async function inTurn<T>(project: string, left: () => number, signal: AbortSignal | undefined, task: () => Promise<T>): Promise<T> {
  while (collecting.has(project) || collecting.size >= MAX_COLLECTIONS) await turn(left(), signal);
  collecting.add(project);
  try {
    return await task();
  } finally {
    collecting.delete(project);
    for (const wake of waiting.splice(0)) wake();
  }
}

type Input = z.input<typeof repoFactsContract.collectRepoFacts.input>;

type InspectFiles<T> = (git: RepoGit, commit: string | null) => Promise<T>;

async function snapshot<T>(input: Input, deps: CollectDeps, left: () => number, commandMs: number, files?: InspectFiles<T>) {
  const { launch = createGitLaunch(), gitDirectories = GIT_DIRECTORIES, signal, configDirectory } = deps;
  const bounded: GitLaunch = async (args, options) => launch(args, { ...options, timeoutMs: Math.min(commandMs, left()), signal });
  const withinBudget = () => void left();
  const real = await realRepository(input.path, withinBudget);
  const command = await findGit(gitDirectories, real);
  const readHelp = boundedConfigHelp(launch, command, left, signal, configDirectory);
  const settings = await checkedSettings(real, bounded, command, readHelp, deps.log ?? ((text) => console.warn(text)), configDirectory);
  if (!(await settings.current())) refuse("repo_changed_during_read");
  const git = createRepoGit(bounded, real, command);
  const answer = await read(git, real, input.anchorCommit, settings.originFile, input.branch);
  const inventory = await files?.(git, answer.headCommit);
  let emptyTree: boolean | undefined;
  if (input.checkTree && answer.headCommit !== null) {
    // Размер корневого дерева равен нулю только у пустого коммита. Перечень файлов не нужен.
    const tree = await git(["cat-file", "-s", `${answer.headCommit}^{tree}`]);
    if (tree.code !== 0 || !/^\d+$/.test(line(tree.stdout))) refuse("git_failed");
    emptyTree = line(tree.stdout) === "0";
  }
  // Единство снимка: раскладка и настройки за время чтения не менялись.
  await requireLayout(real, withinBudget);
  if (!(await settings.current())) refuse("repo_changed_during_read");
  return { answer: { ...answer, ...(emptyTree === undefined ? {} : { emptyTree }) }, inventory, repository: real, command, configCurrent: settings.current };
}

/** Соседние карточки заводят копии и ветки, и настройки репозитория меняются на миг: чтение повторяется на месте. */
const SNAPSHOT_READS = 3;
const REREAD_PAUSE_MS = 250;

/** Отмена прерывает паузу: очередь проекта не ждёт ушедшего. */
const pause = (ms: number, signal: AbortSignal | undefined) =>
  sleep(ms, undefined, signal === undefined ? {} : { signal }).catch(() => undefined);

async function steadySnapshot<T>(input: Input, deps: CollectDeps, left: () => number, commandMs: number, files?: InspectFiles<T>) {
  for (let reads = 1; ; reads += 1) {
    try {
      return await snapshot(input, deps, left, commandMs, files);
    } catch (error) {
      const changed = error instanceof RepoGitRefused && error.reason === "repo_changed_during_read";
      if (!changed || reads === SNAPSHOT_READS) throw error;
    }
    await pause(Math.min(REREAD_PAUSE_MS * reads, left()), deps.signal);
  }
}

/** Срок отсчитывается от вызова: ожидание очереди входит в предел всего сбора. */
export async function inspectRepo<T = never>(input: Input, deps: CollectDeps, files?: InspectFiles<T>) {
  const { limits = { commandMs: COMMAND_MS, totalMs: TOTAL_MS } } = deps;
  const left = deadlineOf({ ...deps, limits });
  if (input.branch !== undefined && !BRANCH_NAME.test(input.branch)) refuse("git_failed");
  if (input.anchorCommit !== undefined && !COMMIT.test(input.anchorCommit)) refuse("commit_id_malformed");
  return inTurn(input.path, left, deps.signal, () => steadySnapshot(input, deps, left, limits.commandMs, files));
}

export async function collectRepoFacts(
  input: Input, deps: CollectDeps = {},
): Promise<HostRepoAnswer> {
  try {
    return (await inspectRepo(input, deps)).answer;
  } catch (error) {
    if (!(error instanceof RepoGitRefused)) return { ok: false, reason: "git_failed" };
    return { ok: false, reason: error.reason, ...error.details };
  }
}

export function createRepoFactsHandlers(deps: CollectDeps = {}) {
  return {
    collectRepoFacts: (input: Input, context: { readonly signal: AbortSignal }) =>
      collectRepoFacts(input, { ...deps, signal: context.signal }),
  };
}
