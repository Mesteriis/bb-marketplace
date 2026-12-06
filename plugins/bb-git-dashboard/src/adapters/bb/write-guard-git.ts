import { visibleControls } from "../../core/bidi.ts";
import { CodedError } from "../../core/workspace.ts";
import type { GitRun } from "./git-process.ts";
import { indexInfo, inTheWayOf, inTheWayOfPaths, refuseInTheWay, refuseSubmodules, submodulesChanged } from "./reset-git.ts";
import { gitPath } from "./sequence-state.ts";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

// The refusals of the actions that write into the working copy without Git's care for ignored files, other kinds and other
// spellings of a name: a stash applied, a cherry-pick, a revert, a merge, a rebase and the abort of any of them. For each, the
// paths Git will write are worked out and handed to the one check a hard reset already uses (`inTheWayOf` in `reset-git.ts`).
// What cannot be worked out is refused whole and left to the terminal.

const BIG = 8 * 1024 * 1024;
/** A rebase reads the paths of every commit it replays; above this many it is refused rather than guessed at. */
export const REPLAY_CEILING = 300;
const GITLINK = "160000";
/** The most paths one check reads (a cherry-pick, a revert or a rebase); more is refused, not let through. */
export const MAX_PATHS = 20_000;

type Change = {path: string; kindChanged: boolean};

/** Parses `--raw -z` output: `:old new oldid newid status NUL path NUL`, any number of records, commits told apart by nothing we need. */
function parseRaw(text: string): Change[] {
  const tokens = text.split("\0");
  const out: Change[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const meta = tokens[i]!.replace(/^\n+/, "");
    if (!meta.startsWith(":")) continue;
    const [oldMode, newMode] = meta.slice(1).split(" ");
    const path = tokens[++i];
    if (path === undefined) break;
    // A submodule added, removed or swapped for a file: its directory is written or removed. Only a moved pointer is harmless.
    out.push({path, kindChanged: (oldMode === GITLINK) !== (newMode === GITLINK)});
  }
  return out;
}

const emptyTree = async (git: GitRun) => (await git(["hash-object", "-t", "tree", "/dev/null"])).text.trim();

/** What differs between two trees, with a mark for a submodule that came or went. */
async function between(git: GitRun, base: string, tip: string) {
  return parseRaw((await git(["diff-tree", "-r", "-z", "--raw", "--no-renames", "--no-ext-diff", base, tip, "--"], {limit: BIG})).text);
}

function refuseSubmoduleChanges(changes: readonly Change[]) {
  refuseSubmodules(changes.filter(change => change.kindChanged).map(change => change.path));
}

/** The paths a cherry-pick of `commit` writes, and the paths the revert of it writes (the same ones): what the commit changes against its parent. */
async function commitChanges(git: GitRun, commit: string, mainline: number | undefined) {
  const parent = (await git(["rev-parse", "--verify", "--quiet", commit + "^" + (mainline ?? 1)], {codes: [0, 1]})).text.trim();
  return between(git, parent || await emptyTree(git), commit);
}

/** The object type of `<revision>:<path>` for each path, one process; a path that is not there is left out. */
async function typesAt(git: GitRun, revision: string, paths: readonly string[]) {
  const types = new Map<string, string>();
  if (!paths.length) return types;
  const lines = (await git(["cat-file", "--batch-check=%(objecttype)"], {input: paths.map(path => revision + ":" + path).join("\n") + "\n", limit: BIG})).text.split("\n");
  paths.forEach((path, index) => { const line = lines[index] ?? "missing"; if (!line.endsWith(" missing")) types.set(path, line); });
  return types;
}

/**
 * Whether a file could meet a directory (or the other way round) between the paths a step changes and the tree of `revision`:
 * a changed path that is a directory there (or a submodule), or one of its parents that is not a directory there. Git then keeps one
 * of the two under a name of its own (`d~<hash> (<subject>)`, with the commit's subject in it) and may write over another file; the
 * guard refuses by construction, without modelling the name. Paths are checked in one `cat-file --batch-check`, parents as a set.
 */
async function meetsOtherKind(git: GitRun, revision: string, paths: readonly string[], parents: ReadonlySet<string>) {
  const types = await typesAt(git, revision, [...new Set([...paths, ...parents])]);
  return paths.some(path => { const type = types.get(path); return type !== undefined && type !== "blob"; })
    || [...parents].some(parent => { const type = types.get(parent); return type !== undefined && type !== "tree"; });
}

/** A cherry-pick, a revert or a rebase is refused before it starts when a file against a directory is possible between its changes and these trees (and, for a rebase, among the replayed commits). */
async function assertNoFileAgainstDirectory(git: GitRun, changed: readonly string[], revisions: readonly string[], among: boolean) {
  const paths = [...new Set(changed)];
  const parents = new Set<string>();
  for (const path of paths) { const parts = path.split("/"); for (let end = 1; end < parts.length; end++) parents.add(parts.slice(0, end).join("/")); }
  if (paths.length > MAX_PATHS || parents.size > MAX_PATHS * 4) {
    throw new CodedError("RESET_BLOCKED", "Too many paths to check (" + paths.length + ", the limit is " + MAX_PATHS + "): do it in a terminal.");
  }
  // A path with a line break or a carriage return cannot be asked of `cat-file --batch-check` (it reads lines and cuts a trailing `\r`:
  // `HEAD:d\r` would be asked as `HEAD:d`); it is refused with the rest, and so are its parents, which are made of the same paths.
  const possible = paths.some(path => /[\r\n]/.test(path))
    || (among && paths.some(path => parents.has(path)))
    || (await Promise.all(revisions.map(revision => meetsOtherKind(git, revision, paths, parents)))).some(Boolean);
  if (possible) {
    throw new CodedError("RESET_BLOCKED", "A \"file against a directory\" conflict is possible: Git would keep one of the files under a name of its own and may overwrite another. Do it in a terminal.");
  }
}

/** A cherry-pick or revert, before Git starts: refused over an ignored file, another kind or another spelling at any path the commit changes. */
export async function assertPickSafe(git: GitRun, root: string, commit: string, mainline: number | undefined) {
  const changes = await commitChanges(git, commit, mainline);
  refuseSubmoduleChanges(changes);
  await assertNoFileAgainstDirectory(git, changes.map(change => change.path), ["HEAD"], false);
  refuseInTheWay(await inTheWayOfPaths(git, root, changes.map(change => change.path)), "IGNORED_IN_THE_WAY");
}

/**
 * A stash applied or popped, before Git starts: the paths its working-tree commit changes against its base, those its index commit
 * changes, and every file of its untracked-files commit (the third parent). Anything in the way of those, other than what Git
 * itself refuses (a local change, an untracked file of the same name), is refused here, and the entry stays.
 */
export async function assertStashApplySafe(git: GitRun, root: string, stash: string) {
  const parent = (suffix: string) => git(["rev-parse", "--verify", "--quiet", stash + suffix], {codes: [0, 1]}).then(result => result.text.trim());
  const [base, index, third] = await Promise.all([parent("^1"), parent("^2"), parent("^3")]);
  const changes = [...await between(git, base, stash), ...(index ? await between(git, base, index) : [])];
  refuseSubmoduleChanges(changes);
  const untracked = third ? (await git(["ls-tree", "-r", "-z", "--name-only", third], {limit: BIG})).text.split("\0").filter(Boolean) : [];
  refuseInTheWay(await inTheWayOfPaths(git, root, [...changes.map(change => change.path), ...untracked]));
}

/** The paths touched by the commits a rebase onto `target` will replay (`target..HEAD`), merges against each parent; refused above the ceiling. */
async function replayedChanges(git: GitRun, target: string) {
  const count = Number((await git(["rev-list", "--count", target + "..HEAD"])).text.trim());
  if (count > REPLAY_CEILING) {
    throw new CodedError("RESET_BLOCKED", "Too many commits to check before a rebase (" + count + ", the limit is " + REPLAY_CEILING + "): do it in a terminal.");
  }
  return parseRaw((await git(["log", "-z", "--raw", "--format=", "-m", "--no-renames", "--no-ext-diff", "--no-show-signature", target + "..HEAD", "--"], {limit: BIG})).text);
}

/**
 * A merge, a fast-forward or a rebase onto `target`, before Git starts: nothing ignored, of another kind or spelled differently
 * where the tree of the other side or the index has a path and, for a rebase, where any replayed commit touches one (a file added by
 * one and deleted by the next leaves nothing in either tree). A submodule that comes, goes or is swapped for a file is refused.
 */
export async function assertMergeSafe(git: GitRun, root: string, target: string, replay: boolean) {
  const changes = replay ? await replayedChanges(git, target) : [];
  refuseSubmoduleChanges(changes);
  // A rebase replays commits through a merge of contents each: the target's tree, the local one and the commits among themselves.
  if (replay) await assertNoFileAgainstDirectory(git, changes.map(change => change.path), [target, "HEAD"], true);
  refuseSubmodules(await submodulesChanged(git, await indexInfo(git), target, true));
  refuseInTheWay(await inTheWayOf(git, root, target, undefined, changes.map(change => change.path), true), "IGNORED_IN_THE_WAY");
}

/**
 * The commit an abort goes back to: HEAD for a merge, a cherry-pick or a revert (the head the sequencer started from for a
 * sequence made by several picks), and the head the rebase started from for a rebase.
 */
async function abortTarget(git: GitRun, kind: string, head: string | null) {
  if (kind === "rebase") return head;
  if (kind === "cherry-pick" || kind === "revert") {
    const started = await readFile(join(await gitPath(git, "sequencer"), "head"), "utf8").then(text => text.trim(), () => "");
    if (started) return started;
  }
  return (await git(["rev-parse", "--verify", "--quiet", "HEAD"], {codes: [0, 1]})).text.trim() || null;
}

/**
 * An abort, before Git starts: it puts back every path of the commit it returns to that the tree has lost, and writes over what
 * the sequence made. An untracked or ignored thing at any such path is refused (the user put it there while the operation ran);
 * so is a submodule that came or went. When the target cannot be told, the abort is left to the terminal.
 */
export async function assertAbortSafe(git: GitRun, root: string, kind: string, head: string | null) {
  const target = await abortTarget(git, kind, head);
  if (!target || !/^[0-9a-f]{40,64}$/.test(target)) throw new CodedError("RESET_BLOCKED", "Not supported: Makosh Git cannot tell where this abort goes back to. Abort it in a terminal.");
  refuseSubmodules(await submodulesChanged(git, await indexInfo(git), target, true));
  const files = await inTheWayOf(git, root, target);
  if (files.length) {
    throw new CodedError("UNTRACKED_IN_THE_WAY", "Not supported while something untracked or ignored is where the abort would write: move it away or abort in a terminal. In the way: "
      + files.slice(0, 20).map(file => visibleControls(file)).join(", ") + (files.length > 20 ? " and " + (files.length - 20) + " more" : ""));
  }
}
