import { randomUUID } from "node:crypto";
import { describeIssueAction, type IssueAction, type Issues } from "../../core/issues/model.ts";
import { describePrAction, type PrAction } from "../../core/pulls/actions.ts";
import { branchDeletionProblem, deleteBranchLimitation, mergeMethods, pullCapabilities, pullLimitation, updateBranchStyles, type PullOperation } from "../../core/pulls/capabilities.ts";
import { canSubmitReview } from "../../core/pulls/review.ts";
import type { PullReview } from "../../core/pulls/review-port.ts";
import type { Account } from "../../core/providers.ts";
import { giteaIssues } from "./forges/issues/gitea.ts";
import { githubIssues } from "./forges/issues/github.ts";
import { gitlabIssues } from "./forges/issues/gitlab.ts";
import { azureReview } from "./forges/review/azure.ts";
import { giteaReview } from "./forges/review/gitea.ts";
import { githubReview } from "./forges/review/github.ts";
import { gitlabReview } from "./forges/review/gitlab.ts";

const previewTtl = 5 * 60_000;
type Deps = {
  credential(accountId: string): Promise<{account: Account; token: string}>;
  review?(account: Account, token: string, path: string): PullReview;
  issues?(account: Account, token: string, path: string): Issues;
  now?(): number;
};

export function reviewOf(account: Account, token: string, path: string): PullReview {
  if (account.kind === "github") return githubReview(account, token, path);
  if (account.kind === "gitlab") return gitlabReview(account, token, path);
  if (account.kind === "gitea") return giteaReview(account, token, path);
  return azureReview(account, token, path);
}
export function issuesOf(account: Account, token: string, path: string): Issues {
  if (account.kind === "github") return githubIssues(account, token, path);
  if (account.kind === "gitlab") return gitlabIssues(account, token, path);
  if (account.kind === "gitea") return giteaIssues(account, token, path);
  throw new Error("PROVIDER_UNSUPPORTED");
}

/** The operation a write needs, to check it against the forge's matrix before anything is sent. */
function operationsOf(action: PrAction): PullOperation[] {
  if (action.kind === "review") return [...(action.event === "APPROVE" ? ["approve" as const] : action.event === "REQUEST_CHANGES" ? ["requestChanges" as const] : []),
    ...(action.comments.length ? ["lineComment" as const] : []), ...(action.event === "COMMENT" && !action.comments.length ? ["comment" as const] : [])];
  if (action.kind === "merge") return ["merge", ...(action.when === "checks" ? ["autoMerge" as const] : []), ...(action.deleteBranch ? ["deleteBranch" as const] : [])];
  return [action.kind === "comment" ? "comment" : action.kind === "cancelAutoMerge" ? "autoMerge" : action.kind];
}

/**
 * Pull request and issue reads and confirmed writes, addressed by account, repository path and number so that they
 * work from My PRs without a working copy. A preview is confirmed once, within five minutes, and only while the
 * pull request's head is the one it was read with.
 */
export function reviewService(deps: Deps) {
  const now = deps.now ?? Date.now;
  // Pull request and issue previews live apart, so neither can be confirmed through the other.
  const stores = {pull: new Map<string, {expires: number; run(): Promise<unknown>}>(), issue: new Map<string, {expires: number; run(): Promise<unknown>}>()};
  async function open(accountId: string, path: string) {
    const {account, token} = await deps.credential(accountId);
    return {account, review: (deps.review ?? reviewOf)(account, token, path)};
  }
  function remember<T>(store: keyof typeof stores, run: () => Promise<T>, lines: string[]) {
    const previews = stores[store];
    for (const [key, value] of previews) if (value.expires < now()) previews.delete(key);
    const id = randomUUID();
    const expires = now() + previewTtl;
    previews.set(id, {expires, run});
    return {id, lines, expires: new Date(expires).toISOString()};
  }
  async function take<T>(store: keyof typeof stores, previewId: string): Promise<T> {
    const previews = stores[store];
    const preview = previews.get(previewId);
    previews.delete(previewId);
    if (!preview || preview.expires < now()) throw new Error("PREVIEW_EXPIRED");
    return await preview.run() as T;
  }
  return {
    async detail(accountId: string, path: string, number: number) {
      const {account, review} = await open(accountId, path);
      const forge = account.kind;
      const capabilities = pullCapabilities(forge);
      const limitations = Object.fromEntries(Object.keys(capabilities).flatMap(name => {
        const text = pullLimitation(forge, name as PullOperation);
        return text ? [[name, text]] : [];
      }));
      return {detail: await review.detail(number), capabilities, limitations, mergeMethods: mergeMethods(forge)};
    },
    async files(accountId: string, path: string, number: number) {
      return {files: await (await open(accountId, path)).review.files(number)};
    },
    /** `shown` is the head the page rendered: line numbers come from its diff, so a newer head refuses the write. */
    async prepare(accountId: string, path: string, number: number, asked: PrAction, shown?: string | null) {
      const {account, review} = await open(accountId, path);
      // An update takes the forge's own style unless one was chosen; a style the forge lacks is refused.
      const styles = updateBranchStyles(account.kind);
      const action: PrAction = asked.kind === "updateBranch" ? {...asked, style: asked.style ?? styles[0]} : asked;
      if (action.kind === "updateBranch" && (!action.style || !styles.includes(action.style))) throw new Error("PROVIDER_UNSUPPORTED");
      if (operationsOf(action).some(operation => !pullCapabilities(account.kind)[operation])) throw new Error("PROVIDER_UNSUPPORTED");
      if (action.kind === "merge" && !mergeMethods(account.kind).includes(action.method)) throw new Error("PROVIDER_UNSUPPORTED");
      if (action.kind === "merge" && action.deleteBranch && deleteBranchLimitation(account.kind, action.when ?? "now")) throw new Error("PROVIDER_UNSUPPORTED");
      if (action.kind === "review" && !canSubmitReview(action.event, action.body, action.comments.length)) throw new Error("INVALID_INPUT");
      const read = await review.detail(number);
      // Deleting a comment does not depend on the head; everything else was read against the head the page showed.
      const pinned = action.kind !== "deleteComment";
      if (!read.headSha || (pinned && shown && shown !== read.headSha)) throw new Error("STALE_HEAD");
      // The branch of a merge that removes it must be one this pull request may remove.
      if (action.kind === "merge" && action.deleteBranch && branchDeletionProblem(account.kind, read)) throw new Error("BRANCH_NOT_REMOVABLE");
      // GitHub keeps one pending review per person; a new review or line comment is refused while one is open.
      if (read.pendingReviewId && (action.kind === "review" || action.kind === "lineComment")) throw new Error("PENDING_REVIEW");
      // The forge would refuse someone else's comment too; this keeps the preview from offering it at all.
      // The preview quotes the comment as the forge has it and names its author: GitHub lets maintainers delete others' comments.
      let lines: string[] | null = null;
      if (action.kind === "deleteComment") {
        const place = action.threadId === null ? read.timeline ?? [] : read.threads?.find(thread => thread.id === action.threadId)?.comments ?? [];
        const found = place.find(comment => comment.id === action.commentId && comment.canDelete);
        if (!found) throw new Error("NOT_YOUR_COMMENT");
        const [title, ...rest] = describePrAction({number, repo: path, headRefName: read.headRefName, baseRefName: read.baseRefName}, {...action, body: found.body});
        lines = [found.author === read.viewer ? title! : title!.replace("Delete your comment", "Delete " + found.author + "'s comment"), ...rest];
      }
      return remember("pull", async () => {
        const current = await review.detail(number);
        if (pinned && current.headSha !== read.headSha) throw new Error("STALE_HEAD");
        return review.act(number, action, current);
      }, lines ?? describePrAction({number, repo: path, headRefName: read.headRefName, baseRefName: read.baseRefName, forge: account.kind}, action));
    },
    confirm: (previewId: string) => take<{outcome: "completed" | "accepted"}>("pull", previewId),
    async issueDetail(accountId: string, path: string, number: number) {
      const {account, token} = await deps.credential(accountId);
      return {issue: await (deps.issues ?? issuesOf)(account, token, path).detail(number)};
    },
    async issuePrepare(accountId: string, path: string, action: IssueAction) {
      const {account, token} = await deps.credential(accountId);
      if (account.kind === "azure") throw new Error("PROVIDER_UNSUPPORTED");
      const issues = (deps.issues ?? issuesOf)(account, token, path);
      return remember("issue", () => issues.act(action), describeIssueAction(path, action));
    },
    issueConfirm: (previewId: string) => take<{number: number}>("issue", previewId),
  };
}
