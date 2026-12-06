/**
 * The configuration of every Git call that merges contents (merge, rebase and its steps, cherry-pick, revert, stash apply, the
 * carry-over): the one place that says how. Conflict markers carry the base (zdiff3), and a new file is never carried into a renamed
 * directory: Git would write it at a path that no list of changed paths names, over a file the guards looked for elsewhere
 * (default `merge.directoryRenames` is `conflict`, which still moves the file). Without it the file stays at its own path.
 */
export const mergeConfig = ["-c", "merge.conflictStyle=zdiff3", "-c", "merge.directoryRenames=false"];
