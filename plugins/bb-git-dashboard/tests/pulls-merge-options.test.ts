import assert from "node:assert/strict";
import { test } from "node:test";
import { describePrAction, prAction } from "../src/core/pulls/actions.ts";
import { branchDeletionProblem, deleteBranchLimitation, mergeMethods, mergesAtOnce, pullCapabilities, pullLimitation, updateBranchStyles } from "../src/core/pulls/capabilities.ts";
import { pullMutation } from "../src/core/providers.ts";
import { agentPullAllows } from "../src/core/agent-policy.ts";

const pr = {number: 7, repo: "o/r", headRefName: "retries", baseRefName: "main"};

test("a merge that waits for the checks, and one that removes the branch, say so in the preview", () => {
  assert.deepEqual(describePrAction({...pr, forge: "github"}, {kind: "merge", method: "squash", when: "checks"}),
    ["Squash and merge o/r #7 when its checks pass: retries into main"]);
  assert.deepEqual(describePrAction({...pr, forge: "gitlab"}, {kind: "merge", method: "merge", when: "checks", deleteBranch: true}), [
    "Merge o/r #7 when its checks pass: retries into main", "Delete the branch retries after the merge.",
    "If the checks have already passed, the forge merges right away instead of waiting."]);
  assert.deepEqual(describePrAction({...pr, forge: "gitea"}, {kind: "merge", method: "rebase", when: "now", deleteBranch: true}), [
    "Rebase and merge o/r #7: retries into main", "Delete the branch retries after the merge."]);
  assert.deepEqual(describePrAction(pr, {kind: "merge", method: "squash"}), ["Squash and merge o/r #7: retries into main"]);
});

test("cancelling a waiting merge and updating the branch are previewed", () => {
  assert.deepEqual(describePrAction(pr, {kind: "cancelAutoMerge"}), ["Cancel the merge of o/r #7 that waits for its checks"]);
  assert.deepEqual(describePrAction(pr, {kind: "updateBranch", style: "rebase"}), ["Update the branch retries of o/r #7 with the latest main by rebase"]);
  assert.deepEqual(describePrAction(pr, {kind: "updateBranch", style: "merge"}), ["Update the branch retries of o/r #7 with the latest main by merge"]);
});

test("the new options are validated", () => {
  assert.equal(prAction.safeParse({kind: "merge", method: "merge", when: "later"}).success, false);
  assert.equal(prAction.safeParse({kind: "merge", method: "merge", deleteBranch: "yes"}).success, false);
  assert.equal(prAction.safeParse({kind: "merge", method: "merge", when: "checks", deleteBranch: true}).success, true);
  assert.equal(prAction.safeParse({kind: "updateBranch", style: "squash"}).success, false);
  assert.equal(prAction.safeParse({kind: "updateBranch"}).success, true);
  assert.equal(prAction.safeParse({kind: "cancelAutoMerge"}).success, true);
});

test("each forge states what it offers for auto-merge, branch removal and branch update", () => {
  for (const forge of ["github", "gitlab", "gitea"] as const) {
    assert.equal(pullCapabilities(forge).autoMerge, true, forge);
    assert.equal(pullCapabilities(forge).deleteBranch, true, forge);
    assert.equal(pullCapabilities(forge).updateBranch, true, forge);
  }
  assert.deepEqual([pullCapabilities("azure").autoMerge, pullCapabilities("azure").deleteBranch, pullCapabilities("azure").updateBranch], [true, true, false]);
  assert.match(pullLimitation("azure", "updateBranch") ?? "", /Azure DevOps has no update-branch call/);
  assert.deepEqual([updateBranchStyles("github"), updateBranchStyles("gitlab"), updateBranchStyles("gitea"), updateBranchStyles("azure")],
    [["merge"], ["rebase"], ["merge", "rebase"], []]);
  assert.deepEqual(mergeMethods("github"), ["merge", "squash", "rebase"]);
});

test("GitHub's auto-merge cannot remove the branch; the others can, at once or later", () => {
  assert.match(deleteBranchLimitation("github", "checks") ?? "", /Automatically delete head branches/);
  assert.equal(deleteBranchLimitation("github", "now"), null);
  for (const forge of ["gitlab", "gitea", "azure"] as const) assert.equal(deleteBranchLimitation(forge, "checks"), null, forge);
});

test("a branch of a fork on GitHub, a default branch or a protected name is never removed", () => {
  const head = {fromFork: false, onDefaultBranch: false, headRefName: "retries"};
  assert.equal(branchDeletionProblem("github", head), null);
  assert.equal(branchDeletionProblem("github", {...head, fromFork: true}), "fork");
  assert.equal(branchDeletionProblem("gitlab", {...head, fromFork: true}), null);
  assert.equal(branchDeletionProblem("gitlab", {...head, onDefaultBranch: true}), "protected");
  assert.equal(branchDeletionProblem("gitea", {...head, headRefName: "develop"}), "protected");
});

test("GitLab, Gitea and Azure may merge at once when asked to wait", () => {
  assert.deepEqual((["github", "gitlab", "gitea", "azure"] as const).map(mergesAtOnce), [false, true, true, true]);
});

test("the older merge request of the agent path takes none of the new options", () => {
  const merge = {kind: "merge", number: 7, expected: "a".repeat(40)};
  assert.equal(pullMutation.safeParse(merge).success, true);
  assert.equal(pullMutation.safeParse({...merge, deleteBranch: true}).success, false);
  assert.equal(pullMutation.safeParse({...merge, when: "checks"}).success, false);
  assert.equal(pullMutation.safeParse({kind: "updateBranch", number: 7, expected: "a".repeat(40)}).success, false);
  assert.equal(agentPullAllows({...merge, kind: "merge"} as never), true);
});
