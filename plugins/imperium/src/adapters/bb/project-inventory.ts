// Инвентарь читает только дерево и объекты Git, закреплённые за одним коммитом.
import { isUtf8 } from "node:buffer";
import { z } from "zod";
import { secretPath } from "../../core/context/sensitive/scan.ts";
import type { InventoryAnswer, InventoryFile } from "../../core/domain/introduction.ts";
import { inspectRepo, RepoGitRefused, type RepoGit } from "./projects-repo-facts-host.ts";

export type { Inventory, InventoryAnswer, InventoryFile } from "../../core/domain/introduction.ts";

const MAX_FILES = 20_000;
const MAX_BATCH_BYTES = 2 * 1024 * 1024;
const MAX_BLOB_BYTES = 1024 * 1024;
const MAX_CONTENT_BYTES = 64 * 1024 * 1024;
const COMMIT = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;
const errors = z.enum(["no_commits", "git_unavailable", "too_many_files"]);
const refusal = (code: z.infer<typeof errors>): InventoryAnswer => ({ ok: false, code });

export const inventoryContract = {
  readProjectInventory: {
    input: z.strictObject({ path: z.string(), commit: z.string().regex(COMMIT).optional() }),
    output: z.discriminatedUnion("ok", [
      z.strictObject({ ok: z.literal(false), code: errors }),
      z.strictObject({ ok: z.literal(true), value: z.strictObject({
        commit: z.string().regex(COMMIT), dirty: z.boolean(),
        files: z.array(z.strictObject({
          path: z.string(), lines: z.number().int().nonnegative(), bytes: z.number().int().nonnegative(),
          kind: z.enum(["text", "binary", "symlink", "submodule"]),
        })).max(MAX_FILES),
      }) }),
    ]),
  },
};
type Target = z.input<typeof inventoryContract.readProjectInventory.input>;
interface Entry { readonly id: string; readonly file: InventoryFile; readonly inspect: boolean }

function entry(line: string): Entry {
  const fields = /^(100(?:644|755)|120000|160000) +(blob|commit) +([a-f0-9]+) +([0-9]+|-)\t([^]+)$/.exec(line);
  if (fields === null || !COMMIT.test(fields[3]!)) throw new Error("invalid_tree");
  const [, mode, , id, size, path] = fields;
  const bytes = size === "-" ? 0 : Number(size);
  const kind = mode === "160000" ? "submodule" : mode === "120000" ? "symlink" : "binary";
  if (!Number.isSafeInteger(bytes)) throw new Error("invalid_size");
  return { id: id!, file: { path: path!, lines: 0, bytes, kind }, inspect: kind === "binary" && bytes <= MAX_BLOB_BYTES && !secretPath(path!) };
}

function textStats(buffer: Buffer): Pick<InventoryFile, "kind" | "lines"> {
  if (buffer.includes(0) || !isUtf8(buffer)) return { kind: "binary", lines: 0 };
  let lines = Number(buffer.length > 0 && buffer.at(-1) !== 10);
  for (const byte of buffer) if (byte === 10) lines += 1;
  return { kind: "text", lines };
}

async function readBatch(git: RepoGit, batch: readonly Entry[], stats: Map<string, ReturnType<typeof textStats>>) {
  const answer = await git(["cat-file", "--batch"], batch.map(({ id }) => id));
  const buffer = answer.bytes;
  if (answer.code !== 0 || buffer === undefined) throw new Error("invalid_blobs");
  let offset = 0;
  for (const { id, file: { bytes } } of batch) {
    const end = buffer.indexOf(10, offset);
    const start = end + 1;
    if (end < 0 || buffer.toString("ascii", offset, end) !== `${id} blob ${bytes}` || buffer[start + bytes] !== 10) {
      throw new Error("invalid_blob");
    }
    stats.set(id, textStats(buffer.subarray(start, start + bytes)));
    offset = start + bytes + 1;
  }
  if (offset !== buffer.length) throw new Error("extra_blobs");
}

async function inventoryAt(git: RepoGit, commit: string | null, head: string | null): Promise<InventoryAnswer> {
  if (commit === null) return refusal("no_commits");
  const tree = await git(["ls-tree", "-rlz", "--full-tree", commit]);
  if (tree.code !== 0 || tree.utf8 === false) return refusal("git_unavailable");
  if (tree.stdout === "") return refusal("no_commits");
  if (!tree.stdout.endsWith("\0")) return refusal("git_unavailable");
  const paths = tree.stdout.slice(0, -1).split("\0");
  if (paths.length > MAX_FILES) return refusal("too_many_files");
  const entries = paths.map(entry);
  const blobs = new Map(entries.filter(({ inspect }) => inspect).map((one) => [one.id, one]));
  if ([...blobs.values()].reduce((total, one) => total + one.file.bytes, 0) > MAX_CONTENT_BYTES) return refusal("too_many_files");
  const stats = new Map<string, ReturnType<typeof textStats>>();
  let batch: Entry[] = [];
  let bytes = 0;
  for (const one of blobs.values()) {
    if (bytes + one.file.bytes + 96 > MAX_BATCH_BYTES) {
      await readBatch(git, batch, stats);
      batch = [];
      bytes = 0;
    }
    batch.push(one);
    bytes += one.file.bytes + 96;
  }
  if (batch.length > 0) await readBatch(git, batch, stats);
  const state = await git(["status", "--porcelain=v1", "-z", "--untracked-files=normal", "--ignore-submodules=all", "--no-renames"]);
  if (state.code !== 0) return refusal("git_unavailable");
  // Не заходим в рабочую папку подмодуля. Изменение его ссылки в индексе видно отдельно.
  const index = state.stdout === "" && head !== null
    ? await git(["diff-index", "--cached", "--quiet", "--no-ext-diff", "--no-textconv", "--ignore-submodules=none", head, "--"]) : undefined;
  if (index !== undefined && index.code !== 0 && index.code !== 1) return refusal("git_unavailable");
  return {
    ok: true, value: {
      commit, dirty: state.stdout !== "" || index?.code === 1, files: entries.map(({ file, id, inspect }) => ({ ...file, ...(inspect ? stats.get(id) : {}) })),
    },
  };
}

export async function readInventory(target: Target, signal: AbortSignal): Promise<InventoryAnswer> {
  try {
    const snapshot = await inspectRepo({ path: target.path }, { signal }, (git, head) => inventoryAt(git, target.commit ?? head, head));
    return snapshot.inventory!;
  } catch (error) {
    return refusal(error instanceof RepoGitRefused && error.reason === "git_output_too_large" ? "too_many_files" : "git_unavailable");
  }
}

export const inventoryHandlers = {
  async readProjectInventory(target: Target, { signal }: { readonly signal: AbortSignal }) {
    const read = await readInventory(target, signal);
    return read.ok ? { ...read, value: { ...read.value, files: [...read.value.files] } } : read;
  },
};
