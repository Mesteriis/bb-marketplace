import { reads, type GitAction } from "./git.ts";
import { watchActions, type WatchRequest } from "./pr-watch.ts";
import type { PullMutation } from "./providers.ts";

/** The writes an agent may run, with write permission on the worktree. Every other write is the owner's, made in the interface. */
const agentWrites = new Set<GitAction["kind"]>(["hunk", "stage", "commit"]);
// `reset` (every mode, soft and mixed too) and `reflogUndo` are not listed on purpose: moving a branch back rewrites history the way an
// amend does, which an agent may not do. It may read `reflog` and `resetPreview` to see where things stand and tell the owner.

/**
 * Whether an agent may run `action` on a worktree it holds `permission` for. Reads need any permission; a new kind of
 * action is the owner's alone until it is listed above on purpose.
 */
export function agentAllows(action: GitAction, permission: "none" | "read" | "write"): boolean {
  if (permission === "none") return false;
  if (reads.has(action.kind)) return true;
  if (permission !== "write" || !agentWrites.has(action.kind)) return false;
  // The agent's commit is its own: no author of its choosing, no rewriting of a commit that exists, and no confirming
  // the findings of the commit check: that is the owner's to do.
  if (action.kind === "commit" && (action.author || action.amend || action.acknowledged)) return false;
  return true;
}

/**
 * Whether an agent may ask the owner to confirm this pull request write. A draft is safe to ask for; naming reviewers is
 * not: asking people to review is the owner's call, made in the interface.
 */
export function agentPullAllows(action: PullMutation): boolean {
  return !(action.kind === "create" && (action.reviewers?.length ?? 0) > 0);
}

/**
 * Whether an agent may use `git_dashboard_watch` with this permission. Every action only reads the forge and sends a
 * message to the agent's own thread: no write reaches a forge, so any permission above none is enough.
 */
export function agentWatchAllows(action: WatchRequest["action"], permission: "none" | "read" | "write"): boolean {
  return permission !== "none" && watchActions.includes(action);
}
