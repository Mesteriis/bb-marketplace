import assert from "node:assert/strict";
import { test } from "node:test";
import { giteaReview } from "../src/adapters/bb/forges/review/gitea.ts";
import type { PrDetail } from "../src/core/pulls/detail.ts";
import type { Account } from "../src/core/providers.ts";

// Answers of a real Gitea 1.22.6 (docker, 2026-12-05), trimmed to the fields the plugin reads and with the stand's names
// replaced. They pin what the stand showed and the stand-in tests of the documentation could not.
const account: Account = {kind: "gitea", id: "gt", label: "GT", origin: "https://git.example.org", organization: "", username: "me"};
const token = "fixture-token-value";
const head = "a".repeat(40);
const baseHead = "b".repeat(40);
const mergeBase = "c".repeat(40);
const repo = "/api/v1/repos/o/r";
type Call = {method: string; path: string; query: string; body: any};
function forge(routes: Record<string, (call: Call, nth: number) => Response>) {
  const calls: Call[] = [];
  const counts = new Map<string, number>();
  const send = (async (target: string | URL, init?: RequestInit) => {
    const url = new URL(String(target));
    const call = {method: init?.method ?? "GET", path: url.pathname, query: url.search, body: init?.body ? JSON.parse(String(init.body)) : undefined};
    calls.push(call);
    const key = call.method + " " + url.pathname;
    const nth = (counts.get(key) ?? 0) + 1;
    counts.set(key, nth);
    return routes[key]?.(call, nth) ?? Response.json({message: "not found"}, {status: 404});
  }) as typeof fetch;
  return {send, calls};
}
const pullBody = (over: Record<string, unknown> = {}) => ({id: 70, number: 7, title: "Add retries", body: "", state: "open", merged: false, draft: false, user: {login: "sam"},
  head: {ref: "retries", sha: head}, base: {ref: "main", sha: baseHead, repo: {default_branch: "main"}}, merge_base: mergeBase, html_url: "https://git.example.org/o/r/pulls/7",
  mergeable: true, additions: 1, deletions: 0, changed_files: 1, labels: [], requested_reviewers: [], created_at: "2026-12-05T00:00:00Z", ...over});
const readRoutes = (pull: (call: Call, nth: number) => Response) => ({
  ["GET " + repo + "/pulls/7"]: pull,
  ["GET " + repo + "/issues/7/comments"]: () => Response.json([]),
  ["GET " + repo + "/pulls/7/reviews"]: () => Response.json([]),
  ["GET " + repo + "/pulls/7/commits"]: () => Response.json([]),
  ["GET " + repo + "/commits/" + head + "/status"]: () => Response.json({state: "pending", statuses: []}),
  ["GET /api/v1/user"]: () => Response.json({login: "me"}),
});
const detailOf = (extra: Partial<PrDetail> = {}) => ({id: "70", headSha: head, headRefName: "retries", baseRefName: "main", title: "T", isDraft: false, checks: [], ...extra}) as PrDetail;

// ---- mergeable is false while Gitea is still checking the branch, exactly as it is for a conflict

test("Gitea answers mergeable false while it re-checks a clean branch: the pull request is not read as conflicting until it stays false", async () => {
  // Stand: after the base moved, six reads of a clean pull request said true, then false for four reads, then true again.
  const waits: number[] = [];
  const checking = forge(readRoutes((_call, nth) => Response.json(pullBody({mergeable: nth >= 2 ? true : false}))));
  const clean = await giteaReview(account, token, "o/r", checking.send, async ms => { waits.push(ms); }).detail(7);
  assert.equal(clean.conflicts, false);
  assert.equal(waits.length, 1, "one wait, then the answer was true");

  const stuck = forge(readRoutes(() => Response.json(pullBody({mergeable: false}))));
  const waited: number[] = [];
  const conflicting = await giteaReview(account, token, "o/r", stuck.send, async ms => { waited.push(ms); }).detail(7);
  assert.equal(conflicting.conflicts, true, "a pull request that stays false is a conflict");
  assert.equal(waited.length, 3, "three re-reads at most");
  assert.equal(stuck.calls.filter(call => call.path === repo + "/pulls/7").length, 4, "the first read and three more");
});

test("a merged or closed Gitea pull request is never re-read for mergeable", async () => {
  const merged = forge(readRoutes(() => Response.json(pullBody({merged: true, state: "closed", mergeable: false}))));
  const waits: number[] = [];
  const detail = await giteaReview(account, token, "o/r", merged.send, async ms => { waits.push(ms); }).detail(7);
  assert.deepEqual([detail.state, detail.conflicts, waits.length], ["MERGED", false, 0]);
});

// ---- update-branch: Gitea answers 500 "up to date" when there is nothing to update

test("update-branch on a branch that is already current sends nothing: merge_base equals the base's head", async () => {
  const current = forge({["GET " + repo + "/pulls/7"]: () => Response.json(pullBody({merge_base: baseHead}))});
  const answer = await giteaReview(account, token, "o/r", current.send).act(7, {kind: "updateBranch", style: "merge"}, detailOf());
  assert.equal(answer.outcome, "completed");
  assert.match(answer.note ?? "", /already up to date/i);
  assert.deepEqual(current.calls.map(call => call.method + " " + call.path), ["GET " + repo + "/pulls/7"]);
});

test("update-branch on a branch that is behind is sent in the chosen style", async () => {
  const behind = forge({["GET " + repo + "/pulls/7"]: () => Response.json(pullBody()), ["POST " + repo + "/pulls/7/update"]: () => new Response("", {status: 200})});
  const answer = await giteaReview(account, token, "o/r", behind.send).act(7, {kind: "updateBranch", style: "rebase"}, detailOf());
  assert.deepEqual(answer, {outcome: "completed"});
  assert.deepEqual(behind.calls.map(call => call.method + " " + call.path + call.query), ["GET " + repo + "/pulls/7", "POST " + repo + "/pulls/7/update?style=rebase"]);
});

test("update-branch still goes out when the pull request cannot be read first; Gitea's 500 'up to date' stays an unknown outcome", async () => {
  // The real answer of a second update: 500 {"message":"HeadBranch of PR 7 is up to date"}; a write answered 5xx is never retried or guessed.
  const raced = forge({["POST " + repo + "/pulls/7/update"]: () => Response.json({message: "HeadBranch of PR 7 is up to date"}, {status: 500})});
  await assert.rejects(giteaReview(account, token, "o/r", raced.send).act(7, {kind: "updateBranch", style: "merge"}, detailOf()), {message: "OUTCOME_UNKNOWN"});
  assert.deepEqual(raced.calls.map(call => call.method), ["GET", "POST"]);
});

// ---- answers that must not turn into success

test("Gitea's refusals to merge are rejections, whatever their text: 405 'Please try again later' and the required-checks message", async () => {
  for (const message of ["Please try again later", "not allowed to merge [reason: Not all required status checks successful]"]) {
    const refused = forge({["POST " + repo + "/pulls/7/merge"]: () => Response.json({message, url: "https://git.example.org/api/swagger"}, {status: 405})});
    await assert.rejects(giteaReview(account, token, "o/r", refused.send).act(7, {kind: "merge", method: "merge"}, detailOf()), {message: "PROVIDER_REJECTED"});
  }
});

test("Gitea's update-branch on a conflicting branch is 409 and is a conflict, never success; cancelling nothing is 404", async () => {
  const conflict = forge({["POST " + repo + "/pulls/7/update"]: () => Response.json({message: "merge failed because of conflict"}, {status: 409}),
    ["GET " + repo + "/pulls/7"]: () => Response.json(pullBody()), ["DELETE " + repo + "/pulls/7/merge"]: () => Response.json({message: "The target couldn't be found."}, {status: 404})});
  const api = giteaReview(account, token, "o/r", conflict.send);
  await assert.rejects(api.act(7, {kind: "updateBranch", style: "merge"}, detailOf()), {message: "PROVIDER_CONFLICT"});
  await assert.rejects(api.act(7, {kind: "cancelAutoMerge"}, detailOf()), {message: "PROVIDER_DENIED"});
});

// ---- a failed re-read must neither drop the detail nor turn a conflict into "clean"

test("a re-read of mergeable that fails keeps the first answer: still a conflict, and the detail is returned", async () => {
  for (const failure of ["network", 500, 429] as const) {
    const waits: number[] = [];
    const routes = readRoutes((_call, nth) => {
      if (nth === 1) return Response.json(pullBody({mergeable: false}));
      if (failure === "network") throw new TypeError("fetch failed");
      return Response.json({message: "later"}, {status: failure});
    });
    const stand = forge(routes);
    const detail = await giteaReview(account, token, "o/r", stand.send, async ms => { waits.push(ms); }).detail(7);
    assert.equal(detail.conflicts, true, String(failure));
    assert.equal(detail.number, 7, String(failure));
    assert.equal(waits.length, 1, "the re-reads stop at the first failure: " + failure);
  }
});
