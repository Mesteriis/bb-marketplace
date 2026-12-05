import { reads, type GitAction } from "./git.ts";

/** The writes an agent may run, with write permission on the worktree. Every other write is the owner's, made in the interface. */
const agentWrites = new Set<GitAction["kind"]>(["hunk", "stage", "commit"]);

/**
 * Whether an agent may run `action` on a worktree it holds `permission` for. Reads need any permission; a new kind of
 * action is the owner's alone until it is listed above on purpose.
 */
export function agentAllows(action: GitAction, permission: "none" | "read" | "write"): boolean {
  if (permission === "none") return false;
  if (reads.has(action.kind)) return true;
  if (permission !== "write" || !agentWrites.has(action.kind)) return false;
  // The agent's commit is its own: no author of its choosing, and no rewriting of a commit that exists.
  if (action.kind === "commit" && (action.author || action.amend)) return false;
  return true;
}
