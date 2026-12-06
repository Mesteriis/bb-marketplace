// Ported from plugins/bb-github-pr-dashboard/prs.ts (MIT, © 2026 Muhammad Ahsan, revision 898660bc).
// The pull request detail view, forge-neutral: description and discussion, line threads, checks, commits. No I/O.
import type { CheckDetail, CheckStatus } from "./github.ts";
import type { Forge, StackRef } from "./model.ts";

export interface Comment {
  /** The forge's id of the comment, used to delete; empty for a review summary or the description. */
  id: string;
  /** The viewer may delete it: GitHub says so, the other forges by authorship (`ownComments`). */
  canDelete: boolean;
  author: string;
  avatarUrl: string | null;
  body: string;
  createdAt: string;
  url: string;
}

export interface Thread {
  /** The forge's id of the thread (GitHub GraphQL node, GitLab discussion, Azure thread), used to reply and resolve. */
  id: string;
  path: string;
  /** Which side of the diff the line number refers to. */
  side: "LEFT" | "RIGHT";
  /** First line of a multi-line comment; null for a single line. */
  startLine: number | null;
  /** Part of your unsubmitted review: only you can see it. */
  isPending: boolean;
  line: number | null;
  isResolved: boolean;
  isOutdated: boolean;
  resolvedBy: string | null;
  /** GitHub lets the viewer resolve it (or unresolve it, once resolved). */
  canToggleResolved: boolean;
  /** Last lines of the diff the thread is attached to. */
  diffHunk: string | null;
  comments: Comment[];
  /** Unresolved and the last word is not the PR author's. */
  awaitingReply: boolean;
}

export interface TimelineEntry extends Comment {
  /** APPROVED, CHANGES_REQUESTED, COMMENTED, DISMISSED; null for a plain comment. */
  reviewState: string | null;
}

export interface PrCommit {
  oid: string;
  shortOid: string;
  headline: string;
  author: string;
  avatarUrl: string | null;
  committedDate: string;
  /** The commit's CI rollup; null when it ran none. */
  ci: CheckStatus | null;
}


export interface Reviewer {
  /** A login, or a team's name. */
  name: string;
  avatarUrl: string | null;
  team: boolean;
  /** REQUESTED while their review is still asked for; else their latest review's state. */
  state: string;
}

export interface Label {
  name: string;
  /** Six hex digits, or null when GitHub sent something else. */
  color: string | null;
}

export interface PrDetail {
  forge: Forge;
  /** The forge's id of the pull request (GitHub GraphQL node id), used by some writes. */
  id: string;
  /** Head commit when read: every write is checked against it. */
  headSha: string | null;
  /** GitLab's diff refs, which anchor a line comment. */
  diffRefs?: {base: string; head: string; start: string} | null;
  /** The head branch lives in another repository (a fork). */
  fromFork?: boolean;
  /** The signed-in GitHub user looking at the PR. */
  /** Empty when the forge did not say who the token belongs to. */
  viewer: string;
  /** Parts that could not be read; the page shows what it has and says what is missing. */
  notices?: string[];
  number: number;
  title: string;
  url: string;
  repo: string;
  author: string;
  authorAvatarUrl: string | null;
  state: string;
  isDraft: boolean;
  headRefName: string;
  baseRefName: string;
  onDefaultBranch: boolean;
  stackedOn: StackRef | null;
  changedFiles: number;
  additions: number;
  deletions: number;
  /** Your unsubmitted review on this PR, if you started one. */
  pendingReviewId: string | null;
  reviewDecision: string | null;
  conflicts: boolean;
  /** The head branch is behind its base (the forge says so; absent when it does not). */
  behind?: boolean;
  /** The forge is still working the merge state out (GitHub UNKNOWN, GitLab checking): conflicts and behind say nothing yet. */
  mergeUnknown?: boolean;
  /** A comment window of the read was filled to its end (its size), so older comments may be unread. */
  windowFull?: number;
  /** A merge waits for the checks (absent when the forge does not say). */
  autoMerge?: boolean;
  /** Description first, then comments and reviews, oldest first. */
  timeline: TimelineEntry[];
  /** Unresolved first, in GitHub's order within each group. */
  threads: Thread[];
  /** Failing first, then running, passing, skipped. */
  checks: CheckDetail[];
  /** Asked-for reviewers first, then everyone else who reviewed; never the author. */
  reviewers: Reviewer[];
  labels: Label[];
  /** The description as Markdown source, for editing. */
  body: string;
  /** GitHub lets the viewer edit the title and description. */
  canEdit: boolean;
  /** The latest 100 commits, newest first. */
  commits: PrCommit[];
  commitCount: number;
  /** The commit your latest review was on, to mark what came after it. */
  myReviewOid: string | null;
}


/** Marks the viewer's own comments deletable, for a forge that does not say which ones the viewer may delete. */
export function ownComments(detail: PrDetail): PrDetail {
  const own = <T extends Comment>(comment: T): T => ({...comment, canDelete: !!detail.viewer && !!comment.id && comment.author === detail.viewer});
  return {...detail, timeline: detail.timeline.map(own), threads: detail.threads.map(thread => ({...thread, comments: thread.comments.map(own)}))};
}

export type ThreadStatus = "resolved" | "waiting-on-you" | "you-replied" | "waiting-on-author" | "author-replied";

export function threadStatus(t: Thread, viewer: string, author: string): ThreadStatus {
  if (t.isResolved) return "resolved";
  // awaitingReply: the last word is not the PR author's.
  if (viewer === author) return t.awaitingReply ? "waiting-on-you" : "you-replied";
  return t.awaitingReply ? "waiting-on-author" : "author-replied";
}


export type FixSubject = { kind: "thread"; thread: Thread } | { kind: "check"; check: CheckDetail };

/**
 * The Comments tab's two lists by thread id, without the drafts of your unsubmitted review, and what waits: on your
 * pull request the threads waiting on your reply, on someone else's the ones its author answered. Ported from
 * bb-github-pr-dashboard's ThreadsTab.
 */
export function threadFilter(threads: readonly Thread[], viewer: string, author: string): {unresolved: string[]; resolved: string[]; waiting: string | null; waitingCount: number} {
  const published = threads.filter(thread => !thread.isPending);
  const open = published.filter(thread => !thread.isResolved);
  const yours = viewer === author;
  const count = open.filter(thread => threadStatus(thread, viewer, author) === (yours ? "waiting-on-you" : "author-replied")).length;
  return {unresolved: open.map(thread => thread.id), resolved: published.filter(thread => thread.isResolved).map(thread => thread.id),
    waiting: count === 0 ? null : yours ? count + " waiting on your reply" : count + " answered by " + author, waitingCount: count};
}

/** The description (the timeline's first entry, when it is the body) apart from the discussion that follows it. */
export function splitTimeline<T extends Pick<TimelineEntry, "id" | "body" | "reviewState">>(detail: {body: string; timeline: T[]}): {description: T | null; discussion: T[]} {
  const [first, ...rest] = detail.timeline;
  const isBody = !!first && first.id === "" && first.reviewState === null && !!detail.body.trim() && first.body.trim() === detail.body.trim();
  return isBody ? {description: first!, discussion: rest} : {description: null, discussion: detail.timeline};
}
