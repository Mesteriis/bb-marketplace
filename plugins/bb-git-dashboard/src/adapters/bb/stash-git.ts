import type { GitAction, GitResult } from "../../core/git.ts";
import type { GitRun } from "./git-process.ts";
import { conflictsOf, sequenceActive } from "./merge-git.ts";
import { assertStashSafe, refuseIntentToAdd } from "./reset-git.ts";
import { assertStashApplySafe } from "./write-guard-git.ts";
import { mergeConfig } from "./merge-config.ts";

export type StashAction = Extract<GitAction, {kind: "stashList" | "stashShow" | "stashSave" | "stashApply" | "stashPop" | "stashDrop"}>;
/** What the stash work needs of the worktree: its Git, its root and a status read. */
type Context = {git: GitRun; root: string; status(): Promise<GitResult>};
type Entry = NonNullable<GitResult["stashes"]>[number];

const fail = (code: string): never => { throw new Error(code); };
const long = 10 * 60_000;

export async function entries(git: GitRun): Promise<Entry[]> {
  const {text} = await git(["stash", "list", "--format=%H%x1f%cI%x1f%gs"]);
  return text.split("\n").filter(Boolean).map(line => {
    const [hash, date, ...message] = line.split("\u001f");
    return {hash: hash!, date: date!, message: message.join("\u001f")};
  });
}

/** The position of an entry, found right before it is used; an entry that moved on or is gone is refused. */
async function locate(git: GitRun, hash: string) {
  const index = (await entries(git)).findIndex(entry => entry.hash === hash);
  if (index < 0) fail("STALE_STASH");
  return index;
}

/** Drops an entry by its hash: found right before, and put back if another writer shifted the list under the drop. */
export async function dropEntry(git: GitRun, hash: string) {
  const index = await locate(git, hash);
  const {text} = await git(["stash", "drop", "stash@{" + index + "}"]);
  const dropped = /\(([0-9a-f]{40,64})\)/.exec(text)?.[1];
  if (dropped !== hash) {
    if (dropped) await git(["stash", "store", "-m", "restored by Makosh Git", dropped]);
    fail("STALE_STASH");
  }
}

const patchFlags = ["--no-ext-diff", "--no-textconv", "--no-color", "--no-renames", "--src-prefix=a/", "--dst-prefix=b/"];

async function patch(git: GitRun, hash: string) {
  await locate(git, hash);
  const tracked = await git(["diff", ...patchFlags, hash + "^1", hash, "--"], {limit: 2 * 1024 * 1024, truncate: true});
  // Untracked files of the entry are the tree of its third parent.
  const third = (await git(["rev-parse", "--verify", "--quiet", hash + "^3"], {codes: [0, 1]})).text.trim();
  if (!third) return tracked.text;
  const empty = (await git(["hash-object", "-t", "tree", "/dev/null"])).text.trim();
  const added = await git(["diff", ...patchFlags, empty, third, "--"], {limit: 2 * 1024 * 1024, truncate: true});
  return tracked.text + added.text;
}

/** Reads and writes of the stash; every answer carries the entries and, after a write, the status. */
export async function stashGit(context: Context, action: StashAction): Promise<GitResult> {
  const {git, root} = context;
  const answer = async (extra: Partial<GitResult> = {}): Promise<GitResult> => ({...await context.status(), stashes: await entries(git), ...extra});
  switch (action.kind) {
    case "stashList": return {root, stashes: await entries(git)};
    case "stashShow": return {root, text: await patch(git, action.stash)};
    case "stashSave": {
      const state = await context.status();
      const files = state.files ?? [];
      if (files.some(file => file.index === "U" || file.worktree === "U")) fail("UNMERGED_PATH");
      const has = action.mode === "untracked" ? files.length > 0
        : action.mode === "staged" ? files.some(file => ![".", "?"].includes(file.index))
        : files.some(file => file.index !== "?");
      if (!has) fail("NOTHING_TO_STASH");
      const identity = action.author ?? state.author ?? fail("AUTHOR_REQUIRED");
      // `git stash push` resets the tree to HEAD, which writes a file the index lost (`git rm`) back over an untracked or ignored one of the same name.
      refuseIntentToAdd(state.files);
      if (state.head) await assertStashSafe(git, root, state.head);
      await git(["stash", "push", ...(action.mode === "untracked" ? ["--include-untracked"] : []), ...(action.mode === "staged" ? ["--staged"] : []),
        ...(action.message ? ["-m", action.message] : [])], {author: identity, magicPathspecs: true});
      return answer();
    }
    case "stashApply":
    case "stashPop": {
      await locate(git, action.stash);
      // Git would stop on unresolved files ("needs merge") or mix the entry into a merge half done: refuse before it starts.
      const state = await context.status();
      if (state.files?.some(file => file.index === "U" || file.worktree === "U")) fail("UNMERGED_PATH");
      if (await sequenceActive(git)) fail("GIT_SEQUENCE_ACTIVE");
      // Git writes over an ignored file or a file of another spelling without a word: refused here, the entry stays.
      await assertStashApplySafe(git, root, action.stash);
      // The entry is applied by its hash, not by a position that another worktree's stash could shift.
      const went = await git([...mergeConfig, "stash", "apply", "--quiet", action.stash], {codes: [0, 1], timeout: long})
        .catch(error => error instanceof Error && error.message === "GIT_REJECTED" ? fail("STASH_BLOCKED") : Promise.reject(error));
      const conflicts = (await conflictsOf(git)).map(conflict => conflict.path);
      // Exit 1 without a conflict: Git refused (a local change or an untracked file in the way) and changed nothing.
      if (went.code === 1 && !conflicts.length) fail("STASH_BLOCKED");
      // A pop drops what it applied, once it applied cleanly; an entry that went meanwhile is simply not there to drop.
      if (action.kind === "stashPop" && !conflicts.length) await dropEntry(git, action.stash).catch(error => { if (!(error instanceof Error && error.message === "STALE_STASH")) throw error; });
      const left = await entries(git);
      return {...await context.status(), stashes: left, stashOutcome: {applied: !conflicts.length, kept: left.some(entry => entry.hash === action.stash), conflicts}};
    }
    case "stashDrop": {
      await dropEntry(git, action.stash);
      return answer();
    }
  }
}
