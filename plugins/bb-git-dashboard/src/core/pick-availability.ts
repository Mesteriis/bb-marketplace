/** What a cherry-pick or revert may do on a copy as it stands; no I/O. */
export type PickAvailability = {
  /** Make a commit: needs nothing in progress and no change in the tracked files. */
  commit: boolean;
  /** Only stage the change: needs nothing in progress and no unresolved file. */
  stage: boolean;
  reason: "sequence" | "unmerged" | "dirty" | "unread" | null;
};

type State = {files?: {index: string; worktree: string}[] | undefined; sequence?: unknown};

/** The same refusals the server makes before it starts (`pickGit`), known in advance to keep the buttons honest. */
export function pickAvailability(state: State | null): PickAvailability {
  if (!state) return {commit: false, stage: false, reason: "unread"};
  if (state.sequence) return {commit: false, stage: false, reason: "sequence"};
  const files = state.files ?? [];
  if (files.some(file => file.index === "U" || file.worktree === "U")) return {commit: false, stage: false, reason: "unmerged"};
  if (files.some(file => file.index !== "?")) return {commit: false, stage: true, reason: "dirty"};
  return {commit: true, stage: true, reason: null};
}
