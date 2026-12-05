import type { GitAction, GitResult } from "../../core/git.ts";
import { trackingTip } from "../../core/merge/branches.ts";

/**
 * The hash a force push may expect the remote branch to be at: the upstream as last fetched, offered only when the
 * server has commits the copy lacks (a plain push would be refused). Null when there is none to offer.
 */
export async function leaseFor(run: (action: GitAction) => Promise<GitResult>, state: GitResult): Promise<string | null> {
  if (!state.upstream || !state.behind) return null;
  try { return trackingTip((await run({kind: "branches"})).text ?? "", state.upstream); }
  catch { return null; }
}
