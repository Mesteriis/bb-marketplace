import { BRANCH_NAME } from "./project-code-ref.ts";
// К3 (T1575): git ветки заявки — закрытый перечень форм и чтения, общие для слияний, записи файла и фиксации карточки.
// Репозиторий считается враждебным: обработчики и сеть отключены, общие настройки владельца читаются только по трём ключам.
import { experimental_spawnHostProcess } from "@get-bb/plugin-sdk/process";
import { CANDIDATES, JUNK, UNIGNORED } from "./card-excludes.ts";
import { homedir } from "node:os";
import { isAbsolute, basename } from "node:path";
import { REPO_REFUSALS } from "../../core/application/projects/repo-refusals.ts";
import { checkCopySettings, commonArgs, createGitLaunch, gitEnv, localGitArgs, type CollectDeps, type GitLaunch, type GitResult } from "./projects-repo-facts-host.ts";

export const KEY = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
export { BRANCH_NAME } from "./project-code-ref.ts";
export const KEPT_PREFIX = "refs/imperium/kept/";
export const TIDY_PREFIX = "refs/imperium/tidy/";
export const SHA = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;

/** Первая запись собственного HEAD создаётся вместе с рабочей копией. */
export function copyBirthFromReflog(text: string): string | undefined {
  const [base, action] = text.trimEnd().split("\n").at(-1)?.split("\0") ?? [];
  return action === "" && base && SHA.test(base) ? base : undefined;
}
export const BRANCH_PREFIX = "imperium/";
export const MAX_FILES = 200;
export const NAME_STATUS = ["--name-status", "-z", "--no-ext-diff", "--no-textconv"] as const;
export const RENAMES = ["--find-renames=50%", "-l0"] as const;
export const RENAME_LOG = [
  "log", "--format=", "--diff-merges=first-parent", "--topo-order", "--reverse", "--no-show-signature", "--diff-filter=R",
  ...NAME_STATUS, ...RENAMES,
] as const;
export const IDENTITY: Identity = { name: "Империум", email: "imperium@plugin.invalid" };
/** Следы незаконченной операции git в служебном каталоге рабочей копии. */
export const IN_PROGRESS = ["MERGE_HEAD", "CHERRY_PICK_HEAD", "REVERT_HEAD", "BISECT_LOG", "index.lock", "rebase-merge", "rebase-apply", "sequencer"];
/** Имя временного файла, из которого пишется объект с содержимым. */
export const CONTENT_FILE = "imperium-content";
export const MAX_REQUEST_TEXT = 1_000_000;
const COMMAND_MS = 60_000;
/** Наибольшая задержка таймера: у пишущей в рабочую копию команды срока фактически нет. */
const UNBOUNDED_MS = 2_147_483_647;
/** Длина перечня путей в одном запуске. */
const CHUNK = 60_000;

export const REQUEST_BRANCH_REFUSALS = [
  ...REPO_REFUSALS, "base_missing", "branch_missing", "source_missing", "branch_in_use", "worktree_outside", "path_invalid",
  "merge_failed", "merge_window_closed", "form_not_allowed", "branch_moved", "git_busy", "git_disk_full", "git_write_failed", "copy_head_changed",
] as const;
export type RequestBranchRefusal = (typeof REQUEST_BRANCH_REFUSALS)[number];

export class Refused extends Error {}
export function refuse(reason: RequestBranchRefusal): never {
  throw new Refused(reason);
}

// ── Закрытый перечень форм git. ──

type Part = string | ((arg: string) => boolean);
/** Последним в форме: дальше один или больше путей после `--`. */
const PATHS = Symbol("paths");
const EXCLUDED_SUBTREES = Symbol("excluded subtrees");
type Shape = ReadonlyArray<Part | typeof PATHS | typeof EXCLUDED_SUBTREES>;

const isSha = (arg: string): boolean => SHA.test(arg);
const requestRef = (arg: string): boolean => arg.startsWith(`refs/heads/${BRANCH_PREFIX}`) && KEY.test(arg.slice(`refs/heads/${BRANCH_PREFIX}`.length));
const localRef = (arg: string): boolean => arg.startsWith("refs/heads/") && BRANCH_NAME.test(arg.slice("refs/heads/".length));
const keptRef = (arg: string): boolean => arg.startsWith(KEPT_PREFIX) && isSha(arg.slice(KEPT_PREFIX.length));
const tidyRef = (arg: string): boolean => arg.startsWith(TIDY_PREFIX) && /^[a-f0-9]{64}\//.test(arg.slice(TIDY_PREFIX.length)) && isSha(arg.slice(TIDY_PREFIX.length + 65));
const cleanupRef = (arg: string): boolean => keptRef(arg) || tidyRef(arg);
const revision = (arg: string): boolean => {
  const name = /^(.*)\^\{(?:commit|tree)\}$/s.exec(arg)?.[1];
  return name !== undefined && (isSha(name) || localRef(name) || cleanupRef(name));
};
/** Путь внутри дерева Git, без выхода вверх, служебных каталогов и управляющих знаков. */
export const isRequestFilePath = (path: string): boolean => path.length <= 500
  && !/[\\\u0000-\u001f]/u.test(path) && path.split("/").every((part) => part !== "" && part !== "." && part !== ".." && part.toLowerCase() !== ".git");
const choiceBlob = (arg: string): boolean => {
  const at = arg.indexOf(":");
  return at > 0 && isSha(arg.slice(0, at)) && isRequestFilePath(arg.slice(at + 1));
};
const range = (arg: string): boolean => arg.split("..").length === 2 && arg.split("..").every(isSha);
const source = (arg: string): boolean => arg.startsWith("--source=") && isSha(arg.slice("--source=".length));
const merging = (arg: string): boolean => arg.startsWith("Империум: слияние ");
const text = (arg: string): boolean => arg.length > 0 && !arg.includes("\0");
const pickaxe = (arg: string): boolean => arg === "-G^(<<<<<<<|>>>>>>>)( |$)";
const cacheInfo = (arg: string): boolean => /^(?:100(?:644|755)|120000),[0-9a-f]{40,64},[^\0]+$/.test(arg);
const content = (arg: string): boolean => isAbsolute(arg) && basename(arg) === CONTENT_FILE;

/** В обсуждение входят только документы прямо в каталоге заявки. */
export function isDiscussionFile(path: string): boolean {
  const match = /^docs\/imperium\/([^/]+)\/[^/]+\.(?:md|json)$/.exec(path);
  return match !== null && KEY.test(match[1]!) && isRequestFilePath(path);
}

const shaped = (args: readonly string[], shape: Shape): boolean => {
  const tail = shape.at(-1);
  const rest = tail === PATHS || tail === EXCLUDED_SUBTREES;
  const fixed = rest ? shape.slice(0, -1) : shape;
  if (rest ? args.length <= fixed.length : args.length !== fixed.length) return false;
  if (tail === EXCLUDED_SUBTREES && !args.slice(fixed.length).every((arg) => arg.startsWith("--exclude=!/") && arg.endsWith("/**"))) return false;
  return fixed.every((part, i) => (typeof part === "string" ? args[i] === part : (part as (arg: string) => boolean)(args[i] as string)));
};

const HEADS: readonly Shape[] = [
  ["symbolic-ref", "--quiet", "HEAD"],
  ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"],
];
const SHARED: readonly Shape[] = [
  ["rev-parse", "--verify", "--quiet", revision],
  ["worktree", "list", "--porcelain"],
  ["worktree", "list", "--porcelain", "-z"],
  ["merge-base", "--is-ancestor", isSha, isSha],
  ["merge-tree", "--write-tree", "--name-only", "--no-messages", "-z", isSha, isSha],
  ["diff-tree", "-r", "-z", "--no-renames", "--no-ext-diff", "--no-textconv", "--no-commit-id", isSha, isSha],
];
/** Объектная база репозитория: ветка заявки меняется только здесь, рабочие копии не участвуют. */
const OBJECTS: readonly Shape[] = [
  ["merge-base", isSha, isSha],
  // Объекты проверяемой сдачи и ручное разрешение слияния в памяти Git.
  ["diff", "--raw", "-z", "-M90%", "--no-ext-diff", "--no-textconv", "--ignore-submodules=none", isSha, isSha, "--"],
  ["diff", "--numstat", "-z", "-M90%", "--no-ext-diff", "--no-textconv", "--ignore-submodules=none", isSha, isSha, "--"],
  ["show", "--raw", "-z", "-M90%", "--no-ext-diff", "--no-textconv", "--ignore-submodules=none", "--format=", "--remerge-diff", isSha, "--"],
  ["show", "--numstat", "-z", "-M90%", "--no-ext-diff", "--no-textconv", "--ignore-submodules=none", "--format=", "--remerge-diff", isSha, "--"],
  ["log", "--first-parent", "--merges", "--format=%H %P", range],
  ["--literal-pathspecs", "grep", "-I", "-n", "-z", "-m", "1", "-e", "Code generated", "-e", "@generated", isSha, "--", PATHS],
  ...SHARED,
  ["log", "-1", "--no-show-signature", "--no-notes", "--format=%H%x00%P%x00%s", isSha, "--"],
  ["diff-tree", "--root", "-r", "--name-only", "--no-commit-id", "--no-ext-diff", "--no-textconv", "-z", isSha],
  ["cat-file", "blob", choiceBlob],
  ["rev-list", "--parents", "--max-count=1", isSha],
  ["diff-tree", "-r", "--name-only", "--no-commit-id", "--no-ext-diff", "--no-textconv", "-z", isSha, isSha],
  ["diff", ...NAME_STATUS, "--no-renames", isSha, isSha],
  ["update-ref", "--no-deref", requestRef, isSha, isSha],
  ["update-ref", "--no-deref", cleanupRef, isSha, (arg) => /^(?:0{40}|0{64})$/.test(arg)],
  ["symbolic-ref", "--quiet", (arg) => localRef(arg) || cleanupRef(arg)],
  ["rev-parse", "--verify", "--quiet", localRef],
  ["branch", "-D", "--", (arg) => BRANCH_NAME.test(arg)],
  ["check-attr", "-z", source, "filter", "--", PATHS],
  ["commit-tree", isSha, "-p", isSha, "-m", text],
  ["commit-tree", isSha, "-p", isSha, "-p", isSha, "-m", merging],
  ["hash-object", "-w", "--no-filters", "--", content],
  ["merge-base", isSha, isSha],
  ["diff", "--no-color", "--no-ext-diff", "--no-textconv", "--no-renames", "--unified=2", isSha, isSha, "--"],
  ["update-index", "--force-remove", "--", isRequestFilePath],
  ["read-tree", isSha],
  ["update-index", "--add", "--cacheinfo", cacheInfo],
  ["ls-tree", "-z", isSha],
  ["ls-tree", "-r", "--name-only", "-z", isSha],
  ["ls-tree", "-z", isSha, "--", isDiscussionFile],
  ["write-tree"],
];
/** Рабочая копия владельца: «влить итог» и чтения вокруг него. */
const OWNER: readonly Shape[] = [
  ...HEADS,
  ...SHARED,
  ["rev-parse", "--verify", "--quiet", "MERGE_HEAD^{commit}"],
  ["status", "--porcelain", "-z", "--untracked-files=no", "--ignore-submodules=dirty"],
  ["ls-files", "--others", "--directory", "--no-empty-directory", "-z"],
  ["ls-files", "-v", "-z", "--", PATHS],
  ["check-attr", "-z", "filter", "--", PATHS],
  ["check-attr", "-z", source, "filter", "--", PATHS],
  ["log", "--merges", "--first-parent", "--no-show-signature", "-z", "--format=%P%x00%an%x00%s", range],
  ["merge", "--no-ff", "--quiet", "--no-stat", "--no-edit", "-m", merging, isSha],
  ["merge", "--ff-only", "--quiet", "--no-stat", isSha],
  ["merge", "--abort"],
  ["diff", "--name-only", "--no-ext-diff", "--no-textconv", "--diff-filter=U", "-z"],
  ["hash-object", "--", PATHS],
  ["checkout-index", "-f", "--", PATHS],
];
/** Рабочая копия карточки: фиксация сделанного. */
const CARD: readonly Shape[] = [
  ...HEADS,
  ["reflog", "show", "--format=%H%x00%gs", "HEAD"],
  ["status", "--porcelain", "-z", "--untracked-files=all", "--ignore-submodules=dirty", "--no-renames"],
  ["status", "--porcelain", "-z", "--no-renames", "--untracked-files=all", "--ignore-submodules=dirty"],
  ["ls-files", "-v", "--stage", "-z"],
  // Каталоги пакетов: кандидаты на исключение и что из исключённого проект не игнорирует.
  [...CANDIDATES],
  [...UNIGNORED, PATHS],
  [...JUNK],
  [...JUNK, EXCLUDED_SUBTREES],
  ["check-attr", "-z", "filter", "--", PATHS],
  ["add", "-A"],
  ["add", "-A", "--", PATHS],
  ["add", "-f", "--", PATHS],
  ["add", "-N", "--", PATHS],
  ["read-tree", isSha],
  ["ls-files", "-o", "-z", "--", PATHS],
  ["reset", "--quiet"],
  // Служебное машины: прочитать исходный путь, снять новое из индекса и с вершины.
  ["ls-tree", "-r", "--name-only", "-z", isSha, "--", PATHS],
  ["reset", "--quiet", "--", PATHS],
  ["rm", "--cached", "--quiet", "--", PATHS],
  ["commit", "--quiet", "--no-verify", "--no-gpg-sign", "--no-status", "-m", text],
  // Что карточка несёт сверх ветки заявки: вложенные репозитории и метки конфликта.
  ["merge-base", isSha, isSha],
  ["merge-base", "--is-ancestor", isSha, isSha],
  ["rev-list", "--first-parent", "--parents", isSha, "--not", isSha],
  [...RENAME_LOG, range, "--not", isSha],
  ["diff", "--cached", "--raw", "-z", "--no-renames", "--no-ext-diff", "--no-textconv", isSha],
  ["diff", "--cached", "--raw", "--no-abbrev", "-z", "--no-renames", "--no-ext-diff", "--no-textconv", isSha],
  ["diff", "--cached", "--name-only", "-z", "--text", "--no-renames", "--no-ext-diff", "--no-textconv", pickaxe, isSha, "--", PATHS],
  ["diff", "--cached", "--check", "--text", "--no-color", "--no-renames", "--no-ext-diff", "--no-textconv", isSha, "--", PATHS],
  ["diff", "--cached", "--numstat", "-z", "--no-renames", "--no-ext-diff", "--no-textconv", isSha, "--", PATHS],
  ["diff", "--cached", "--unified=0", "--text", "--no-color", "--no-renames", "--no-ext-diff", "--no-textconv", isSha, "--", PATHS],
  ["cat-file", "blob", isSha],
  // Что копия проверяющей несёт сверх вершины проверяемой карточки: изменённое и новое.
  ["rev-parse", "--verify", "--quiet", revision],
  ["diff", ...NAME_STATUS, "--no-renames", isSha],
  ["diff", ...NAME_STATUS, "--no-renames", isSha, isSha],
  ["diff", ...NAME_STATUS, ...RENAMES, isSha],
  ["diff", ...NAME_STATUS, ...RENAMES, "--cached", isSha],
  ["diff", ...NAME_STATUS, ...RENAMES, isSha, isSha],
  ["diff", "--numstat", "-z", "--no-renames", "--no-ext-diff", "--no-textconv", "--ignore-space-at-eol", isSha, "--", PATHS],
  ["diff", "--numstat", "-z", "--no-renames", "--no-ext-diff", "--no-textconv", "--ignore-space-at-eol", isSha, isSha, "--", PATHS],
  ["diff", "--unified=1000000", "--no-color", "--no-renames", "--no-ext-diff", "--no-textconv", "--ignore-space-at-eol", isSha, "--", PATHS],
  ["diff", "--unified=1000000", "--no-color", "--no-renames", "--no-ext-diff", "--no-textconv", "--ignore-space-at-eol", isSha, isSha, "--", PATHS],
  ["ls-files", "-z", "--others", "--exclude-standard"],
];
/** Настройки, которые видит сам git владельца: репозитория и общие. */
const SETTINGS: readonly Shape[] = [
  ["config", "-z", "--get", "user.name"],
  ["config", "-z", "--get", "user.email"],
  ["config", "-z", "--type=path", "--get", "core.hooksPath"],
];

export interface Identity {
  readonly name: string;
  readonly email: string;
}
export type Git = (args: readonly string[], options?: {
  readonly author?: Identity; readonly index?: string; readonly signal?: AbortSignal;
}) => Promise<GitResult>;

export interface Copy {
  readonly directory: string;
  readonly gitDirectory: string;
}

const signed = (author: Identity): Record<string, string> => ({
  GIT_AUTHOR_NAME: author.name, GIT_AUTHOR_EMAIL: author.email, GIT_COMMITTER_NAME: author.name, GIT_COMMITTER_EMAIL: author.email,
});

const WRITES = new Set(["update-ref", "branch", "commit-tree", "hash-object", "write-tree", "read-tree", "update-index",
  "add", "rm", "reset", "commit", "merge-tree"]);

const STDERR_LIMIT = 8192;

/** Диагностика только для операций ветки. Строки stderr не уходят в ответ хоста. */
export function createRequestGitLaunch(): GitLaunch {
  const plain = createGitLaunch();
  return async (args, options) => {
    if (!args.some((arg) => WRITES.has(arg))) return plain(args, options);
    let stderr = "";
    const spawn = (command: string, argv: readonly string[] = [], spawnOptions?: Parameters<typeof experimental_spawnHostProcess>[2]) => {
      const child = experimental_spawnHostProcess(command, argv, {
        ...spawnOptions, stdio: [options.input === undefined ? "ignore" : "pipe", "pipe", "pipe"],
      });
      child.stderr?.setEncoding("utf8").on("data", (chunk: string) => {
        if (stderr.length < STDERR_LIMIT) stderr += chunk.slice(0, STDERR_LIMIT - stderr.length);
      });
      return child;
    };
    const launch = createGitLaunch(spawn as typeof experimental_spawnHostProcess);
    const result = await launch(args, options);
    return { ...result, stderr };
  };
}

function writeResult(verb: string, result: GitResult): GitResult {
  if (result.code === 0) return result;
  const error = (result as GitResult & { stderr?: string }).stderr ?? "";
  if (/(?:No space left on device|Disk quota exceeded)/iu.test(error)) return refuse("git_disk_full");
  if (/\.lock['’]?: File exists/iu.test(error)) return refuse("git_busy");
  if (/(?:Permission denied|Operation not permitted|Read-only file system|Input\/output error)/iu.test(error)) return refuse("git_write_failed");
  // Коды этих команд также обозначают конфликт или сдвиг ссылки.
  if (verb === "update-ref" || verb === "update-index" || verb === "merge-tree" || verb === "branch") return result;
  return refuse("git_write_failed");
}

/** `repository` — настоящий путь репозитория проекта. */
export function createRequestGit(launch: GitLaunch, repository: string, command: string, signal?: AbortSignal, configDirectory?: CollectDeps["configDirectory"]) {
  const isolated = gitEnv(repository);
  const env = { ...isolated, GIT_LITERAL_PATHSPECS: "1", ...signed(IDENTITY) };
  const { GIT_CONFIG_GLOBAL: _global, ...plain } = isolated;
  const xdg = process.env.XDG_CONFIG_HOME;
  const ownerEnv = { ...plain, HOME: process.env.HOME ?? homedir(), ...(xdg === undefined ? {} : { XDG_CONFIG_HOME: xdg }) };
  /** `writes` — команды, которые меняют рабочую копию: их не обрывают ни срок, ни отмена вызова. */
  const run = (shapes: readonly Shape[], prefix: readonly string[], base: Record<string, string>, writes: readonly string[] = []): Git =>
    async (args, options = {}) => {
      if (!shapes.some((shape) => shaped(args, shape))) return refuse("form_not_allowed");
      if (shapes === OBJECTS && args[0] === "update-index" && options.index === undefined) return refuse("form_not_allowed");
      const own = {
        ...base,
        ...(options.author === undefined ? {} : signed(options.author)),
        ...(options.index === undefined ? {} : { GIT_INDEX_FILE: options.index }),
      };
      const unbounded = writes.includes(args[0] as string);
      const verb = args[0]!;
      const writesGit = WRITES.has(verb);
      // Пути в отдельном индексе уже взяты из дерева Git. Перекодировать их по правилам рабочей копии нельзя.
      const exactPaths = options.index === undefined ? [] : ["-c", "core.precomposeUnicode=false"];
      const result = await launch([...prefix, ...exactPaths, ...args], {
        command, cwd: "/", env: own, timeoutMs: unbounded ? UNBOUNDED_MS : COMMAND_MS, signal: unbounded ? undefined : options.signal ?? signal,
      });
      return writesGit ? writeResult(verb, result) : result;
    };
  return {
    repository: run(OBJECTS, commonArgs(repository), env),
    owner: run(OWNER, commonArgs(repository), env, ["merge", "checkout-index"]),
    checkCopySettings: (path: string) => checkCopySettings(path, launch, command, undefined, configDirectory),
    // Без защитных `-c` из `commonArgs`: они заслонили бы читаемый `core.hooksPath`.
    settings: run(SETTINGS, [`--git-dir=${repository}/.git`, "-C", repository, "--no-pager"], ownerEnv),
    // `GIT_COMMON_DIR` не даёт файлу `commondir` копии увести git к чужим настройкам.
    card: ({ directory, gitDirectory }: Copy, excludes?: string): Git => run(
      CARD,
      [`--git-dir=${gitDirectory}`, `--work-tree=${directory}`, "-C", directory, ...localGitArgs(),
        ...(excludes === undefined ? [] : ["-c", `core.excludesFile=${excludes}`])],
      { ...env, GIT_COMMON_DIR: `${repository}/.git` },
      ["add", "reset", "rm", "commit"],
    ),
  };
}

// ── Чтения, общие для действий. ──

export interface Place {
  /** Настоящий путь репозитория проекта. */
  readonly repository: string;
  readonly request: string;
  readonly branch: string;
  readonly configCurrent: () => Promise<boolean>;
  readonly git: ReturnType<typeof createRequestGit>;
  /** То же без отмены вызова: после начала записи дело доводится до конца. */
  readonly sure: ReturnType<typeof createRequestGit>;
}

/** Коммит по имени; `null` — такой ссылки или коммита нет. */
export async function resolved(git: Git, name: string, kind: "commit" | "tree" = "commit"): Promise<string | null> {
  const { code, stdout } = await git(["rev-parse", "--verify", "--quiet", `${name}^{${kind}}`]);
  const id = stdout.trim();
  return code === 0 && SHA.test(id) ? id : null;
}

export async function written(run: Promise<{ code: number; stdout: string }>): Promise<string> {
  const { code, stdout } = await run;
  const id = stdout.trim();
  return code === 0 && SHA.test(id) ? id : refuse("git_failed");
}

export async function listed(git: Git, args: readonly string[]): Promise<string[]> {
  const { code, stdout } = await git(args);
  if (code !== 0) return refuse("git_failed");
  return stdout.split("\0").filter((part) => part !== "");
}

/** Один запуск на порцию путей: перечень не упирается в предел длины командной строки. */
export async function chunked<T>(paths: readonly string[], run: (chunk: string[]) => Promise<T[]>): Promise<T[]> {
  const found: T[] = [];
  let chunk: string[] = [];
  let size = 0;
  for (const [index, path] of paths.entries()) {
    chunk.push(path);
    size += Buffer.byteLength(path) + 1;
    if (size < CHUNK && index < paths.length - 1) continue;
    found.push(...(await run(chunk)));
    chunk = [];
    size = 0;
  }
  return found;
}

/** Пути, для которых назначен фильтр преобразования (LFS и подобные): фильтры здесь не запускаются. */
export async function filtered(git: Git, paths: readonly string[], sources: ReadonlyArray<string | undefined>): Promise<string[]> {
  const found = new Set<string>();
  for (const tree of sources) {
    const from = tree === undefined ? [] : [`--source=${tree}`];
    const fields = await chunked(paths, (chunk) => listed(git, ["check-attr", "-z", ...from, "filter", "--", ...chunk]));
    for (let i = 0; i + 2 < fields.length; i += 3) {
      if (fields[i + 2] !== "unspecified" && fields[i + 2] !== "unset") found.add(fields[i] as string);
    }
  }
  return [...found];
}

export interface Listed {
  readonly path: string;
  /** `null` — отцепленный HEAD или пустая копия. */
  readonly branch: string | null;
}

/** Рабочие копии репозитория; первой git называет основную. */
export async function worktrees(git: Git): Promise<Listed[]> {
  const { code, stdout } = await git(["worktree", "list", "--porcelain"]);
  if (code !== 0) return refuse("git_failed");
  return stdout.split("\n\n").flatMap((block) => {
    const lines = block.split("\n");
    const path = lines.find((line) => line.startsWith("worktree "))?.slice("worktree ".length);
    const branch = lines.find((line) => line.startsWith("branch "))?.slice("branch ".length) ?? null;
    return path === undefined ? [] : [{ path, branch }];
  });
}

export async function setting(place: Place, args: readonly string[]): Promise<string | undefined> {
  const { code, stdout } = await place.git.settings(args);
  if (code === 1) return undefined;
  if (code !== 0) return refuse("git_failed");
  return stdout.split("\0")[0]?.trim() || undefined;
}

/**
 * Имя и адрес из git владельца обычным порядком (репозиторий сильнее общих); чего-то одного нет — `null`: по имени машины
 * git не угадывает. Читается один раз до пуска агентов — настройки репозитория им доступны на запись.
 */
export async function ownerAuthor(place: Place): Promise<Identity | null> {
  const name = await setting(place, ["config", "-z", "--get", "user.name"]);
  const email = await setting(place, ["config", "-z", "--get", "user.email"]);
  return name === undefined || email === undefined ? null : { name, email };
}

export interface Change {
  readonly status: string;
  readonly oldMode: string;
  readonly newMode: string;
  readonly oldId: string;
  readonly newId: string;
  readonly path: string;
}

/** Записи `-z` сырого вывода diff и diff-tree: состояние и путь чередуются. */
export async function changes(git: Git, args: readonly string[]): Promise<Change[]> {
  const fields = await listed(git, args);
  const found: Change[] = [];
  for (let i = 0; i + 1 < fields.length; i += 2) {
    const [oldMode = "", newMode = "", oldId = "", newId = "", status = ""] = (fields[i] as string).slice(1).split(" ");
    found.push({ status, oldMode, newMode, oldId, newId, path: fields[i + 1] as string });
  }
  return found;
}

export const bounded = (files: readonly string[]): string[] => [...new Set(files)].slice(0, MAX_FILES);

/** Записи `status --porcelain -z`: путь, а за переименованием и копией прежнее имя отдельной записью. */
export function statusPaths(entries: readonly string[]): string[] {
  const files: string[] = [];
  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i] as string;
    files.push(entry.slice(3));
    if (/^[RC]|^.[RC]/.test(entry)) i += 1;
  }
  return files;
}
