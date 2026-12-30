import { isUtf8 } from "node:buffer";
import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { lstat, mkdir, open, readFile, readdir, realpath, rename, rm, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, relative } from "node:path";
import { secretPath } from "../../../core/context/sensitive/scan.ts";
import { inspectRepo, type RepoGit } from "../projects-repo-facts-host.ts";

const BLOCK = 3 * 1024 * 1024;
const MAX_TREE_BYTES = 192 * 1024 * 1024;
const MAX_FILES = 20_000;
const COMMIT = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;
const RESERVED = new Set([".git", ".graphicle", ".ast-bro", ".graphiclerc", ".codegraph", "node_modules"]);
type Entry = { path: string; id: string; bytes: number };
export class SnapshotChanged extends Error {}

export function graphPath(path: string): boolean {
  return path.length > 0 && !isAbsolute(path) && !path.includes("\0") && !path.includes("\\") &&
    path.split("/").every(part => part && part !== "." && part !== ".." && !RESERVED.has(part.toLowerCase())) && !secretPath(path);
}

function entries(text: string): Entry[] {
  if (text !== "" && !text.endsWith("\0")) throw new Error("Список файлов обрезан");
  const files: Entry[] = [];
  const names = new Map<string, string>();
  let total = 0;
  for (const row of text.split("\0").slice(0, -1)) {
    const found = /^100(?:644|755) blob ([a-f0-9]+) +([0-9]+)\t([^]+)$/.exec(row);
    if (found === null) {
      if (/^(?:120000 blob|160000 commit) /.test(row)) continue;
      throw new Error("Строка дерева недопустима");
    }
    const [, id, size, path] = found;
    if (!COMMIT.test(id!)) throw new Error("Идентификатор файла недопустим");
    if (!graphPath(path!)) continue;
    const bytes = Number(size);
    if (!Number.isSafeInteger(bytes) || bytes > BLOCK - 100) continue;
    const parts = path!.split("/");
    for (let count = 1; count <= parts.length; count++) {
      const prefix = parts.slice(0, count).join("/");
      const key = prefix.normalize("NFC").toLowerCase();
      const occupied = names.get(key);
      if (occupied !== undefined && occupied !== prefix) throw new Error("Пути совпадают на машине");
      names.set(key, prefix);
    }
    total += bytes;
    if (files.length >= MAX_FILES || total > MAX_TREE_BYTES) throw new Error("Снимок слишком велик");
    files.push({ id: id!, bytes, path: path! });
  }
  return files;
}

const missing = (error: unknown) => (error as NodeJS.ErrnoException | undefined)?.code === "ENOENT";
async function directory(path: string): Promise<void> {
  const stat = await lstat(path).catch(error => { if (!missing(error)) throw error; });
  if (stat?.isDirectory()) return;
  if (stat !== undefined) throw new Error("Путь снимка не каталог");
  await mkdir(path, { mode: 0o700 });
}

async function prune(tree: string, wanted: ReadonlySet<string>, ancestors: ReadonlySet<string>, prefix = ""): Promise<void> {
  for (const dirent of await readdir(join(tree, prefix), { withFileTypes: true })) {
    const path = prefix + dirent.name;
    const key = path.normalize("NFC");
    if (prefix === "" && path === ".graphicle" && dirent.isDirectory()) continue;
    if (dirent.isDirectory() && ancestors.has(key)) await prune(tree, wanted, ancestors, path + "/");
    else if (!dirent.isFile() || !wanted.has(key)) await rm(join(tree, path), { recursive: dirent.isDirectory(), force: true });
  }
}

async function atomic(path: string, content: Buffer | string): Promise<void> {
  const temporary = join(dirname(path), ".graph-write-" + randomUUID());
  try {
    await writeFile(temporary, content, { mode: 0o600, flag: "wx" });
    await rename(temporary, path);
  } finally { await rm(temporary, { force: true }); }
}

const passport = (project: string) => join(project, "snapshot.json");
const incomplete = (project: string) => join(project, "snapshot.pending");

async function snapshotStat(path: string) {
  return lstat(path).catch(error => { if (!missing(error)) throw error; });
}

export async function readySnapshot(project: string): Promise<boolean> {
  return (await snapshotStat(project))?.isDirectory() === true &&
    await snapshotStat(incomplete(project)) === undefined &&
    (await snapshotStat(passport(project)))?.isFile() === true;
}

async function oldSnapshot(project: string): Promise<Map<string, string> | undefined> {
  if (!await readySnapshot(project)) return undefined;
  try {
    const pairs = JSON.parse(await readFile(passport(project), "utf8")) as [string, string][];
    return new Map(pairs);
  } catch { return undefined; }
}

function parents(files: readonly Entry[]): Set<string> {
  const dirs = new Set<string>();
  for (const { path } of files) {
    for (let folder = dirname(path); folder !== "."; folder = dirname(folder)) dirs.add(folder);
  }
  return dirs;
}

async function copyBatch(git: RepoGit, tree: string, files: readonly Entry[], signal: AbortSignal): Promise<void> {
  if (files.length === 0) return;
  const reply = await git(["cat-file", "--batch"], files.map(({ id }) => id));
  const data = reply.bytes;
  if (reply.code !== 0 || data === undefined) throw new SnapshotChanged("Файл коммита недоступен");
  let offset = 0;
  for (const { id, path, bytes } of files) {
    signal.throwIfAborted();
    const header = data.indexOf(10, offset);
    const start = header + 1;
    if (header < 0 || data.toString("ascii", offset, header) !== `${id} blob ${bytes}` || data[start + bytes] !== 10) {
      throw new SnapshotChanged("Файл коммита изменился");
    }
    await atomic(join(tree, path), data.subarray(start, start + bytes));
    offset = start + bytes + 1;
  }
  if (offset !== data.length) throw new SnapshotChanged("Файл коммита изменился");
}

export async function syncSnapshot(repo: string, graph: string, commit: string, signal: AbortSignal): Promise<string> {
  if (!COMMIT.test(commit)) throw new SnapshotChanged("Нужен полный идентификатор коммита");
  await mkdir(graph, { mode: 0o700, recursive: true });
  await directory(graph);
  const tree = join(graph, "tree");
  await directory(tree);
  const stamp = passport(graph);
  const pending = incomplete(graph);
  let baseline = await oldSnapshot(graph);
  await inspectRepo({ path: repo, anchorCommit: commit }, { signal, limits: { commandMs: 20_000, totalMs: 90_000 } }, async (git) => {
    const reply = await git(["ls-tree", "-rlz", "--full-tree", commit]);
    if (reply.code !== 0 || reply.utf8 === false) throw new SnapshotChanged("Коммит недоступен");
    const files = entries(reply.stdout);
    const dirs = parents(files);
    // Незавершённое обновление не может оставить паспорт с прежними хешами.
    const before = baseline;
    baseline = undefined;
    await atomic(pending, "");
    if (before === undefined) await prune(tree, new Set(), new Set());
    else await prune(tree, new Set(files.map(({ path }) => path.normalize("NFC"))), new Set([...dirs].map(path => path.normalize("NFC"))));
    for (const folder of [...dirs].sort((a, b) => a.length - b.length)) await directory(join(tree, folder));
    let batch: Entry[] = [], size = 0;
    for (const file of files) {
      if (before?.get(file.path) === file.id && (await lstat(join(tree, file.path)).catch(() => undefined))?.isFile()) continue;
      if (size + file.bytes + 100 > BLOCK) {
        await copyBatch(git, tree, batch, signal);
        batch = [];
        size = 0;
      }
      batch.push(file);
      size += file.bytes + 100;
    }
    await copyBatch(git, tree, batch, signal);
    baseline = new Map(files.map(({ path, id }) => [path, id]));
  });
  signal.throwIfAborted();
  if (baseline === undefined) throw new SnapshotChanged("Снимок не завершён");
  await atomic(stamp, JSON.stringify([...baseline]));
  await rm(pending);
  return tree;
}

/** Карточка читается без запуска Git, хуков и фильтров. Ссылки и секретные имена не копируются. */
export async function copyCard(source: string, target: string, signal: AbortSignal): Promise<void> {
  if (secretPath(source)) throw new Error("Секретный путь отклонён");
  const root = await realpath(source);
  if (secretPath(root)) throw new Error("Секретный путь отклонён");
  const checkout = await lstat(join(root, ".git"));
  if (!checkout.isDirectory() && !checkout.isFile()) throw new Error("Ожидалась рабочая копия Git");
  const dest = await realpath(target);
  if (dest === root || dest.startsWith(root + "/") || root.startsWith(dest + "/")) throw new Error("Копия пересекается с исходным каталогом");
  let size = 0, count = 0;
  async function copy(path: string, prefix: string): Promise<void> {
    signal.throwIfAborted();
    for (const item of await readdir(path, { withFileTypes: true })) {
      const own = prefix + item.name;
      if (!graphPath(own)) continue;
      if (!item.isDirectory() && !item.isFile()) continue;
      const full = join(path, item.name);
      const real = await realpath(full).catch(() => "");
      if (real === "" || !real.startsWith(root + "/") || relative(root, real).normalize("NFC") !== own.normalize("NFC")) continue;
      if (item.isDirectory()) {
        await directory(join(dest, own));
        await copy(real, own + "/");
      } else if (item.isFile()) {
        const input = await open(real, constants.O_RDONLY | constants.O_NOFOLLOW);
        try {
          const info = await input.stat();
          if (!info.isFile() || info.size > BLOCK - 100) continue;
          if (++count > MAX_FILES || (size += info.size) > MAX_TREE_BYTES) throw new Error("Рабочая копия слишком велика");
          const bytes = Buffer.alloc(info.size);
          const read = await input.read(bytes);
          if (read.bytesRead !== bytes.length) throw new SnapshotChanged("Файл карточки меняется");
          if (isUtf8(bytes) && !bytes.includes(0)) await writeFile(join(dest, own), bytes, { mode: 0o600, flag: "wx" });
        } finally { await input.close(); }
      }
    }
  }
  await copy(root, "");
}
