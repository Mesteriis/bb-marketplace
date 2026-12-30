import { access, lstat, mkdir, mkdtemp, realpath, rename, rm } from "node:fs/promises";
import { constants } from "node:fs";
import { basename, dirname, join, normalize } from "node:path";
import { commonArgs, createGitLaunch, findGit, GIT_DIRECTORIES, gitEnv, inspectRepo } from "./projects-repo-facts-host.ts";

const TEMP_PREFIX = ".imperium-";
const absent = (error: unknown) => (error as NodeJS.ErrnoException).code === "ENOENT";
export const entryAt = (path: string) => lstat(path).catch((error: unknown) => { if (!absent(error)) throw error; });
export const normalizedPath = (path: string) => normalize(path).replace(/\/+$/u, "") || "/";

export class RepositoryPathTaken extends Error {}
export class RepositoryGitFailed extends Error {}

export interface StagedRepository {
  readonly temp: string;
  readonly head: string;
}

/** После канонизации проверяем также все предки: внутри рабочего дерева и через ссылку запись запрещена. */
export async function repositoryParent(parent: string): Promise<string> {
  const name = normalizedPath(parent);
  const real = await realpath(name);
  if (name !== real || !(await lstat(real)).isDirectory()) throw new RepositoryPathTaken();
  for (let path = real; ; path = dirname(path)) {
    if (await entryAt(join(path, ".git"))) throw new RepositoryPathTaken();
    if (dirname(path) === path) break;
  }
  await access(real, constants.R_OK | constants.W_OK | constants.X_OK);
  return real;
}

export async function requireFreeRepositoryPath(path: string): Promise<string> {
  path = normalizedPath(path);
  const real = join(await repositoryParent(dirname(path)), basename(path));
  if (path !== real || await entryAt(real)) throw new RepositoryPathTaken();
  return real;
}

async function gitIn(path: string) {
  const command = await findGit(GIT_DIRECTORIES, path);
  const launch = createGitLaunch();
  return (...args: string[]) => launch([...commonArgs(path), ...args], { command, cwd: path, env: gitEnv(path), timeoutMs: 15_000 });
}

async function initialize(path: string): Promise<void> {
  const git = await gitIn(path);
  const init = await git("init", "--template=", "--initial-branch=main", "--object-format=sha1");
  if (init.code !== 0) throw new RepositoryGitFailed();
  const first = await git("-c", "user.name=Империум", "-c", "user.email=imperium@example.invalid",
    "commit", "--allow-empty", "--no-gpg-sign", "-m", "Начало");
  if (first.code !== 0) throw new RepositoryGitFailed();
}

async function cleanHead(path: string): Promise<string> {
  if (!(await entryAt(path))?.isDirectory() || !(await entryAt(join(path, ".git")))?.isDirectory()) throw new RepositoryGitFailed();
  const found = await inspectRepo({ path }, {});
  const head = found.answer.headCommit;
  if (found.repository !== path || head === null || found.answer.incomplete) throw new RepositoryGitFailed();
  const git = await gitIn(path);
  const status = await git("status", "--porcelain", "--untracked-files=all", "--ignored=matching");
  if (status.code !== 0 || status.stdout !== "" || !(await found.configCurrent())) throw new RepositoryGitFailed();
  return head;
}

export async function stageRepository(target: string, prepare = initialize, reserved?: string): Promise<StagedRepository> {
  const path = await requireFreeRepositoryPath(target);
  const temp = reserved ?? await mkdtemp(join(dirname(path), TEMP_PREFIX));
  if (reserved !== undefined) {
    requireSibling(path, reserved);
    await mkdir(reserved, { mode: 0o700 });
  }
  try {
    await prepare(temp);
    return { temp, head: await cleanHead(temp) };
  } catch (error) {
    await rm(temp, { recursive: true, force: true });
    throw error;
  }
}

function requireSibling(path: string, temp: string) {
  if (path !== normalizedPath(path) || temp !== normalizedPath(temp) || path === temp || dirname(path) !== dirname(temp)
    || !/^\.imperium-(?:[A-Za-z0-9]{6}|[a-f0-9]{32})$/u.test(basename(temp))) throw new RepositoryPathTaken();
}

export async function discardRepositoryStage(path: string, temp: string, mayBePublished: boolean): Promise<boolean> {
  requireSibling(path, temp);
  const entry = await entryAt(temp);
  if (entry === undefined) return mayBePublished && (await entryAt(path)) !== undefined;
  await repositoryParent(dirname(path));
  if (!entry.isDirectory()) throw new RepositoryPathTaken();
  await rm(temp, { recursive: true, force: true });
  return false;
}

export async function publishRepository(target: string, staged: StagedRepository): Promise<void> {
  target = normalizedPath(target);
  const path = join(await repositoryParent(dirname(target)), basename(target));
  if (path !== target) throw new RepositoryPathTaken();
  requireSibling(path, staged.temp);
  if (await entryAt(path)) {
    if (await entryAt(staged.temp) || await cleanHead(path).catch(() => undefined) !== staged.head) throw new RepositoryPathTaken();
    return;
  }
  if (await cleanHead(staged.temp) !== staged.head) throw new RepositoryGitFailed();
  // Между lstat и rename может появиться пустая папка, которую POSIX вправе заменить.
  if (await entryAt(path)) throw new RepositoryPathTaken();
  await rename(staged.temp, path);
}
