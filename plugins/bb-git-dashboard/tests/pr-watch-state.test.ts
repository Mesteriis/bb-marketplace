import assert from "node:assert/strict";
import { test } from "node:test";
import type { PrDetail } from "../src/core/pulls/detail.ts";
import { baseline, failed, observe, watchReadOf, type WatchRead, type WatchRef } from "../src/core/pr-watch.ts";

const ref: WatchRef = {forge: "gitea", accountId: "acc", repo: "o/r", number: 7};
const HEAD = "a".repeat(40);
const T0 = 1_000_000;
const check = (name: string, state: WatchRead["checks"]["checks"][number]["state"]) => ({id: name, name, state, url: null});
const act = (id: string, author: string, line = `“${author}” commented: “${id}”`) => ({id, line, author});
const read = (over: Partial<WatchRead> = {}): WatchRead => ({url: "https://forge.example/pr", title: "T", state: "open", baseRefName: "main", mergeState: "clean",
  checks: {head: HEAD, checks: []}, activity: [], self: ["me"], partial: false, windowFull: null, pausedUntil: null, ...over});
const detailOf = (over: Partial<PrDetail> = {}) => ({forge: "github", id: "PR_1", headSha: HEAD, viewer: "me", number: 7, title: "T", url: "https://forge.example/pr", state: "OPEN",
  body: "", baseRefName: "main", headRefName: "f", conflicts: false, timeline: [], threads: [], checks: [], ...over}) as unknown as PrDetail;

test("an unknown merge state is no change: clean, unknown, clean has no news", () => {
  let record = baseline("t", "w", ref, read(), T0);
  record = observe(record, read({mergeState: "unknown"}), T0 + 1);
  assert.equal(record.mergeState, "clean");
  record = observe(record, read({mergeState: "clean"}), T0 + 2);
  assert.deepEqual(record.pending, []);
});

test("conflict, unknown, conflict is one piece of news about the conflict", () => {
  let record = baseline("t", "w", ref, read(), T0);
  for (const [index, mergeState] of (["conflict", "unknown", "conflict", "unknown", "unknown", "conflict"] as const).entries())
    record = observe(record, read({mergeState}), T0 + index + 1);
  assert.deepEqual(record.pending, ["The branch conflicts with “main”."]);
  assert.equal(record.mergeState, "conflict");
});

test("a pull request first read while its merge state is unknown hears the conflict when it becomes known", () => {
  let record = baseline("t", "w", ref, read({mergeState: "unknown"}), T0);
  assert.equal(record.mergeState, "unknown");
  record = observe(record, read({mergeState: "conflict"}), T0 + 1);
  assert.deepEqual(record.pending, ["The branch conflicts with “main”."]);
});

test("the read says unknown when the forge is still working the merge state out", () => {
  assert.equal(watchReadOf(detailOf({mergeUnknown: true}), []).mergeState, "unknown");
  assert.equal(watchReadOf(detailOf({mergeUnknown: true, conflicts: true}), []).mergeState, "conflict");
  assert.equal(watchReadOf(detailOf({}), []).mergeState, "clean");
});

test("full, partial, full does not repeat what was heard, nor a failed check", () => {
  const full = read({checks: {head: HEAD, checks: [check("lint", "failure")]}, activity: [act("c:1", "ann"), act("c:2", "bob"), act("c:3", "cy")]});
  let record = baseline("t", "w", ref, read(), T0);
  record = observe(record, full, T0 + 1);
  assert.equal(record.pending.filter(line => line.startsWith("“")).length, 3);
  record = {...record, pending: []};
  record = observe(record, read({partial: true}), T0 + 2);
  assert.deepEqual(record.pending, []);
  assert.deepEqual([...record.seen].sort(), ["c:1", "c:2", "c:3"]);
  assert.deepEqual(record.failedChecks, ["lint"]);
  record = observe(record, full, T0 + 3);
  assert.deepEqual(record.pending, []);
});

test("a partial read keeps the checks it knew and still reports what it did read", () => {
  let record = baseline("t", "w", ref, read({checks: {head: HEAD, checks: [check("lint", "success")]}}), T0);
  record = observe(record, read({partial: true, checks: {head: HEAD, checks: []}, activity: [act("c:9", "dee")]}), T0 + 1);
  assert.deepEqual(record.checks.checks.map(item => item.id), ["lint"]);
  assert.deepEqual(record.pending, ["“dee” commented: “c:9”"]);
});

test("a full read still replaces what was seen: a deleted comment is forgotten", () => {
  let record = baseline("t", "w", ref, read({activity: [act("c:1", "ann"), act("c:2", "bob")]}), T0);
  record = observe(record, read({activity: [act("c:1", "ann")]}), T0 + 1);
  assert.deepEqual(record.seen, ["c:1"]);
});

test("a read that could not tell who the viewer is does not turn their own comments into news", () => {
  // The first read knew the viewer's display name; the next failed to read it and knows only the account's user name.
  let record = baseline("t", "w", ref, read({self: ["acct", "Me Display"], activity: [act("c:1", "ann")]}), T0);
  assert.deepEqual(record.self, ["acct", "Me Display"]);
  record = observe(record, read({self: ["acct"], partial: true, activity: [act("c:1", "ann"), act("c:2", "Me Display", "“Me Display” commented: “mine”")]}), T0 + 1);
  assert.deepEqual(record.pending, []);
  assert.deepEqual(record.self, ["acct", "Me Display"]);
});

test("the read carries who the viewer is, and that it is partial when a part could not be read", () => {
  const got = watchReadOf(detailOf({viewer: "Me", notices: ["Comments could not be read (PROVIDER_UNAVAILABLE)."]}), ["acct"]);
  assert.deepEqual(got.self, ["Me", "acct"]);
  assert.equal(got.partial, true);
  assert.equal(watchReadOf(detailOf({viewer: "", notices: []}), ["acct"]).partial, false);
  assert.deepEqual(watchReadOf(detailOf({viewer: ""}), ["acct"]).self, ["acct"]);
});

test("a full comment window is said once, as one line", () => {
  let record = baseline("t", "w", ref, read(), T0);
  record = observe(record, read({windowFull: 100}), T0 + 1);
  assert.deepEqual(record.pending, ["Not all comments were read (the window is 100); open the pull request."]);
  record = observe({...record, pending: []}, read({windowFull: 100}), T0 + 2);
  assert.deepEqual(record.pending, []);
  assert.equal(watchReadOf(detailOf({windowFull: 50}), []).windowFull, 50);
  assert.equal(watchReadOf(detailOf({}), []).windowFull, null);
});

test("an unavailable forge for an hour says so once, and the count starts again after a good read", () => {
  const away = {ok: false, reason: "away", message: "PROVIDER_UNAVAILABLE"} as const;
  let record = baseline("t", "w", ref, read(), T0);
  const minute = 60_000;
  for (let step = 1; step <= 11; step++) record = failed(record, away, T0 + step * 5 * minute);
  assert.deepEqual(record.pending, []);
  record = failed(record, away, T0 + 60 * minute);
  assert.deepEqual(record.pending, ["The forge has been unavailable for 60 minutes; the watch continues."]);
  for (let step = 13; step <= 20; step++) record = failed(record, away, T0 + step * 5 * minute);
  assert.equal(record.pending.length, 1);
  record = observe({...record, pending: []}, read(), T0 + 120 * minute);
  assert.equal(record.awaySince, null);
  record = failed(record, away, T0 + 125 * minute);
  for (let step = 26; step <= 38; step++) record = failed(record, {ok: false, reason: "rate-limited", message: "PROVIDER_RATE_LIMITED"}, T0 + step * 5 * minute);
  assert.equal(record.pending.length, 1);
  assert.match(record.pending[0]!, /unavailable for 6\d minutes/);
});

test("failed, a partial read with the check pending, failed again is news twice: the check failed and all checks finished", () => {
  const fail = read({checks: {head: HEAD, checks: [check("lint", "failure")]}});
  let record = baseline("t", "w", ref, read(), T0);
  record = observe(record, fail, T0 + 1);
  assert.equal(record.pending.filter(line => line.startsWith("Check failed")).length, 1);
  record = {...record, pending: []};
  record = observe(record, read({partial: true, checks: {head: HEAD, checks: [check("lint", "pending")]}}), T0 + 2);
  assert.deepEqual(record.failedChecks, [], "a check that runs again is not remembered as heard");
  record = observe(record, fail, T0 + 3);
  assert.equal(record.pending.filter(line => line.startsWith("Check failed")).length, 1);
  assert.equal(record.pending.filter(line => line.startsWith("All checks finished")).length, 1);
});

test("a partial read that leaves a failed check out still remembers it", () => {
  let record = baseline("t", "w", ref, read(), T0);
  record = observe(record, read({checks: {head: HEAD, checks: [check("lint", "failure")]}}), T0 + 1);
  record = observe(record, read({partial: true, checks: {head: HEAD, checks: [check("build", "success")]}}), T0 + 2);
  assert.deepEqual(record.failedChecks, ["lint"]);
});
