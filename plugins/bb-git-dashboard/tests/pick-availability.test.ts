import { test } from "node:test";
import assert from "node:assert/strict";
import { pickAvailability } from "../src/core/pick-availability.ts";

const seq = {kind: "merge"};
const file = (index: string, worktree = ".") => ({index, worktree});

test("a clean tree allows both a commit and staging only", () => {
  assert.deepEqual(pickAvailability({files: [], sequence: null}), {commit: true, stage: true, reason: null});
  // Untracked files are no obstacle.
  assert.deepEqual(pickAvailability({files: [file("?", "?")], sequence: null}), {commit: true, stage: true, reason: null});
});

test("a dirty tracked tree allows staging only", () => {
  for (const files of [[file("M")], [file(".", "M")], [file("A")], [file(".", "D")]]) {
    assert.deepEqual(pickAvailability({files, sequence: null}), {commit: false, stage: true, reason: "dirty"});
  }
});

test("an operation in progress allows neither, whatever the tree", () => {
  assert.deepEqual(pickAvailability({files: [], sequence: seq}), {commit: false, stage: false, reason: "sequence"});
  assert.deepEqual(pickAvailability({files: [file("M")], sequence: seq}), {commit: false, stage: false, reason: "sequence"});
});

test("unresolved files allow neither, even with no operation named", () => {
  assert.deepEqual(pickAvailability({files: [file("U", "U")], sequence: null}), {commit: false, stage: false, reason: "unmerged"});
  assert.deepEqual(pickAvailability({files: [file("U", "U"), file("M")], sequence: null}).reason, "unmerged");
});

test("an unread state allows nothing yet", () => {
  assert.deepEqual(pickAvailability(null), {commit: false, stage: false, reason: "unread"});
});
