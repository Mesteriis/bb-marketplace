// The Git half of the background fetch, on the machine that holds the copy: the checks that decide whether a copy may be
// fetched without anyone looking, the fetch itself (by the verified address, never by the remote's name), and the
// comparison of the copy's config before and after. The fetch of the panel's buttons uses `fetchByUrl` too.
import { createHash } from "node:crypto";
import { access, readFile, realpath, stat } from "node:fs/promises";
import { isAbsolute, join, resolve, sep } from "node:path";
import { backgroundRemote, standardRefspec, STANDARD_REFSPEC } from "../../core/fetch-watch.ts";
import { gitRunner, type Transport } from "./git-process.ts";

const refuse = (code: string): never => { throw new Error(code); };
const readText = (path: string) => readFile(path, "utf8").catch(() => null);

/** Whether another Git command holds the copy's index right now (its lock file exists). */
export async function indexBusy(project: string, signal?: AbortSignal): Promise<boolean> {
  const lock = (await gitRunner(project, signal)(["rev-parse", "--git-path", "index.lock"])).text.replace(/\n$/, "");
  return access(isAbsolute(lock) ? lock : join(project, lock)).then(() => true, () => false);
}

/**
 * The one fetch every path uses: the verified address, not the remote's name (so no `remote.origin.*` key takes part), the
 * branches only into refs/remotes/origin/* and nothing else (`--refmap=` keeps a configured refspec from also being
 * applied: it could write local branches). `--prune` removes only what the given refspec maps. The working tree, the index
 * and the local branches are never touched.
 */
export async function fetchByUrl(project: string, url: string, transport: Transport | undefined, signal?: AbortSignal, timeout = 2 * 60_000) {
  await gitRunner(project, signal, transport)(["fetch", "--no-tags", "--prune", "--no-recurse-submodules", "--refmap=", "--", url, STANDARD_REFSPEC], {timeout});
}

/** The `.git` folder and the common folder as the files say, without running Git (so it can be read before any check). */
async function gitDirs(root: string) {
  const dot = join(root, ".git");
  const info = await stat(dot).catch(() => null);
  if (!info) return null;
  let gitDir = dot;
  if (info.isFile()) {
    const found = /^gitdir:\s*(.+?)\s*$/m.exec(await readText(dot) ?? "");
    if (!found) return null;
    gitDir = isAbsolute(found[1]!) ? found[1]! : resolve(root, found[1]!);
  }
  const common = (await readText(join(gitDir, "commondir")))?.trim();
  return {gitDir, commonDir: common ? resolve(gitDir, common) : gitDir};
}

/** A hash of the copy's own Git config (local, common and per-worktree) and of where its Git folders are. */
export async function configHash(root: string): Promise<string> {
  const dirs = await gitDirs(root);
  const files = dirs ? await Promise.all([join(dirs.commonDir, "config"), join(dirs.gitDir, "config.worktree"), join(dirs.commonDir, "config.worktree")].map(readText)) : [];
  return createHash("sha256").update(JSON.stringify([dirs?.gitDir ?? null, dirs?.commonDir ?? null, ...files])).digest("hex");
}

const inside = (folder: string, path: string) => path === folder || path.startsWith(folder + sep);

export type AutoFetchInput = {
  /** The projects folder, resolved. */
  folder: string;
  /** The copy as given; `validate` checks it (the safe-config check) and returns Git's own root. */
  root: string;
  validate(): Promise<string>;
  https: {username: string} | null;
  /** The hosts the owner's accounts are for; none means nothing is suitable. */
  hosts: string[];
  signal?: AbortSignal;
  /** For tests only: reachable by no caller of the host, which never passes it. */
  test?: {beforeFetch?(project: string): Promise<void> | void; afterFetch?(project: string): Promise<void> | void;
    run?(project: string, url: string, transport: Transport): Promise<void>};
};

/**
 * Fetches one copy for the background service, or refuses it with a reason code (`UNSUITABLE_*`, `INDEX_BUSY`, ...) after
 * touching nothing. The copy's config is hashed before the safe-config check, right after it and after the fetch; a
 * difference throws `UNSUITABLE_CONFIG_CHANGED`. This DETECTS a change made while the fetch ran: the fetch itself may have
 * used the changed config, so the caller discards the result and keeps the copy out until the owner returns it.
 */
export async function autoFetchCopy(input: AutoFetchInput): Promise<string> {
  const {signal} = input;
  const before = await configHash(input.root);
  const project = await input.validate();
  if (await configHash(project) !== before) refuse("UNSUITABLE_CONFIG_CHANGED");
  if (await indexBusy(project, signal)) refuse("INDEX_BUSY");
  const git = gitRunner(project, signal);
  // Both Git folders must be inside the projects folder, as they really are on disk (a `.git` file or link pointing out is refused).
  const dirs = await Promise.all(["--absolute-git-dir", "--git-common-dir"].map(async flag => realpath((await git(["rev-parse", "--path-format=absolute", flag])).text.replace(/\n$/, "")).catch(() => refuse("UNSUITABLE_GITDIR"))));
  if (!dirs.every(dir => inside(input.folder, dir))) refuse("UNSUITABLE_GITDIR");
  const alternates = await stat(join(dirs[1]!, "objects", "info", "alternates")).catch(() => null);
  if (alternates && alternates.size > 0) refuse("UNSUITABLE_ALTERNATES");
  const config = async (key: string) => (await git(["config", "--local", "--get-all", key], {codes: [0, 1]})).text.split("\n").filter(Boolean);
  if (!standardRefspec(await config("remote.origin.fetch"))) refuse("UNSUITABLE_FETCH_REFSPEC");
  const urls = await config("remote.origin.url");
  const url = urls.length === 1 ? urls[0]! : refuse("UNSUITABLE_REMOTE");
  const remote = backgroundRemote(url, input.hosts) ?? refuse("UNSUITABLE_REMOTE");
  const transport: Transport = remote.transport === "ssh" ? {ssh: true}
    : input.https ? {username: input.https.username, helper: "osxkeychain"} : refuse("ACCOUNT_TRANSPORT_REQUIRED");
  if ("helper" in transport && process.platform !== "darwin") refuse("CREDENTIAL_HELPER_UNAVAILABLE");
  await input.test?.beforeFetch?.(project);
  await (input.test?.run ?? ((path, address, how) => fetchByUrl(path, address, how, signal, 90_000)))(project, url, transport);
  await input.test?.afterFetch?.(project);
  if (await configHash(project) !== before) refuse("UNSUITABLE_CONFIG_CHANGED");
  return project;
}
