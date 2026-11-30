import { isAbsolute, normalize } from "node:path";
import type { Entry, NameSegment, ProviderImpl, ResourcePath } from "../../sdk/src/index.ts";
import { Repository } from "./git.ts";

const objectId = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const treeMetadata = /^([0-7]{6}) (blob|tree|commit) ([a-f0-9]+) +(-|0|[1-9][0-9]{0,19})$/;
const capabilities = { list: "yes", stat: "yes", read: "yes", seek: "yes", probe: "yes" } as const;
const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

function nameSegment(bytes: Buffer): NameSegment {
  try {
    return { t: decoder.decode(bytes) };
  } catch {
    return { b: bytes.toString("base64") };
  }
}

function nameBytes(name: NameSegment): Buffer {
  return "t" in name ? Buffer.from(name.t) : Buffer.from(name.b, "base64");
}

function entry(name: NameSegment, kind: Entry["kind"], size: string, mode: number, version: string): Entry {
  return {
    name, kind, size, mode, version,
    mtimeNs: null, mtimePrecision: "unknown", linkTarget: null,
    hidden: "t" in name ? name.t.startsWith(".") : nameBytes(name)[0] === 46,
  };
}

async function listTree(repository: Repository, tree: string): Promise<Entry[]> {
  const raw = await repository.run("ls-tree", "-z", "-l", tree);
  const entries: Entry[] = [];
  for (let start = 0; start < raw.length;) {
    const end = raw.indexOf(0, start);
    const tab = raw.indexOf(9, start);
    if (end < 0 || tab < 0 || tab >= end - 1) throw new Error("Invalid Git tree record");
    const metadata = treeMetadata.exec(raw.toString("utf8", start, tab));
    if (!metadata || !objectId.test(metadata[3])) throw new Error("Invalid Git tree metadata");
    const [, mode, type, oid, size] = metadata;
    const kind = type === "tree" ? "dir" : type === "commit" ? "other" : mode === "120000" ? "symlink" : "file";
    entries.push(entry(nameSegment(raw.subarray(tab + 1, end)), kind, size === "-" ? "0" : size, parseInt(mode, 8), oid));
    start = end + 1;
  }
  return entries;
}

async function resolveTree(config: Readonly<Record<string, unknown>>, signal: AbortSignal) {
  const { repository: path, ref } = config;
  if (typeof path !== "string" || !isAbsolute(path) || path.includes("\0")
      || typeof ref !== "string" || !ref || ref.includes("\0")) {
    throw new Error("Expected an absolute Git repository path and a ref");
  }
  const repository = new Repository(normalize(path), signal);
  const tree = await repository.run("rev-parse", "--verify", "--end-of-options", ref + "^{commit}^{tree}")
    .catch(() => {
      signal.throwIfAborted();
      // SDK responses sanitize implementation exceptions. The journal gets a fixed diagnostic.
      console.error("Git could not resolve the configured ref to a commit tree. Check the repository path and ref.");
      throw new Error("Git commit tree unavailable");
    });
  const oid = tree.toString("utf8").trim();
  if (!objectId.test(oid)) throw new Error("Invalid Git object ID");
  return { repository, root: entry({ t: "root" }, "dir", "0", 0o040000, oid) };
}

async function find(repository: Repository, root: Entry, path: ResourcePath): Promise<Entry | null> {
  let current = root;
  for (const name of path.segments) {
    if (current.kind !== "dir") return null;
    const expected = nameBytes(name);
    const next = (await listTree(repository, current.version!))
      .find((candidate) => nameBytes(candidate.name).equals(expected));
    if (!next) return null;
    current = next;
  }
  return current;
}

export const gitProvider: ProviderImpl = {
  async probe({ provider }, signal) {
    await resolveTree(provider.config, signal);
    return { capabilities };
  },

  async list({ provider, path, cursor, limit }, signal) {
    const { repository, root } = await resolveTree(provider.config, signal);
    const directory = await find(repository, root, path);
    if (directory?.kind !== "dir") throw new Error("Git directory unavailable");
    const tree = directory.version!;
    const entries = await listTree(repository, tree);
    const offset = cursor === null ? 0 : Number(cursor.split(":")[1]);
    if (cursor !== null && (!Number.isSafeInteger(offset) || offset < 1 || offset >= entries.length || cursor !== tree + ":" + offset)) {
      throw new Error("Invalid or stale Git listing cursor");
    }
    // Leave room for escaped names and metadata in the SDK's 1 MiB control frame.
    const end = offset + Math.min(limit, 64);
    return { entries: entries.slice(offset, end), cursor: end < entries.length ? tree + ":" + end : null };
  },

  async stat({ provider, path }, signal) {
    const { repository, root } = await resolveTree(provider.config, signal);
    return { entry: await find(repository, root, path) };
  },

  async read({ provider, path, offset, length, expect }, signal) {
    const { repository, root } = await resolveTree(provider.config, signal);
    const file = await find(repository, root, path);
    if (file?.kind !== "file") throw new Error("Git file unavailable");
    if (expect && (expect.size !== file.size || expect.mtimeNs !== null
        || (expect.version !== undefined && expect.version !== file.version) || expect.sha256 !== undefined)) {
      throw new Error("Git file differs from the expected fingerprint");
    }
    const remaining = BigInt(file.size) - BigInt(offset);
    if (remaining <= 0n || length === 0) return new Uint8Array();
    const count = remaining < BigInt(length) ? Number(remaining) : length;
    return repository.readBlob(file.version!, file.size, BigInt(offset), count);
  },
};
