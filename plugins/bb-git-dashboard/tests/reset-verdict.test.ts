import { test } from "node:test";
import assert from "node:assert/strict";
import { resetVerdict, type ResetPreview } from "../src/core/reset-preview.ts";

const h = "a".repeat(40);
const preview = (over: Partial<ResetPreview> = {}): ResetPreview => ({
  mode: "soft", head: h, target: "b".repeat(40), targetSubject: "Second", upstream: null, branch: "topic", protectedBranch: false, unchanged: false,
  dropped: {count: 0, commits: []}, published: 0, gained: 0, affected: {kind: "unstaged", paths: [], omitted: 0}, inTheWay: {paths: [], omitted: 0}, state: "c".repeat(64), ...over,
});

test("a plain soft reset can be confirmed with no warning", () => {
  assert.deepEqual(resetVerdict(preview()), {confirmable: true, refusal: null, warnings: [], needsAcknowledge: false});
});

test("a reset to the commit the branch is on does nothing in soft mode and is refused there; hard still clears changes", () => {
  assert.deepEqual(resetVerdict(preview({unchanged: true})).refusal, "nothing-to-do");
  const hard = resetVerdict(preview({unchanged: true, mode: "hard", affected: {kind: "lost", paths: ["a.txt"], omitted: 0}}));
  assert.equal(hard.refusal, null);
  assert.equal(hard.confirmable, true);
});

test("files in the way refuse the reset", () => {
  const verdict = resetVerdict(preview({mode: "hard", inTheWay: {paths: ["x"], omitted: 0}}));
  assert.deepEqual({refusal: verdict.refusal, confirmable: verdict.confirmable}, {refusal: "in-the-way", confirmable: false});
  assert.equal(resetVerdict(preview({mode: "keep", inTheWay: {paths: [], omitted: 3}})).refusal, "in-the-way");
});

test("published commits, a protected branch and a detached head are warnings", () => {
  const verdict = resetVerdict(preview({published: 2, protectedBranch: true, branch: null, dropped: {count: 3, commits: []}}));
  assert.deepEqual(verdict.warnings, ["published", "protected", "detached"]);
  assert.equal(verdict.confirmable, true);
});

test("a hard reset that throws changes away must be acknowledged; a keep reset that Git will refuse is warned and not confirmable", () => {
  const hard = resetVerdict(preview({mode: "hard", affected: {kind: "lost", paths: ["a.txt"], omitted: 0}}));
  assert.deepEqual({warnings: hard.warnings, ack: hard.needsAcknowledge}, {warnings: ["lost-files"], ack: true});
  assert.equal(resetVerdict(preview({mode: "hard"})).needsAcknowledge, false);
  const keep = resetVerdict(preview({mode: "keep", affected: {kind: "blocked", paths: ["b.txt"], omitted: 0}}));
  assert.deepEqual({warnings: keep.warnings, confirmable: keep.confirmable, refusal: keep.refusal}, {warnings: ["blocked-files"], confirmable: false, refusal: "blocked"});
  const mixed = resetVerdict(preview({mode: "mixed", affected: {kind: "unstaged", paths: ["a.txt"], omitted: 0}}));
  assert.deepEqual(mixed.warnings, ["unstaged"]);
});

test("a hard reset that Git will refuse over a hidden file is not confirmable", () => {
  const verdict = resetVerdict(preview({mode: "hard", blocked: {paths: ["a.txt"], omitted: 0}, affected: {kind: "lost", paths: ["a.txt"], omitted: 0}}));
  assert.deepEqual({confirmable: verdict.confirmable, refusal: verdict.refusal}, {confirmable: false, refusal: "blocked"});
});
