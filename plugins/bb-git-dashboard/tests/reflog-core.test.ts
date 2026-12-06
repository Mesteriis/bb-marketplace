import { test } from "node:test";
import assert from "node:assert/strict";
import { classify, parseLogLine, reflogRows, type RawEntry } from "../src/core/reflog.ts";

const h = (n: number) => String(n).repeat(40).slice(0, 40);
const zero = "0".repeat(40);
const entry = (old: number | null, hash: number, message: string, time = 1000): RawEntry => ({old: old === null ? null : h(old), hash: h(hash), time, message});
const ctx = (over: Partial<Parameters<typeof reflogRows>[1]> = {}) => ({head: h(9), branch: "main", sequence: false, dirty: false, ...over});

test("parses a raw log line and ignores the committer", () => {
  const line = h(1) + " " + h(2) + " Some One <x@example.invalid> 1796488301 +0100\tcommit: add file";
  assert.deepEqual(parseLogLine(line), {old: h(1), hash: h(2), time: 1796488301, message: "commit: add file"});
  assert.equal(parseLogLine(zero + " " + h(2) + " A <a@example.invalid> 5 +0000\tclone: from x")?.old, null);
  assert.equal(parseLogLine("garbage"), null);
  assert.equal(parseLogLine(h(1) + " " + h(2) + " A <a@example.invalid> notatime +0000\tx"), null);
});

test("classifies reflog messages without depending on the language", () => {
  const kinds: [string, string][] = [
    ["commit (initial): first", "commit-initial"], ["commit (amend): again", "amend"], ["commit (amend) (BB Git Dashboard)", "amend"],
    ["commit (merge): Merge branch x", "merge"], ["commit (cherry-pick): pick", "cherry-pick"], ["commit: plain", "commit"],
    ["commit (BB Git Dashboard)", "commit"], ["reset: moving to HEAD~1", "reset"], ["checkout: moving from main to topic", "switch"],
    ["merge topic: Fast-forward", "merge"], ["rebase (start): checkout main", "rebase"], ["rebase (finish): returning to refs/heads/x", "rebase"],
    ["rebase -i (pick): x", "rebase"], ["pull: Fast-forward", "pull"], ["pull --rebase (finish): returning to refs/heads/x", "pull"],
    ["cherry-pick: msg", "cherry-pick"], ["revert: Revert x", "revert"], ["clone: from /somewhere", "clone"],
    ["branch: Created from HEAD", "branch"], ["something odd", "other"], ["", "other"],
  ];
  for (const [message, kind] of kinds) assert.equal(classify(message).kind, kind, message);
  assert.deepEqual(classify("checkout: moving from main to topic"), {kind: "switch", from: "main", to: "topic"});
  assert.equal(classify("rebase (finish): returning to refs/heads/x").part, "finish");
  assert.equal(classify("rebase (start): checkout main").part, "start");
  assert.equal(classify("rebase (pick): x").part, "step");
  assert.equal(classify("pull --rebase (start): checkout main").part, "start");
  assert.equal(classify("rebase (abort): returning to refs/heads/x").part, "abort");
});

test("the latest commit is undoable with a soft reset to its previous head", () => {
  const rows = reflogRows([entry(1, 9, "commit: second"), entry(null, 1, "commit (initial): first")], ctx(), 0, 100);
  assert.equal(rows.rows[0]!.selector, "HEAD@{0}");
  assert.deepEqual({undoable: rows.rows[0]!.undoable, how: rows.rows[0]!.how, target: rows.rows[0]!.target}, {undoable: true, how: "soft", target: h(1)});
  assert.deepEqual({undoable: rows.rows[1]!.undoable, reason: rows.rows[1]!.reason}, {undoable: false, reason: "first-commit"});
  assert.equal(rows.more, false);
  const under = reflogRows([entry(1, 9, "commit: third"), entry(0, 1, "commit: second")], ctx(), 0, 10).rows[1]!;
  assert.deepEqual({undoable: under.undoable, reason: under.reason}, {undoable: false, reason: "not-latest"});
});

test("the first commit has nothing before it", () => {
  const rows = reflogRows([entry(null, 9, "commit (initial): first")], ctx(), 0, 100);
  assert.deepEqual({undoable: rows.rows[0]!.undoable, reason: rows.rows[0]!.reason}, {undoable: false, reason: "first-commit"});
});

test("an amend goes back to the commit it replaced, and a reset or merge with --keep", () => {
  const amend = reflogRows([entry(1, 9, "commit (amend): x")], ctx(), 0, 10).rows[0]!;
  assert.deepEqual({how: amend.how, target: amend.target}, {how: "soft", target: h(1)});
  const reset = reflogRows([entry(1, 9, "reset: moving to abc")], ctx(), 0, 10).rows[0]!;
  assert.deepEqual({how: reset.how, target: reset.target, note: reset.note}, {how: "keep", target: h(1), note: "reset-may-have-lost-work"});
  const merge = reflogRows([entry(1, 9, "merge topic: Fast-forward")], ctx(), 0, 10).rows[0]!;
  assert.deepEqual({how: merge.how, target: merge.target, note: merge.note}, {how: "keep", target: h(1), note: undefined});
});

test("a switch goes back only on a clean copy, and only while it is still where the switch left it", () => {
  const log = [entry(1, 9, "checkout: moving from topic to main")];
  const clean = reflogRows(log, ctx(), 0, 10).rows[0]!;
  assert.deepEqual({how: clean.how, switchTo: clean.switchTo}, {how: "switch", switchTo: "topic"});
  assert.equal(reflogRows(log, ctx({dirty: true}), 0, 10).rows[0]!.reason, "dirty");
  assert.equal(reflogRows(log, ctx({branch: "other"}), 0, 10).rows[0]!.reason, "not-current");
  // The switch between branches on the same commit moves nothing, but it is a real switch.
  const same = reflogRows([entry(9, 9, "checkout: moving from topic to main")], ctx(), 0, 10).rows[0]!;
  assert.equal(same.undoable, true);
  assert.equal(reflogRows([entry(9, 9, "checkout: moving from main to main")], ctx(), 0, 10).rows[0]!.reason, "no-change");
});

test("entries that moved nothing above an entry do not hide it", () => {
  const rows = reflogRows([entry(9, 9, "checkout: moving from main to main"), entry(1, 9, "commit: x")], ctx(), 0, 10).rows;
  assert.deepEqual({u: rows[0]!.undoable, r: rows[0]!.reason}, {u: false, r: "no-change"});
  assert.deepEqual({u: rows[1]!.undoable, how: rows[1]!.how, target: rows[1]!.target}, {u: true, how: "soft", target: h(1)});
});

test("a finished rebase is undone as a whole, from its start; its steps are not offered", () => {
  const log = [
    entry(5, 5, "rebase (finish): returning to refs/heads/x"),
    entry(4, 5, "rebase (pick): two"), entry(3, 4, "rebase (pick): one"), entry(2, 3, "rebase (start): checkout main"),
    entry(1, 2, "commit: before"),
  ];
  const rows = reflogRows(log, ctx({head: h(5)}), 0, 10).rows;
  assert.deepEqual({undoable: rows[0]!.undoable, how: rows[0]!.how, target: rows[0]!.target}, {undoable: true, how: "keep", target: h(2)});
  for (const index of [1, 2, 3]) assert.deepEqual({u: rows[index]!.undoable, r: rows[index]!.reason}, {u: false, r: "rebase-step"});
  const lone = reflogRows([entry(5, 5, "rebase (finish): returning to refs/heads/x"), entry(4, 5, "rebase (pick): two")], ctx({head: h(5)}), 0, 10).rows[0]!;
  assert.deepEqual({u: lone.undoable, r: lone.reason}, {u: false, r: "rebase-incomplete"});
});

test("clone, branch creation and unknown entries cannot be undone, with the reason", () => {
  const rows = reflogRows([entry(null, 9, "clone: from somewhere")], ctx(), 0, 10).rows;
  assert.deepEqual({u: rows[0]!.undoable, r: rows[0]!.reason}, {u: false, r: "not-reversible"});
  assert.equal(reflogRows([entry(1, 9, "branch: Created from HEAD")], ctx(), 0, 10).rows[0]!.reason, "not-reversible");
  assert.equal(reflogRows([entry(1, 9, "weird")], ctx(), 0, 10).rows[0]!.reason, "unknown");
});

test("nothing is undoable while an operation is in progress, or when the head moved since", () => {
  const log = [entry(1, 9, "commit: x")];
  assert.equal(reflogRows(log, ctx({sequence: true}), 0, 10).rows[0]!.reason, "sequence");
  assert.equal(reflogRows(log, ctx({head: h(7)}), 0, 10).rows[0]!.reason, "not-current");
  assert.equal(reflogRows(log, ctx({head: null}), 0, 10).rows[0]!.reason, "not-current");
});

test("pages by offset and limit and says whether more follow", () => {
  const log = Array.from({length: 7}, (_, index) => entry(index + 1, index + 2, "commit: n" + index, 100 - index));
  const first = reflogRows(log, ctx(), 0, 3);
  assert.deepEqual(first.rows.map(row => row.selector), ["HEAD@{0}", "HEAD@{1}", "HEAD@{2}"]);
  assert.equal(first.more, true);
  const last = reflogRows(log, ctx(), 6, 3);
  assert.deepEqual(last.rows.map(row => row.selector), ["HEAD@{6}"]);
  assert.equal(last.more, false);
  assert.equal(reflogRows(log, ctx(), 50, 3).rows.length, 0);
});

test("the message is untrusted: control and direction characters show as code points, and it is cut", () => {
  const rows = reflogRows([entry(1, 9, "commit: a\u202eb\u0007c`d\"e" + "x".repeat(400))], ctx(), 0, 10).rows;
  assert.ok(rows[0]!.subject.startsWith("commit: aU+202EbU+0007cde"));
  assert.ok([...rows[0]!.subject].length <= 200);
  assert.ok(rows[0]!.subject.endsWith("…"));
  assert.equal(/[\u202e\u0007`"]/.test(rows[0]!.subject), false);
});

test("an entry has an id that names it, and the time as ISO", () => {
  const row = reflogRows([entry(1, 9, "commit: x", 86400)], ctx(), 0, 10).rows[0]!;
  assert.equal(row.id, "86400:" + h(9) + ":" + h(1));
  assert.equal(row.time, "1970-01-02T00:00:00.000Z");
  assert.equal(row.hash, h(9));
  assert.equal(row.previous, h(1));
});
