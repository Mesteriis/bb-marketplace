import { isUtf8 } from "node:buffer";
import { dirname, posix } from "node:path";
import { experimental_spawnHostProcess } from "@get-bb/plugin-sdk/process";
import { commonArgs, gitEnv, MAX_GIT_OUTPUT_BYTES, type GitResult } from "./projects-repo-facts-host.ts";
import { folded } from "./quality-layer-paths.ts";

type Query = { candidates: readonly string[]; directory: string | null };
type Git = (args: readonly string[], input?: string) => Promise<GitResult>;
type Context = { root: string; command: string; signal: AbortSignal; timeoutMs: number };
type Names = { paths: Set<string>; directories: Set<string> };
type Entry = { mode: string; name: string; id: string };
const limit = "git_output_too_large";
const text = ({ code, stdout, utf8 }: GitResult) => {
  if (code !== 0 || utf8 === false) throw new Error("git_failed");
  return stdout;
};

type Batch = {
  inspect(keys: readonly string[], each: (index: number, header: string) => void): Promise<void>;
  tree(key: string): Promise<Buffer>;
};

async function exactNames(batch: Batch, commit: string, names: readonly string[], found: Names) {
  const keys = names.map((name) => `${commit}:${name}`);
  await batch.inspect(keys, (i, header) => {
    const row = /^(\d+) (?:tree|blob|commit) \d+$/u.exec(header);
    if (row) add(found, names[i]!, row[1]!);
    else if (header !== keys[i] + " missing") throw new Error("git_failed");
  });
}

function add(out: Names, path: string, mode: string) {
  if (mode === "40000" || mode === "040000") out.directories.add(path);
  if (mode === "100644" || mode === "100755") out.paths.add(path);
}

async function directoryMatches(git: Git, commit: string, folders: ReadonlySet<string>, wanted: readonly string[], out: Names) {
  if (!folders.size) return;
  const matching = new Set(wanted.map(folded));
  const pathspecs = [...folders].map((path) => path ? path + "/" : ".");
  // Запас под окружение и служебные аргументы процесса Git.
  if (Buffer.byteLength(pathspecs.join("\0")) > 128 * 1024) throw new Error(limit);
  const listing = text(await git(["--literal-pathspecs", "ls-tree", "--full-tree", "-t", "-z", commit, "--", ...pathspecs]));
  for (const line of listing.split("\0")) {
    const row = /^(\d+) \w+ [0-9a-f]+\t([\s\S]+)$/u.exec(line);
    if (row && matching.has(folded(row[2]!))) add(out, row[2]!, row[1]!);
  }
}

function byteReader(stream: AsyncIterable<Buffer>) {
  const chunks = stream[Symbol.asyncIterator]();
  let buffer: Buffer<ArrayBufferLike> = Buffer.alloc(0);
  let bytes = 0;
  async function more() {
    const next = await chunks.next();
    if (next.done) throw new Error("git_failed");
    bytes += next.value.length;
    if (bytes > MAX_GIT_OUTPUT_BYTES) throw new Error(limit);
    buffer = Buffer.concat([buffer, next.value]);
  }
  function take(size: number) {
    const prefix = buffer.subarray(0, size);
    buffer = buffer.subarray(size);
    return prefix;
  }
  return {
    async header() {
      while (buffer.indexOf(0) < 0) await more();
      const header = take(buffer.indexOf(0) + 1);
      return header.subarray(0, -1).toString("utf8");
    },
    async body(size: number) {
      while (buffer.length <= size) await more();
      const body = take(size + 1);
      if (body[size] !== 0) throw new Error("git_failed");
      return body.subarray(0, size);
    },
  };
}

function treeEntries(tree: Buffer, digestBytes: number): Map<string, Entry[]> {
  const entries = new Map<string, Entry[]>();
  for (let from = 0; from < tree.length;) {
    const space = tree.indexOf(32, from);
    const nul = tree.indexOf(0, from);
    if (space <= from || nul <= space || nul + 1 + digestBytes > tree.length) throw new Error("git_failed");
    const mode = tree.toString("ascii", from, space);
    const nameBytes = tree.subarray(space + 1, nul);
    from = nul + 1 + digestBytes;
    if (!isUtf8(nameBytes)) continue;
    const name = nameBytes.toString("utf8");
    const key = folded(name);
    const siblings = entries.get(key) ?? [];
    siblings.push({ mode, name, id: tree.toString("hex", nul + 1, from) });
    entries.set(key, siblings);
  }
  return entries;
}

type ReadTree = (object: string) => Promise<Map<string, Entry[]>>;
async function collectDirectories(read: ReadTree, object: string, parent: string, parts: readonly string[], found: Set<string>): Promise<void> {
  const [first, ...rest] = parts;
  if (first === undefined) {
    found.add(parent.slice(0, -1));
    return;
  }
  const entries = (await read(object)).get(folded(first)) ?? [];
  for (const entry of entries) {
    if (entry.mode === "40000") await collectDirectories(read, entry.id, parent + entry.name + "/", rest, found);
  }
}

// У ls-tree нет нечувствительного pathspec. Открываем деревья предков
// тем же процессом, который проверяет точные имена, и передаём ls-tree только найденные каталоги.
async function withBatch<T>(ctx: Context, use: (batch: Batch) => Promise<T>): Promise<T> {
  const { root, command, signal, timeoutMs } = ctx;
  const child = experimental_spawnHostProcess(command, [...commonArgs(root), "cat-file", "--batch-command=%(objectmode) %(objecttype) %(objectsize)", "-Z"], {
    cwd: "/", env: { ...gitEnv(root), PATH: dirname(command) }, stdio: ["pipe", "pipe", "ignore"], detached: true,
  });
  const input = child.stdin!;
  const output = child.stdout!;
  const closed = new Promise<number | null>((resolve) => {
    child.once("error", () => { output.destroy(); resolve(null); });
    child.once("close", resolve);
  });
  input.on("error", () => {});
  const stop = () => {
    if (child.pid !== undefined && child.exitCode === null) child.kill("SIGKILL");
    output.destroy();
  };
  const timer = setTimeout(stop, timeoutMs);
  signal.addEventListener("abort", stop, { once: true });
  const reader = byteReader(output);
  const batch: Batch = {
    async inspect(keys, each) {
      const requests = keys.map((key) => "info " + key).join("\0") + "\0";
      if (Buffer.byteLength(requests) > MAX_GIT_OUTPUT_BYTES) throw new Error(limit);
      input.write(requests);
      for (let i = 0; i < keys.length; i++) each(i, await reader.header());
    },
    async tree(key) {
      input.write("contents " + key + "\0");
      const match = /^(?:040000|40000)? tree (\d+)$/u.exec(await reader.header());
      if (!match) throw new Error("git_failed");
      const size = Number(match[1]);
      if (size > MAX_GIT_OUTPUT_BYTES) throw new Error(limit);
      return reader.body(size);
    },
  };
  try {
    if (signal.aborted) throw new Error("host_no_answer");
    const result = await use(batch);
    input.end();
    if (await closed !== 0) throw new Error("git_failed");
    return result;
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", stop);
    stop();
    await closed;
  }
}

async function matchingDirectories(batch: Batch, commit: string, names: readonly string[]) {
  const cache = new Map<string, Map<string, Entry[]>>();
  async function read(object: string) {
    const cached = cache.get(object);
    if (cached) return cached;
    const entries = treeEntries(await batch.tree(object), commit.length / 2);
    cache.set(object, entries);
    return entries;
  }
  const found = new Set<string>();
  for (const parent of new Set(names.map((name) => posix.dirname(name)))) {
    await collectDirectories(read, `${commit}^{tree}`, "", parent === "." ? [] : parent.split("/"), found);
  }
  return found;
}

const namesOf = ({ candidates, directory }: Query) => directory === null ? candidates : [...candidates, directory];

export async function qualityTargetNames(git: Git, commit: string, queries: readonly Query[], ctx: Context) {
  const names = [...new Set(queries.flatMap(namesOf))];
  const found: Names = { paths: new Set(), directories: new Set() };
  let limited = false;
  try {
    const { remaining, parents } = await withBatch(ctx, async (batch) => {
      await exactNames(batch, commit, names, found);
      const remaining = [...new Set(queries.filter((q) => !q.candidates.some((path) => found.paths.has(path))).flatMap(namesOf))];
      return { remaining, parents: await matchingDirectories(batch, commit, remaining) };
    });
    await directoryMatches(git, commit, parents, remaining, found);
  } catch (error) {
    if (!(error instanceof Error) || error.message !== limit) throw error;
    limited = true;
  }
  return { paths: [...found.paths], directories: [...found.directories], limited };
}
