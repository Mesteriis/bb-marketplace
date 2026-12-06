import { z } from "zod";
import { pullDefaults } from "./pull-defaults.ts";
import { setupReport } from "./worktree-setup/model.ts";
import { fileBlame, fileHistoryDepth, fileHistoryLimit, fileHistoryPage, filePathSchema, fileRevision } from "./history/file.ts";

export const path = z.string().min(1).max(4096).refine(value => !value.includes("\0"));
export const revision = z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/);
const token = z.string().regex(/^[a-f0-9]{64}$/);
export const branch = z.string().min(1).max(250).regex(/^[A-Za-z0-9_][A-Za-z0-9_./-]*$/);
const safeIdentity = z.string().trim().min(1).max(250).refine(value => !/[<>\u0000-\u001f\u007f]/.test(value));
export const author = z.object({name:safeIdentity,email:z.email().max(250)});
/** A local or remote-tracking branch a merge or rebase takes, with the commit it was shown at. */
const mergeRef = z.string().regex(/^refs\/(?:heads|remotes)\/[A-Za-z0-9_][A-Za-z0-9_./-]{0,249}$/);
const conflictState = z.enum(["both modified", "both added", "both deleted", "added by us", "added by them", "deleted by us", "deleted by them"]);
/** A merge, rebase, cherry-pick or revert left in progress; null when none is. */
export const sequence = z.object({
  kind: z.enum(["merge", "rebase", "cherry-pick", "revert"]),
  /** The head before it started (ORIG_HEAD of a rebase, HEAD of a merge). */
  head: z.string().nullable(),
  /** What a rebase replays onto; null otherwise. */
  onto: z.string().nullable(),
  /** The commit a rebase is at, of how many; null otherwise. */
  step: z.object({done: z.number().int(), total: z.number().int()}).nullable(),
  conflicts: z.array(z.object({path, state: conflictState})),
}).nullable();
/** A finding of the commit check: what it is, where, never the value (see commit-check.ts). */
export const finding = z.union([
  z.object({kind: z.literal("secret"), rule: z.string().max(60), path, line: z.number().int().positive().optional()}),
  z.object({kind: z.literal("large-file"), rule: z.literal("large-file"), path, size: z.number().int().nonnegative()}),
  z.object({kind: z.literal("protected-branch"), rule: z.literal("protected-branch"), branch: z.string().max(250)}),
  z.object({kind: z.literal("hidden-bidi"), rule: z.literal("hidden-bidi"), path, line: z.number().int().positive().optional()}),
  z.object({kind: z.literal("unscanned"), rule: z.literal("too-many-files"), count: z.number().int().positive()}),
  z.object({kind: z.literal("unscanned"), rule: z.enum(["diff-truncated", "not-utf8", "line-too-long"]), path, line: z.number().int().positive().optional()}),
]);
/** A branch, tag, `HEAD~2` or full hash a reset is asked about; it is resolved to a commit hash before anything is prepared. */
export const resetTarget = z.string().min(1).max(250).regex(/^[A-Za-z0-9_][A-Za-z0-9_./~^@{}-]*$/);
const resetMode = z.enum(["soft", "mixed", "hard", "keep"]);
/** The id of a reflog entry (`<time>:<new>:<previous>`): the position `HEAD@{n}` shifts with every new entry, this does not. */
const reflogEntry = z.string().regex(/^\d{1,12}:[a-f0-9]{40}(?:[a-f0-9]{24})?:[a-f0-9]{40}(?:[a-f0-9]{24})?$/);
/** A tag name: no leading dash, no space or control character; `git check-ref-format` has the last word in the adapter. */
export const tagName = z.string().min(1).max(250).regex(/^[A-Za-z0-9_][A-Za-z0-9_./+-]*$/);
const pullMode = z.enum(["ff-only", "merge", "rebase"]);
export const gitAction = z.discriminatedUnion("kind", [
  z.object({kind: z.literal("status")}),
  z.object({kind: z.literal("history")}),
  z.object({kind: z.literal("worktrees")}),
  z.object({kind: z.literal("branches")}),
  z.object({kind: z.literal("diff"), path, staged: z.boolean()}),
  z.object({kind: z.literal("hunk"), path, staged: z.boolean(), token}),
  z.object({kind: z.literal("stage"), path, staged: z.boolean()}),
  /** `amend` replaces the last commit (keeping its author and date); then the message is optional and the last one is kept. */
  /** `acknowledged` is the `check.hash` of the findings the owner confirmed; a commit with findings goes only with the hash of exactly those (0.20). */
  z.object({kind: z.literal("commit"), message: z.string().trim().min(1).max(8000).optional(), amend: z.boolean().optional(), expected: token, author: author.optional(), acknowledged: token.optional()})
    .refine(value => value.amend === true || value.message !== undefined, {message: "A commit needs a message unless it amends."}),
  /** What a commit of the index (or its amend) would add that should not go in unnoticed: secrets, large files, a protected branch. */
  z.object({kind: z.literal("commitCheck"), amend: z.boolean().optional()}),
  z.object({kind: z.literal("compare"), base: revision, head: revision}),
  /** What a new pull request of the current branch starts from (0.21): title, description, template and issue numbers, read locally above `base` (a branch name). */
  z.object({kind: z.literal("pullDefaults"), forge: z.enum(["github", "gitlab", "gitea", "azure"]), base: branch}),
  /** `autostash` carries the tracked changes over: stashed, switched, put back; the stash is dropped by its hash only once it applied cleanly. */
  z.object({kind: z.literal("switch"), branch, autostash: z.boolean().optional()}),
  z.object({kind: z.literal("branch"), branch, base: revision}),
  /** `setupHash`: the hash of the setup the owner saw and confirmed in the dialog (see worktree-setup); without it a setup not yet confirmed does not run. */
  z.object({kind: z.literal("worktree"), destination: path, branch, base: revision.optional(), setupHash: token.optional()}),
  z.object({kind: z.literal("fetch")}),
  /**
   * Pull. Without `mode` (or `ff-only`) it only fast-forwards, as it always did. `merge` and `rebase` are confirmed with `expected` (the head the
   * owner saw) and `upstream` (the upstream commit they saw); a rebase over local commits the server already has also needs `rewritePublished`.
   */
  z.object({kind: z.literal("fastForward"), mode: pullMode.optional(), expected: revision.optional(), upstream: revision.optional(), rewritePublished: z.boolean().optional(), author: author.optional()})
    .refine(value => (value.mode ?? "ff-only") === "ff-only" || (value.expected !== undefined && value.upstream !== undefined), {message: "A merge or rebase pull needs the head and the upstream it was previewed at."}),
  /** What a merge or rebase pull would do, written to nothing. */
  z.object({kind: z.literal("pullPreview"), mode: z.enum(["merge", "rebase"])}),
  z.object({kind: z.literal("outgoing")}),
  z.object({kind: z.literal("localOrigin")}),
  /** `lease` is the hash the remote branch must still be at: the push then replaces it (`--force-with-lease=<ref>:<hash>`). Never without it. */
  z.object({kind: z.literal("push"), expected: revision, branch, destination: path, lease: revision.optional()}),
  // Merge, rebase and their conflicts (0.10).
  z.object({kind: z.literal("sequence")}),
  z.object({kind: z.literal("mergePreview"), ref: mergeRef, target: revision}),
  z.object({kind: z.literal("conflict"), path}),
  z.object({kind: z.literal("merge"), ref: mergeRef, target: revision, expected: revision, fastForward: z.boolean(), author: author.optional()}),
  z.object({kind: z.literal("rebase"), ref: mergeRef, target: revision, expected: revision, author: author.optional()}),
  z.object({kind: z.literal("abort")}),
  z.object({kind: z.literal("continue"), author: author.optional()}),
  z.object({kind: z.literal("skip")}),
  z.object({kind: z.literal("resolve"), path, expected: token, text: z.string().max(4 * 1024 * 1024)}),
  /** `expected` is the hash of the file's bytes as it was read, null when it was missing: hand edits since then are not overwritten. */
  z.object({kind: z.literal("take"), path, side: z.enum(["ours", "theirs", "delete"]), expected: token.nullable()}),
  /** Puts the branch back where it was before a finished merge or rebase (ORIG_HEAD), while HEAD is still `expected`. */
  z.object({kind: z.literal("undo"), to: revision, expected: revision}),
  // Reset and the reflog (0.25). `reflogUndo` puts HEAD back to before the entry, while HEAD is still `expected` (the older `undo` keeps its ORIG_HEAD form).
  /** The reflog of HEAD, newest first, 100 entries from `offset`; each says whether it can be undone and how. */
  z.object({kind: z.literal("reflog"), offset: z.number().int().min(0).max(100_000).optional()}),
  /** What a reset of the current branch to `target` in `mode` would do, written to nothing. */
  z.object({kind: z.literal("resetPreview"), target: resetTarget, mode: resetMode}),
  /** `expected` is the head the owner saw; `state` (hard and keep) is the `resetPreview.state` of the working copy they saw. */
  z.object({kind: z.literal("reset"), target: revision, mode: resetMode, expected: revision, state: token.optional()})
    .refine(value => (value.mode !== "hard" && value.mode !== "keep") || value.state !== undefined, {message: "A hard or keep reset needs the state it was previewed at."}),
  z.object({kind: z.literal("reflogUndo"), entry: reflogEntry, expected: revision}),
  // Stash (0.19). An entry is named by the hash of its commit, never by `stash@{n}`, which shifts when another is saved or dropped.
  z.object({kind: z.literal("stashList")}),
  z.object({kind: z.literal("stashShow"), stash: revision}),
  z.object({kind: z.literal("stashSave"), message: z.string().trim().min(1).max(500).optional(), mode: z.enum(["all", "untracked", "staged"]), author: author.optional()}),
  z.object({kind: z.literal("stashApply"), stash: revision}),
  z.object({kind: z.literal("stashPop"), stash: revision}),
  z.object({kind: z.literal("stashDrop"), stash: revision}),
  // Tags (0.26). A tag is created annotated, never over another (no `-f`), deleted only locally and only while its object is the one shown.
  /** The tags, newest first, 100 from `offset` (the first 500 are read). */
  z.object({kind: z.literal("tags"), offset: z.number().int().min(0).max(400).optional()}),
  /** What `tagCreate` would make: the commit and whether the name is already taken. */
  z.object({kind: z.literal("tagPreview"), name: tagName, target: resetTarget.optional()}),
  /** `target` is a full commit hash, as `tagPreview` resolved it: a name would move between the preview and the tag. */
  z.object({kind: z.literal("tagCreate"), name: tagName, target: revision.optional(), message: z.string().trim().min(1).max(2000).refine(value => !value.includes("\0")), author: author.optional()}),
  /** `expected` is the hash of the tag's own object (its ref's value) as the owner saw it. */
  z.object({kind: z.literal("tagDelete"), name: tagName, expected: revision}),
  /** Pushes `refs/tags/<name>` to the local bare origin, never forced; the tag the server has under that name must be the same object. */
  z.object({kind: z.literal("tagPush"), name: tagName, expected: revision, destination: path}),
  // Cherry-pick and revert of one commit (0.19). `expected` is the head the owner saw; `mainline` is the parent a merge commit is taken against.
  z.object({kind: z.literal("cherryPick"), commit: revision, expected: revision, noCommit: z.boolean(), mainline: z.number().int().min(1).max(16).optional(), author: author.optional()}),
  z.object({kind: z.literal("revert"), commit: revision, expected: revision, noCommit: z.boolean(), mainline: z.number().int().min(1).max(16).optional(), author: author.optional()}),
  // Local branches (0.19). `expected` is the tip the owner saw; a branch whose tip moved is left alone.
  z.object({kind: z.literal("branchRename"), branch, to: branch, expected: revision}),
  /** `force` is `git branch -D`; without it `-d`, which refuses a branch that is not merged. */
  z.object({kind: z.literal("branchDelete"), branch, expected: revision, force: z.boolean()}),
  z.object({kind: z.literal("branchCleanup")}),
  // File history and blame (0.28): reads. The path is a plain relative path (no `..`, `.git`, control characters); the revision is `HEAD` or a full hash.
  /** The commits that changed one file, following renames, newest first: `limit` (at most 100) from `offset`. Merge commits are not listed (Git's `--follow`). */
  z.object({kind: z.literal("fileHistory"), path: filePathSchema, revision: fileRevision.optional(), offset: z.number().int().min(0).max(fileHistoryDepth).optional(),
    limit: z.number().int().min(1).max(fileHistoryLimit).optional()}),
  /** Who last changed each line of a text file (at most 2 MiB and 20,000 lines) as of the revision: runs of lines per commit, never the line text. */
  z.object({kind: z.literal("fileBlame"), path: filePathSchema, revision: fileRevision.optional()}),
  z.object({kind: z.literal("branchCleanupDelete"), branches: z.array(z.object({branch, expected: revision})).min(1).max(200)}),
]);
export type GitAction = z.infer<typeof gitAction>;
const reflogRow = z.object({
  selector: z.string().max(40), id: reflogEntry, hash: revision, previous: revision.nullable(),
  kind: z.enum(["commit", "commit-initial", "amend", "reset", "switch", "merge", "rebase", "pull", "cherry-pick", "revert", "clone", "branch", "other"]),
  subject: z.string().max(1000), time: z.string(), undoable: z.boolean(),
  reason: z.enum(["no-change", "not-latest", "first-commit", "not-current", "rebase-step", "rebase-incomplete", "not-reversible", "unknown", "sequence", "dirty"]).optional(),
  how: z.enum(["soft", "keep", "switch"]).optional(), target: revision.optional(), switchTo: z.string().max(250).optional(),
  note: z.literal("reset-may-have-lost-work").optional(),
});
const tagRow = z.object({
  name: z.string().max(250), type: z.enum(["annotated", "lightweight"]),
  /** The tag's own object (the value of its ref): the token of a delete or push. For a lightweight tag it is the commit. */
  object: revision,
  /** The commit it points to; null when it points at something else. */
  target: revision.nullable(),
  /** Annotated: who made it and when; null otherwise. */
  tagger: z.string().max(250).nullable(), date: z.string().max(60).nullable(),
  /** The first line of the message, cleaned and cut at 200 characters. */
  message: z.string().max(200),
});
const pathList = z.object({paths: z.array(path).max(100), omitted: z.number().int().nonnegative()});
export const gitResult = z.object({
  root: path,
  head: z.string().nullable().optional(),
  branch: z.string().nullable().optional(),
  upstream: z.string().nullable().optional(),
  author: author.nullable().optional(),
  ahead: z.number().optional(),
  behind: z.number().optional(),
  snapshot: token.optional(),
  files: z.array(z.object({path, index: z.string(), worktree: z.string()})).optional(),
  text: z.string().optional(),
  hunks: z.array(z.object({token, text: z.string()})).optional(),
  worktrees: z.array(z.object({path, head: z.string().optional(), branch: z.string().optional()})).optional(),
  /** The new worktree's setup: what was copied and run, for the owner (tails are cleaned), or why it did not run. */
  setup: setupReport.optional(),
  setupSkipped: z.enum(["not-confirmed", "error"]).optional(),
  sequence: sequence.optional(),
  /** A commit that reached the branch between the confirmation and the merge or rebase, which then took it in. */
  raced: z.string().optional(),
  /** What a merge or rebase pull would do: what the merge preview says, the local commits a rebase rewrites (up to 50 listed) and how many of them the server already has. */
  pullPreview: z.object({
    mode: z.enum(["merge", "rebase"]), branch: z.string().max(250), upstream: z.string().max(260), head: revision, upstreamHead: revision,
    incoming: z.number().int(), outgoing: z.number().int(), conflicts: z.array(path).max(200), fastForward: z.boolean(), upToDate: z.boolean(),
    rewritten: z.object({count: z.number().int().nonnegative(), commits: z.array(z.object({hash: revision, subject: z.string().max(1000)})).max(50)}),
    published: z.number().int().nonnegative(), dirty: z.boolean(),
  }).optional(),
  /** What a merge would bring: commits in and out, and the files it would leave in conflict. */
  preview: z.object({incoming: z.number().int(), outgoing: z.number().int(), conflicts: z.array(path), fastForward: z.boolean(), upToDate: z.boolean()}).optional(),
  /** After an amend: the commit it replaced, and whether that commit had already reached the upstream. */
  amended: z.object({previous: revision, published: z.boolean()}).optional(),
  /** Local branches that could go: merged into the main branch or gone on the remote, and those kept out with the reason. */
  cleanup: z.object({
    /** The refs a branch counts as merged into, e.g. `origin/main`; null when there is no main branch to compare with. */
    base: z.string().nullable(),
    candidates: z.array(z.object({branch: z.string(), tip: revision, reason: z.enum(["merged", "gone"]), upstream: z.string().nullable(),
      /** Gone on the remote but not merged anywhere here: deleting it loses commits that exist nowhere else. */
      unmerged: z.boolean()})),
    skipped: z.array(z.object({branch: z.string(), reason: z.enum(["current", "occupied", "default", "protected"])})),
  }).optional(),
  /** What a cleanup deleted, and what it refused. */
  removed: z.object({deleted: z.array(z.string()),
    skipped: z.array(z.object({branch: z.string(), reason: z.enum(["current", "occupied", "default", "protected", "stale", "not-candidate"])}))}).optional(),
  /** The values a new pull request starts from, and what they come from. */
  defaults: pullDefaults.optional(),
  /** The commit check: the findings and the hash that confirms exactly them (of the findings, the tree to be committed and the amend flag). */
  check: z.object({findings: z.array(finding), hash: token, /** How many findings past the shown ones; the hash covers them too. */ omitted: z.number().int().positive().optional()}).optional(),
  /** The stash entries, newest first. */
  stashes: z.array(z.object({hash: revision, message: z.string(), date: z.string()})).optional(),
  /** What an apply or pop did: `applied` is a clean result, `kept` that the entry is still in the list (always after an apply, and after a pop that conflicted). */
  stashOutcome: z.object({applied: z.boolean(), kept: z.boolean(), conflicts: z.array(path)}).optional(),
  /** The reflog of HEAD: a page of entries, newest first, and whether older ones follow. */
  reflog: z.object({entries: z.array(reflogRow), more: z.boolean(),
    /** The log was read only in part (a size or count cap): older entries exist that this list does not have. */
    truncated: z.boolean().optional()}).optional(),
  /** The tags: a page, newest first, and whether more follow within the first 500; `truncated` when the repository has more than 500. */
  tags: z.object({entries: z.array(tagRow), more: z.boolean(), truncated: z.boolean().optional()}).optional(),
  /** What a tag would be made on. */
  tagPreview: z.object({name: z.string().max(250), /** The tag as it is now (its own object); null when there is none. */ object: revision.nullable(), target: revision, targetSubject: z.string().max(1000), exists: z.boolean()}).optional(),
  /** After a switch with `autostash`: `carried` (back in the tree, the stash gone), `kept` (the stash is still there, named by its hash; with a conflict the tree shows it) or `none` (there were no tracked changes to carry). */
  autostash: z.object({outcome: z.enum(["carried", "kept", "none"]), stash: revision.nullable(), conflicts: z.array(path), /** The changes are in the tree but their staging was not restored: the entry stays. */ note: z.literal("index-not-restored").optional()}).optional(),
  /** What a reset would do: nothing is written by it. */
  resetPreview: z.object({
    mode: resetMode, head: revision, target: revision, targetSubject: z.string().max(1000), upstream: z.string().nullable(),
    /** The branch that moves; null on a detached HEAD, where only HEAD moves. */
    branch: z.string().nullable(), protectedBranch: z.boolean(), unchanged: z.boolean(),
    /** Commits of the current line that leave it (up to 50 listed), how many of them the upstream already has, and how many come in. */
    dropped: z.object({count: z.number().int().nonnegative(), commits: z.array(z.object({hash: revision, subject: z.string().max(1000)})).max(50)}),
    published: z.number().int().nonnegative(), gained: z.number().int().nonnegative(),
    /** Hard: tracked files whose local changes are thrown away. Keep: those Git will refuse over. Mixed: staged files that become unstaged. */
    affected: pathList.extend({kind: z.enum(["lost", "blocked", "unstaged"])}),
    /** Untracked or ignored files a hard or keep reset would write over: it is refused while there are any. */
    inTheWay: pathList,
    /** Hard and keep: tracked files marked assume-unchanged whose local changes Git does not show (counted in `affected`), and those marked skip-worktree, which a reset leaves as they are. */
    hidden: pathList.optional(), kept: pathList.optional(),
    /** Hard and keep: the files Git will refuse the reset over (with keep a local change the target also changes; with hard an assume-unchanged file it changes). */
    blocked: pathList.optional(),
    /** Hard: submodules (gitlinks) that differ between HEAD, the index and the target: a hard reset is refused over them. */
    submodules: pathList.optional(),
    /** The working copy as it is: a hard or keep reset is confirmed with it. */
    state: token,
  }).optional(),
  /** Where HEAD was and went, after a reset or an undo: the previous head is the way back (it stays in the reflog). */
  moved: z.object({previous: revision, target: revision.nullable(), how: z.enum(["soft", "mixed", "hard", "keep", "switch"])}).optional(),
  /** The history of one file: a page of commits and whether more follow. */
  fileHistory: fileHistoryPage.optional(),
  /** The blame of one file as of a commit. */
  fileBlame: fileBlame.optional(),
  /** One conflicted file: each side whole (null where it has none), Git's merged text with zdiff3 markers, and the file as it is. */
  conflict: z.object({path, ours: z.string().nullable(), base: z.string().nullable(), theirs: z.string().nullable(), merged: z.string().nullable(),
    binary: z.boolean(), current: z.string().nullable(), sha256: token.nullable()}).optional(),
});

export type GitResult = z.infer<typeof gitResult>;
export const reads = new Set<GitAction["kind"]>(["fileHistory", "fileBlame", "status", "history", "worktrees", "branches", "diff", "compare", "outgoing", "sequence", "mergePreview", "conflict", "stashList", "stashShow", "branchCleanup", "commitCheck", "pullDefaults", "reflog", "resetPreview", "tags", "tagPreview", "pullPreview"]);
