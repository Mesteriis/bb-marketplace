import { createReadStream } from "node:fs";
import { createHash } from "node:crypto";
import { lstat, readlink } from "node:fs/promises";
import { join } from "node:path";
import { visibleControls } from "../../core/bidi.ts";
import { parentDirs, probesFor, resetConflicts } from "../../core/reset-conflicts.ts";
import type { GitAction, GitResult } from "../../core/git.ts";
import { protectedBranchNames } from "../../core/merge/branches.ts";
import { CodedError } from "../../core/workspace.ts";
import type { GitRun } from "./git-process.ts";
import { sequenceActive } from "./merge-git.ts";

export type ResetAction = Extract<GitAction, {kind: "resetPreview" | "reset"}>;
export type ResetMode = "soft" | "mixed" | "hard" | "keep";
/** What a reset needs of the worktree: its Git, its root and a status read. */
export type ResetContext = {git: GitRun; root: string; status(): Promise<GitResult>};
type Preview = NonNullable<GitResult["resetPreview"]>;

const fail = (code: string): never => { throw new Error(code); };
const BIG = 32 * 1024 * 1024;
const LISTED = 50;
const PATHS = 100;
const cut = (text: string, max: number) => { const chars = [...text]; return chars.length > max ? chars.slice(0, max - 1).join("").trimEnd() + "…" : text; };
const sha = (value: string) => createHash("sha256").update(value).digest("hex");

/** The commit a name stands for, or UNKNOWN_REVISION. The name never reaches Git as an option. */
export async function commitOf(git: GitRun, name: string) {
  const found = (await git(["rev-parse", "--verify", "--quiet", "--end-of-options", name + "^{commit}"], {codes: [0, 1]})).text.trim();
  return found || fail("UNKNOWN_REVISION");
}

async function names(git: GitRun, args: string[]) {
  const {text} = await git(["diff", "--name-only", "-z", "--no-renames", "--no-ext-diff", "--no-textconv", ...args, "--"], {limit: 8 * 1024 * 1024});
  return text.split("\0").filter(Boolean).sort();
}
const SHOWN_IN_WAY = 50;
const listed = (paths: string[], shown = PATHS) => ({paths: paths.slice(0, shown), omitted: Math.max(0, paths.length - shown)});

async function digest(root: string, path: string): Promise<string> {
  const full = join(root, path);
  const entry = await lstat(full).catch(() => null);
  if (!entry) return "-";
  if (entry.isSymbolicLink()) return "l:" + await readlink(full);
  if (!entry.isFile()) return "d";
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(full)) hash.update(chunk);
  return hash.digest("hex");
}

const chunks = <T,>(items: T[], size: number) => Array.from({length: Math.ceil(items.length / size)}, (_, index) => items.slice(index * size, (index + 1) * size));

/**
 * What the working copy holds that a plain `git diff HEAD` does not show: tracked files marked assume-unchanged whose content
 * differs from the index (a hard reset overwrites them), and those marked skip-worktree (Git leaves them as they are).
 */
async function hiddenOf(git: GitRun, root: string, entries: string) {
  const tags = (await git(["ls-files", "-v", "-z"], {limit: BIG})).text.split("\0").filter(Boolean);
  const assumed: string[] = [], skipped: string[] = [];
  for (const record of tags) {
    const tag = record[0]!, path = record.slice(2);
    if (tag === "S" || tag === "s") skipped.push(path);
    else if (tag >= "a" && tag <= "z") assumed.push(path);
  }
  const blobs = new Map<string, string>();
  if (assumed.length) for (const line of entries.split("\0")) {
    const tab = line.indexOf("\t");
    const [, blob, stage] = line.slice(0, tab).split(" ");
    if (tab > 0 && stage === "0") blobs.set(line.slice(tab + 1), blob!);
  }
  const hidden: string[] = [];
  for (const group of chunks(assumed, 100)) {
    const files = (await Promise.all(group.map(async path => (await lstat(join(root, path)).catch(() => null))?.isFile() ? path : null))).filter((path): path is string => path !== null);
    if (!files.length) continue;
    const ids = (await git(["hash-object", "--", ...files])).text.split("\n");
    files.forEach((path, index) => { if (ids[index] !== blobs.get(path)) hidden.push(path); });
  }
  return {hidden: hidden.sort(), skipped: skipped.sort()};
}

/** Tracked files whose local changes a hard reset would throw away, with those a plain diff does not show, and the files it leaves. */
async function localView(git: GitRun, root: string) {
  const entries = (await git(["ls-files", "-s", "-z"], {limit: BIG})).text;
  const {hidden, skipped} = await hiddenOf(git, root, entries);
  const shown = await names(git, ["HEAD"]);
  return {entries, hidden, skipped, changed: [...new Set([...shown, ...hidden])].sort()};
}

/**
 * The working copy as a hard or keep reset would meet it: the head, the status, every index entry and the bytes of each
 * tracked file that differs from HEAD (those marked assume-unchanged among them). A soft or mixed reset touches no file, so
 * for them the head and the status do.
 */
async function stateOf(git: GitRun, root: string, head: string, mode: ResetMode, view?: Awaited<ReturnType<typeof localView>>) {
  const status = (await git(["status", "--porcelain=v2", "-z", "--untracked-files=all", "--ignore-submodules=all"], {limit: 8 * 1024 * 1024})).text;
  if (mode === "soft" || mode === "mixed") return sha(JSON.stringify([head, status]));
  const {entries, changed} = view ?? await localView(git, root);
  const bytes = await Promise.all(changed.map(path => digest(root, path)));
  return sha(JSON.stringify([head, status, entries, changed, bytes]));
}

/**
 * What a hard or keep reset could write over: untracked or ignored things of the working copy at any path the reset may
 * write. That is not only what differs between HEAD and the target: a hard reset also puts back what the index lost
 * (`git rm`) or the working copy lost, so the paths are every path of the target's tree and of the index. (`read-tree
 * --reset -u` has the same hole, and `reset --keep` is the one mode where Git itself refuses.) The whole list of untracked
 * entries is read, without a pathspec; `src/core/reset-conflicts.ts` compares, and the disk is probed where the list cannot
 * say: under a directory listed as one entry, and for parents that are symbolic links (a link that is itself tracked is
 * replaced by the reset like any tracked path, and is no obstacle).
 */
export async function inTheWayOf(git: GitRun, root: string, target: string) {
  const list = async (args: string[]) => (await git(args, {limit: BIG})).text.split("\0").filter(Boolean);
  const [tree, indexed] = await Promise.all([list(["ls-tree", "-r", "-z", "--name-only", target]), list(["ls-files", "-z"])]);
  const paths = [...new Set([...tree, ...indexed])];
  if (!paths.length) return [];
  const tracked = new Set(indexed);
  // Without --exclude-standard nothing is left out: ignored files are listed with the untracked ones; a directory with none of
  // its files tracked comes as one entry with a trailing slash.
  const untracked = await list(["ls-files", "--others", "--directory", "-z"]);
  const kindOf = async (path: string) => {
    const entry = await lstat(join(root, path)).catch(() => null);
    return entry ? entry.isSymbolicLink() ? "link" as const : entry.isDirectory() ? "dir" as const : "file" as const : null;
  };
  const seen = new Map<string, "dir" | "link" | "file">(), links = new Set<string>(), directories = new Set<string>();
  // A tracked file that is a directory now (listed as modified or deleted): Git's listing of untracked entries drops it (see DiskFacts).
  // Any such path counts, not only those of the target's tree: the target may write a file higher up and replace the directory.
  for (const group of chunks([...new Set(await list(["ls-files", "-m", "-d", "-z"]))], 200)) (await Promise.all(group.map(kindOf))).forEach((kind, index) => { if (kind === "dir") directories.add(group[index]!); });
  for (const group of chunks(probesFor(paths, untracked), 200)) (await Promise.all(group.map(kindOf))).forEach((kind, index) => { if (kind) seen.set(group[index]!, kind); });
  for (const group of chunks(parentDirs(paths), 200)) (await Promise.all(group.map(kindOf))).forEach((kind, index) => { if (kind === "link" && !tracked.has(group[index]!)) links.add(group[index]!); });
  return resetConflicts(paths, untracked, {seen, links, directories});
}

/** The refusals that apply to every reset: nothing in progress, a commit to move from. */
async function ready(context: ResetContext) {
  if (await sequenceActive(context.git)) fail("GIT_SEQUENCE_ACTIVE");
  const state = await context.status();
  if (!state.head) fail("NOTHING_TO_RESET");
  return state;
}

async function inspect(context: ResetContext, state: GitResult, target: string, mode: ResetMode): Promise<{preview: Preview; inWay: string[]}> {
  const {git, root} = context;
  const head = state.head!;
  const [subject, count, gained, rows] = await Promise.all([
    git(["log", "-n", "1", "--format=%s", "--no-show-signature", target]).then(result => result.text.replace(/\n$/, "")),
    git(["rev-list", "--count", target + "..HEAD"]).then(result => Number(result.text.trim())),
    git(["rev-list", "--count", "HEAD.." + target]).then(result => Number(result.text.trim())),
    git(["log", "-n", String(LISTED), "--format=%H%x1f%s", "--no-show-signature", target + "..HEAD"]).then(result => result.text.split("\n").filter(Boolean)),
  ]);
  // The commits that leave and the upstream already has; read only when there is an upstream that still exists.
  let published = 0;
  if (state.upstream && count > 0) {
    const unpublished = await git(["rev-list", "--count", target + "..HEAD", "^@{upstream}"], {codes: [0, 128]});
    if (unpublished.code === 0) published = count - Number(unpublished.text.trim());
  }
  const files = mode === "hard" || mode === "keep";
  const view = files ? await localView(git, root) : undefined;
  // Git refuses over a file that has a local change and differs between HEAD and the target: with keep any such file, and with
  // hard one marked assume-unchanged (its change is not in the index, so Git calls the entry "not uptodate").
  const between = files ? await names(git, ["HEAD", target]) : [];
  const local = new Set(view?.changed), hidden = new Set(view?.hidden);
  const changedHere = between.filter(path => local.has(path));
  const blocked = mode === "keep" ? changedHere : mode === "hard" ? between.filter(path => hidden.has(path)) : [];
  const affected = mode === "hard" ? {kind: "lost" as const, all: view!.changed}
    : mode === "keep" ? {kind: "blocked" as const, all: changedHere}
    : {kind: "unstaged" as const, all: mode === "mixed" ? await names(git, ["--cached"]) : []};
  const inWay = files ? await inTheWayOf(git, root, target) : [];
  return {inWay, preview: {
    mode, head, target, targetSubject: cut(visibleControls(subject), 200), upstream: state.upstream ?? null, branch: state.branch ?? null,
    protectedBranch: !!state.branch && protectedBranchNames.has(state.branch), unchanged: target === head,
    dropped: {count, commits: rows.map(row => {
      const [hash, ...message] = row.split("\u001f");
      return {hash: hash!, subject: cut(visibleControls(message.join("\u001f")), 200)};
    })},
    published, gained, affected: {kind: affected.kind, ...listed(affected.all)}, inTheWay: listed(inWay, SHOWN_IN_WAY),
    ...(view ? {hidden: listed(view.hidden), kept: listed(view.skipped), blocked: listed(blocked)} : {}),
    state: await stateOf(git, root, head, mode, view),
  }};
}

/** `git reset --<mode>` to a commit; hard and keep are refused by Git over a local change it cannot carry (an assume-unchanged file the target changes, with keep any edit in the way). */
export async function runReset(git: GitRun, target: string, mode: ResetMode) {
  try { await git(["reset", "--" + mode, "-q", target, "--"], {timeout: 120_000}); }
  catch (error) {
    if ((mode === "keep" || mode === "hard") && error instanceof Error && error.message === "GIT_REJECTED") return fail("RESET_BLOCKED");
    throw error;
  }
}

/** Refuses, naming what is in the way, when there is anything. */
export function refuseInTheWay(files: string[]) {
  if (files.length) throw new CodedError("UNTRACKED_IN_THE_WAY", "In the way: " + files.slice(0, 20).map(file => visibleControls(file)).join(", ") + (files.length > 20 ? " and " + (files.length - 20) + " more" : ""));
}

/** Refuses while something untracked or ignored sits where the reset would write. */
export async function assertNothingInTheWay(git: GitRun, root: string, target: string) {
  refuseInTheWay(await inTheWayOf(git, root, target));
}

export async function resetGit(context: ResetContext, action: ResetAction): Promise<GitResult> {
  const {git} = context;
  const state = await ready(context);
  if (action.kind === "resetPreview") {
    const target = await commitOf(git, action.target);
    return {root: context.root, resetPreview: (await inspect(context, state, target, action.mode)).preview};
  }
  if (state.head !== action.expected) fail("STALE_HEAD");
  // The target is a commit hash and nothing else: a tag object or an abbreviation is not accepted for a write.
  const target = await commitOf(git, action.target);
  if (target !== action.target) fail("UNKNOWN_REVISION");
  const {preview: seen, inWay} = await inspect(context, state, target, action.mode);
  if ((action.mode === "hard" || action.mode === "keep") && action.state === undefined) fail("STALE_WORKTREE");
  if (action.state !== undefined && seen.state !== action.state) fail("STALE_WORKTREE");
  refuseInTheWay(inWay);
  await runReset(git, target, action.mode);
  return {...await context.status(), moved: {previous: action.expected, target, how: action.mode}};
}
