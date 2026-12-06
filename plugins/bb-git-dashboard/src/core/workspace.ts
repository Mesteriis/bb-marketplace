import { z } from "zod";
import { gitAction, gitResult, path } from "./git.ts";

export const id = z.string().min(1).max(128).regex(/^[a-zA-Z0-9_-]+$/);
export const copy = z.object({id, hostId: id, root: path, identity:z.string().regex(/^[a-f0-9]{64}$/),
  repository:id.optional(), repositoryName:z.string().optional(), projectId:id.optional(),
});
export type Copy = z.infer<typeof copy>;
export const operation = z.object({
  id, actor: z.string(), copyId: id, kind: z.string(), at: z.string(),
  state: z.enum(["pending", "succeeded", "failed", "unknown"]),
  code: z.string().optional(),
  /** How the worktree setup ended (never its output). */
  setup: z.enum(["done", "failed", "not-confirmed", "error"]).optional(),
  before: z.string().nullable().optional(),
  after: z.string().nullable().optional(),
});
export type Operation = z.infer<typeof operation>;

export const request = z.object({copyId: id, action: gitAction, operationId: id.optional()});
/** `retryIn`: seconds until a rate-limited forge takes reads again, when it said so. */
export const failure = z.object({ok: z.literal(false), code: z.string(), next: z.string(), operationId: id.optional(),
  retryIn: z.number().int().min(1).max(3600).optional(),
  /** What exactly was refused, for an agent to retry right: built from the plugin's own data, never from a forge. */
  detail: z.string().max(2000).optional()});
export type Failure = z.infer<typeof failure>;
export const gitResponse = z.discriminatedUnion("ok", [failure,
  z.object({ok: z.literal(true), value: gitResult, operationId: id.optional()}),
]);

const next: Record<string, string> = {
  TRASH_UNAVAILABLE:"Корзина доступна только на хостах macOS.",
  TRASH_FAILED:"Проверьте папку и доступность системной Корзины на хосте.",
  PROTECTED_FOLDER:"Папка используется другим источником, процессом BB или домашним каталогом.",
  SHARED_WORKTREE:"Сначала разберите связанные worktree этого репозитория.",
  SOURCE_CHANGED:"Источник изменился. Обновите панель и выберите его снова.",
  SOURCE_REJECTED:"BB отклонил удаление источника. Проверьте настройки проекта.",
  INVALID_WORKTREE: "Choose the absolute root of an existing Git worktree.",
  INVALID_PATH: "Select a literal path inside this worktree.",
  BLAME_TOO_LARGE: "This file is too large to blame (over 2 MiB or 20,000 lines).",
  BLAME_BINARY: "This file is binary or not UTF-8 text: there is nothing to blame line by line.",
  NOT_A_FILE: "Blame reads a regular file: this is a folder, a link or a submodule.",
  STALE_HUNK: "Reload the diff and select the hunk again.",
  STALE_INDEX: "Review the updated index before committing.",
  STALE_HEAD: "The branch or pull request changed since it was read. Refresh it and review it again.",
  DIRTY_WORKTREE: "Save or commit the current edits before changing branches.",
  INDEX_LOCKED: "Wait for the other Git operation to finish, then refresh.",
  NO_UPSTREAM: "Configure an upstream for this branch.",
  NO_ORIGIN: "Configure an origin for this repository.",
  ACCOUNT_TRANSPORT_REQUIRED: "Choose a provider account for this HTTPS remote.",
  HOST_UNAVAILABLE: "Reconnect the selected BB host and refresh.",
  ACCESS_DENIED: "Grant access in Git Workspace for this thread and worktree.",
  WATCH_REFUSED: "The watch was refused; the detail says why. Fix that and ask again.",
  BRANCH_OCCUPIED: "Open the worktree already using this branch.",
  GIT_OUTPUT_LIMIT: "Select a smaller diff or history range.",
  GIT_RESULT_UNKNOWN: "Inspect the repository and remote before retrying.",
  OUTCOME_UNKNOWN: "Inspect the repository or remote before retrying.",
  UNSUPPORTED_REPOSITORY_CONFIG: "Review local Git configuration for includes, external programs, or transport overrides.",
  GIT_SEQUENCE_ACTIVE: "Finish or abort the merge, rebase or cherry-pick in progress first.",
  CONFLICT_MARKERS: "Answer every conflict: the text still has conflict markers.",
  NO_SEQUENCE: "No merge, rebase or cherry-pick is in progress. Refresh the working copy.",
  UNMERGED_PATH: "Resolve every conflicted file before continuing.",
  UNSUITABLE_REMOTE: "Its origin must be an https or ssh address of a server you have an account for.",
  OUTSIDE_PROJECTS: "Only projects inside the projects folder can be fetched or pulled from the catalog.",
  ACCOUNT_HOST_MISMATCH: "This account is for another server than the repository's origin: nothing was sent. Choose the account of the origin's server.",
  NO_ACCOUNT: "Connect an account for this repository's server to fetch it over HTTPS, or use an SSH remote.",
  IGNORED_IN_THE_WAY: "Ignored or untracked files (or others of the same name) are where Git would write: move them out of the way, then try again.",
  SEQUENCE_STOPPED: "Git did not go on: the commit may be empty after the resolution. Skip it, or Abort.",
  CANCELLED: "The operation was cancelled before execution.",
  AUTHOR_REQUIRED: "Enter the Git author name and email, or set them in this repository’s local Git config.",
  WORKTREE_REPLACED: "The registered worktree changed on disk. Verify the target and attach it again.",
  CREDENTIAL_VAULT_UNAVAILABLE: "Check Credential Vault in BB Settings and retry.",
  CREDENTIAL_NOT_SAVED: "The Keychain did not keep the token: unlock the login keychain on that Mac, add the credential by hand, then push from Git.",
  CREDENTIAL_VAULT_MISSING: "The saved Vault credential is missing. Restore it before using this connection.",
  CREDENTIAL_BINDING_CHANGED: "The credential is bound to its original provider account and server.",
  NOT_FOUND: "Refresh the catalog and choose an existing entry.",
  PROJECT_REQUIRED: "Attach this working copy to a BB project to hand CI runs to its threads.",
  PROVIDER_CONFLICT: "The forge refused this in the current state of the run. Refresh and try again later.",
  PROVIDER_RATE_LIMITED: "The forge's request limit is reached. Wait a minute and refresh.",
  NOTHING_TO_WAIT_FOR: "No checks are running on this pull request, so the forge would merge it right away. Merge now, or wait until a pipeline starts.",
  BRANCH_NOT_REMOVABLE: "This branch is not removed after a merge: it is a fork's branch, a default branch or a shared one. Merge without removing it.",
  PENDING_REVIEW: "You have a pending review on this pull request. Submit or discard it on the forge first.",
  OUTCOME_PARTIAL: "Only part of this was sent before the forge failed. Refresh and check what arrived before sending again.",
  SSH_CONFIG_UNAVAILABLE: "Check the SSH host alias in ~/.ssh/config on the working copy’s host.",
  OPERATION_EXISTS: "Look up the previous operation before starting a new one.",
  UNKNOWN_REVISION: "Choose a branch, tag or commit that exists in this working copy.",
  CHANGED: "The file changed since the review was loaded. Reload the review and apply it again.",
  BINARY_FILE: "Suggestions apply to text files only.",
  FILE_TOO_LARGE: "Suggestions apply to files up to 1 MB.",
  NOT_UTF8: "Suggestions apply to UTF-8 text files only; this file has another encoding.",
  NOT_YOUR_COMMENT: "Only your own comments can be deleted. Refresh the pull request.",
  LINE_NOT_IN_DIFF: "Comment on lines the diff shows, or on the whole file.",
  NOT_SENT_HERE: "This comment thread was not sent to this thread. Run `bb git-dashboard review list` to see the ones that were.",
  INVALID_ID: "Use a comment thread id, or a unique prefix of four or more of its characters.",
  AMBIGUOUS_ID: "Several comment threads start with that prefix. Use more characters of the id.",
  WRONG_WORKSPACE: "Send the comments to a thread working in this working copy.",
  NOTHING_TO_SEND: "Choose at least one open comment thread.",
  NOT_OPEN: "Reopen the comment thread first.",
  NOT_WORKING_COPY: "Suggestions apply to the new side of uncommitted, unstaged or all-changes views, where the file is the working copy.",
  NO_SUGGESTION: "This comment has no suggestion block.",
  THREAD_REQUIRED: "Run this inside a BB thread.",
  NOT_A_REVIEW_RUN: "Only an open AI review, summary or explanation run can add comments; answer the comment threads sent to you instead.",
  FILE_NOT_IN_DIFF: "Comment on a file of the diff under review.",
  RUN_PLACE_REQUIRED: "Attach this working copy to a BB project, or start the run from a thread working in it.",
  UNKNOWN_RUN: "Refresh the review: this AI run no longer exists.",
  REVERT_REFUSED: "Revert this change with git: the Review does not revert it.",
  NOT_UNCOMMITTED: "Revert works in the Uncommitted changes view.",
  CLEARED: "The review was cleared while this was being set up; nothing was started.",
  DESTINATION_EXISTS: "A folder of that name is already there: choose another name.",
  INVALID_DESTINATION: "Choose an existing category of the projects folder and a plain folder name.",
  VISIBILITY_MISMATCH: "An Azure repository takes its project's visibility: choose the project's visibility, or another project.",
  BRANCH_EXISTS: "Choose a branch name that is not on the forge yet: the file goes into a new branch.",
  TEMPLATE_INVALID: "Check the template and its values: the detail names what does not fit.",
  SCAFFOLDS_INVALID: "Check the templates folder: the detail names the file and what does not fit.",
  NOTHING_TO_STASH: "There is nothing to stash in this mode: change a tracked file, stage it, or pick the mode that includes untracked files.",
  STALE_STASH: "The stash changed since it was listed. Reload the list and choose the entry again.",
  STASH_BLOCKED: "Git did not apply the stash: a local change or an untracked file is in its way. Commit or stash those first.",
  MAINLINE_REQUIRED: "This is a merge commit: choose which parent to take it against (the mainline).",
  MAINLINE_FORBIDDEN: "Only a merge commit has a mainline; this commit has a single parent.",
  ALREADY_APPLIED: "This commit is already part of the current branch: there is nothing to cherry-pick.",
  EMPTY_RESULT: "This would change nothing: the current files already hold the result. Nothing was committed and nothing is left half done.",
  COMMIT_CHECK: "The commit check found something: the detail lists it without values. Remove it from the staged files (or commit on a branch, not on main) and commit again.",
  NOTHING_TO_AMEND: "There is no commit to amend yet.",
  LEASE_REJECTED: "The remote branch is no longer where it was when you confirmed: someone pushed to it. Fetch, look at what arrived, and push again.",
  STALE_BRANCH: "The branch moved since it was listed. Reload the branches and choose again.",
  BRANCH_CURRENT: "This branch is checked out here. Switch to another branch first.",
  BRANCH_NOT_MERGED: "The branch has commits that are not merged. Merge it first, or delete it with force if you are sure.",
  BRANCH_NAME_TAKEN: "A branch with that name exists. Choose another name.",
  STALE_WORKTREE: "The working copy changed since the preview. Preview the reset again.",
  STALE_ENTRY: "That reflog entry is gone or changed. Reload the reflog.",
  NOTHING_TO_RESET: "There is no commit to reset yet.",
  UNTRACKED_IN_THE_WAY: "Untracked or ignored files are where Git would write: move them out of the way first.",
  RESET_BLOCKED: "Git refused: a local change is in the way of this reset. Commit or stash it, or reset mixed or soft.",
  UNDO_REFUSED: "This entry cannot be undone now: the detail says why. Reload the reflog.",
  INVALID_TAG: "Choose a tag name Git accepts: no spaces, no leading dash, no `..`, `~`, `^`, `:` or a `.lock` ending.",
  TAG_EXISTS: "A tag with that name exists. Choose another name: an existing tag is never replaced.",
  STALE_TAG: "The tag changed since it was listed. Reload the tags and choose it again.",
  TAG_DIFFERS: "The server has a different tag under this name. It is left as it is: choose another name.",
  STALE_UPSTREAM: "The upstream moved since the preview. Preview the pull again.",
  DETACHED_HEAD: "HEAD is not on a branch: switch to a branch first.",
  NOTHING_TO_PULL: "There is no commit on this branch yet.",
  PUBLISHED_REWRITE: "Some local commits are already on the server. A rebase rewrites them: confirm that, or pull with a merge instead.",
  SWITCH_BLOCKED: "Git refused to switch. The carried changes are back where they were.",
  SCAFFOLDS_CHANGED: "The templates repository has a new revision: look at the template again, then check it.",
};
/** An error with a code `failureFor` knows and a `detail` for the agent. */
export class CodedError extends Error {
  readonly detail: string;
  constructor(code: string, detail: string) {
    super(code);
    this.detail = detail;
  }
}
const known = new Set([...Object.keys(next), "INVALID_REMOTE", "GIT_PROCESS_UNAVAILABLE", "GIT_REJECTED",
  "GIT_UNSUPPORTED_ENCODING", "INVALID_BRANCH", "INVALID_DESTINATION", "DESTINATION_EXISTS",
  "UNMERGED_PATH", "NOTHING_STAGED", "INVALID_INPUT", "ACCOUNT_EXISTS", "PROVIDER_DENIED", "PROVIDER_UNAVAILABLE",
  "PROVIDER_REJECTED", "PROVIDER_UNSUPPORTED", "ACCOUNT_UNCONFIGURED", "CREDENTIAL_HELPER_UNAVAILABLE",
  "REMOTE_MISMATCH", "ACCOUNT_HOST_MISMATCH", "NO_REMOTE_BRANCH", "PREVIEW_EXPIRED", "REPO_LIMIT"]);

export function failureFor(error: unknown, fallback: string, operationId?: string): Failure {
  const reason = error instanceof Error ? error.message : "";
  const code = known.has(reason) ? reason : fallback;
  const wait = code === "PROVIDER_RATE_LIMITED" ? (error as {retryAfter?: unknown} | null)?.retryAfter : undefined;
  const retryIn = typeof wait === "number" && wait > 0 && wait <= 3_600_000 ? Math.max(1, Math.ceil(wait / 1000)) : undefined;
  const detail = error instanceof CodedError && code === reason ? error.detail.slice(0, 2000) : undefined;
  return {ok: false, code, next: next[code] ?? "Review the selected target and refresh its state.", ...(operationId ? {operationId} : {}),
    ...(retryIn ? {retryIn} : {}), ...(detail ? {detail} : {})};
}
