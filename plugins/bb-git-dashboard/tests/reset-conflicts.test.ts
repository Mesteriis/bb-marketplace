import { test } from "node:test";
import assert from "node:assert/strict";
import { parentDirs, probesFor, resetConflicts } from "../src/core/reset-conflicts.ts";

const none = { present: new Set<string>(), links: new Set<string>() };

test("an untracked file where the target adds the same path is in the way", () => {
  assert.deepEqual(resetConflicts(["a.txt"], ["a.txt", "b.txt"], none), ["a.txt"]);
  assert.deepEqual(resetConflicts(["c.txt"], ["a.txt"], none), []);
});

test("an untracked file, link or nested repository in place of a parent directory is in the way", () => {
  assert.deepEqual(resetConflicts(["d/f"], ["d"], none), ["d"]);
  assert.deepEqual(resetConflicts(["x/y/z.txt"], ["x/y"], none), ["x/y"]);
  // A nested repository comes as a directory with a trailing slash; the probe says `.git` is in it.
  assert.deepEqual(resetConflicts(["sub/x"], ["sub/"], { present: new Set(["sub/.git"]), links: new Set() }), ["sub/"]);
});

test("a plain untracked directory is in the way only where the added path exists in it", () => {
  assert.deepEqual(resetConflicts(["build/x"], ["build/"], none), []);
  assert.deepEqual(resetConflicts(["build/x"], ["build/"], { present: new Set(["build/x"]), links: new Set() }), ["build/x"]);
  assert.deepEqual(probesFor(["build/x", "other/y"], ["build/"]), ["build/.git", "build/x"]);
  assert.deepEqual(probesFor(["a"], ["b/"]), []);
});

test("an added file where an untracked directory is, or with untracked entries under it, is in the way", () => {
  assert.deepEqual(resetConflicts(["d"], ["d/"], none), ["d/"]);
  assert.deepEqual(resetConflicts(["d"], ["d/inner.txt"], none), ["d/"]);
});

test("names are compared without case and in one Unicode form", () => {
  assert.deepEqual(resetConflicts(["README.md"], ["readme.md"], none), ["readme.md"]);
  assert.deepEqual(resetConflicts(["Docs/a.md"], ["docs"], none), ["docs"]);
  assert.deepEqual(resetConflicts(["café.txt"], ["café.txt"], none), ["café.txt"]);
  assert.deepEqual(resetConflicts(["a/B"], ["a/c"], none), []);
});

test("a parent that is a symbolic link on disk is in the way", () => {
  assert.deepEqual(resetConflicts(["l/f"], [], { present: new Set(), links: new Set(["l"]) }), ["l"]);
  assert.deepEqual(resetConflicts(["p/q/f"], [], { present: new Set(), links: new Set(["p/q"]) }), ["p/q"]);
  assert.deepEqual(resetConflicts(["p/q/f"], [], { present: new Set(), links: new Set(["other"]) }), []);
});

test("the parents of a list of paths are listed once, from the top", () => {
  assert.deepEqual(parentDirs(["a/b/c.txt", "a/b/d.txt", "a/e.txt", "f.txt"]), ["a", "a/b"]);
});

test("a result is sorted without repeats", () => {
  assert.deepEqual(resetConflicts(["z/1", "z/2", "a"], ["z", "a"], none), ["a", "z"]);
});

test("a hundred thousand entries and ten thousand paths are read in one linear pass", () => {
  const untracked = Array.from({ length: 100_000 }, (_, index) => "dir" + (index % 500) + "/untracked" + index + ".txt");
  const added = Array.from({ length: 10_000 }, (_, index) => "dir" + (index % 500) + "/added" + index + ".txt");
  const started = performance.now();
  assert.deepEqual(resetConflicts(added, untracked, none), []);
  const elapsed = performance.now() - started;
  // Alone it takes a few hundred ms; a quadratic pass over these sizes would take minutes, so the bound is loose for a loaded machine.
  assert.ok(elapsed < 10_000, "took " + elapsed + " ms");
  // The same with one collision hidden among them is found.
  assert.deepEqual(resetConflicts([...added, "dir7/untracked7.txt"], untracked, none), ["dir7/untracked7.txt"]);
});
