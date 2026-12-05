import assert from "node:assert/strict";
import { test } from "node:test";
import { azureReview } from "../src/adapters/bb/forges/review/azure.ts";
import { giteaReview } from "../src/adapters/bb/forges/review/gitea.ts";
import { githubReview } from "../src/adapters/bb/forges/review/github.ts";
import { gitlabReview } from "../src/adapters/bb/forges/review/gitlab.ts";
import type { PrDetail } from "../src/core/pulls/detail.ts";
import type { Account } from "../src/core/providers.ts";

const token = "fixture-token-value";
const head = "a".repeat(40);
const acct = (kind: Account["kind"], origin: string, organization = ""): Account => ({kind, id: "x", label: "X", origin, organization, username: "me"});
type Call = {method: string; path: string; query: string; body: any};
function forge(routes: Record<string, (call: Call) => Response>) {
  const calls: Call[] = [];
  const send = (async (target: string | URL, init?: RequestInit) => {
    const url = new URL(String(target));
    const call = {method: init?.method ?? "GET", path: url.pathname, query: url.search.replace(/[?&]api-version=7\.1/, ""),
      body: init?.body ? JSON.parse(String(init.body)) : undefined};
    calls.push(call);
    return routes[call.method + " " + url.pathname]?.(call) ?? Response.json({message: "not found"}, {status: 404});
  }) as typeof fetch;
  return {send, calls, shape: () => calls.map(call => [call.method, call.path + call.query, call.body])};
}
const detail = (extra: Partial<PrDetail> = {}) => ({id: "PR_1", headSha: head, headRefName: "retries", baseRefName: "main", title: "T", isDraft: false, checks: [], ...extra}) as PrDetail;
const gqlOk = () => Response.json({data: {x: {}}});

// GitHub
const gh = acct("github", "https://api.github.com");
test("GitHub: auto-merge is enabled with the method and the reviewed head, and can be cancelled", async () => {
  const {send, shape} = forge({"POST /graphql": gqlOk});
  const api = githubReview(gh, token, "o/r", send);
  assert.deepEqual(await api.act(7, {kind: "merge", method: "squash", when: "checks"}, detail()), {outcome: "accepted"});
  assert.deepEqual(await api.act(7, {kind: "cancelAutoMerge"}, detail()), {outcome: "completed"});
  const [enable, cancel] = shape();
  assert.match(enable![2].query, /enablePullRequestAutoMerge/);
  assert.deepEqual(enable![2].variables, {prId: "PR_1", method: "SQUASH", oid: head});
  assert.match(cancel![2].query, /disablePullRequestAutoMerge/);
  assert.deepEqual(cancel![2].variables, {prId: "PR_1"});
});

test("GitHub: a refused auto-merge is a refusal, never a merge", async () => {
  const {send, calls} = forge({"POST /graphql": () => Response.json({errors: [{type: "UNPROCESSABLE", message: "Pull request is in clean status"}], data: null})});
  await assert.rejects(githubReview(gh, token, "o/r", send).act(7, {kind: "merge", method: "merge", when: "checks"}, detail()), {message: "PROVIDER_REJECTED"});
  assert.equal(calls.some(call => call.path.endsWith("/merge")), false);
});

test("GitHub: the branch is removed only after the merge is confirmed", async () => {
  const merged = forge({"PUT /repos/o/r/pulls/7/merge": () => Response.json({merged: true}), "DELETE /repos/o/r/git/refs/heads/feat/retries": () => new Response(null, {status: 204})});
  assert.deepEqual(await githubReview(gh, token, "o/r", merged.send).act(7, {kind: "merge", method: "merge", deleteBranch: true}, detail({headRefName: "feat/retries"})), {outcome: "completed"});
  assert.deepEqual(merged.shape(), [["PUT", "/repos/o/r/pulls/7/merge", {sha: head, merge_method: "merge"}], ["DELETE", "/repos/o/r/git/refs/heads/feat/retries", undefined]]);

  const refused = forge({"PUT /repos/o/r/pulls/7/merge": () => Response.json({message: "x"}, {status: 405})});
  await assert.rejects(githubReview(gh, token, "o/r", refused.send).act(7, {kind: "merge", method: "merge", deleteBranch: true}, detail()), {message: "PROVIDER_REJECTED"});
  assert.deepEqual(refused.calls.map(call => call.method), ["PUT"]);

  const unconfirmed = forge({"PUT /repos/o/r/pulls/7/merge": () => Response.json({merged: false})});
  await assert.rejects(githubReview(gh, token, "o/r", unconfirmed.send).act(7, {kind: "merge", method: "merge", deleteBranch: true}, detail()), {message: "OUTCOME_UNKNOWN"});
  assert.deepEqual(unconfirmed.calls.map(call => call.method), ["PUT"]);
});

test("GitHub: a merge that went through but whose branch could not be removed is a partial success", async () => {
  const {send} = forge({"PUT /repos/o/r/pulls/7/merge": () => Response.json({merged: true}),
    "DELETE /repos/o/r/git/refs/heads/retries": () => Response.json({message: "Branch is protected"}, {status: 422})});
  await assert.rejects(githubReview(gh, token, "o/r", send).act(7, {kind: "merge", method: "merge", deleteBranch: true}, detail()),
    (error: Error & {done?: number; total?: number}) => error.message === "OUTCOME_PARTIAL" && error.done === 1 && error.total === 2);
});

test("GitHub: a branch GitHub already removed counts as removed; any other refusal is still partial", async () => {
  const run = (deleted: Response, left: Response | null) => {
    const {send} = forge({"PUT /repos/o/r/pulls/7/merge": () => Response.json({merged: true}), "DELETE /repos/o/r/git/refs/heads/retries": () => deleted,
      ...(left ? {"GET /repos/o/r/git/matching-refs/heads/retries": () => left} : {})});
    return githubReview(gh, token, "o/r", send).act(7, {kind: "merge", method: "merge", deleteBranch: true}, detail());
  };
  const gone = Response.json([]);
  assert.deepEqual(await run(Response.json({message: "Reference does not exist"}, {status: 422}), gone.clone()), {outcome: "completed"});
  assert.deepEqual(await run(Response.json({message: "Not Found"}, {status: 404}), gone.clone()), {outcome: "completed"});
  const partial = (error: Error & {done?: number}) => error.message === "OUTCOME_PARTIAL" && error.done === 1;
  await assert.rejects(run(Response.json({message: "protected"}, {status: 422}), Response.json([{ref: "refs/heads/retries"}])), partial);
  // A longer name that merely starts the same is not this branch.
  assert.deepEqual(await run(Response.json({message: "x"}, {status: 422}), Response.json([{ref: "refs/heads/retries-2"}])), {outcome: "completed"});
  await assert.rejects(run(Response.json({message: "x"}, {status: 403}), null), partial);
});

test("GitHub: a fork's branch is not removed, and auto-merge cannot remove one", async () => {
  const {send, calls} = forge({});
  const api = githubReview(gh, token, "o/r", send);
  await assert.rejects(api.act(7, {kind: "merge", method: "merge", deleteBranch: true}, detail({fromFork: true})), {message: "INVALID_INPUT"});
  await assert.rejects(api.act(7, {kind: "merge", method: "merge", when: "checks", deleteBranch: true}, detail()), {message: "PROVIDER_UNSUPPORTED"});
  assert.deepEqual(calls, []);
});

test("GitHub: the branch is updated against the head that was reviewed; the forge finishes it later", async () => {
  const {send, shape} = forge({"PUT /repos/o/r/pulls/7/update-branch": () => Response.json({message: "Updating pull request branch."}, {status: 202})});
  assert.deepEqual(await githubReview(gh, token, "o/r", send).act(7, {kind: "updateBranch", style: "merge"}, detail()), {outcome: "accepted"});
  assert.deepEqual(shape(), [["PUT", "/repos/o/r/pulls/7/update-branch", {expected_head_sha: head}]]);
  await assert.rejects(githubReview(gh, token, "o/r", send).act(7, {kind: "updateBranch", style: "rebase"}, detail()), {message: "PROVIDER_UNSUPPORTED"});
});

// GitLab
const gl = acct("gitlab", "https://gitlab.example.org");
const mr = "/api/v4/projects/group%2Fsub%2Fapp/merge_requests/7";
const running = detail({checks: [{name: "Pipeline #1", status: "pending"} as never]});
test("GitLab: merge when the pipeline succeeds, removing the branch, is accepted rather than merged", async () => {
  const {send, shape} = forge({["PUT " + mr + "/merge"]: () => Response.json({state: "opened", merge_when_pipeline_succeeds: true})});
  assert.deepEqual(await gitlabReview(gl, token, "group/sub/app", send).act(7, {kind: "merge", method: "squash", when: "checks", deleteBranch: true}, running), {outcome: "accepted"});
  assert.deepEqual(shape(), [["PUT", mr + "/merge", {sha: head, squash: true, merge_when_pipeline_succeeds: true, should_remove_source_branch: true}]]);
});

test("GitLab: with no pipeline running nothing is sent, as the forge would merge at once", async () => {
  const {send, calls} = forge({});
  await assert.rejects(gitlabReview(gl, token, "group/sub/app", send).act(7, {kind: "merge", method: "merge", when: "checks"}, detail()), {message: "NOTHING_TO_WAIT_FOR"});
  assert.deepEqual(calls, []);
});

test("GitLab: an immediate merge asked with deleteBranch removes the branch through the merge itself; an unconfirmed answer is not a success", async () => {
  const ok = forge({["PUT " + mr + "/merge"]: () => Response.json({state: "merged"})});
  assert.deepEqual(await gitlabReview(gl, token, "group/sub/app", ok.send).act(7, {kind: "merge", method: "merge", deleteBranch: true}, detail()), {outcome: "completed"});
  assert.deepEqual(ok.shape(), [["PUT", mr + "/merge", {sha: head, should_remove_source_branch: true}]]);
  const odd = forge({["PUT " + mr + "/merge"]: () => Response.json({state: "opened"})});
  await assert.rejects(gitlabReview(gl, token, "group/sub/app", odd.send).act(7, {kind: "merge", method: "merge"}, detail()), {message: "OUTCOME_UNKNOWN"});
});

test("GitLab: auto-merge is cancelled, and the branch is rebased by the forge later", async () => {
  const {send, shape} = forge({["POST " + mr + "/cancel_merge_when_pipeline_succeeds"]: () => Response.json({}, {status: 201}), ["PUT " + mr + "/rebase"]: () => Response.json({rebase_in_progress: true}, {status: 202})});
  const api = gitlabReview(gl, token, "group/sub/app", send);
  assert.deepEqual(await api.act(7, {kind: "cancelAutoMerge"}, detail()), {outcome: "completed"});
  assert.deepEqual(await api.act(7, {kind: "updateBranch", style: "rebase"}, detail()), {outcome: "accepted"});
  assert.deepEqual(shape().map(call => call.slice(0, 2)), [["POST", mr + "/cancel_merge_when_pipeline_succeeds"], ["PUT", mr + "/rebase"]]);
  await assert.rejects(api.act(7, {kind: "updateBranch", style: "merge"}, detail()), {message: "PROVIDER_UNSUPPORTED"});
});

// Gitea
const gt = acct("gitea", "https://git.example.org");
const repo = "/api/v1/repos/o/r";
test("Gitea: merge when the checks succeed is accepted on 201; merged on 200 is completed", async () => {
  const waiting = forge({["POST " + repo + "/pulls/7/merge"]: () => new Response(null, {status: 201})});
  assert.deepEqual(await giteaReview(gt, token, "o/r", waiting.send).act(7, {kind: "merge", method: "rebase", when: "checks", deleteBranch: true}, detail()), {outcome: "accepted"});
  assert.deepEqual(waiting.shape(), [["POST", repo + "/pulls/7/merge", {Do: "rebase", head_commit_id: head, merge_when_checks_succeed: true, delete_branch_after_merge: true}]]);
  // The API reference lists only 200 for the merge, so a 200 is not trusted to mean merged: the pull request says.
  const now = forge({["POST " + repo + "/pulls/7/merge"]: () => new Response(null, {status: 200}), ["GET " + repo + "/pulls/7"]: () => Response.json({merged: true})});
  assert.deepEqual(await giteaReview(gt, token, "o/r", now.send).act(7, {kind: "merge", method: "merge", when: "checks"}, detail()), {outcome: "completed"});
  const scheduled = forge({["POST " + repo + "/pulls/7/merge"]: () => new Response(null, {status: 200}), ["GET " + repo + "/pulls/7"]: () => Response.json({merged: false})});
  assert.deepEqual(await giteaReview(gt, token, "o/r", scheduled.send).act(7, {kind: "merge", method: "merge", when: "checks"}, detail()), {outcome: "accepted"});
  const unread = forge({["POST " + repo + "/pulls/7/merge"]: () => new Response(null, {status: 200})});
  // The pull request could not be read after the 200: scheduled or merged is not known, and the answer says so.
  assert.deepEqual(await giteaReview(gt, token, "o/r", unread.send).act(7, {kind: "merge", method: "merge", when: "checks"}, detail()),
    {outcome: "accepted", note: "The merge is not confirmed: the pull request could not be read afterwards. Check the pull request."});
  const plain = forge({["POST " + repo + "/pulls/7/merge"]: () => new Response(null, {status: 200})});
  await giteaReview(gt, token, "o/r", plain.send).act(7, {kind: "merge", method: "merge"}, detail());
  assert.deepEqual(plain.shape(), [["POST", repo + "/pulls/7/merge", {Do: "merge", head_commit_id: head}]]);
});

test("Gitea: a scheduled merge is cancelled by DELETE, the branch is updated in the chosen style", async () => {
  const {send, shape} = forge({["DELETE " + repo + "/pulls/7/merge"]: () => new Response(null, {status: 204}), ["POST " + repo + "/pulls/7/update"]: () => new Response(null, {status: 200})});
  const api = giteaReview(gt, token, "o/r", send);
  assert.deepEqual(await api.act(7, {kind: "cancelAutoMerge"}, detail()), {outcome: "completed"});
  assert.deepEqual(await api.act(7, {kind: "updateBranch", style: "rebase"}, detail()), {outcome: "completed"});
  assert.deepEqual(shape().map(call => call.slice(0, 2)), [["DELETE", repo + "/pulls/7/merge"], ["GET", repo + "/pulls/7"], ["POST", repo + "/pulls/7/update?style=rebase"]]);
});

// Azure
const az = acct("azure", "https://dev.azure.com", "contoso");
const me = "11111111-1111-1111-1111-111111111111";
const pr = "/contoso/Web/_apis/git/repositories/app/pullrequests/7";
const zero = "00000000-0000-0000-0000-000000000000";
const identity = {"GET /contoso/_apis/connectionData": () => Response.json({authenticatedUser: {id: me}})};
test("Azure: auto-complete is set by the signed-in user with the strategy and branch removal; cancelling clears it", async () => {
  const {send, shape} = forge({...identity, ["PATCH " + pr]: call => Response.json(call.body.autoCompleteSetBy.id === zero ? {status: "active", autoCompleteSetBy: {id: zero}} : {status: "active", autoCompleteSetBy: {id: me}})});
  const api = azureReview(az, token, "Web/app", send);
  assert.deepEqual(await api.act(7, {kind: "merge", method: "squash", when: "checks", deleteBranch: true}, detail()), {outcome: "accepted"});
  assert.deepEqual(await api.act(7, {kind: "cancelAutoMerge"}, detail()), {outcome: "completed"});
  assert.deepEqual(shape().filter(call => call[0] === "PATCH"), [
    ["PATCH", pr, {autoCompleteSetBy: {id: me}, lastMergeSourceCommit: {commitId: head}, completionOptions: {mergeStrategy: "squash", deleteSourceBranch: true}}],
    ["PATCH", pr, {autoCompleteSetBy: {id: "00000000-0000-0000-0000-000000000000"}}]]);
});

test("Azure: an auto-complete the forge finished at once is completed; an immediate merge may remove the branch; no update-branch", async () => {
  const done = forge({...identity, ["PATCH " + pr]: () => Response.json({status: "completed"})});
  assert.deepEqual(await azureReview(az, token, "Web/app", done.send).act(7, {kind: "merge", method: "merge", when: "checks"}, detail()), {outcome: "completed"});
  const now = forge({["PATCH " + pr]: () => Response.json({status: "active"})});
  assert.deepEqual(await azureReview(az, token, "Web/app", now.send).act(7, {kind: "merge", method: "rebase", deleteBranch: true}, detail()), {outcome: "accepted"});
  assert.deepEqual(now.shape(), [["PATCH", pr, {status: "completed", lastMergeSourceCommit: {commitId: head}, completionOptions: {mergeStrategy: "rebase", deleteSourceBranch: true}}]]);
  await assert.rejects(azureReview(az, token, "Web/app", now.send).act(7, {kind: "updateBranch"}, detail()), {message: "PROVIDER_UNSUPPORTED"});
});

test("Azure: a cancel the forge did not take is not reported as done", async () => {
  const kept = forge({["PATCH " + pr]: () => Response.json({status: "active", autoCompleteSetBy: {id: me}})});
  await assert.rejects(azureReview(az, token, "Web/app", kept.send).act(7, {kind: "cancelAutoMerge"}, detail()), {message: "OUTCOME_UNKNOWN"});
  for (const answer of [{status: "active"}, {status: "active", autoCompleteSetBy: null}, {status: "active", autoCompleteSetBy: {id: zero}}]) {
    const cleared = forge({["PATCH " + pr]: () => Response.json(answer)});
    assert.deepEqual(await azureReview(az, token, "Web/app", cleared.send).act(7, {kind: "cancelAutoMerge"}, detail()), {outcome: "completed"});
  }
});

test("Azure: the zero identity is not a waiting merge", async () => {
  const raw = {pullRequestId: 7, title: "T", description: "", status: "active", isDraft: false, createdBy: {id: "s", displayName: "Sam"}, creationDate: "2026-11-27T00:00:00Z",
    sourceRefName: "refs/heads/retries", targetRefName: "refs/heads/main", lastMergeSourceCommit: {commitId: head}, mergeStatus: "succeeded", reviewers: [], labels: [],
    repository: {name: "app", project: {name: "Web"}}};
  const read = async (autoCompleteSetBy: unknown) => (await azureReview(az, token, "Web/app", forge({...identity, ["GET " + pr]: () => Response.json({...raw, autoCompleteSetBy})}).send).detail(7)).autoMerge;
  assert.equal(await read({id: me}), true);
  assert.equal(await read({id: zero}), false);
  assert.equal(await read(null), false);
});
