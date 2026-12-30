// К4: снимаем отслеживаемое после проверки только после записи содержимого под скрытой ссылкой.
import { lstat, mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { MAX_FILE_BYTES, type KeptCopy } from "../../core/ports/file-check.ts";
import { commonArgs, createGitLaunch, gitEnv, localGitArgs, workspaceGit, type GitLaunch } from "./projects-repo-facts-host.ts";
import { changes, chunked, filtered, IDENTITY, isRequestFilePath, listed, MAX_FILES, refuse, resolved, SHA, type Git } from "./request-branch-git.ts";
import { protectHead } from "./request-branch-tidy.ts";

type Workspace = NonNullable<Awaited<ReturnType<typeof workspaceGit>>>;
export type RestoreResult = { readonly restored: false }
  | { readonly restored: true; readonly kept?: KeptCopy | undefined };

const FAILED = { restored: false } as const;
const CLEAN = { restored: true } as const;
const GIT_MS = 30_000;

/** Собственные объекты, индекс и настройки. Только локальный источник, без hooks и подмодулей. */
export async function checkoutCheckCopy(
  source: string, cwd: string, head: string, command: string, launch: GitLaunch, signal: AbortSignal, branch?: string,
) {
  const run = (args: string[], local = false) => launch(args, {
    cwd, command, signal, timeoutMs: 120_000, env: { ...gitEnv(cwd), GIT_ALLOW_PROTOCOL: local ? "file" : "none" },
  });
  const ref = branch === undefined ? [] : ["--branch", branch];
  const clone = await run([...localGitArgs(), "clone", "--no-hardlinks", "--no-checkout",
    "--no-recurse-submodules", "--template=", ...ref, "--", source, cwd], true);
  if (clone.code !== 0) refuse("git_failed");
  const forget = await run([...commonArgs(cwd), "config", "--local", "--unset-all", "remote.origin.url"]);
  const copy = await run([...commonArgs(cwd), "checkout", "--detach", "--no-recurse-submodules", head]);
  if (forget.code !== 0 || copy.code !== 0) refuse("git_failed");
}

export async function withCheckCopy<T>(root: string, use: (cwd: string) => Promise<T>): Promise<T> {
  const cwd = await mkdtemp(join(root, "imperium-retry-"));
  try { return await use(cwd); }
  finally { await rm(cwd, { force: true, recursive: true }); }
}

function using(workspace: Workspace, launch: GitLaunch): Git {
  const { command, env, prefix } = workspace;
  return (args, { index } = {}) => launch([...prefix, ...args], {
    command, cwd: "/", timeoutMs: GIT_MS,
    env: { ...env, GIT_AUTHOR_NAME: IDENTITY.name, GIT_AUTHOR_EMAIL: IDENTITY.email,
      GIT_COMMITTER_NAME: IDENTITY.name, GIT_COMMITTER_EMAIL: IDENTITY.email,
      ...(index === undefined ? {} : { GIT_INDEX_FILE: index }) },
  });
}

const demand = async (git: Git, args: readonly string[]): Promise<string> => {
  const result = await git(args);
  if (result.code !== 0 || result.utf8 === false) return refuse("git_failed");
  return result.stdout.trim();
};

const oid = (value: string): string => SHA.test(value) ? value : refuse("git_failed");
const indexed = (git: Git, index: string): Git => (args) => git(args, { index });
const safeListed = (git: Git, args: readonly string[]) => listed(async (one) => {
  const result = await git(one);
  return result.utf8 === false ? refuse("git_failed") : result;
}, args);

async function smallFile(root: string, path: string): Promise<boolean> {
  const info = await lstat(join(root, path)).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT" || error.code === "ENOTDIR") return null;
    throw error;
  });
  return info === null || (info.size <= MAX_FILE_BYTES && (info.isFile() || info.isSymbolicLink()));
}

async function candidates(git: Git, root: string): Promise<string[]> {
  const status = await safeListed(git, ["status", "--porcelain", "-z", "--untracked-files=no", "--ignore-submodules=dirty", "--no-renames"]);
  if (status.some((entry) => /^(?:DD|AU|UD|UA|DU|AA|UU) /.test(entry))) return refuse("git_failed");
  const files = status.filter((entry) => !entry.slice(0, 2).includes("A")).map((entry) => entry.slice(3));
  if (files.length > MAX_FILES || files.some((path) => !path.trim() || !isRequestFilePath(path))) return refuse("git_failed");
  if (!(await Promise.all(files.map((file) => smallFile(root, file)))).every(Boolean)) return refuse("git_failed");
  return files;
}

const RAW = ["diff", "--cached", "--raw", "-z", "--no-renames", "--no-ext-diff", "--no-textconv"] as const;

async function capture(git: Git, root: string, index: string, head: string) {
  const files = await candidates(git, root);
  if (files.length === 0) return undefined;
  const temp = indexed(git, index);
  await demand(temp, ["read-tree", "--reset", head]);
  if ((await filtered(temp, files, [undefined, head])).length > 0) return refuse("git_failed");
  await chunked(files, async (paths) => { await demand(temp, ["add", "-A", "--", ...paths]); return []; });
  const changed = await changes(temp, [...RAW, head]);
  if (changed.length === 0) return undefined;
  if (changed.some(({ oldMode, newMode }) => oldMode === "000000" || oldMode === "160000" || newMode === "160000")) return refuse("git_failed");
  const tree = oid(await demand(temp, ["write-tree"]));
  const sha = oid(await demand(git, ["commit-tree", tree, "-p", head, "-m", "Империум: копия после команд проверки"]));
  if (!await protectHead(git, sha)) return refuse("git_failed");
  return { tree, sha, files: changed.map(({ path }) => path) };
}

export async function restoreCheckWorkspace(path: string, scratch: string, expected?: string, launch = createGitLaunch()): Promise<RestoreResult> {
  let directory: string | undefined;
  try {
    const workspace = await workspaceGit(path);
    if (workspace === undefined) return FAILED;
    const git = using(workspace, launch);
    const head = await resolved(git, "HEAD");
    if (head === null || (expected !== undefined && head !== expected)) return FAILED;
    directory = await mkdtemp(join(scratch, "imperium-check-index-"));
    const index = join(directory, "snapshot");
    for (let attempt = 0; attempt < 2; attempt++) {
      const shot = await capture(git, workspace.cwd, index, head);
      if (shot === undefined) return CLEAN;
      const kept = { sha: shot.sha, files: shot.files };
      if (await resolved(git, "HEAD") !== head) return FAILED;
      // Два дерева и индекс снимка: Git сверит файлы перед записью и не затронет пути вне разницы.
      const snapshotIndex = indexed(git, index);
      const done = await snapshotIndex(["read-tree", "-m", "-u", shot.tree, head]);
      if (done.code === 0) return { ...CLEAN, kept };
      if ((await snapshotIndex(["diff-files", "--quiet", "--no-ext-diff", "--no-textconv", "--", ...shot.files])).code !== 1) return FAILED;
    }
    return FAILED;
  } catch {
    return FAILED;
  } finally {
    if (directory !== undefined) await rm(directory, { force: true, recursive: true }).catch(() => undefined);
  }
}
