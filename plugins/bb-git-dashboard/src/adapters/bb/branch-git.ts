import type { GitAction, GitResult } from "../../core/git.ts";
import { branchFormat, branchRows } from "../../core/merge/branches.ts";
import type { GitRun } from "./git-process.ts";

export type BranchAction = Extract<GitAction, {kind: "branchRename" | "branchDelete" | "branchCleanup" | "branchCleanupDelete"}>;
type Worktree = {path: string; head?: string | undefined; branch?: string | undefined};
/** What the branch work needs of the worktree: its Git, a status read, the worktrees, and the check of a branch name. */
type Context = {git: GitRun; root: string; status(): Promise<GitResult>; branches(): Promise<Worktree[]>; check(name: string): Promise<void>};
type Cleanup = NonNullable<GitResult["cleanup"]>;
type Removed = NonNullable<GitResult["removed"]>;

const fail = (code: string): never => { throw new Error(code); };
/** Never offered for cleanup, whatever their state. */
const protectedNames = new Set(["main", "master", "develop", "trunk"]);
const safeName = /^[A-Za-z0-9_][A-Za-z0-9_./-]*$/;

async function tipOf(git: GitRun, name: string) {
  return (await git(["rev-parse", "--verify", "--quiet", "--end-of-options", "refs/heads/" + name], {codes: [0, 1]})).text.trim();
}

/** The default branch the remote names (`origin/HEAD`), its remote-tracking ref when there is one, and the local ref to compare with. */
async function defaultBranch(git: GitRun) {
  const head = (await git(["symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"], {codes: [0, 1]})).text.trim();
  const name = head.startsWith("origin/") ? head.slice("origin/".length) : null;
  return {name, remote: name ? "origin/" + name : null};
}

/**
 * The local branches that could go. A branch counts as merged when it is contained in the main branch, as the remote has
 * it or as it is here; one whose upstream is gone is offered too. The current branch, a branch held by another worktree,
 * the default branch and the protected names are never offered: they are listed with the reason instead.
 */
async function cleanup(context: Context, current: string | null): Promise<Cleanup> {
  const {git} = context;
  const {name: defaultName, remote} = await defaultBranch(git);
  const refs: string[] = [];
  if (remote && await git(["rev-parse", "--verify", "--quiet", "refs/remotes/" + remote], {codes: [0, 1]}).then(result => !!result.text.trim())) refs.push("refs/remotes/" + remote);
  // The main branch as it is here: the remote's default, else main or master.
  for (const name of new Set([defaultName, "main", "master"].filter((value): value is string => !!value))) {
    if (await tipOf(git, name)) { refs.push("refs/heads/" + name); break; }
  }
  const merged = new Set<string>();
  for (const ref of refs) {
    const {text} = await git(["for-each-ref", "--merged", ref, "--format=%(refname:short)", "refs/heads"]);
    for (const line of text.split("\n")) if (line) merged.add(line);
  }
  const rows = branchRows((await git(["for-each-ref", "--format=" + branchFormat, "refs/heads"])).text).filter(row => !row.remote && safeName.test(row.name));
  const candidates: Cleanup["candidates"] = [], skipped: Cleanup["skipped"] = [];
  for (const row of rows.sort((a, b) => a.name.localeCompare(b.name))) {
    const isMerged = merged.has(row.name);
    if (!isMerged && !row.gone) continue;
    const reason = row.name === current ? "current" : row.worktree && row.name !== current ? "occupied" : row.name === defaultName ? "default"
      : protectedNames.has(row.name) ? "protected" : null;
    if (reason) skipped.push({branch: row.name, reason});
    else candidates.push({branch: row.name, tip: row.target, reason: isMerged ? "merged" : "gone", upstream: row.upstream, unmerged: !isMerged});
  }
  return {base: refs.length ? refs.map(ref => ref.replace(/^refs\/(?:heads|remotes)\//, "")).join(", ") : null, candidates, skipped};
}

/** Deletes a branch only while its tip is the confirmed one (a single atomic ref delete), then its upstream settings. */
async function dropBranch(git: GitRun, name: string, tip: string) {
  try { await git(["update-ref", "-d", "refs/heads/" + name, tip]); }
  catch (error) { if (error instanceof Error && error.message === "GIT_REJECTED") return fail("STALE_BRANCH"); throw error; }
  // 128: the branch had no settings of its own.
  await git(["config", "--local", "--remove-section", "branch." + name], {codes: [0, 128]});
}

export async function branchGit(context: Context, action: BranchAction): Promise<GitResult> {
  const {git, root} = context;
  switch (action.kind) {
    case "branchCleanup": return {root, cleanup: await cleanup(context, (await context.status()).branch ?? null)};
    case "branchRename":
    case "branchDelete": {
      await context.check(action.branch);
      if (action.kind === "branchRename") await context.check(action.to);
      const tip = await tipOf(git, action.branch);
      if (!tip) fail("NOT_FOUND");
      if (tip !== action.expected) fail("STALE_BRANCH");
      const state = await context.status();
      if (action.kind === "branchDelete" && state.branch === action.branch) fail("BRANCH_CURRENT");
      const held = (await context.branches()).find(tree => tree.branch === action.branch && tree.path !== root);
      if (held) return {root, worktrees: [held], text: "BRANCH_OCCUPIED"};
      if (action.kind === "branchRename") {
        if (action.to === action.branch) fail("INVALID_INPUT");
        if (await tipOf(git, action.to)) fail("BRANCH_NAME_TAKEN");
        await git(["branch", "-m", "--", action.branch, action.to]);
      } else if (action.force) await dropBranch(git, action.branch, tip);
      else {
        try { await git(["branch", "-d", "--", action.branch]); }
        catch (error) { if (error instanceof Error && error.message === "GIT_REJECTED") return fail("BRANCH_NOT_MERGED"); throw error; }
      }
      return context.status();
    }
    case "branchCleanupDelete": {
      const state = await context.status();
      const list = await cleanup(context, state.branch ?? null);
      const deleted: string[] = [], skipped: Removed["skipped"] = [];
      for (const {branch, expected} of action.branches) {
        await context.check(branch);
        const kept = list.skipped.find(row => row.branch === branch);
        const candidate = list.candidates.find(row => row.branch === branch);
        if (kept) skipped.push({branch, reason: kept.reason});
        else if (!candidate) skipped.push({branch, reason: "not-candidate"});
        else if (candidate.tip !== expected) skipped.push({branch, reason: "stale"});
        else {
          try { await dropBranch(git, branch, expected); deleted.push(branch); }
          catch (error) { if (error instanceof Error && error.message === "STALE_BRANCH") skipped.push({branch, reason: "stale"}); else throw error; }
        }
      }
      return {...await context.status(), removed: {deleted, skipped}};
    }
  }
}
