import { createHash, type Hash } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open, readdir, readlink } from "node:fs/promises";
import { join } from "node:path";

const MAX_ENTRIES = 50_000;
export const MAX_PERFORMANCE_TREE_BYTES = 512 * 1024 * 1024;
type Digest = { tree: Hash; writes: Hash; bytes: number; entries: number; signal: AbortSignal };

async function hashFile(path: string, digest: Digest) {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  for await (const chunk of file.createReadStream({ signal: digest.signal })) {
    digest.bytes += chunk.length;
    if (digest.bytes > MAX_PERFORMANCE_TREE_BYTES) throw new Error("tree_limit");
    digest.tree.update(chunk);
  }
}

async function hashEntry(root: string, name: string, digest: Digest): Promise<void> {
  const path = join(root, name);
  const info = await lstat(path, { bigint: true });
  digest.tree.update(JSON.stringify([name, String(info.mode), info.isFile() ? String(info.size) : null]));
  digest.writes.update(JSON.stringify([name, String(info.mtimeNs), String(info.ctimeNs)]));
  if (info.isDirectory()) return hashDirectory(root, name, digest);
  if (info.isSymbolicLink()) { digest.tree.update(JSON.stringify(await readlink(path))); return; }
  if (!info.isFile() || info.size > MAX_PERFORMANCE_TREE_BYTES - digest.bytes) throw new Error("tree_limit");
  await hashFile(path, digest);
}

async function hashDirectory(root: string, path: string, digest: Digest) {
  const names = await readdir(join(root, path));
  digest.entries += names.length;
  if (digest.entries > MAX_ENTRIES) throw new Error("tree_limit");
  for (const name of names.sort()) {
    digest.signal.throwIfAborted();
    if (path === "" && name === ".git") continue;
    await hashEntry(root, join(path, name), digest);
  }
}

/** Отпечаток дерева зависит от содержимого. Отдельно замечаем запись с последующим восстановлением тех же байтов. */
export async function performanceTree(root: string, signal: AbortSignal) {
  const digest = { tree: createHash("sha256"), writes: createHash("sha256"), bytes: 0, entries: 0, signal };
  const top = await lstat(root, { bigint: true });
  if (!top.isDirectory()) throw new Error("tree_changed");
  digest.writes.update(String(top.mtimeNs));
  await hashDirectory(root, "", digest);
  return { tree: digest.tree.digest("hex"), writes: digest.writes.digest("hex") };
}
