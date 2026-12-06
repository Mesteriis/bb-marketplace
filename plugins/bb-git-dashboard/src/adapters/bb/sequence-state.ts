import { lstat } from "node:fs/promises";
import type { GitRun } from "./git-process.ts";

/** The absolute path of a file or folder inside this worktree's Git directory. */
export async function gitPath(git: GitRun, name: string) {
  return (await git(["rev-parse", "--path-format=absolute", "--git-path", name])).text.replace(/\n$/, "");
}

/** Whether a merge, rebase, cherry-pick, revert or their sequencer state is in the way of a new one. */
export async function sequenceActive(git: GitRun) {
  for (const marker of ["MERGE_HEAD", "CHERRY_PICK_HEAD", "REVERT_HEAD", "rebase-merge", "rebase-apply", "sequencer"]) {
    if (await lstat(await gitPath(git, marker)).then(() => true, () => false)) return true;
  }
  return false;
}
