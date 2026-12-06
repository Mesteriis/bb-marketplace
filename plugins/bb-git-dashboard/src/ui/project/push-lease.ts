import type { GitAction, GitResult } from "../../core/git.ts";
import { trackingTip } from "../../core/merge/branches.ts";

/**
 * A push goes to origin's branch of the same name, so only that branch's tracking ref says what the server holds: a lease
 * from any other upstream (another branch, another remote) names a ref the push does not replace and would be refused.
 */
export function leaseApplies(state: Pick<GitResult, "branch" | "upstream" | "behind">): boolean {
  return !!state.branch && !!state.behind && state.upstream === "origin/" + state.branch;
}

/**
 * The hash a force push may expect the remote branch to be at: the upstream as last fetched, offered only when the
 * server has commits the copy lacks (a plain push would be refused). Null when there is none to offer.
 */
export async function leaseFor(run: (action: GitAction) => Promise<GitResult>, state: GitResult): Promise<string | null> {
  if (!leaseApplies(state)) return null;
  try { return trackingTip((await run({kind: "branches"})).text ?? "", state.upstream); }
  catch { return null; }
}
