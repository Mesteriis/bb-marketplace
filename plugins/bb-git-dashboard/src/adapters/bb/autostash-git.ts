import type { GitResult } from "../../core/git.ts";
import { CodedError } from "../../core/workspace.ts";
import type { GitRun } from "./git-process.ts";
import { conflictsOf, sequenceActive } from "./merge-git.ts";
import { assertKeepSafe, assertStashSafe, commitOf, refuseIntentToAdd } from "./reset-git.ts";
import { dropEntry, entries } from "./stash-git.ts";
import { mergeConfig } from "./merge-config.ts";

/** What the switch needs of the worktree: its Git, its root and a status read. */
type Context = {git: GitRun; root: string; status(): Promise<GitResult>};

const fail = (code: string): never => { throw new Error(code); };
const long = 10 * 60_000;
const rejected = (error: unknown) => error instanceof Error && error.message === "GIT_REJECTED";

/** The entry this switch made: by its message and by the head it was made on, not by its place in a list other worktrees also write to. */
async function find(git: GitRun, message: string, head: string) {
  for (const entry of await entries(git)) {
    if (!entry.message.endsWith(message)) continue;
    if ((await git(["rev-parse", "--verify", "--quiet", entry.hash + "^1"], {codes: [0, 1]})).text.trim() === head) return entry.hash;
  }
  return null;
}

/** Applies the entry; true only when it went in with nothing in conflict and nothing refused. */
async function apply(git: GitRun, hash: string, flags: string[]) {
  const went = await git([...mergeConfig, "stash", "apply", "--quiet", ...flags, hash], {codes: [0, 1], timeout: long});
  const conflicts = (await conflictsOf(git)).map(conflict => conflict.path);
  return {clean: went.code === 0 && !conflicts.length, conflicts};
}

/** The entry is dropped by its hash, once its content is back; one that is gone already is no loss. */
async function release(git: GitRun, hash: string) {
  await dropEntry(git, hash).catch(error => { if (!(error instanceof Error && error.message === "STALE_STASH")) throw error; });
}

/**
 * Switches branch carrying the tracked changes over: stash them, switch, apply them. Nothing is stashed before the two checks that
 * Git itself does not make (an untracked or ignored file the stash's reset or the target would write over, a submodule that
 * differs); an entry is dropped only after its content is back in the tree, by its hash.
 */
export async function switchCarrying(context: Context, branch: string): Promise<GitResult> {
  const {git} = context;
  const state = await context.status();
  if (await sequenceActive(git)) fail("GIT_SEQUENCE_ACTIVE");
  if (state.files?.some(file => file.index === "U" || file.worktree === "U")) fail("UNMERGED_PATH");
  const target = await commitOf(git, "refs/heads/" + branch);
  // The changes are put back by a merge of contents: the names Git gives a file/directory conflict are checked too.
  await assertKeepSafe(git, context.root, target, true);
  const none = async (): Promise<GitResult> => {
    await git(["switch", "--no-guess", "--", branch]);
    return {...await context.status(), autostash: {outcome: "none", stash: null, conflicts: []}};
  };
  if (!state.files?.some(file => file.index !== "?") || !state.head) return none();
  refuseIntentToAdd(state.files);
  const identity = state.author ?? fail("AUTHOR_REQUIRED");
  // The stash resets the tree to HEAD first: what that would write over (an untracked or ignored file, an edit Git does not see) must not be there.
  await assertStashSafe(git, context.root, state.head);
  const message = "git-dashboard autostash: " + (state.branch ?? state.head.slice(0, 7)) + " → " + branch;
  const top = async () => (await git(["rev-parse", "--verify", "--quiet", "refs/stash"], {codes: [0, 1]})).text.trim();
  const before = await top();
  await git(["stash", "push", "-m", message], {author: identity, magicPathspecs: true});
  // The entry this push made: the new top of the list (the list is shared by every worktree, so it is checked by its message too).
  const after = await top();
  let hash: string | null = null;
  if (after && after !== before) {
    const said = (await git(["log", "-1", "--format=%gs", "--no-show-signature", "-g", "refs/stash"], {codes: [0, 1]})).text.trim();
    hash = said.endsWith(message) ? after : await find(git, message, state.head);
  }
  // Nothing went into the stash (the change is in a submodule): the switch goes on as without.
  if (!hash) return none();
  try {
    await git(["switch", "--no-guess", "--", branch]);
  } catch (error) {
    if (!rejected(error)) throw error;
    // Git may report an error after it moved HEAD: then nothing is put back on the other branch, the entry stays.
    if ((await git(["rev-parse", "--verify", "HEAD"], {codes: [0, 1]})).text.trim() !== state.head) {
      throw new CodedError("STASH_BLOCKED", "Git reported an error but HEAD moved: your changes stay in the stash " + hash + ".");
    }
    // Git refused: the changes go back where they were, with their staging when it can be kept.
    let back = await apply(git, hash, ["--index"]);
    let staged = true;
    if (!back.clean) {
      await git(["reset", "-q", "--hard", "--no-recurse-submodules"], {codes: [0, 1]});
      back = await apply(git, hash, []);
      staged = false;
    }
    if (!back.clean) throw new CodedError("STASH_BLOCKED", "Your changes could not be put back: they are in the stash " + hash + ".");
    // A stash is dropped only when everything of it is back, the staging too.
    if (!staged) throw new CodedError("SWITCH_BLOCKED", "Git refused to switch. The changes are back in the working copy, but what was staged is not: it stays in the stash " + hash + ".");
    await release(git, hash);
    throw new CodedError("SWITCH_BLOCKED", "Git refused to switch; the changes are back in the working copy.");
  }
  // The staging comes back with the changes; without it (or with a conflict) the entry is kept and named.
  let back = await apply(git, hash, ["--index"]);
  let staged = true;
  if (!back.clean && !back.conflicts.length) { back = await apply(git, hash, []); staged = false; }
  const dropped = back.clean && staged;
  if (dropped) await release(git, hash);
  const left = await entries(git);
  return {
    ...await context.status(), stashes: left,
    autostash: {outcome: dropped ? "carried" : "kept", stash: dropped ? null : hash, conflicts: back.conflicts, ...(back.clean && !staged ? {note: "index-not-restored" as const} : {})},
    ...(dropped ? {} : {stashOutcome: {applied: back.clean, kept: true, conflicts: back.conflicts}}),
  };
}
