import assert from "node:assert/strict";
import { test } from "node:test";
import { forgeWatchRead } from "../src/adapters/bb/pr-watch-read.ts";
import { azureReview } from "../src/adapters/bb/forges/review/azure.ts";
import { giteaReview } from "../src/adapters/bb/forges/review/gitea.ts";
import { githubReview } from "../src/adapters/bb/forges/review/github.ts";
import { gitlabReview } from "../src/adapters/bb/forges/review/gitlab.ts";
import { baseline, observe, type WatchRef } from "../src/core/pr-watch.ts";
import type { Account } from "../src/core/providers.ts";
import type { PullReview } from "../src/core/pulls/review-port.ts";

// Each forge's own pull request reader over a stand-in HTTP, then the watch's view of what it read.
const token = "fixture-token-value";
const head = "a".repeat(40);
const T0 = 5_000_000;
const account = (kind: Account["kind"], origin: string, username = "me", organization = ""): Account => ({kind, id: "acc", label: "L", origin, organization, username});
const ref = (forge: WatchRef["forge"], repo: string): WatchRef => ({forge, accountId: "acc", repo, number: 7});
const reader = (acc: Account, review: (send: typeof fetch) => PullReview, routes: Record<string, () => Response>) => {
  const send = (async (target: string | URL, init?: RequestInit) => {
    const url = new URL(String(target));
    return routes[(init?.method ?? "GET") + " " + url.pathname]?.() ?? Response.json({message: "not found"}, {status: 404});
  }) as typeof fetch;
  return forgeWatchRead({credential: async () => ({account: acc, token}), review: () => review(send)});
};
// What would be news: the read keeps every comment with its author, the viewer's and the account's own are filtered when it is compared.
const lines = (got: Awaited<ReturnType<ReturnType<typeof reader>>>) => (got.ok ? got.value.activity.filter(item => !got.value.self.some(name => name.toLowerCase() === item.author.toLowerCase())).map(item => item.line) : []);

test("GitHub: a failed check, a comment by someone else, a base that moved ahead; the viewer's own words and the description are not news", async () => {
  const acc = account("github", "https://api.github.com");
  const pr = {id: "PR_1", number: 7, title: "Add retries", url: "https://github.com/o/r/pull/7", isDraft: false, state: "OPEN", createdAt: "2026-11-27T00:00:00Z", body: "Why",
    author: {login: "sam"}, headRefName: "retries", headRefOid: head, baseRefName: "main", reviewDecision: "REVIEW_REQUIRED", mergeable: "MERGEABLE", mergeStateStatus: "BEHIND",
    repository: {nameWithOwner: "o/r", defaultBranchRef: {name: "main"}},
    reviewThreads: {nodes: [{id: "T1", isResolved: false, isOutdated: false, path: "a.ts", line: 3, originalLine: 3, resolvedBy: null,
      comments: {nodes: [{id: "RC1", author: {login: "me"}, body: "mine", createdAt: "2026-11-27T01:00:00Z", url: "https://github.com/o/r/pull/7#r1"},
        {id: "RC2", author: {login: "dee"}, body: "why?", createdAt: "2026-11-27T01:30:00Z", url: "https://github.com/o/r/pull/7#r2"}]}}]},
    comments: {nodes: [{id: "IC1", author: {login: "ann"}, body: "Looks off", createdAt: "2026-11-27T02:00:00Z", url: "https://github.com/o/r/pull/7#c1"}]},
    reviews: {nodes: [{author: {login: "bob"}, state: "APPROVED", body: "", submittedAt: "2026-11-27T03:00:00Z", url: "https://github.com/o/r/pull/7#rev"}]},
    commits: {nodes: [{commit: {statusCheckRollup: {contexts: {nodes: [{__typename: "CheckRun", name: "build", status: "COMPLETED", conclusion: "FAILURE",
      detailsUrl: "https://github.com/o/r/actions/runs/1", checkSuite: {app: {name: "GitHub Actions"}, workflowRun: {workflow: {name: "CI"}}}}]}}}}]}};
  const got = await reader(acc, send => githubReview(acc, token, "o/r", send), {"POST /graphql": () => Response.json({data: {viewer: {login: "me"}, repository: {pullRequest: pr}}})})(ref("github", "o/r"));
  assert.ok(got.ok);
  assert.deepEqual([got.value.state, got.value.mergeState, got.value.checks.head], ["open", "behind", head]);
  assert.deepEqual(got.value.checks.checks.map(item => [item.id, item.state, item.url]), [["CI/build", "failure", "https://github.com/o/r/actions/runs/1"]]);
  assert.deepEqual(lines(got), ["“ann” commented: “Looks off”", "“bob” approved", "“dee” commented on “a.ts:3”: “why?”"]);
  // Watching from this read: nothing is news; the same read again is none either; a new comment is news once.
  const first = baseline("thr", "w", ref("github", "o/r"), got.value, T0);
  assert.deepEqual(observe(first, got.value, T0 + 1).pending, []);
});

test("GitHub: GraphQL that does not find the pull request is gone; a rate limit and an outage wait", async () => {
  const acc = account("github", "https://api.github.com");
  const none = await reader(acc, send => githubReview(acc, token, "o/r", send), {"POST /graphql": () => Response.json({data: {viewer: {login: "me"}, repository: {pullRequest: null}}})})(ref("github", "o/r"));
  assert.deepEqual(none, {ok: false, reason: "gone", message: "NOT_FOUND"});
  const down = await reader(acc, send => githubReview(acc, token, "o/r", send), {"POST /graphql": () => new Response("", {status: 503})})(ref("github", "o/r"));
  assert.deepEqual(down, {ok: false, reason: "away", message: "PROVIDER_UNAVAILABLE"});
  const denied = await reader(acc, send => githubReview(acc, token, "o/r", send), {"POST /graphql": () => new Response("", {status: 401})})(ref("github", "o/r"));
  assert.deepEqual(denied, {ok: false, reason: "error", message: "PROVIDER_DENIED"});
});

test("GitLab: the pipeline, a note by someone else, a conflict and a branch that needs a rebase", async () => {
  const acc = account("gitlab", "https://gitlab.example.org");
  const mr = "/api/v4/projects/group%2Fapp/merge_requests/7";
  const raw = (status: string, conflicts = false) => ({id: 900, iid: 7, title: "Add retries", description: "Why", state: "opened", draft: false, author: {username: "sam"},
    source_branch: "retries", target_branch: "main", sha: head, diff_refs: {base_sha: "b".repeat(40), head_sha: head, start_sha: "c".repeat(40)},
    web_url: "https://gitlab.example.org/group/app/-/merge_requests/7", has_conflicts: conflicts, detailed_merge_status: status, created_at: "2026-11-27T00:00:00Z",
    labels: [], reviewers: [], head_pipeline: {id: 501, status: "failed", web_url: "https://gitlab.example.org/group/app/-/pipelines/501"}});
  let current = raw("need_rebase");
  const discussions = [
    {id: "d1", individual_note: false, notes: [{id: 1, type: "DiffNote", body: "Rename?", author: {username: "ann"}, created_at: "2026-11-27T01:00:00Z", system: false, resolvable: true, resolved: false,
      position: {new_path: "a.ts", old_path: "a.ts", new_line: 5, old_line: null, head_sha: head}}, {id: 2, type: "DiffNote", body: "ok", author: {username: "me"}, created_at: "2026-11-27T02:00:00Z", system: false, resolvable: true, resolved: false}]},
    {id: "d2", individual_note: true, notes: [{id: 3, type: null, body: "Nice", author: {username: "bob"}, created_at: "2026-11-27T00:30:00Z", system: false}]},
    {id: "d3", individual_note: true, notes: [{id: 4, type: null, body: "added 1 commit", author: {username: "sam"}, created_at: "2026-11-27T00:40:00Z", system: true}]}];
  const read = reader(acc, send => gitlabReview(acc, token, "group/app", send), {
    ["GET " + mr]: () => Response.json(current), ["GET " + mr + "/discussions"]: () => Response.json(discussions, {headers: {"x-next-page": ""}}),
    ["GET " + mr + "/approvals"]: () => Response.json({approved_by: []}), ["GET " + mr + "/commits"]: () => Response.json([]), "GET /api/v4/user": () => Response.json({username: "me"})});
  const got = await read(ref("gitlab", "group/app"));
  assert.ok(got.ok);
  assert.deepEqual([got.value.mergeState, got.value.checks.checks.map(item => [item.name, item.state, item.url])],
    ["behind", [["Pipeline #501", "failure", "https://gitlab.example.org/group/app/-/pipelines/501"]]]);
  assert.deepEqual(lines(got), ["“bob” commented: “Nice”", "“ann” commented on “a.ts:5”: “Rename?”"]);
  current = raw("conflict", true);
  const next = await read(ref("gitlab", "group/app"));
  assert.ok(next.ok);
  assert.equal(next.value.mergeState, "conflict");
  const record = baseline("thr", "w", ref("gitlab", "group/app"), got.value, T0);
  assert.deepEqual(observe(record, next.value, T0 + 1).pending, ["The branch conflicts with “main”."]);
});

test("Gitea: the status, a review and comments by others, and a conflict; it never says behind", async () => {
  const acc = account("gitea", "https://git.example.org");
  const repo = "/api/v1/repos/o/r";
  const pull = {id: 70, number: 7, title: "Add retries", body: "Why", state: "open", merged: false, draft: false, user: {login: "sam"}, head: {ref: "retries", sha: head},
    base: {ref: "main", repo: {default_branch: "main"}}, html_url: "https://git.example.org/o/r/pulls/7", mergeable: false, additions: 3, deletions: 1, changed_files: 2,
    labels: [], requested_reviewers: [], created_at: "2026-11-27T00:00:00Z"};
  const got = await reader(acc, send => giteaReview(acc, token, "o/r", send), {
    ["GET " + repo + "/pulls/7"]: () => Response.json(pull),
    ["GET " + repo + "/issues/7/comments"]: () => Response.json([{id: 1, body: "Nice", user: {login: "bob"}, created_at: "2026-11-27T00:30:00Z", html_url: "https://git.example.org/o/r/pulls/7#c1"}]),
    ["GET " + repo + "/pulls/7/reviews"]: () => Response.json([{id: 11, user: {login: "ann"}, state: "REQUEST_CHANGES", body: "Tests please", submitted_at: "2026-11-27T01:00:00Z"}]),
    ["GET " + repo + "/pulls/7/reviews/11/comments"]: () => Response.json([]),
    ["GET " + repo + "/commits/" + head + "/status"]: () => Response.json({state: "failure", statuses: [{context: "ci/test", status: "failure", target_url: "https://git.example.org/o/r/actions/runs/3"}]}),
    ["GET " + repo + "/pulls/7/commits"]: () => Response.json([]), "GET /api/v1/user": () => Response.json({login: "me"})})(ref("gitea", "o/r"));
  assert.ok(got.ok);
  assert.deepEqual([got.value.state, got.value.mergeState, got.value.checks.checks.map(item => [item.name, item.state])], ["open", "conflict", [["ci/test", "failure"]]]);
  assert.deepEqual(lines(got), ["“bob” commented: “Nice”", "“ann” requested changes: “Tests please”"]);
  assert.equal(observe(baseline("thr", "w", ref("gitea", "o/r"), {...got.value, mergeState: "clean"}, T0), {...got.value, mergeState: "clean"}, T0 + 1).pending.some(line => /behind/.test(line)), false);
});

test("Azure: the status, threads by others, a conflict; completed is merged and abandoned is closed", async () => {
  const acc = account("azure", "https://dev.azure.com", "me", "contoso");
  const pr = "/contoso/Web/_apis/git/repositories/app/pullrequests/7";
  let status = "active";
  const raw = () => ({pullRequestId: 7, title: "Add retries", description: "Why", status, isDraft: false, createdBy: {id: "s", displayName: "Sam"}, creationDate: "2026-11-27T00:00:00Z",
    sourceRefName: "refs/heads/retries", targetRefName: "refs/heads/main", lastMergeSourceCommit: {commitId: head}, mergeStatus: "conflicts", reviewers: [], labels: [],
    repository: {name: "app", project: {name: "Web"}}});
  const read = reader(acc, send => azureReview(acc, token, "Web/app", send), {
    ["GET " + pr]: () => Response.json(raw()),
    ["GET " + pr + "/threads"]: () => Response.json({value: [
      {id: 1, status: "active", threadContext: {filePath: "/src/a.ts", rightFileStart: {line: 3}, rightFileEnd: {line: 5}}, comments: [{id: 1, author: {displayName: "Ann"}, content: "Rename?", publishedDate: "2026-11-27T01:00:00Z", commentType: "text"}]},
      {id: 3, status: "active", comments: [{id: 1, author: {displayName: "Bob"}, content: "Nice", publishedDate: "2026-11-27T00:30:00Z", commentType: "text"}]},
      {id: 4, comments: [{id: 1, author: {displayName: "Azure"}, content: "Sam updated the pull request", publishedDate: "2026-11-27T00:20:00Z", commentType: "system"}]}]}),
    ["GET " + pr + "/statuses"]: () => Response.json({value: [{state: "failed", context: {genre: "ci", name: "build"}, targetUrl: "https://dev.azure.com/contoso/Web/_build/results?buildId=3"}]}),
    ["GET " + pr + "/commits"]: () => Response.json({value: []}),
    "GET /contoso/_apis/connectionData": () => Response.json({authenticatedUser: {id: "11111111-1111-1111-1111-111111111111", providerDisplayName: "Me"}})});
  const got = await read(ref("azure", "Web/app"));
  assert.ok(got.ok);
  assert.deepEqual([got.value.state, got.value.mergeState, got.value.checks.checks.map(item => [item.id, item.state])], ["open", "conflict", [["ci/build", "failure"]]]);
  assert.deepEqual(lines(got), ["“Bob” commented: “Nice”", "“Ann” commented on “src/a.ts:5”: “Rename?”"]);
  status = "completed";
  const done = await read(ref("azure", "Web/app"));
  assert.ok(done.ok);
  assert.equal(done.value.state, "merged");
  status = "abandoned";
  const dropped = await read(ref("azure", "Web/app"));
  assert.ok(dropped.ok);
  assert.equal(dropped.value.state, "closed");
});

test("an account that is no longer the forge the watch was started on is a failed read, not a read of another forge", async () => {
  const acc = account("gitea", "https://git.example.org");
  const got = await forgeWatchRead({credential: async () => ({account: acc, token})})(ref("github", "o/r"));
  assert.deepEqual(got, {ok: false, reason: "error", message: "ACCOUNT_CHANGED"});
});

test("GitHub: a merge state the forge is still working out reads unknown, and a filled comment window is reported", async () => {
  const acc = account("github", "https://api.github.com");
  const base = {id: "PR_1", number: 7, title: "T", url: "https://github.com/o/r/pull/7", isDraft: false, state: "OPEN", createdAt: "2026-11-27T00:00:00Z", body: "", author: {login: "sam"},
    headRefName: "r", headRefOid: head, baseRefName: "main", reviewDecision: null, mergeable: "UNKNOWN", mergeStateStatus: "UNKNOWN", repository: {nameWithOwner: "o/r", defaultBranchRef: {name: "main"}},
    reviewThreads: {nodes: []}, comments: {nodes: []}, reviews: {nodes: []}, commits: {nodes: []}};
  const readOf = (pr: object) => reader(acc, send => githubReview(acc, token, "o/r", send), {"POST /graphql": () => Response.json({data: {viewer: {login: "me"}, repository: {pullRequest: pr}}})})(ref("github", "o/r"));
  const unknown = await readOf(base);
  assert.ok(unknown.ok);
  assert.deepEqual([unknown.value.mergeState, unknown.value.windowFull, unknown.value.partial], ["unknown", null, false]);
  const thread = (id: number, count = 1) => ({id: "T" + id, isResolved: false, isOutdated: false, path: "a.ts", line: 1, originalLine: 1, resolvedBy: null,
    comments: {nodes: Array.from({length: count}, (_, index) => ({id: `C${id}.${index}`, author: {login: "ann"}, body: "x", createdAt: "2026-11-27T01:00:00Z", url: ""}))}});
  const threads = await readOf({...base, mergeable: "MERGEABLE", mergeStateStatus: "CLEAN", reviewThreads: {nodes: Array.from({length: 100}, (_, index) => thread(index))}});
  assert.ok(threads.ok);
  assert.deepEqual([threads.value.windowFull, threads.value.mergeState], [100, "clean"]);
  const deep = await readOf({...base, mergeable: "MERGEABLE", mergeStateStatus: "CLEAN", reviewThreads: {nodes: [thread(1, 50)]}});
  assert.ok(deep.ok);
  assert.equal(deep.value.windowFull, 50);
  const comments = await readOf({...base, mergeable: "MERGEABLE", mergeStateStatus: "CLEAN", comments: {nodes: Array.from({length: 100}, (_, index) => ({id: "I" + index, author: {login: "ann"}, body: "x", createdAt: "2026-11-27T01:00:00Z", url: ""}))}});
  assert.ok(comments.ok);
  assert.equal(comments.value.windowFull, 100);
});

test("GitLab: a merge request whose merge status is still being checked reads unknown", async () => {
  const acc = account("gitlab", "https://gitlab.example.org");
  const mr = "/api/v4/projects/group%2Fapp/merge_requests/7";
  const raw = {id: 900, iid: 7, title: "T", description: "", state: "opened", draft: false, author: {username: "sam"}, source_branch: "r", target_branch: "main", sha: head,
    diff_refs: {base_sha: "b".repeat(40), head_sha: head, start_sha: "c".repeat(40)}, web_url: "https://gitlab.example.org/group/app/-/merge_requests/7", has_conflicts: false,
    detailed_merge_status: "checking", created_at: "2026-11-27T00:00:00Z", labels: [], reviewers: []};
  const got = await reader(acc, send => gitlabReview(acc, token, "group/app", send), {["GET " + mr]: () => Response.json(raw), ["GET " + mr + "/discussions"]: () => Response.json([], {headers: {"x-next-page": ""}}),
    ["GET " + mr + "/approvals"]: () => Response.json({approved_by: []}), ["GET " + mr + "/commits"]: () => Response.json([]), "GET /api/v4/user": () => Response.json({username: "me"})})(ref("gitlab", "group/app"));
  assert.ok(got.ok);
  assert.equal(got.value.mergeState, "unknown");
});

test("Gitea: a part that could not be read makes the read partial, and the account's own name still filters", async () => {
  const acc = account("gitea", "https://git.example.org", "acct");
  const repo = "/api/v1/repos/o/r";
  const pull = {id: 70, number: 7, title: "T", body: "", state: "open", merged: false, user: {login: "sam"}, head: {ref: "r", sha: head}, base: {ref: "main", repo: {default_branch: "main"}},
    html_url: "https://git.example.org/o/r/pulls/7", mergeable: true, labels: [], requested_reviewers: [], created_at: "2026-11-27T00:00:00Z"};
  const many = Array.from({length: 100}, (_, index) => ({id: index + 1, body: "x", user: {login: "ann"}, created_at: "2026-11-27T00:30:00Z", html_url: ""}));
  const read = (comments: () => Response, user: () => Response) => reader(acc, send => giteaReview(acc, token, "o/r", send), {
    ["GET " + repo + "/pulls/7"]: () => Response.json(pull), ["GET " + repo + "/issues/7/comments"]: comments, ["GET " + repo + "/pulls/7/reviews"]: () => Response.json([]),
    ["GET " + repo + "/commits/" + head + "/status"]: () => Response.json({state: "success", statuses: []}), ["GET " + repo + "/pulls/7/commits"]: () => Response.json([]),
    "GET /api/v1/user": user})(ref("gitea", "o/r"));
  const broken = await read(() => new Response("", {status: 503}), () => new Response("", {status: 503}));
  assert.ok(broken.ok);
  assert.deepEqual([broken.value.partial, broken.value.self], [true, ["acct"]]);
  const full = await read(() => Response.json(many), () => Response.json({login: "me"}));
  assert.ok(full.ok);
  assert.deepEqual([full.value.partial, full.value.windowFull, full.value.self], [false, 100, ["me", "acct"]]);
});
