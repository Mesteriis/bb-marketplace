import { draftPrefix, markDraft, unmarkDraft } from "../../../../core/pulls/draft-title.ts";
import { partial } from "../../../../core/partial.ts";
import type { PrAction } from "../../../../core/pulls/actions.ts";
import { ownComments, type Comment, type PrDetail, type Reviewer, type Thread, type TimelineEntry } from "../../../../core/pulls/detail.ts";
import type { PrFile } from "../../../../core/pulls/diff.ts";
import type { CheckStatus } from "../../../../core/pulls/github.ts";
import type { PullReview } from "../../../../core/pulls/review-port.ts";
import type { Account } from "../../../../core/providers.ts";
import { array, client, object, segment, sha, text, type Json } from "../../provider-http.ts";
import { inBatches } from "../inbox/shared.ts";
import { ownLinks, repoParts } from "./shared.ts";

/** Waits (ms) before each re-read of a pull request that Gitea says is not mergeable. */
const checkingRecheck = [400, 800, 1600];
const reviewState: Record<string, string> = {APPROVED: "APPROVED", REQUEST_CHANGES: "CHANGES_REQUESTED", COMMENT: "COMMENTED"};
const reviewEvent = {COMMENT: "COMMENT", APPROVE: "APPROVED", REQUEST_CHANGES: "REQUEST_CHANGES"} as const;
const statusOf = (state: string): CheckStatus => ["failure", "error"].includes(state) ? "failing" : state === "success" ? "passing" : state === "pending" ? "pending" : "skipped";
const fileStatus = (status: string) => status === "changed" ? "modified" : status === "deleted" ? "removed" : status;

function commentOf(row: Json): Comment {
  return {id: String(row.id ?? ""), canDelete: false, author: text(object(row.user).login) || "ghost", avatarUrl: null, body: text(row.body),
    createdAt: text(row.created_at), url: text(row.html_url)};
}
/** Each file's hunks from a unified diff of the whole pull request, keyed by the new path. */
function patches(diff: string): Map<string, string> {
  const result = new Map<string, string>();
  for (const part of diff.split(/^diff --git /m).slice(1)) {
    const name = /^a\/.+? b\/(.+)$/m.exec(part)?.[1];
    const hunk = part.indexOf("\n@@");
    if (name && hunk >= 0) result.set(name, part.slice(hunk + 1).replace(/\n+$/, ""));
  }
  return result;
}

/**
 * Gitea pull requests. Review comments have no thread object: comments on the same file, line and side form one
 * thread named by its first comment, which replies and resolution address. A range is anchored on its last line.
 */
export function giteaReview(account: Account, token: string, path: string, send: typeof fetch = fetch,
  wait: (ms: number) => Promise<void> = ms => new Promise(done => setTimeout(done, ms))): PullReview {
  const [owner, name] = repoParts(path);
  const http = client(account, token, send);
  const repo = "/api/v1/repos/" + segment(owner) + "/" + segment(name);
  const get = async (target: string) => (await http(repo + target)).payload;
  return {
    async detail(number) {
      // Only the pull request itself is required; each other part degrades to a notice on its own.
      const [first, ...parts] = await Promise.all([
        get("/pulls/" + number).then(object),
        partial(get("/issues/" + number + "/comments?limit=100").then(array), [] as unknown[], code => "Comments could not be read (" + code + ")."),
        partial(get("/pulls/" + number + "/reviews?limit=100").then(array), [] as unknown[], code => "Reviews could not be read (" + code + ")."),
        partial(get("/pulls/" + number + "/commits?limit=100").then(array), [] as unknown[], code => "Commits could not be read (" + code + ")."),
        partial(http("/api/v1/user").then(result => text(object(result.payload).login)), "",
          code => "Your Gitea user could not be read (" + code + "); the forge may refuse some review choices."),
      ] as const);
      const [{value: comments}, {value: reviews}, {value: commits}, {value: viewer}] = parts;
      const notices = parts.flatMap(part => part.notice ? [part.notice] : []);
      // Gitea says `mergeable: false` while it is still checking a branch (after the base moved, say) as it does for a conflict:
      // a clean pull request showed false for a second or so on the stand. A read that says false is repeated a few times, and
      // only one that stays false is a conflict.
      let raw = first;
      for (const pause of checkingRecheck) {
        if (raw.mergeable !== false || raw.merged === true || raw.state !== "open") break;
        await wait(pause);
        // A re-read that fails (network, 5xx, 429) keeps the last answer that came, still false: neither the detail nor the
        // conflict is lost, and a failure never reads as clean.
        const again = await get("/pulls/" + number).then(object, () => null);
        if (!again) break;
        raw = again;
      }
      const head = sha(object(raw.head).sha);
      const author = text(object(raw.user).login) || "ghost";
      const reviewRows = reviews.map(object).filter(row => row.state !== "PENDING" && row.state !== "REQUEST_REVIEW");
      const lines = await partial(inBatches(reviewRows, 4, row => get("/pulls/" + number + "/reviews/" + segment(String(row.id)) + "/comments").then(array)),
        [] as unknown[][], code => "Line comments could not be read (" + code + ").");
      if (lines.notice) notices.push(lines.notice);
      const lineComments = lines.value
        .flat().map(object).sort((left, right) => text(left.created_at).localeCompare(text(right.created_at)));
      const threads = new Map<string, Thread>();
      for (const row of lineComments) {
        // A removed line's comment has no new position: its old line is the original position.
        const right = Number(row.position) > 0;
        const line = right ? Number(row.position) : Number(row.original_position) || null;
        const key = text(row.path) + "\u0000" + (right ? "R" : "L") + line;
        const thread = threads.get(key);
        const resolved = object(row.resolver).login !== undefined;
        if (thread) { thread.comments.push(commentOf(row)); thread.isResolved = thread.isResolved || resolved; continue; }
        threads.set(key, {id: String(row.id), path: text(row.path), side: right ? "RIGHT" : "LEFT", startLine: null, isPending: false, line, isResolved: resolved,
          isOutdated: !!head && !!sha(row.commit_id) && row.commit_id !== head, resolvedBy: resolved ? text(object(row.resolver).login) : null,
          canToggleResolved: true, diffHunk: text(row.diff_hunk) || null, comments: [commentOf(row)], awaitingReply: false});
      }
      for (const thread of threads.values()) thread.awaitingReply = !thread.isResolved && thread.comments.at(-1)?.author !== author;
      const timeline: TimelineEntry[] = [
        ...(text(raw.body).trim() ? [{id: "", canDelete: false, author, avatarUrl: null, body: text(raw.body), createdAt: text(raw.created_at), url: text(raw.html_url), reviewState: null}] : []),
        ...comments.map(object).map(row => ({...commentOf(row), reviewState: null})),
        ...reviewRows.filter(row => text(row.body).trim() || row.state !== "COMMENT").map(row => ({id: "", canDelete: false,
          author: text(object(row.user).login) || "ghost", avatarUrl: null, body: text(row.body), createdAt: text(row.submitted_at), url: text(row.html_url),
          reviewState: reviewState[text(row.state)] ?? text(row.state)})),
      ].sort((left, right) => left.createdAt.localeCompare(right.createdAt));
      const latest = new Map<string, string>();
      for (const row of reviewRows) {
        const who = text(object(row.user).login);
        if (who && who !== author && reviewState[text(row.state)]) latest.set(who, reviewState[text(row.state)]);
      }
      const requested = array(raw.requested_reviewers).map(row => text(object(row).login)).filter(Boolean);
      const reviewers: Reviewer[] = [...requested.filter(who => !latest.has(who)).map(who => ({name: who, avatarUrl: null, team: false, state: "REQUESTED"})),
        ...[...latest].map(([who, state]) => ({name: who, avatarUrl: null, team: false, state}))];
      const states = [...latest.values()];
      const checked = head ? await partial(get("/commits/" + head + "/status").then(object), {} as Json, code => "Commit status could not be read (" + code + ").") : null;
      if (checked?.notice) notices.push(checked.notice);
      const status = checked?.value ?? {};
      const merged = raw.merged === true;
      const detail: PrDetail = {
        forge: "gitea", id: String(raw.id ?? ""), headSha: head, viewer, notices, number, title: text(raw.title), url: text(raw.html_url), repo: path, author,
        authorAvatarUrl: null, state: merged ? "MERGED" : raw.state === "open" ? "OPEN" : "CLOSED",
        isDraft: raw.draft === true || draftPrefix.gitea.test(text(raw.title)), headRefName: text(object(raw.head).ref), baseRefName: text(object(raw.base).ref),
        onDefaultBranch: text(object(raw.base).ref) === text(object(object(raw.base).repo).default_branch), stackedOn: null,
        changedFiles: Number(raw.changed_files) || 0, pendingReviewId: null, additions: Number(raw.additions) || 0, deletions: Number(raw.deletions) || 0,
        reviewDecision: states.includes("CHANGES_REQUESTED") ? "CHANGES_REQUESTED" : states.includes("APPROVED") ? "APPROVED" : requested.length ? "REVIEW_REQUIRED" : null,
        conflicts: raw.mergeable === false && !merged && raw.state === "open", timeline,
        ...(comments.length >= 100 || reviews.length >= 100 ? {windowFull: 100} : {}),
        threads: [...threads.values()].sort((left, right) => Number(left.isResolved) - Number(right.isResolved)),
        checks: array(status.statuses).map(object).map(row => ({name: text(row.context) || "status", workflow: null, status: statusOf(text(row.status)),
          conclusion: text(row.status) || null, url: text(row.target_url) || null, title: text(row.description) || null, summary: null, annotations: []})),
        reviewers, labels: array(raw.labels).map(object).map(row => ({name: text(row.name), color: /^[0-9a-f]{6}$/i.test(text(row.color)) ? text(row.color) : null})),
        body: text(raw.body), canEdit: true,
        commits: commits.map(object).map(row => ({oid: text(row.sha), shortOid: text(row.sha).slice(0, 7), headline: text(object(row.commit).message).split("\n")[0],
          author: text(object(object(row.commit).author).name) || "unknown", avatarUrl: null, committedDate: text(object(object(row.commit).author).date), ci: null})).reverse(),
        commitCount: commits.length, myReviewOid: null,
        fromFork: !!text(object(object(raw.head).repo).full_name) && text(object(object(raw.head).repo).full_name) !== text(object(object(raw.base).repo).full_name),
      };
      // Gitea's comment DELETE answers 204 for a review comment without deleting it: only discussion comments are offered.
      const own = ownComments(detail);
      return ownLinks(account, {...own, threads: own.threads.map(thread => ({...thread, comments: thread.comments.map(comment => ({...comment, canDelete: false}))}))});
    },
    async files(number) {
      const [rows, diff] = await Promise.all([get("/pulls/" + number + "/files?limit=1000").then(array),
        http(repo + "/pulls/" + number + ".diff", {raw: true, accept: "text/plain", maxBytes: 8 * 1024 * 1024}).then(result => text(result.payload))]);
      const hunks = patches(diff);
      return rows.map(object).map((row): PrFile => ({path: text(row.filename), previousPath: text(row.previous_filename) || null, status: fileStatus(text(row.status)),
        additions: Number(row.additions) || 0, deletions: Number(row.deletions) || 0, patch: hunks.get(text(row.filename)) ?? null}));
    },
    async act(number, action: PrAction, current) {
      const pull = "/pulls/" + number;
      const write = (method: "POST" | "PATCH" | "DELETE", target: string, body?: unknown) => http(repo + target, {method, ...(body === undefined ? {} : {body})});
      const anchor = (value: {path: string; line: number; side: "LEFT" | "RIGHT"; body: string}) =>
        ({path: value.path, body: value.body, ...(value.side === "RIGHT" ? {new_position: value.line, old_position: 0} : {old_position: value.line, new_position: 0})});
      switch (action.kind) {
        case "comment": await write("POST", "/issues/" + number + "/comments", {body: action.body}); break;
        case "reply": await write("POST", pull + "/comments/" + segment(action.threadId) + "/replies", {body: action.body}); break;
        case "resolve": await write("POST", "/pulls/comments/" + segment(action.threadId) + (action.resolved ? "/resolve" : "/unresolve")); break;
        case "lineComment": await write("POST", pull + "/reviews", {event: "COMMENT", body: "", commit_id: current.headSha, comments: [anchor(action)]}); break;
        case "review": await write("POST", pull + "/reviews", {event: reviewEvent[action.event], body: action.body, commit_id: current.headSha, comments: action.comments.map(anchor)}); break;
        case "requestReviewer": await write("POST", pull + "/requested_reviewers", {reviewers: [action.reviewer]}); break;
        case "editTitle": await write("PATCH", pull, {title: current.isDraft ? markDraft("gitea", action.title) : action.title}); break;
        case "editBody": await write("PATCH", pull, {body: action.body}); break;
        // Gitea marks a draft by the title's WIP: prefix.
        case "draft": await write("PATCH", pull, {title: action.draft ? markDraft("gitea", current.title) : unmarkDraft("gitea", current.title)}); break;
        case "state": await write("PATCH", pull, {state: action.open ? "open" : "closed"}); break;
        case "merge": {
          const {status} = await write("POST", pull + "/merge", {Do: action.method, head_commit_id: current.headSha,
            ...(action.when === "checks" ? {merge_when_checks_succeed: true} : {}), ...(action.deleteBranch ? {delete_branch_after_merge: true} : {})});
          if (action.when !== "checks") return {outcome: "completed"};
          // The API reference lists only 200 for the merge. Gitea answers 201 when it scheduled the merge, but a 200 does not
          // tell a merge made from one scheduled, so the pull request says: merged is completed, anything else is accepted.
          if (status === 201) return {outcome: "accepted"};
          const merged = await http(repo + pull).then(({payload}) => object(payload).merged === true, () => null);
          if (merged === null) return {outcome: "accepted", note: "The merge is not confirmed: the pull request could not be read afterwards. Check the pull request."};
          return {outcome: merged ? "completed" : "accepted"};
        }
        case "cancelAutoMerge": await write("DELETE", pull + "/merge"); break;
        case "updateBranch": {
          // Gitea answers a branch that is already current with 500 "HeadBranch of PR n is up to date", which a write cannot tell
          // from a failure. Its merge base is the base's head exactly when nothing is left to bring in, so nothing is sent then.
          const now = await get(pull).then(object, () => ({} as Json));
          const mergeBase = sha(now.merge_base);
          if (mergeBase && mergeBase === sha(object(now.base).sha)) return {outcome: "completed", note: "The branch was already up to date with its base; nothing was sent."};
          await write("POST", pull + "/update?style=" + (action.style ?? "merge"));
          break;
        }
        case "deleteComment":
          if (action.threadId !== null) throw new Error("PROVIDER_UNSUPPORTED");
          await write("DELETE", "/issues/comments/" + segment(action.commentId));
          break;
      }
      return {outcome: "completed"};
    },
  };
}
