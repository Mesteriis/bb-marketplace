import type { Forge } from "./model.ts";

/** Pull request operations a forge may lack. Checked against each forge's API documentation on 2026-11-27. */
export type PullOperation = "comment" | "reply" | "resolve" | "lineComment" | "approve" | "requestChanges" | "requestReviewer" |
  "editTitle" | "editBody" | "draft" | "state" | "merge" | "patch" | "deleteComment";
export const pullOperations: PullOperation[] = ["comment", "reply", "resolve", "lineComment", "approve", "requestChanges", "requestReviewer",
  "editTitle", "editBody", "draft", "state", "merge", "patch", "deleteComment"];

const limitations: Record<Forge, Partial<Record<PullOperation, string>>> = {
  github: {},
  gitlab: {requestChanges: "GitLab's API has no request-changes review; leave a comment or withhold approval."},
  gitea: {},
  azure: {
    lineComment: "Azure DevOps returns no line diff, so line comments are not offered; comment on the pull request instead.",
    patch: "Azure DevOps returns the changed files but no line diff.",
    draft: "Azure DevOps does not change the draft state through its update API.",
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
