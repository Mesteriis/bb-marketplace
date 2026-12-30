// Служебное снимается по целым путям новых файлов. Для переноса git сравнивает содержимое, как при обычном diff.
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { servicePlace } from "../../core/domain/service-paths.ts";
import { chunked, listed, NAME_STATUS, refuse, RENAME_LOG, RENAMES, type Git } from "./request-branch-git.ts";

/** Git трактует путь папки как запрос её содержимого. Совпадение должно быть с самим файлом. */
export async function pathsInTree(git: Git, tree: string, paths: readonly string[]): Promise<Set<string>> {
  const found = await chunked(paths, (chunk) => listed(git, ["ls-tree", "-r", "--name-only", "-z", tree, "--", ...chunk]));
  return new Set(found);
}

export async function addPaths(git: Git, mode: "-A" | "-f" | "-N", paths: readonly string[], index?: string): Promise<void> {
  await chunked(paths, async (chunk) => {
    if ((await git(["add", mode, "--", ...chunk], index === undefined ? undefined : { index })).code !== 0) refuse("git_failed");
    return [];
  });
}

function movedPairs(entries: readonly string[]): [string, string][] {
  const pairs: [string, string][] = [];
  for (let i = 0; i + 1 < entries.length; i += 2) {
    if (!/^R/.test(entries[i]!)) continue;
    pairs.push([entries[i + 1]!, entries[i + 2]!]);
    i += 1;
  }
  return pairs;
}

async function renamed(git: Git, comparison: readonly string[], index?: string): Promise<string[]> {
  const { code, stdout } = await git(["diff", ...NAME_STATUS, ...RENAMES, ...comparison], index === undefined ? undefined : { index });
  if (code !== 0) return refuse("git_failed");
  return movedPairs(stdout.split("\0").filter(Boolean)).map(([, path]) => path);
}

interface CardTrees {
  readonly base: string;
  readonly shared: string;
  readonly head: string;
}

async function inheritedPaths(git: Git, { base, shared }: CardTrees, paths: readonly string[]): Promise<Set<string>> {
  const found = await pathsInTree(git, base, paths);
  if (shared !== base) for (const path of await pathsInTree(git, shared, paths)) found.add(path);
  return found;
}

/** Сходство проверяется в момент переноса, до следующих правок файла и повторного занятия старого имени. */
async function earlierMoves(git: Git, trees: CardTrees): Promise<Set<string>> {
  const { base, head, shared } = trees;
  if (base === head || shared === head) return new Set();
  const moves = movedPairs(await listed(git, [...RENAME_LOG, `${base}..${head}`, "--not", shared]));
  const serviceSources = [...new Set(moves.map(([from]) => from).filter((path) => servicePlace(path) !== null))];
  const protectedPaths = await inheritedPaths(git, trees, serviceSources);
  for (const [from, to] of moves) {
    if (servicePlace(from) === null || protectedPaths.has(from)) protectedPaths.add(to);
  }
  return protectedPaths;
}

/** Неотслеживаемая цель переноса видна через intent-to-add во временном индексе. Содержимое не индексируется. */
async function pendingRenames(git: Git, base: string, head: string, untracked: readonly string[], scratch: string): Promise<string[]> {
  if (untracked.length === 0) return renamed(git, [base]);
  const dir = await mkdtemp(join(scratch, "imperium-rename-"));
  const index = join(dir, "index");
  try {
    if ((await git(["read-tree", head], { index })).code !== 0) return refuse("git_failed");
    await addPaths(git, "-N", untracked, index);
    return await renamed(git, [base], index);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** Названный путь может игнорировать сам проект. Папка с таким именем не раскрывает свои файлы для `add -f`. */
export async function namedUntracked(git: Git, keep: readonly string[]): Promise<string[]> {
  const names = new Set(keep);
  return (await chunked(keep, (chunk) => listed(git, ["ls-files", "-o", "-z", "--", ...chunk]))).filter((path) => names.has(path));
}

export async function changedNames(git: Git, base: string, head?: string): Promise<{ status: string; path: string }[]> {
  const fields = await listed(git, ["diff", ...NAME_STATUS, "--no-renames", base, ...(head === undefined ? [] : [head])]);
  const changes: { status: string; path: string }[] = [];
  for (let i = 0; i + 1 < fields.length; i += 2) changes.push({ status: fields[i]!, path: fields[i + 1]! });
  return changes;
}

export async function removedServiceFiles(
  git: Git, trees: CardTrees,
  { tracked, untracked, keep }: { tracked: Awaited<ReturnType<typeof changedNames>>; untracked: readonly string[]; keep: readonly string[] },
  scratch: string,
): Promise<Set<string>> {
  const added = tracked.filter(({ status }) => status === "A").map(({ path }) => path);
  const candidates = [...new Set([...added, ...untracked])].filter((path) => servicePlace(path, keep) !== null);
  const existing = await inheritedPaths(git, trees, candidates);
  const fresh = candidates.filter((path) => !existing.has(path));
  if (fresh.length === 0) return new Set();
  const protectedPaths = await earlierMoves(git, trees);
  if (tracked.some(({ status }) => status === "D")) {
    for (const path of await renameTargets(git, trees.base, trees.head, fresh, untracked, scratch)) protectedPaths.add(path);
  }
  return new Set(fresh.filter((path) => !protectedPaths.has(path)));
}

async function renameTargets(
  git: Git, base: string, head: string, candidates: readonly string[], untracked: readonly string[], scratch: string,
): Promise<string[]> {
  const pending = new Set(untracked);
  const targets = candidates.filter((path) => pending.has(path) && !path.endsWith("/"));
  return [
    ...(await pendingRenames(git, base, head, targets, scratch)),
    ...(await renamed(git, ["--cached", base])),
    ...(await renamed(git, [base, head])),
  ];
}
