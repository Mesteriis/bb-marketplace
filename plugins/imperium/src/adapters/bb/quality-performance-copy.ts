import { constants } from "node:fs";
import { lstat, mkdir, open, unlink, type FileHandle } from "node:fs/promises";
import { isAbsolute, join, relative, resolve } from "node:path";
import { commonArgs, gitEnv, type GitLaunch } from "./projects-repo-facts-host.ts";
import { MAX_PERFORMANCE_TREE_BYTES } from "./quality-performance-tree.ts";

type Place = { cwd: string; command: string; launch: GitLaunch; signal: AbortSignal };

export async function trustedPerformanceFiles(place: Place, tree: string, files: readonly string[]): Promise<boolean> {
  const { cwd, command, launch, signal } = place;
  const git = (args: readonly string[], stdoutFd?: number) => launch([...commonArgs(cwd), "--literal-pathspecs", ...args], {
    command, cwd: "/", env: gitEnv(cwd), timeoutMs: 30_000, signal, ...(stdoutFd === undefined ? {} : { stdoutFd }),
  });
  let total = 0;
  for (const file of files) {
    const listed = await git(["ls-tree", "-l", "-z", tree, "--", file]);
    const entry = /^100(644|755) blob ([0-9a-f]{40,64}) +(\d+)\t([^\0]+)\0$/u.exec(listed.stdout);
    if (listed.code !== 0 || entry === null || entry[4] !== file) return false;
    const size = Number(entry[3]);
    total += size;
    if (total > MAX_PERFORMANCE_TREE_BYTES) return false;
    const restored = await replaceTrustedFile(cwd, file, Number.parseInt(entry[1]!, 8), async (output) => {
      const blob = await git(["cat-file", "blob", entry[2]!], output.fd);
      return blob.code === 0 && (await output.stat()).size === size;
    });
    if (!restored) return false;
  }
  return true;
}

async function optionalStat(path: string) {
  return lstat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return undefined;
    throw error;
  });
}

async function replaceTrustedFile(root: string, path: string, mode: number, write: (file: FileHandle) => Promise<boolean>): Promise<boolean> {
  const parts = path.split("/");
  const name = parts.pop()!;
  let directory = root;
  for (const part of parts) {
    directory = join(directory, part);
    const found = await optionalStat(directory);
    if (found === undefined) await mkdir(directory);
    else if (!found.isDirectory()) throw new Error("unsafe_performance_path");
  }
  const destination = join(directory, name);
  if (await optionalStat(destination)) await unlink(destination);
  const file = await open(destination, "wx", mode);
  try {
    if (!(await write(file))) return false;
    await file.chmod(mode);
    return true;
  } finally {
    await file.close();
  }
}

function namedPath(root: string, argument: string): string | undefined {
  const value = argument.startsWith("-") ? /^--?[^=]+=(.+)$/u.exec(argument)?.[1] : argument;
  if (!value) return undefined;
  const path = relative(root, resolve(root, value));
  return path && path !== ".." && !path.startsWith("../") && !path.startsWith(".git/") ? path : undefined;
}

async function isNamedFile(root: string, path: string): Promise<boolean> {
  const parts = path.split("/");
  const name = parts.pop()!;
  for (const part of parts) {
    root = join(root, part);
    if (!(await optionalStat(root))?.isDirectory()) return false;
  }
  const info = await optionalStat(join(root, name));
  return info?.isFile() === true || info?.isSymbolicLink() === true;
}

export async function unpinnedPerformancePaths(repository: string, copies: readonly string[], argv: readonly string[], pinned: readonly string[]) {
  const paths = new Set(argv.flatMap((word) => namedPath(repository, word) ?? []));
  const unpinned: string[] = [];
  for (const path of paths) {
    if (pinned.includes(path)) continue;
    for (const copy of copies) {
      if (await isNamedFile(copy, path)) {
        unpinned.push(path);
        break;
      }
    }
  }
  return unpinned;
}

export async function performanceHead(cwd: string, head: string): Promise<string | undefined> {
  try {
    const git = join(cwd, ".git");
    if (!(await lstat(git)).isDirectory()) return undefined;
    const file = await open(join(git, "HEAD"), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const buffer = Buffer.alloc(80);
      const { bytesRead } = await file.read(buffer);
      if (buffer.toString("utf8", 0, bytesRead).trimEnd() !== head) return undefined;
      const stat = await file.stat({ bigint: true });
      return `${stat.ino}:${stat.mtimeNs}:${stat.ctimeNs}`;
    } finally {
      await file.close();
    }
  } catch {
    return undefined;
  }
}

export async function missingLocalScript(cwd: string, program: string): Promise<boolean> {
  if (!program.includes("/") || isAbsolute(program)) return false;
  try {
    await lstat(resolve(cwd, program));
    return false;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT";
  }
}
