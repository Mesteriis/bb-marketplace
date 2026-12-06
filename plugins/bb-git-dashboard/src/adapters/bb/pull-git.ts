import type { GitAction, GitResult } from "../../core/git.ts";
import { CodedError } from "../../core/workspace.ts";
import type { GitRun } from "./git-process.ts";
import { sequenceActive, type MergeAction } from "./merge-git.ts";

export type PullAction = Extract<GitAction, {kind: "pullPreview"}> | (Extract<GitAction, {kind: "fastForward"}> & {mode: "merge" | "rebase"});
/** What a pull needs of the worktree: its Git, a status read, and the merge and rebase work, which the pull reuses as it is. */
type Context = {git: GitRun; root: string; status(): Promise<GitResult>; merge(action: MergeAction): Promise<GitResult>};
type Preview = NonNullable<GitResult["pullPreview"]>;

const fail = (code: string): never => { throw new Error(code); };
const LISTED = 50;
const cut = (text: string, max: number) => { const chars = [...text]; return chars.length > max ? chars.slice(0, max - 1).join("").trimEnd() + "…" : text; };
const hash = (text: string) => text.trim().split("\n").filter(Boolean);
const upstreamRef = /^refs\/(?:heads|remotes)\/[A-Za-z0-9_][A-Za-z0-9_./-]{0,249}$/;

/** The branch, its upstream as a full ref and the commit that ref is at; the refusals every pull shares. */
async function where(context: Context) {
  const {git} = context;
  if (await sequenceActive(git)) fail("GIT_SEQUENCE_ACTIVE");
  const state = await context.status();
  const {branch, head, upstream} = state;
  if (!branch) return fail("DETACHED_HEAD");
  if (!head) return fail("NOTHING_TO_PULL");
  if (!upstream) return fail("NO_UPSTREAM");
  const ref = (await git(["rev-parse", "--symbolic-full-name", "@{upstream}"], {codes: [0, 128]})).text.trim();
  if (!upstreamRef.test(ref)) fail("NO_UPSTREAM");
  const commit = (await git(["rev-parse", "--verify", "--quiet", "--end-of-options", ref + "^{commit}"], {codes: [0, 1]})).text.trim();
  if (!commit) fail("NO_UPSTREAM");
  return {state, branch, head, upstream, ref, commit};
}

/** The local commits above the upstream (the ones a rebase replays) and how many of them some remote-tracking ref already has. */
async function local(git: GitRun, upstream: string) {
  const commits = (await git(["log", "--format=%H%x1f%s", "--no-show-signature", upstream + "..HEAD", "--"], {limit: 8 * 1024 * 1024})).text
    .split("\n").filter(Boolean).map(line => { const [hash, ...subject] = line.split("\u001f"); return {hash: hash!, subject: cut(subject.join("\u001f"), 1000)}; });
  const unpublished = hash((await git(["rev-list", upstream + "..HEAD", "--not", "--remotes", "--"], {limit: 8 * 1024 * 1024})).text).length;
  return {commits, published: commits.length - unpublished};
}

export async function pullGit(context: Context, action: PullAction): Promise<GitResult> {
  const {git, root} = context;
  const found = await where(context);
  const {commit, ref, state, branch, head} = found;
  const rebase = action.mode === "rebase";
  const info = await local(git, commit);
  if (action.kind === "pullPreview") {
    const preview = (await context.merge({kind: "mergePreview", ref, target: commit})).preview!;
    const rewrites = rebase && !preview.upToDate && !preview.fastForward;
    const value: Preview = {
      mode: action.mode, branch, upstream: found.upstream, head: head as Preview["head"], upstreamHead: commit as Preview["upstreamHead"],
      ...preview, rewritten: {count: rewrites ? info.commits.length : 0, commits: rewrites ? info.commits.slice(0, LISTED) as Preview["rewritten"]["commits"] : []},
      published: rewrites ? info.published : 0, dirty: !!state.files?.length,
    };
    return {root, pullPreview: value};
  }
  if (state.files?.length) fail("DIRTY_WORKTREE");
  if (head !== action.expected) fail("STALE_HEAD");
  if (commit !== action.upstream) fail("STALE_UPSTREAM");
  // A rebase rewrites commits the server already has: whoever else holds them is left with the old ones.
  if (rebase && info.published > 0 && !action.rewritePublished) {
    throw new CodedError("PUBLISHED_REWRITE", info.published + " of the local commits are already on the server; a rebase would rewrite them.");
  }
  // The merge and the rebase are the ones of the branch page: the head and ignored-file checks, the conflict state left in place.
  const base = {ref, target: commit, expected: head, ...(action.author ? {author: action.author} : {})};
  return context.merge(rebase ? {kind: "rebase", ...base} : {kind: "merge", ...base, fastForward: true});
}
