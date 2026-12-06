// The fetch the panel's buttons and the catalog use: by the address just read and checked, never by the remote's name.
import { gitRunner, type Transport } from "./git-process.ts";

/** The one refspec the plugin fetches: branches only, into refs/remotes/origin/*. */
export const STANDARD_REFSPEC = "+refs/heads/*:refs/remotes/origin/*";

/**
 * The verified address, not the remote's name (so no `remote.origin.*` key takes part), the branches only into
 * refs/remotes/origin/* and nothing else (`--refmap=` keeps a configured refspec from also being applied: it could write
 * local branches). `--prune` removes only what the given refspec maps. The working tree, the index and the local branches
 * are never touched.
 */
export async function fetchByUrl(project: string, url: string, transport: Transport | undefined, signal?: AbortSignal, timeout = 2 * 60_000) {
  await gitRunner(project, signal, transport)(["fetch", "--no-tags", "--prune", "--no-recurse-submodules", "--refmap=", "--", url, STANDARD_REFSPEC], {timeout});
}
