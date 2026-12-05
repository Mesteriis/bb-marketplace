import { protectedBranchNames } from "../merge/branches.ts";
import type { Forge } from "./model.ts";

/** Pull request operations a forge may lack. Checked against each forge's API documentation on 2026-11-27. */
export type PullOperation = "comment" | "reply" | "resolve" | "lineComment" | "approve" | "requestChanges" | "requestReviewer" |
  "editTitle" | "editBody" | "draft" | "state" | "merge" | "patch" | "deleteComment" | "autoMerge" | "deleteBranch" | "updateBranch";
export const pullOperations: PullOperation[] = ["comment", "reply", "resolve", "lineComment", "approve", "requestChanges", "requestReviewer",
  "editTitle", "editBody", "draft", "state", "merge", "patch", "deleteComment", "autoMerge", "deleteBranch", "updateBranch"];

const limitations: Record<Forge, Partial<Record<PullOperation, string>>> = {
  github: {},
  gitlab: {requestChanges: "GitLab's API has no request-changes review; leave a comment or withhold approval."},
  gitea: {},
  azure: {
    lineComment: "Azure DevOps returns no line diff, so line comments are not offered; comment on the pull request instead.",
    patch: "Azure DevOps returns the changed files but no line diff.",
    draft: "Azure DevOps does not change the draft state through its update API.",
    updateBranch: "Azure DevOps has no update-branch call; merge the base branch into the head branch yourself.",
  },
};

export function pullLimitation(forge: Forge, operation: PullOperation): string | null {
  return limitations[forge][operation] ?? null;
}
export function pullCapabilities(forge: Forge): Record<PullOperation, boolean> {
  return Object.fromEntries(pullOperations.map(operation => [operation, pullLimitation(forge, operation) === null])) as Record<PullOperation, boolean>;
}

/** Merge methods a forge performs in one request. GitLab rebases as a separate step, so it offers merge and squash. */
export function mergeMethods(forge: Forge): ("merge" | "squash" | "rebase")[] {
  return forge === "gitlab" ? ["merge", "squash"] : ["merge", "squash", "rebase"];
}

/**
 * Auto-merge, branch removal and branch update, from each forge's API documentation as of 2026-12-05 (not exercised on a live server).
 * GitHub: GraphQL `enablePullRequestAutoMerge` and `disablePullRequestAutoMerge`; it refuses a pull request that can merge now, and
 * cannot remove the branch (the repository setting does); the branch is removed by a separate DELETE of the ref after the merge;
 * `PUT /pulls/{n}/update-branch` merges the base in (202, asynchronous). GitLab: `merge_when_pipeline_succeeds` and
 * `should_remove_source_branch` on `PUT /merge`, `POST /cancel_merge_when_pipeline_succeeds`; it merges at once when no pipeline
 * runs; `PUT /rebase` is asynchronous and rebases only. Gitea: `merge_when_checks_succeed` and `delete_branch_after_merge` on
 * `POST /merge` (201 when scheduled, 200 when merged), `DELETE /merge` cancels, `POST /pulls/{n}/update?style=merge|rebase`.
 * Azure DevOps: `autoCompleteSetBy` with `completionOptions.deleteSourceBranch` on the update; no update-branch call.
 */
/** Forges that merge at once, instead of waiting, a pull request whose conditions are already met when auto-merge is asked. */
export const mergesAtOnce = (forge: Forge): boolean => forge !== "github";

/** Why this forge cannot remove the head branch with this kind of merge, or null. */
export function deleteBranchLimitation(forge: Forge, when: "now" | "checks"): string | null {
  return forge === "github" && when === "checks"
    ? "GitHub's auto-merge cannot remove the branch; turn on “Automatically delete head branches” in the repository settings, or merge now." : null;
}

/** How a forge brings a head branch up to date; the first is its own default. None: it cannot. */
export function updateBranchStyles(forge: Forge): ("merge" | "rebase")[] {
  return forge === "github" ? ["merge"] : forge === "gitlab" ? ["rebase"] : forge === "gitea" ? ["merge", "rebase"] : [];
}

/**
 * Why the head branch must not be removed after the merge: a fork's branch is out of reach on GitHub; a shared name
 * (`protectedBranchNames`) or a head equal to its base is not the pull request's to remove. The repository's own default
 * branch is not read here: no forge's pull request answer carries it without another request.
 */
export function branchDeletionProblem(forge: Forge, head: {fromFork?: boolean; headRefName: string; baseRefName: string}): "fork" | "protected" | null {
  if (forge === "github" && head.fromFork) return "fork";
  return protectedBranchNames.has(head.headRefName) || head.headRefName === head.baseRefName ? "protected" : null;
}

/** Whether the page offers Update branch: when behind, and on a conflict except on GitLab, whose rebase of a conflicting branch is accepted and then fails quietly. */
export function updateBranchOffered(forge: Forge, state: {behind?: boolean; conflicts: boolean}): boolean {
  return state.conflicts ? forge !== "gitlab" : !!state.behind;
}

/**
 * What a pull request may be given when it is created. Checked against each forge's API documentation on 2026-12-05:
 * GitHub (`draft`) and Azure DevOps (`isDraft`) take a draft in the creation request; Gitea and GitLab have no such field,
 * and mark a draft by the title (`WIP:`, `Draft:`), which the creation writes. Every forge takes reviewers after creation.
 */
export type CreateOption = "draft" | "reviewers";
const createLimitations: Record<Forge, Partial<Record<CreateOption, string>>> = {github: {}, gitlab: {}, gitea: {}, azure: {}};
export const createLimitation = (forge: Forge, option: CreateOption): string | null => createLimitations[forge][option] ?? null;

const azureReviewer = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
/** Why these reviewer names cannot be requested on the forge: Azure DevOps names a reviewer by identifier (a GUID), not by user name. */
export function reviewerProblem(forge: Forge, names: string[]): "azure-id" | null {
  return forge === "azure" && names.some(name => !azureReviewer.test(name)) ? "azure-id" : null;
}
