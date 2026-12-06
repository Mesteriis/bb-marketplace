import assert from "node:assert/strict";
import { test } from "node:test";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { remoteService } from "../src/adapters/bb/remote-service.ts";
import { provider } from "../src/adapters/bb/provider.ts";
import { createLimitation, pullLimitation, reviewerProblem } from "../src/core/pulls/capabilities.ts";
import { pullMutation, type Account, type Repo } from "../src/core/providers.ts";

const head = "a".repeat(40);
const base = "b".repeat(40);
const create = { kind: "create" as const, head: "topic", base: "main", expected: head, title: "Add it", body: "Body" };

// ---- the schema

test("a pull request to create may be a draft and may name up to ten reviewers", () => {
  assert.equal(pullMutation.safeParse(create).success, true);
  assert.equal(pullMutation.safeParse({ ...create, draft: true, reviewers: ["ann", "bob-2", "c_d"] }).success, true);
  assert.equal(pullMutation.safeParse({ ...create, reviewers: Array.from({ length: 10 }, (_, index) => "r" + index) }).success, true);
  assert.equal(pullMutation.safeParse({ ...create, reviewers: Array.from({ length: 11 }, (_, index) => "r" + index) }).success, false);
  assert.equal(pullMutation.safeParse({ ...create, reviewers: ["bad name"] }).success, false);
  assert.equal(pullMutation.safeParse({ ...create, reviewers: ["-x"] }).success, false);
  assert.equal(pullMutation.safeParse({ ...create, draft: "yes" }).success, false);
});

// ---- what each forge does with a draft at creation (requests are the ones the provider sends; nothing leaves the process)

type Sent = { method: string; path: string; body: any };
function forge(account: Account, routes: (call: Sent) => Response | undefined) {
  const sent: Sent[] = [];
  const send = (async (target: string | URL, init?: RequestInit) => {
    const url = new URL(String(target));
    const call = { method: init?.method ?? "GET", path: decodeURIComponent(url.pathname), body: init?.body ? JSON.parse(String(init.body)) : undefined };
    sent.push(call);
    return routes(call) ?? Response.json({ message: "not found" }, { status: 404 });
  }) as typeof fetch;
  return { api: provider(account, "fixture-token", send), sent };
}
const repoOf = (account: Account, path: string, id: string): Repo => ({ id, accountId: account.id, project: path.split("/")[0]!, name: path.split("/").pop()!, path, clone: account.origin + "/" + path + ".git", branch: "main", canPush: null });
const posts = (sent: Sent[]) => sent.filter(call => call.method === "POST");

test("GitHub creates a draft with the draft field and sends none for a ready pull request", async () => {
  const account: Account = { kind: "github", id: "gh", label: "GH", origin: "https://api.github.com", organization: "", username: "octo" };
  for (const draft of [true, false, undefined]) {
    const { api, sent } = forge(account, call => call.path === "/repos/o/r/branches/topic" ? Response.json({ commit: { sha: head } })
      : call.method === "POST" && call.path === "/repos/o/r/pulls" ? Response.json({ number: 3 }) : undefined);
    assert.deepEqual(await api.mutate(repoOf(account, "o/r", "1"), { ...create, ...(draft === undefined ? {} : { draft }) }), { number: 3, outcome: "completed" });
    const body = posts(sent)[0]!.body;
    assert.equal(body.draft, draft === true ? true : undefined, String(draft));
    assert.equal(body.title, "Add it");
  }
});

test("Gitea has no draft field at creation: a draft is the WIP: title prefix, as the forge's own pull request writes make it", async () => {
  const account: Account = { kind: "gitea", id: "gt", label: "GT", origin: "https://git.example.org", organization: "", username: "me" };
  const { api, sent } = forge(account, call => call.path === "/api/v1/repos/o/r/branches/topic" ? Response.json({ commit: { id: head } })
    : call.method === "POST" ? Response.json({ number: 4 }) : undefined);
  await api.mutate(repoOf(account, "o/r", "1"), { ...create, draft: true });
  await api.mutate(repoOf(account, "o/r", "1"), create);
  assert.deepEqual(posts(sent).map(call => [call.body.title, "draft" in call.body]), [["WIP: Add it", false], ["Add it", false]]);
});

test("GitLab makes a draft with the Draft: title prefix", async () => {
  const account: Account = { kind: "gitlab", id: "gl", label: "GL", origin: "https://gitlab.example.org", organization: "", username: "octo" };
  const { api, sent } = forge(account, call => call.path === "/api/v4/projects/42/repository/branches/topic" ? Response.json({ commit: { id: head } })
    : call.method === "POST" ? Response.json({ iid: 6 }) : undefined);
  await api.mutate(repoOf(account, "g/r", "42"), { ...create, draft: true });
  await api.mutate(repoOf(account, "g/r", "42"), create);
  assert.deepEqual(posts(sent).map(call => call.body.title), ["Draft: Add it", "Add it"]);
});

test("Azure DevOps creates a draft with isDraft in the creation request", async () => {
  const account: Account = { kind: "azure", id: "az", label: "AZ", origin: "https://dev.azure.com", organization: "example-org", username: "fixture" };
  const { api, sent } = forge(account, call => call.path.endsWith("/refs") ? Response.json({ value: [{ name: "refs/heads/topic", objectId: head }] })
    : call.method === "POST" ? Response.json({ pullRequestId: 8 }) : undefined);
  const repo = { ...repoOf(account, "Project/repo", "repo-guid"), project: "Project" };
  await api.mutate(repo, { ...create, draft: true });
  await api.mutate(repo, create);
  assert.deepEqual(posts(sent).map(call => call.body.isDraft), [true, undefined]);
});

test("every forge can open a draft and request reviewers at creation; Azure reviewers are identifiers", () => {
  for (const kind of ["github", "gitlab", "gitea", "azure"] as const) {
    assert.equal(createLimitation(kind, "draft"), null, kind);
    assert.equal(createLimitation(kind, "reviewers"), null, kind);
  }
  // Azure still cannot change the draft state of a pull request that exists.
  assert.match(pullLimitation("azure", "draft") ?? "", /does not change the draft state/);
  assert.equal(reviewerProblem("github", ["ann", "bob"]), null);
  assert.equal(reviewerProblem("azure", ["0b1f6c2e-1111-4222-8333-444455556666"]), null);
  assert.equal(reviewerProblem("azure", ["ann"]), "azure-id");
  assert.equal(reviewerProblem("gitea", []), null);
});

// ---- the service: preview, partial success, journal, once only

const giteaAccount = { kind: "gitea" as const, id: "acc-1", label: "Home", origin: "https://git.example.org", organization: "", username: "me" };
const copy = { id: "c1", hostId: "h1", root: "/work/notes", identity: "f".repeat(64) };
type Stand = ReturnType<typeof stand>;
function stand(handler: (call: Sent) => Response | undefined, account: Record<string, unknown> = giteaAccount) {
  const values: Record<string, unknown> = { accounts: JSON.stringify([account]), tokens: JSON.stringify({ [String(account.id)]: "fixture-token" }) };
  const kv = new Map<string, unknown>();
  const requests: Sent[] = [];
  const bb = {
    settings: { define: () => ({ get: async () => ({ ...values }), experimental_set: async () => ({ ...values }), onChange: () => {} }) },
    storage: { kv: { get: async (key: string) => kv.get(key), set: async (key: string, value: unknown) => { kv.set(key, structuredClone(value)); },
      delete: async (key: string) => { kv.delete(key); }, list: async (prefix = "") => [...kv.keys()].filter(key => key.startsWith(prefix)) } },
    sdk: { plugins: { list: async () => ({ plugins: [] }), callRpc: async () => { throw new Error("no vault"); } }, hosts: { list: async () => [] } },
    hosts: { experimental_client: () => ({ call: async () => ({ ok: true, value: { root: copy.root } }) }) },
    onDispose: () => {}, realtime: { publish: () => {} }, background: { service: () => {} },
  } as unknown as BbPluginApi;
  const service = remoteService(bb, async () => copy, async () => { throw new Error("unused"); }, async () => true);
  const fetcher: typeof fetch = async (target, init) => {
    const url = new URL(String(target));
    const call = { method: init?.method ?? "GET", path: decodeURIComponent(url.pathname), body: init?.body ? JSON.parse(String(init.body)) : undefined };
    requests.push(call);
    return handler(call) ?? Response.json({ message: "not found" }, { status: 404 });
  };
  return { service, requests, fetcher };
}
const giteaRoutes = (reviewers: Record<string, number> = {}) => (call: Sent): Response | undefined => {
  const root = "/api/v1/repos/me/notes";
  if (call.path === "/api/v1/user/repos") return Response.json([{ id: 1, name: "notes", full_name: "me/notes", clone_url: "https://git.example.org/me/notes.git", permissions: { push: true } }]);
  if (call.path === root + "/branches/topic") return Response.json({ commit: { id: head } });
  if (call.path === root + "/branches/main") return Response.json({ commit: { id: base } });
  if (call.method === "POST" && call.path === root + "/pulls") return Response.json({ number: 5 });
  if (call.path === root + "/pulls/5") return Response.json({ number: 5, title: "Add it", state: "open", head: { ref: "topic", sha: head, repo: { full_name: "me/notes" } }, base: { ref: "main", sha: base, repo: { full_name: "me/notes" } } });
  if (call.method === "POST" && call.path === root + "/pulls/5/requested_reviewers") {
    const status = reviewers[call.body.reviewers[0]];
    return status ? Response.json({ message: "no" }, { status }) : Response.json({});
  }
  return undefined;
};
async function prepared(s: Stand, action: Record<string, unknown>, t: { mock: { method: Function } }) {
  t.mock.method(globalThis, "fetch", s.fetcher);
  const listed = await s.service.repositories({ accountId: "acc-1", page: 1, refresh: true });
  assert.ok(listed.ok);
  const repoId = listed.ok ? listed.value.items[0]!.id : "";
  const result = await s.service.prepare({ accountId: "acc-1", repoId, action: { kind: "pull", action: { ...create, ...action } as never } });
  return { result, repoId };
}
const written = (s: Stand) => s.requests.filter(call => call.method !== "GET").map(call => call.method + " " + call.path.replace("/api/v1/repos/me/notes", ""));

test("the preview shows the draft and the reviewers, each on its own line", async t => {
  const s = stand(giteaRoutes());
  const { result } = await prepared(s, { draft: true, reviewers: ["ann", "bob"] }, t);
  assert.ok(result.ok);
  const lines = result.ok ? result.value.lines : [];
  assert.ok(lines.includes("Draft · yes"), lines.join("|"));
  assert.ok(lines.includes("Reviewers · ann, bob"), lines.join("|"));
  const plain = await prepared(stand(giteaRoutes()), {}, t);
  assert.ok(plain.result.ok && !plain.result.value.lines.some(line => line.startsWith("Draft") || line.startsWith("Reviewers")));
});

test("the pull request is created, then each reviewer is requested through the review request", async t => {
  const s = stand(giteaRoutes());
  const { result } = await prepared(s, { reviewers: ["ann", "bob"] }, t);
  assert.ok(result.ok);
  const outcome = await s.service.publish(result.ok ? result.value.id : "");
  assert.ok(outcome.ok);
  const value = outcome.ok ? outcome.value : undefined;
  assert.deepEqual([value?.status, value?.pullNumber, value?.code, value?.reviewers], ["completed", 5, undefined, { added: ["ann", "bob"], failed: [] }]);
  assert.deepEqual(written(s), ["POST /pulls", "POST /pulls/5/requested_reviewers", "POST /pulls/5/requested_reviewers"]);
  assert.deepEqual(s.requests.filter(call => call.path.endsWith("requested_reviewers")).map(call => call.body), [{ reviewers: ["ann"] }, { reviewers: ["bob"] }]);
});

test("a reviewer the forge refuses leaves the pull request created: a partial success, in the answer and in the journal", async t => {
  const s = stand(giteaRoutes({ bob: 422 }));
  const { result } = await prepared(s, { reviewers: ["ann", "bob", "cy"] }, t);
  assert.ok(result.ok);
  const id = result.ok ? result.value.id : "";
  const outcome = await s.service.publish(id);
  assert.ok(outcome.ok);
  const value = outcome.ok ? outcome.value : undefined;
  assert.deepEqual([value?.status, value?.pullNumber, value?.code], ["completed", 5, "OUTCOME_PARTIAL"]);
  assert.deepEqual(value?.reviewers, { added: ["ann", "cy"], failed: [{ name: "bob", code: "PROVIDER_REJECTED" }] });
  assert.ok(value?.summary.includes("Reviewer not added · bob · PROVIDER_REJECTED"), String(value?.summary));
  const journal = (await s.service.activity()).find(entry => entry.id === id);
  assert.deepEqual([journal?.status, journal?.pullNumber, journal?.code, journal?.reviewers?.failed], ["completed", 5, "OUTCOME_PARTIAL", [{ name: "bob", code: "PROVIDER_REJECTED" }]]);
});

test("a second publish of the same preview creates no second pull request and requests no reviewer again", async t => {
  const s = stand(giteaRoutes());
  const { result } = await prepared(s, { reviewers: ["ann"], draft: true }, t);
  assert.ok(result.ok);
  const id = result.ok ? result.value.id : "";
  assert.ok((await s.service.publish(id)).ok);
  const again = await s.service.publish(id);
  assert.deepEqual([again.ok, again.ok ? "" : again.code], [false, "PREVIEW_EXPIRED"]);
  assert.deepEqual(written(s), ["POST /pulls", "POST /pulls/5/requested_reviewers"]);
  assert.equal(s.requests.find(call => call.method === "POST" && call.path.endsWith("/pulls"))?.body.title, "WIP: Add it");
});

test("a pull request that failed to open requests no reviewer", async t => {
  const failing = (call: Sent) => call.method === "POST" && call.path.endsWith("/pulls") ? Response.json({}, { status: 422 }) : giteaRoutes()(call);
  const s = stand(failing);
  const { result } = await prepared(s, { reviewers: ["ann"] }, t);
  assert.ok(result.ok);
  const outcome = await s.service.publish(result.ok ? result.value.id : "");
  assert.deepEqual([outcome.ok && outcome.value.status, outcome.ok && outcome.value.code, outcome.ok && outcome.value.reviewers], ["failed", "PROVIDER_REJECTED", undefined]);
  assert.deepEqual(written(s), ["POST /pulls"]);
});

test("Azure reviewers that are not identifiers are refused before anything is created", async t => {
  const azure = { kind: "azure", id: "acc-1", label: "Work", origin: "https://dev.azure.com", organization: "example-org", username: "fixture" };
  const routes = (call: Sent) => call.path.endsWith("/_apis/git/repositories")
    ? Response.json({ value: [{ id: "repo-guid", name: "repo", project: { name: "Project" }, remoteUrl: "https://dev.azure.com/example-org/Project/_git/repo", defaultBranch: "refs/heads/main" }] }) : undefined;
  const s = stand(routes, azure);
  const { result } = await prepared(s, { reviewers: ["ann"] }, t);
  assert.deepEqual([result.ok, result.ok ? "" : result.code], [false, "INVALID_INPUT"]);
  assert.deepEqual(written(s), []);
});

// ---- a draft mark already typed is not doubled

test("a title that already carries a draft mark gets the forge's mark once", async () => {
  const gitea: Account = { kind: "gitea", id: "gt", label: "GT", origin: "https://git.example.org", organization: "", username: "me" };
  const gitlab: Account = { kind: "gitlab", id: "gl", label: "GL", origin: "https://gitlab.example.org", organization: "", username: "octo" };
  const titles = async (account: Account, route: string, id: string, branchBody: object, typed: string[]) => {
    const { api, sent } = forge(account, call => call.path === route ? Response.json(branchBody) : call.method === "POST" ? Response.json({ number: 4, iid: 4 }) : undefined);
    for (const title of typed) await api.mutate(repoOf(account, "o/r", id), { ...create, title, draft: true });
    return posts(sent).map(call => call.body.title);
  };
  assert.deepEqual(await titles(gitea, "/api/v1/repos/o/r/branches/topic", "1", { commit: { id: head } }, ["WIP: x", "[wip] x", "Draft: x", "[Draft]  WIP: x", "wip:x", "Wipe x"]),
    ["WIP: x", "WIP: x", "WIP: x", "WIP: x", "WIP: x", "WIP: Wipe x"]);
  assert.deepEqual(await titles(gitlab, "/api/v4/projects/42/repository/branches/topic", "42", { commit: { id: head } }, ["Draft: x", "[Draft] x", "(Draft) x", "WIP: x", "draft:x", "Drafts x"]),
    ["Draft: x", "Draft: x", "Draft: x", "Draft: x", "Draft: x", "Draft: Drafts x"]);
});

test("the preview shows the title as it will be sent, with the mark", async t => {
  const s = stand(giteaRoutes());
  const { result } = await prepared(s, { draft: true, title: "WIP: Add it" }, t);
  assert.ok(result.ok);
  const lines = result.ok ? result.value.lines : [];
  assert.ok(lines.includes("WIP: Add it") && !lines.includes("Add it") && !lines.some(line => line.startsWith("WIP: WIP")), lines.join("|"));
  const plain = await prepared(stand(giteaRoutes()), { draft: true }, t);
  assert.ok(plain.result.ok && plain.result.value.lines.includes("WIP: Add it"));
  const ready = await prepared(stand(giteaRoutes()), {}, t);
  assert.ok(ready.result.ok && ready.result.value.lines.includes("Add it"));
});

// ---- a pull request that has just been created may not show its head yet

const readOf = (sha: string) => ({ number: 5, title: "Add it", state: "open", head: { ref: "topic", sha, repo: { full_name: "me/notes" } }, base: { ref: "main", sha: base, repo: { full_name: "me/notes" } } });
async function createdWith(heads: (read: number) => string, t: { mock: { method: Function } }) {
  let reads = 0;
  const routes = (call: Sent) => {
    if (call.method === "GET" && call.path.endsWith("/pulls/5")) { reads++; return Response.json(readOf(heads(reads))); }
    return giteaRoutes()(call);
  };
  const s = stand(routes);
  const { result } = await prepared(s, { reviewers: ["ann"] }, t);
  assert.ok(result.ok);
  const outcome = await s.service.publish(result.ok ? result.value.id : "");
  assert.ok(outcome.ok);
  return { value: outcome.ok ? outcome.value : undefined, reads: () => reads, s };
}

test("an empty head right after creation is read again, up to three times, before the reviewer is requested", async t => {
  const done = await createdWith(read => read <= 2 ? "" : head, t);
  assert.deepEqual([done.value?.status, done.value?.code, done.value?.reviewers], ["completed", undefined, { added: ["ann"], failed: [] }]);
  assert.equal(done.reads(), 4);
});

test("a head that stays empty leaves the pull request created and names the reviewer that was not added", async t => {
  const done = await createdWith(() => "", t);
  assert.deepEqual([done.value?.status, done.value?.pullNumber, done.value?.code, done.value?.reviewers], ["completed", 5, "OUTCOME_PARTIAL", { added: [], failed: [{ name: "ann", code: "STALE_HEAD" }] }]);
  assert.equal(done.reads(), 5);
  assert.equal(written(done.s).includes("POST /pulls/5/requested_reviewers"), false);
});

test("a head that differs is not waited for", async t => {
  const done = await createdWith(() => "c".repeat(40), t);
  assert.deepEqual([done.value?.code, done.value?.reviewers?.failed[0]?.code], ["OUTCOME_PARTIAL", "STALE_HEAD"]);
  assert.equal(done.reads(), 2);
});
