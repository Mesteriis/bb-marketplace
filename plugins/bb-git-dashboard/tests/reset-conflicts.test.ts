import { test } from "node:test";
import assert from "node:assert/strict";
import { parentDirs, probesFor, resetConflicts, work, type Kind } from "../src/core/reset-conflicts.ts";

const none = { seen: new Map<string, Kind>(), links: new Set<string>() };
const disk = (seen: [string, Kind][] = [], links: string[] = [], directories: string[] = []) => ({ seen: new Map(seen), links: new Set(links), directories: new Set(directories) });

test("an untracked file where the target adds the same path is in the way", () => {
  assert.deepEqual(resetConflicts(["a.txt"], ["a.txt", "b.txt"], none), ["a.txt"]);
  assert.deepEqual(resetConflicts(["c.txt"], ["a.txt"], none), []);
});

test("an untracked file, link or nested repository in place of a parent directory is in the way", () => {
  assert.deepEqual(resetConflicts(["d/f"], ["d"], none), ["d"]);
  assert.deepEqual(resetConflicts(["x/y/z.txt"], ["x/y"], none), ["x/y"]);
  // A nested repository comes as a directory with a trailing slash; the probe says `.git` is in it.
  assert.deepEqual(resetConflicts(["sub/x"], ["sub/"], disk([["sub/.git", "dir"]])), ["sub/"]);
});

test("a plain untracked directory is in the way only where the added path exists in it", () => {
  assert.deepEqual(resetConflicts(["build/x"], ["build/"], none), []);
  assert.deepEqual(resetConflicts(["build/x"], ["build/"], disk([["build/x", "file"]])), ["build/x"]);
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
  assert.deepEqual(resetConflicts(["l/f"], [], disk([], ["l"])), ["l"]);
  assert.deepEqual(resetConflicts(["p/q/f"], [], disk([], ["p/q"])), ["p/q"]);
  assert.deepEqual(resetConflicts(["p/q/f"], [], disk([], ["other"])), []);
});

test("a tracked path that is a directory on disk is in the way, whatever the listing says", () => {
  assert.deepEqual(resetConflicts(["a", "b"], [], disk([], [], ["a"])), ["a/"]);
});

test("the parents of a list of paths are listed once, from the top", () => {
  assert.deepEqual(parentDirs(["a/b/c.txt", "a/b/d.txt", "a/e.txt", "f.txt"]), ["a", "a/b"]);
});

test("a result is sorted without repeats", () => {
  assert.deepEqual(resetConflicts(["z/1", "z/2", "a"], ["z", "a"], none), ["a", "z"]);
});

test("under an untracked directory listed as one entry every parent along the way is looked at, not only the path", () => {
  assert.deepEqual(probesFor(["u/p/f"], ["u/"]), ["u/.git", "u/p", "u/p/f"]);
  // A file where the directory `u/p` should be: lstat of `u/p/f` would only say "not a directory", the parent says what is there.
  assert.deepEqual(resetConflicts(["u/p/f"], ["u/"], disk([["u/p", "file"]])), ["u/p"]);
  assert.deepEqual(resetConflicts(["u/p/f"], ["u/"], disk([["u/p", "link"]])), ["u/p"]);
  assert.deepEqual(resetConflicts(["u/p/f"], ["u/"], disk([["u/p", "dir"]])), []);
  assert.deepEqual(resetConflicts(["u/p/f"], ["u/"], disk([["u/p", "dir"], ["u/p/f", "dir"]])), ["u/p/f"]);
  const deep = Array.from({ length: 30 }, (_, index) => "d" + index);
  assert.deepEqual(probesFor([deep.join("/") + "/f"], ["d0/"]).length, 31);
  assert.deepEqual(resetConflicts([deep.join("/") + "/f"], ["d0/"], disk([["d0/d1/d2", "file"]])), ["d0/d1/d2"]);
});

test("the comparison does a number of steps linear in the entries and the paths, whatever the time of the machine", () => {
  const untracked = Array.from({ length: 100_000 }, (_, index) => "dir" + (index % 500) + "/untracked" + index + ".txt");
  const added = Array.from({ length: 10_000 }, (_, index) => "dir" + (index % 500) + "/added" + index + ".txt");
  work.folds = 0;
  const started = performance.now();
  assert.deepEqual(resetConflicts(added, untracked, none), []);
  const elapsed = performance.now() - started;
  // About 400,000 folds are done; comparing every path with every entry would do a billion.
  assert.ok(work.folds < 3_000_000, "folds: " + work.folds);
  assert.ok(elapsed < 10_000, "took " + elapsed + " ms");
  assert.deepEqual(resetConflicts([...added, "dir7/untracked7.txt"], untracked, none), ["dir7/untracked7.txt"]);
});
