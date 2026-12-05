import assert from "node:assert/strict";
import { test } from "node:test";
import { describePrAction, prAction } from "../src/core/pulls/actions.ts";
import { branchDeletionProblem, deleteBranchLimitation, mergeMethods, mergesAtOnce, pullCapabilities, pullLimitation, updateBranchOffered, updateBranchStyles } from "../src/core/pulls/capabilities.ts";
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

test("a branch of a fork on GitHub, a protected name, or a head equal to its base is never removed; an ordinary branch into main is", () => {
  const head = {fromFork: false, headRefName: "feat/x", baseRefName: "main"};
  for (const forge of ["github", "gitea", "gitlab", "azure"] as const) assert.equal(branchDeletionProblem(forge, head), null, forge);
  assert.equal(branchDeletionProblem("github", {...head, fromFork: true}), "fork");
  assert.equal(branchDeletionProblem("gitlab", {...head, fromFork: true}), null);
  for (const name of ["main", "master", "develop", "trunk"]) assert.equal(branchDeletionProblem("gitea", {...head, headRefName: name, baseRefName: "release"}), "protected", name);
  assert.equal(branchDeletionProblem("github", {...head, headRefName: "release/1", baseRefName: "release/1"}), "protected");
});

test("update-branch is offered when behind, and on a conflict except on GitLab, whose rebase would fail quietly", () => {
  assert.equal(updateBranchOffered("github", {behind: true, conflicts: false}), true);
  assert.equal(updateBranchOffered("github", {behind: false, conflicts: true}), true);
  assert.equal(updateBranchOffered("gitea", {conflicts: true}), true);
  assert.equal(updateBranchOffered("gitlab", {behind: true, conflicts: false}), true);
  assert.equal(updateBranchOffered("gitlab", {behind: true, conflicts: true}), false);
  assert.equal(updateBranchOffered("gitlab", {behind: false, conflicts: true}), false);
  assert.equal(updateBranchOffered("github", {behind: false, conflicts: false}), false);
});

test("GitLab, Gitea and Azure may merge at once when asked to wait", () => {
  assert.deepEqual((["github", "gitlab", "gitea", "azure"] as const).map(mergesAtOnce), [false, true, true, true]);
});

test("an agent's pull request path offers exactly the allowed kinds, and none of the owner's new ones", () => {
  // A new kind is refused to an agent until it is listed here on purpose.
  assert.deepEqual(pullMutation.options.map(option => option.shape.kind.value).sort(), ["comment", "create", "merge", "reopen", "review"]);
  const allowed = new Set(["comment", "review", "merge"]);
  for (const option of prAction.options) {
    const kind = option.shape.kind.value as string;
    const asked = pullMutation.safeParse({kind, number: 7, expected: "a".repeat(40), ...(kind === "comment" ? {body: "x"} : {}), ...(kind === "review" ? {reviewer: "ann"} : {})});
    assert.equal(asked.success, allowed.has(kind), kind);
  }
  const merge = {kind: "merge", number: 7, expected: "a".repeat(40)};
  assert.equal(pullMutation.safeParse(merge).success, true);
  for (const extra of [{deleteBranch: true}, {deleteBranch: false}, {when: "checks"}, {when: "now"}, {method: "squash"}]) assert.equal(pullMutation.safeParse({...merge, ...extra}).success, false, JSON.stringify(extra));
  assert.equal(agentPullAllows(merge as never), true);
});
