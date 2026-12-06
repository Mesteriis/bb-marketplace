import assert from "node:assert/strict";
import { test } from "node:test";
import { inboxService, peopleRound } from "../src/adapters/bb/inbox-service.ts";
import { alertHeadline, diffPeople, type PeopleState } from "../src/core/pulls/watch.ts";
import type { InboxTab, PullInbox } from "../src/core/pulls/inbox.ts";
import type { Pr } from "../src/core/pulls/model.ts";
import type { Account } from "../src/core/providers.ts";

const pr = (id: string, over: Partial<Pr> = {}): Pr => ({id, number: Number(id.replace(/\D/g, "")) || 1, title: "Title " + id, url: "https://example.invalid/" + id, repo: "o/r", author: "a",
  baseRefName: "main", headRefName: "f", onDefaultBranch: true, stackedOn: null, isDraft: false, createdAt: "2026-12-01T00:00:00Z", updatedAt: "", mergedAt: null, closedAt: null,
  additions: null, deletions: null, ci: "none", failingChecks: [], unresolvedThreads: 0, notes: [], reviewDecision: null, conflicts: false, blockers: [], myReview: null, ...over});
const NOW = "2026-12-06T10:00:00Z";

test("the first round and a kind never read before only record a baseline; later arrivals alert once each", () => {
  const first = diffPeople(null, {review_requested: [pr("a1")], assigned: [pr("b1")]}, NOW);
  assert.deepEqual(first.alerts, []);
  assert.deepEqual(first.next, {review_requested: {ids: ["a1"], gone: {}}, assigned: {ids: ["b1"], gone: {}}});
  // a kind that was not in the baseline (merged) is a baseline too, whatever it holds
  const second = diffPeople(first.next, {review_requested: [pr("a1"), pr("a2")], assigned: [pr("b1")], merged: [pr("m1", {mergedAt: "2026-12-05T00:00:00Z"})]}, NOW);
  assert.deepEqual(second.alerts.map(alert => [alert.kind, alert.id, alert.repo, alert.number, alert.detail]), [["review_requested", "a2:review_requested:0", "o/r", 2, "Title a2"]]);
  const third = diffPeople(second.next, {review_requested: [pr("a1"), pr("a2")], assigned: [pr("b1"), pr("b2")], merged: [pr("m1"), pr("m2", {mergedAt: "2026-12-06T09:00:00Z"})],
    closed: [pr("c1")]}, NOW);
  assert.deepEqual(third.alerts.map(alert => alert.kind + ":" + alert.number), ["assigned:2", "merged:2"]);
  // nothing changed: silence
  assert.deepEqual(diffPeople(third.next, {review_requested: [pr("a1"), pr("a2")], assigned: [pr("b1"), pr("b2")], merged: [pr("m1"), pr("m2")], closed: [pr("c1")]}, NOW).alerts, []);
});

test("a pull request that left the review list and came back alerts again; a kind that was not read keeps its state", () => {
  const state: PeopleState = {review_requested: {ids: ["a1"], gone: {}}, assigned: {ids: ["b1"], gone: {}}};
  const gone = diffPeople(state, {review_requested: []}, NOW);
  assert.deepEqual(gone.next, {review_requested: {ids: [], gone: {a1: 1}}, assigned: {ids: ["b1"], gone: {}}});
  const back = diffPeople(gone.next, {review_requested: [pr("a1")]}, NOW);
  assert.deepEqual(back.alerts.map(alert => [alert.kind, alert.id]), [["review_requested", "a1:review_requested:1"]]);
  // and again after a second absence: a third id
  const again = diffPeople(diffPeople(back.next, {review_requested: []}, NOW).next, {review_requested: [pr("a1")]}, NOW);
  assert.deepEqual(again.alerts.map(alert => alert.id), ["a1:review_requested:2"]);
  // an older state that was a bare list is still read
  assert.deepEqual(diffPeople({review_requested: ["a1"]}, {review_requested: [pr("a1"), pr("a2")]}, NOW).alerts.map(alert => alert.id), ["a2:review_requested:0"]);
  // the failing assigned list is neither forgotten nor alerted when it answers again
  assert.deepEqual(diffPeople(back.next, {assigned: [pr("b1")]}, NOW).alerts, []);
});

test("headlines come from the dictionary in the reader's language; repository and title are shown without control and direction characters", () => {
  const alert = {kind: "merged" as const, repo: "o/r", number: 7, headline: "stored"};
  assert.equal(alertHeadline(alert, "en"), "Merged · o/r#7");
  assert.equal(alertHeadline(alert, "ru"), "Слито · o/r#7");
  assert.equal(alertHeadline({...alert, kind: "review_requested"}, "ru"), "Запрошено ревью · o/r#7");
  assert.equal(alertHeadline({...alert, kind: "assigned"}, "en"), "Assigned to you · o/r#7");
  assert.equal(alertHeadline({...alert, kind: "closed"}, "en"), "Closed · o/r#7");
  assert.equal(alertHeadline({...alert, kind: "ci"}, "ru"), "stored");
  assert.equal(alertHeadline({...alert, repo: "o/\u202Er\n"}, "en"), "Merged · o/U+202ErU+000A#7");
  const {alerts} = diffPeople({review_requested: {ids: [], gone: {}}}, {review_requested: [pr("a1", {title: "fix\u202E\u0000 it " + "x".repeat(500)})]}, NOW);
  assert.equal(alerts[0]!.detail.startsWith("fixU+202EU+0000 it x"), true);
  assert.ok(alerts[0]!.detail.length <= 200);
});

const account = (id: string, kind: Account["kind"] = "github", username = id): Account => ({kind, id, label: id, origin: "https://example.invalid", organization: "", username});
function store() {
  const data = new Map<string, unknown>();
  return {data, kv: {get: async <T>(key: string) => data.get(key) as T | undefined, set: async (key: string, value: unknown) => { data.set(key, structuredClone(value)); },
    delete: async (key: string) => { data.delete(key); }}, keys: async () => [...data.keys()]};
}
function rig(accounts: Account[], lists: Record<string, Partial<Record<InboxTab, Pr[] | Error>>>) {
  const s = store();
  const reads: string[] = [];
  const deps = {accounts: async () => accounts, credential: async (id: string) => ({account: accounts.find(item => item.id === id)!, token: "t"}), kv: s.kv, keys: s.keys, now: () => NOW,
    inbox: (found: Account): PullInbox => ({watch: async () => null, list: async tab => {
      reads.push(found.id + ":" + tab);
      const rows = lists[found.id]?.[tab] ?? [];
      if (rows instanceof Error) throw rows;
      return {items: found.kind === "azure" && tab === "assigned" ? [] : rows, counts: {}, notice: null};
    }})};
  return {deps, data: s.data, reads, lists};
}

test("every forge alerts from its own lists after a baseline, once, and a kind a forge cannot list never alerts", async () => {
  const accounts = [account("gh", "github"), account("gl", "gitlab"), account("gt", "gitea"), account("az", "azure")];
  const r = rig(accounts, {});
  assert.deepEqual(await peopleRound(r.deps, true), []);
  for (const id of ["gh", "gl", "gt", "az"]) r.lists[id] = {review: [pr(id + "1")], assigned: [pr(id + "2")], merged: [pr(id + "3", {mergedAt: "2026-12-06T00:00:00Z"})], closed: [pr(id + "4", {closedAt: "2026-12-06T00:00:00Z"})]};
  const alerts = await peopleRound(r.deps, true);
  assert.deepEqual(alerts.map(alert => alert.accountId + ":" + alert.kind).sort(), [
    "az:closed", "az:merged", "az:review_requested",
    "gh:assigned", "gh:closed", "gh:merged", "gh:review_requested",
    "gl:assigned", "gl:closed", "gl:merged", "gl:review_requested",
    "gt:assigned", "gt:closed", "gt:merged", "gt:review_requested"]);
  assert.deepEqual(await peopleRound(r.deps, true), []);
  // exactly one list read per kind and account per round: no other request
  r.reads.length = 0;
  await peopleRound(r.deps, true);
  assert.deepEqual(r.reads.slice().sort(), accounts.flatMap(a => ["review", "assigned", "merged", "closed"].map(tab => a.id + ":" + tab)).sort());
});

test("a failing list neither alerts nor forgets, a failing account does not stop the others, another login starts a new baseline", async () => {
  const accounts = [account("a"), account("b")];
  const r = rig(accounts, {a: {review: [pr("a1")]}, b: {review: [pr("b1")]}});
  await peopleRound(r.deps, true);
  r.lists.a = {review: new Error("PROVIDER_UNAVAILABLE")};
  r.lists.b = {review: [pr("b1"), pr("b2")]};
  assert.deepEqual((await peopleRound(r.deps, true)).map(alert => alert.id.split(":")[0]), ["b2"]);
  r.lists.a = {review: [pr("a1")]};
  assert.deepEqual(await peopleRound(r.deps, true), []);
  // the account now belongs to another user: baseline again, silence
  const swapped = rig([account("a", "github", "someone-else")], {a: {review: [pr("zz")]}});
  swapped.data.set("inbox-people/a", r.data.get("inbox-people/a"));
  assert.deepEqual(await peopleRound(swapped.deps, true), []);
  const state = swapped.data.get("inbox-people/a") as {user: string; state: PeopleState};
  assert.deepEqual([state.user, state.state.review_requested], ["someone-else", {ids: ["zz"], gone: {}}]);
  // a whole account failing
  const broken = rig(accounts, {});
  broken.deps.credential = async (id: string) => { if (id === "a") throw new Error("CREDENTIAL"); return {account: account(id), token: "t"}; };
  await peopleRound(broken.deps, true);
  assert.deepEqual([...broken.data.keys()], ["inbox-people/b"]);
});

test("switched off, nothing is read and the baselines are forgotten; a removed account loses its baseline", async () => {
  const r = rig([account("a"), account("b")], {a: {review: [pr("a1")]}});
  await peopleRound(r.deps, true);
  assert.deepEqual([...r.data.keys()].sort(), ["inbox-people/a", "inbox-people/b"]);
  r.reads.length = 0;
  assert.deepEqual(await peopleRound({...r.deps, accounts: async () => [account("a")]}, true), []);
  assert.deepEqual([...r.data.keys()], ["inbox-people/a"]);
  assert.deepEqual(await peopleRound(r.deps, false), []);
  assert.deepEqual([...r.data.keys()], []);
  assert.equal(r.reads.filter(read => read.startsWith("a:")).length, 4);
  // switched on again: a baseline, not a flood
  r.lists.a = {review: [pr("a1"), pr("a2")]};
  assert.deepEqual(await peopleRound(r.deps, true), []);
});

test("the inbox tabs still list every account as before", async () => {
  const accounts = [account("a")];
  const r = rig(accounts, {a: {review: [pr("a1")]}});
  const service = inboxService({accounts: async () => accounts, credential: r.deps.credential, inbox: r.deps.inbox});
  assert.equal((await service.list("review")).groups[0]!.items.length, 1);
});

test("a round: a pull request that left the review list and came back is announced again, exactly once, while the old alert is still in the list", async () => {
  const {inboxRound} = await import("../src/adapters/bb/inbox-round.ts");
  const r = rig([account("a")], {a: {}});
  const kv = {...r.deps.kv, list: async (prefix: string) => [...r.data.keys()].filter(key => key.startsWith(prefix))};
  const added: string[][] = [];
  const settings = {get: async () => ({inboxNotifyCi: false, inboxNotifyComments: false, inboxIgnore: "", inboxNotifyPeople: true})};
  const round = () => inboxRound({deps: r.deps, kv, settings, now: () => NOW, max: 50, added: async list => { added.push(list.map(alert => alert.id)); }});
  const stored = async () => (r.data.get("inbox-alerts") as {id: string}[] | undefined)?.map(alert => alert.id) ?? [];
  await round();                                              // baseline
  r.lists.a = {review: [pr("a1")]};
  await round();                                              // asked to review
  assert.deepEqual(added, [["a1:review_requested:0"]]);
  await round();                                              // still listed: silence
  r.lists.a = {review: []};
  await round();                                              // dropped off the list
  r.lists.a = {review: [pr("a1")]};
  await round();                                              // asked again
  await round();                                              // and not a third time
  assert.deepEqual(added, [["a1:review_requested:0"], ["a1:review_requested:1"]]);
  assert.deepEqual(await stored(), ["a1:review_requested:1", "a1:review_requested:0"]);
  // the same id is never added twice
  r.data.set("inbox-people/a", {user: "a", state: {review_requested: {ids: [], gone: {}}}});
  await round();
  assert.equal(added.length, 2);
});

test("a forge with a cheap people read is read with it, not with four list reads; a failing tab keeps its state", async () => {
  const accounts = [account("gt", "gitea")];
  const r = rig(accounts, {});
  let calls = 0, listed = 0;
  let answer: Awaited<ReturnType<NonNullable<PullInbox["people"]>>> = {review: [pr("g1")], assigned: [], merged: [], closed: []};
  r.deps.inbox = () => ({watch: async () => null, list: async () => { listed++; throw new Error("unused"); }, people: async () => { calls++; return answer; }});
  await peopleRound(r.deps, true);
  answer = {review: [pr("g1"), pr("g2")], merged: [pr("g3", {mergedAt: "2026-12-06T00:00:00Z"})]};
  assert.deepEqual((await peopleRound(r.deps, true)).map(alert => alert.kind + ":" + alert.number), ["review_requested:2", "merged:3"]);
  assert.deepEqual([calls, listed], [2, 0]);
});
