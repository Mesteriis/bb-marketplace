import type { GitAction, GitResult } from "../../core/git.ts";
import type { GitRun } from "./git-process.ts";
import { conflictsOf, sequenceOf } from "./merge-git.ts";
import { sequenceActive } from "./sequence-state.ts";
import { assertPickSafe } from "./write-guard-git.ts";
import { mergeConfig } from "./merge-config.ts";

export type PickAction = Extract<GitAction, {kind: "cherryPick" | "revert"}>;
/** What the work needs of the worktree: its Git, its root and a status read. */
type Context = {git: GitRun; root: string; status(): Promise<GitResult>};

const fail = (code: string): never => { throw new Error(code); };
const long = 10 * 60_000;

/**
 * Cherry-pick or revert of one commit. Everything that can be refused is refused before Git starts: a sequence in
 * progress, a head that moved, a commit that is not one, a merge commit without its mainline (or a plain one with it),
 * a commit already in the branch, a dirty tracked tree when a commit is to be made. A pick that would change nothing is
 * rolled back and said so. Conflicts stay in the sequence the Continue, Skip, Abort and conflict editor already serve
 * (without a commit there is no sequence: the conflicted files are in the status).
 */
export async function pickGit(context: Context, action: PickAction): Promise<GitResult> {
  const {git} = context;
  const name = action.kind === "revert" ? "revert" : "cherry-pick";
  if (await sequenceActive(git)) fail("GIT_SEQUENCE_ACTIVE");
  const state = await context.status();
  if (!state.head || state.head !== action.expected) fail("STALE_HEAD");
  const found = (await git(["rev-parse", "--verify", "--quiet", "--end-of-options", action.commit + "^{commit}"], {codes: [0, 1]})).text.trim();
  if (found !== action.commit) fail("UNKNOWN_REVISION");
  const parents = (await git(["rev-list", "--parents", "-n", "1", action.commit])).text.trim().split(" ").length - 1;
  if (parents > 1) {
    if (action.mainline === undefined) fail("MAINLINE_REQUIRED");
    if (action.mainline! > parents) fail("INVALID_INPUT");
  } else if (action.mainline !== undefined) fail("MAINLINE_FORBIDDEN");
  if (action.kind === "cherryPick" && (await git(["merge-base", "--is-ancestor", action.commit, "HEAD"], {codes: [0, 1]})).code === 0) fail("ALREADY_APPLIED");
  const files = state.files ?? [];
  if (files.some(file => file.index === "U" || file.worktree === "U")) fail("UNMERGED_PATH");
  if (!action.noCommit && files.some(file => file.index !== "?")) fail("DIRTY_WORKTREE");
  // Git overwrites an ignored file at a path the commit changes without a word; the changed paths are checked before it starts.
  await assertPickSafe(git, context.root, action.commit, action.mainline);
  const identity = action.noCommit ? undefined : action.author ?? state.author ?? fail("AUTHOR_REQUIRED");
  const before = action.noCommit ? (await git(["write-tree"])).text.trim() : null;
  // A cherry-pick keeps the commit's author and is committed by the owner; a revert is the owner's own commit.
  const who = !identity ? {} : action.kind === "revert" ? {author: identity} : {committer: identity};
  const went = await git([...mergeConfig, name, ...(action.noCommit ? ["--no-commit"] : []), ...(action.mainline ? ["-m", String(action.mainline)] : []),
    ...(action.kind === "revert" ? ["--no-edit"] : []), action.commit], {codes: [0, 1], timeout: long, ...who});
  const sequence = await sequenceOf(git);
  const answer = async (): Promise<GitResult> => ({...await context.status(), sequence});
  if (went.code === 1) {
    if (sequence?.conflicts.length) return answer();
    // Stopped with nothing in conflict: the commit became empty. Put everything back rather than leave it half done.
    if (sequence) { await git([name, "--abort"], {timeout: long}); fail("EMPTY_RESULT"); }
    if ((await conflictsOf(git)).length) return answer();
    return fail("GIT_REJECTED");
  }
  if (before !== null && (await git(["write-tree"])).text.trim() === before) fail("EMPTY_RESULT");
  return answer();
}
