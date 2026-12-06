import { createReadStream } from "node:fs";
import { createHash } from "node:crypto";
import { lstat, readdir, readlink } from "node:fs/promises";
import { join } from "node:path";
import { visibleControls } from "../../core/bidi.ts";
import { companionNames, parentDirs, probesFor, resetConflicts } from "../../core/reset-conflicts.ts";
import type { GitAction, GitResult } from "../../core/git.ts";
import { protectedBranchNames } from "../../core/merge/branches.ts";
import { CodedError } from "../../core/workspace.ts";
import type { GitRun } from "./git-process.ts";
import { sequenceActive } from "./sequence-state.ts";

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

type Kind = "dir" | "link" | "file";
const kindOf = (root: string) => async (path: string): Promise<Kind | null> => {
  const entry = await lstat(join(root, path)).catch(() => null);
  return entry ? entry.isSymbolicLink() ? "link" : entry.isDirectory() ? "dir" : "file" : null;
};
/** `lstat` of many paths, 200 at a time: what each is on disk (a path that is not there is left out). */
async function kindsOf(root: string, paths: string[]) {
  const kinds = new Map<string, Kind>();
  for (const group of chunks(paths, 200)) (await Promise.all(group.map(kindOf(root)))).forEach((kind, index) => { if (kind) kinds.set(group[index]!, kind); });
  return kinds;
}

/** The index as Git has it: every entry with its mode and object, the paths, and the files marked assume-unchanged or skip-worktree. */
export type IndexInfo = {entries: string; ids: Map<string, string>; paths: string[]; assumed: string[]; skipped: string[]};
export async function indexInfo(git: GitRun): Promise<IndexInfo> {
  const entries = (await git(["ls-files", "-s", "-z"], {limit: BIG})).text;
  const ids = new Map<string, string>(), all = new Set<string>();
  for (const record of entries.split("\0")) {
    const tab = record.indexOf("\t");
    if (tab < 0) continue;
    const [mode, oid, stage] = record.slice(0, tab).split(" ");
    const path = record.slice(tab + 1);
    all.add(path);
    if (stage === "0") ids.set(path, mode + " " + oid);
  }
  const assumed: string[] = [], skipped: string[] = [];
  for (const record of (await git(["ls-files", "-v", "-z"], {limit: BIG})).text.split("\0").filter(Boolean)) {
    const tag = record[0]!, path = record.slice(2);
    if (tag === "S" || tag === "s") skipped.push(path);
    else if (tag >= "a" && tag <= "z") assumed.push(path);
  }
  return {entries, ids, paths: [...all], assumed, skipped};
}

/**
 * What the working copy holds that a plain `git diff HEAD` does not show, found by asking the disk about every file marked
 * assume-unchanged or skip-worktree (Git does not look at those): an assume-unchanged file whose content, or whose kind (a link
 * where a file is), differs from the index (a hard reset overwrites it), those marked skip-worktree (Git leaves them as they
 * are), and flagged files that are a directory on disk (what is in it is unknown to Git's listing).
 */
export async function hiddenOf(git: GitRun, root: string, info: IndexInfo) {
  const blobs = new Map<string, string>();
  for (const [path, id] of info.ids) blobs.set(path, id);
  const kinds = await kindsOf(root, [...info.assumed, ...info.skipped]);
  const hidden: string[] = [], flaggedDirs = new Set<string>(), toHash: string[] = [];
  for (const path of [...info.assumed, ...info.skipped]) {
    const kind = kinds.get(path), id = blobs.get(path) ?? "";
    if (!kind || id.startsWith("160000")) continue;
    if (kind === "dir") flaggedDirs.add(path);
    else if (!info.assumed.includes(path)) continue;
    else if ((kind === "link") !== id.startsWith("120000")) hidden.push(path);
    else if (kind === "file") toHash.push(path);
  }
  for (const group of chunks(toHash, 100)) {
    const ids = (await git(["hash-object", "--", ...group])).text.split("\n");
    group.forEach((path, index) => { if (ids[index] !== blobs.get(path)?.split(" ")[1]) hidden.push(path); });
  }
  return {hidden: hidden.sort(), skipped: [...info.skipped].sort(), flaggedDirs};
}

/** Tracked files whose local changes a hard reset would throw away, with those a plain diff does not show, and the files it leaves. */
async function localView(git: GitRun, root: string, info: IndexInfo) {
  const {hidden, skipped, flaggedDirs} = await hiddenOf(git, root, info);
  const shown = await names(git, ["HEAD"]);
  return {entries: info.entries, hidden, skipped, flaggedDirs, changed: [...new Set([...shown, ...hidden])].sort()};
}

/**
 * The working copy as a hard or keep reset would meet it: the head, the status, every index entry and the bytes of each
 * tracked file that differs from HEAD (those marked assume-unchanged among them). A soft or mixed reset touches no file, so
 * for them the head and the status do.
 */
async function stateOf(git: GitRun, root: string, head: string, mode: ResetMode, view?: Awaited<ReturnType<typeof localView>>) {
  const status = (await git(["status", "--porcelain=v2", "-z", "--untracked-files=all", "--ignore-submodules=all"], {limit: 8 * 1024 * 1024})).text;
  if (mode === "soft" || mode === "mixed") return sha(JSON.stringify([head, status]));
  const {entries, changed} = view ?? await localView(git, root, await indexInfo(git));
  const bytes = await Promise.all(changed.map(path => digest(root, path)));
  return sha(JSON.stringify([head, status, entries, changed, bytes]));
}

/** `ls-tree -r` of a commit: each path with its mode and object. */
async function treeOf(git: GitRun, revision: string) {
  const entries = new Map<string, string>();
  for (const record of (await git(["ls-tree", "-r", "-z", revision], {limit: BIG})).text.split("\0")) {
    const tab = record.indexOf("\t");
    if (tab < 0) continue;
    const [mode, , oid] = record.slice(0, tab).split(" ");
    entries.set(record.slice(tab + 1), mode + " " + oid);
  }
  return entries;
}

/**
 * Submodules (gitlinks, mode 160000) that a hard reset would change: one in HEAD, the index or the target that is not the
 * same entry in all three (a pointer moved, a submodule added or removed, a file or directory in its place). Git's untracked
 * listing does not go inside a gitlink, and a hard reset removes or writes over its directory, so it is refused by construction.
 */
export async function submodulesChanged(git: GitRun, info: IndexInfo, target: string, pointerMovesAreFine = false) {
  const [head, tree] = await Promise.all([treeOf(git, "HEAD"), treeOf(git, target)]);
  const links = new Set<string>();
  for (const entries of [head, tree, info.ids]) for (const [path, entry] of entries) if (entry.startsWith("160000")) links.add(path);
  // A merge, rebase or abort only moves the pointer of a submodule that is one in all three places and leaves its directory alone.
  const link = (entry: string | undefined) => !!entry?.startsWith("160000");
  return [...links].filter(path => tree.get(path) !== info.ids.get(path) || tree.get(path) !== head.get(path))
    .filter(path => !(pointerMovesAreFine && link(tree.get(path)) && link(head.get(path)) && link(info.ids.get(path)))).sort();
}

/**
 * What a hard or keep reset could write over: untracked or ignored things of the working copy at any path the reset may
 * write. That is not only what differs between HEAD and the target: a hard reset also puts back what the index lost
 * (`git rm`) or the working copy lost, so the paths are every path of the target's tree and of the index. (`read-tree
 * --reset -u` has the same hole, and `reset --keep` is the one mode where Git itself refuses.) The check does not model the
 * file system: for every path the target adds that the index does not have, and for its parents, the exact name is asked of
 * the disk (`lstat`), which knows its own name equivalence (case, Unicode forms) better than any table here; what exists and
 * is not tracked is in the way. The list of untracked entries Git gives is compared as well (`src/core/reset-conflicts.ts`),
 * and probed where it cannot say: under a directory listed as one entry, for parents that are symbolic links (a link that is
 * itself tracked is replaced like any tracked path and is no obstacle), and for tracked or flagged files that are directories.
 */
export async function inTheWayOf(git: GitRun, root: string, target: string, known?: {info: IndexInfo; flaggedDirs: ReadonlySet<string>}, extra: readonly string[] = [], companions = false) {
  const info = known?.info ?? await indexInfo(git);
  const flaggedDirs = known?.flaggedDirs ?? (await hiddenOf(git, root, info)).flaggedDirs;
  const tree = (await git(["ls-tree", "-r", "-z", "--name-only", target], {limit: BIG})).text.split("\0").filter(Boolean);
  return conflictsAmong(git, root, {paths: [...new Set([...tree, ...info.paths, ...extra])], added: [...tree, ...extra]}, info, flaggedDirs, companions);
}

/**
 * The same check for a step whose written paths are known outright (a cherry-pick, a revert, a stash applied): `paths` are those
 * the step may write, and nothing else is looked at, apart from what is wrong with the disk as a whole (a tracked file that is a
 * directory now, a name the disk spells differently).
 */
export async function inTheWayOfPaths(git: GitRun, root: string, paths: readonly string[]) {
  const info = await indexInfo(git);
  return conflictsAmong(git, root, {paths: [...new Set(paths)], added: paths}, info, (await hiddenOf(git, root, info)).flaggedDirs, true);
}

async function conflictsAmong(git: GitRun, root: string, written: {paths: string[]; added: readonly string[]}, info: IndexInfo, flaggedDirs: ReadonlySet<string>, companions: boolean) {
  const list = async (args: string[]) => (await git(args, {limit: BIG})).text.split("\0").filter(Boolean);
  const {paths} = written;
  const indexed = info.paths;
  if (!paths.length) return [];
  const tracked = new Set(indexed);
  // Without --exclude-standard nothing is left out: ignored files are listed with the untracked ones; a directory with none of
  // its files tracked comes as one entry with a trailing slash.
  const untracked = await list(["ls-files", "--others", "--directory", "-z"]);
  const seen = await kindsOf(root, probesFor(paths, untracked));
  const links = new Set<string>(), directories = new Set<string>(flaggedDirs), twins = new Set<string>();
  // A tracked file that is a directory now (listed as modified or deleted): Git's listing of untracked entries drops it (see DiskFacts).
  // Any such path counts, not only those of the target's tree: the target may write a file higher up and replace the directory.
  const touched = [...new Set(await list(["ls-files", "-m", "-d", "-z"]))];
  const touchedKinds = await kindsOf(root, [...touched, ...info.assumed, ...info.skipped]);
  for (const path of touched) if (touchedKinds.get(path) === "dir") directories.add(path);
  // What a hard reset overwrites or restores must be what the index names, not something the disk merely calls by the same name
  // (`ß` for `SS`): `lstat` finds both, the directory's own listing has only the real name.
  const listings = new Map<string, Set<string>>();
  // The directories above them too: a directory the disk calls by the index's name is as much another thing.
  const above = await kindsOf(root, parentDirs([...touchedKinds.keys()]));
  for (const path of [...touchedKinds.keys(), ...above.keys()]) {
    const slash = path.lastIndexOf("/");
    const dir = slash < 0 ? "" : path.slice(0, slash);
    let entries = listings.get(dir);
    if (!entries) { entries = new Set(await readdir(join(root, dir || ".")).catch(() => [] as string[])); listings.set(dir, entries); }
    if (!entries.has(path.slice(slash + 1))) twins.add(path);
  }
  for (const [path, kind] of await kindsOf(root, parentDirs(paths))) if (kind === "link" && !tracked.has(path)) links.add(path);
  // The names Git gives the loser of a file/directory conflict (`d~HEAD`), for the actions that merge contents (not a reset, which makes none): beside every stem, whatever has such a name is in the way.
  const stems = companions ? [...new Set([...paths, ...indexed, ...parentDirs(paths)])] : [];
  const holding = new Map<string, readonly string[]>();
  for (const stem of stems) {
    const slash = stem.lastIndexOf("/");
    const dir = slash < 0 ? "" : stem.slice(0, slash);
    if (!holding.has(dir)) holding.set(dir, await readdir(join(root, dir || ".")).catch(() => [] as string[]));
  }
  const found = new Set([...resetConflicts(paths, untracked, {seen, links, directories}), ...twins, ...companionNames(holding, stems, tracked)]);
  // Ask the disk by the exact name.
  const trackedDirs = new Set(parentDirs(indexed));
  const added = written.added.filter(path => !tracked.has(path));
  for (const [path, kind] of await kindsOf(root, added)) if (!(kind === "dir" && trackedDirs.has(path))) found.add(path);
  for (const [path, kind] of await kindsOf(root, parentDirs(added))) if (kind !== "dir" && !tracked.has(path)) found.add(path);
  return [...found].sort();
}

/** The refusals that apply to every reset: nothing in progress, a commit to move from. */
async function ready(context: ResetContext) {
  if (await sequenceActive(context.git)) fail("GIT_SEQUENCE_ACTIVE");
  const state = await context.status();
  if (!state.head) fail("NOTHING_TO_RESET");
  return state;
}

async function inspect(context: ResetContext, state: GitResult, target: string, mode: ResetMode): Promise<{preview: Preview; inWay: string[]; submodules: string[]}> {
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
  const info = files ? await indexInfo(git) : undefined;
  const view = info ? await localView(git, root, info) : undefined;
  const submodules = info ? await submodulesChanged(git, info, target) : [];
  // Git refuses over a file that has a local change and differs between HEAD and the target: with keep any such file, and with
  // hard one marked assume-unchanged (its change is not in the index, so Git calls the entry "not uptodate").
  const between = files ? await names(git, ["HEAD", target]) : [];
  const local = new Set(view?.changed), hidden = new Set(view?.hidden);
  const changedHere = between.filter(path => local.has(path));
  const blocked = mode === "keep" ? [...new Set([...changedHere, ...submodules])].sort() : mode === "hard" ? between.filter(path => hidden.has(path)) : [];
  const affected = mode === "hard" ? {kind: "lost" as const, all: view!.changed}
    : mode === "keep" ? {kind: "blocked" as const, all: changedHere}
    : {kind: "unstaged" as const, all: mode === "mixed" ? await names(git, ["--cached"]) : []};
  const inWay = info && view ? await inTheWayOf(git, root, target, {info, flaggedDirs: view.flaggedDirs}) : [];
  return {inWay, submodules, preview: {
    mode, head, target, targetSubject: cut(visibleControls(subject), 200), upstream: state.upstream ?? null, branch: state.branch ?? null,
    protectedBranch: !!state.branch && protectedBranchNames.has(state.branch), unchanged: target === head,
    dropped: {count, commits: rows.map(row => {
      const [hash, ...message] = row.split("\u001f");
      return {hash: hash!, subject: cut(visibleControls(message.join("\u001f")), 200)};
    })},
    published, gained, affected: {kind: affected.kind, ...listed(affected.all)}, inTheWay: listed(inWay, SHOWN_IN_WAY),
    ...(view ? {hidden: listed(view.hidden), kept: listed(view.skipped), blocked: listed(blocked), submodules: listed(submodules)} : {}),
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

/**
 * Refuses a reset that would change a submodule: Git's `reset --hard` and `--keep` both remove or write over the directory of one
 * (with its `.git` and the work in it) when the target puts something else where it was. Soft and mixed touch no file and need no refusal.
 */
export function refuseSubmodules(paths: string[]) {
  if (paths.length) throw new CodedError("RESET_BLOCKED", "This action does not handle submodules: make the change in a terminal. Submodules: " + paths.slice(0, 20).map(path => visibleControls(path)).join(", "));
}

/** The same refusal for a reset that is not asked for as one (an undo that goes back with --keep). */
export async function assertNoSubmodules(git: GitRun, target: string) {
  refuseSubmodules(await submodulesChanged(git, await indexInfo(git), target));
}

/** Refuses, naming what is in the way, when there is anything. */
export function refuseInTheWay(files: string[], code = "UNTRACKED_IN_THE_WAY") {
  if (files.length) throw new CodedError(code, "In the way: " + files.slice(0, 20).map(file => visibleControls(file)).join(", ") + (files.length > 20 ? " and " + (files.length - 20) + " more" : ""));
}

/**
 * The refusals of a step that moves HEAD to `target` and rewrites the working copy without Git's own care for ignored files and
 * submodules (`reset --keep`, `git switch`): a submodule that differs, and anything untracked or ignored in the way.
 */
export async function assertKeepSafe(git: GitRun, root: string, target: string, companions = false) {
  await assertNoSubmodules(git, target);
  await assertNothingInTheWay(git, root, target, companions);
}

/** Refuses while something untracked or ignored sits where the reset would write. */
export async function assertNothingInTheWay(git: GitRun, root: string, target: string, companions = false) {
  refuseInTheWay(await inTheWayOf(git, root, target, undefined, [], companions));
}

/**
 * What a `git stash push` may not meet: it resets the tree to HEAD first, so an untracked or ignored thing where HEAD has a file
 * (the index lost it) would be written over, and an edit of a file marked assume-unchanged, which Git neither saves nor sees, would
 * be overwritten by HEAD's content. Refused before anything is changed. (A skip-worktree file is left as it is by the reset.)
 */
export function refuseIntentToAdd(files: NonNullable<GitResult["files"]> | undefined) {
  const added = (files ?? []).filter(file => file.index === "." && file.worktree === "A").map(file => file.path);
  if (added.length) {
    throw new CodedError("RESET_BLOCKED", "A file has an intent-to-add entry (git add -N): run git add or git reset for it first. Files: " + added.slice(0, 20).map(path => visibleControls(path)).join(", "));
  }
}

export async function assertStashSafe(git: GitRun, root: string, head: string) {
  await assertNothingInTheWay(git, root, head);
  const {hidden} = await hiddenOf(git, root, await indexInfo(git));
  if (hidden.length) {
    throw new CodedError("RESET_BLOCKED", "A file is marked assume-unchanged and was changed: remove the flag or keep the edit by hand first. Files: "
      + hidden.slice(0, 20).map(path => visibleControls(path)).join(", ") + (hidden.length > 20 ? " and " + (hidden.length - 20) + " more" : ""));
  }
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
  const {preview: seen, inWay, submodules} = await inspect(context, state, target, action.mode);
  if ((action.mode === "hard" || action.mode === "keep") && action.state === undefined) fail("STALE_WORKTREE");
  if (action.state !== undefined && seen.state !== action.state) fail("STALE_WORKTREE");
  if (action.mode === "hard" || action.mode === "keep") refuseSubmodules(submodules);
  refuseInTheWay(inWay);
  await runReset(git, target, action.mode);
  return {...await context.status(), moved: {previous: action.expected, target, how: action.mode}};
}
