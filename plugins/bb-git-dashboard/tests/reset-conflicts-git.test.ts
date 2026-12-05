import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";

let parent: string, root: string, base: string;
const run = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
const git = (...args: string[]) => run(root, ...args);
const service = () => import("../src/adapters/bb/local-git.ts");
const head = () => git("rev-parse", "HEAD");
const put = (file: string, text: string) => { mkdirSync(join(root, file, ".."), { recursive: true }); writeFileSync(join(root, file), text); };
const read = (file: string) => readFileSync(join(root, file), "utf8");
/** A commit on a side branch that adds the files, then back on main at the base commit. */
const targetAdding = (files: Record<string, string>) => {
  git("switch", "-qc", "target", base);
  for (const [file, text] of Object.entries(files)) put(file, text);
  git("add", "-A");
  git("commit", "-qm", "Target");
  const hash = head();
  git("switch", "-q", "main");
  return hash;
};
const preview = async (target: string, mode: "hard" | "keep") => (await (await service()).localGit(root, { kind: "resetPreview", target, mode })).resetPreview!;
/** The hard reset the dialog would send after its preview. */
const hard = async (target: string) => {
  const p = await preview(target, "hard");
  return (await service()).localGit(root, { kind: "reset", target, mode: "hard", expected: head(), state: p.state });
};

beforeEach(async () => {
  parent = realpathSync(mkdtempSync(join(tmpdir(), "git-conflict-test-")));
  root = join(parent, "work");
  execFileSync("git", ["init", "-q", "-b", "main", root]);
  git("config", "user.name", "Fixture");
  git("config", "user.email", "fixture@example.invalid");
  put("a.txt", "one\n");
  git("add", "-A");
  git("commit", "-qm", "Base");
  base = head();
});
afterEach(() => rmSync(parent, { recursive: true, force: true }));

test("an untracked file where the target adds a directory is in the way: nothing is erased", async () => {
  const target = targetAdding({ "d/f": "from target\n" });
  put("d", "mine, untracked\n");
  assert.deepEqual((await preview(target, "hard")).inTheWay.paths, ["d"]);
  assert.deepEqual((await preview(target, "keep")).inTheWay.paths, ["d"]);
  await assert.rejects(hard(target), /UNTRACKED_IN_THE_WAY/);
  assert.equal(head(), base);
  assert.equal(read("d"), "mine, untracked\n");
});

test("a nested repository where the target adds a file under it is in the way", async () => {
  const target = targetAdding({ "sub/x": "from target\n" });
  mkdirSync(join(root, "sub"));
  execFileSync("git", ["init", "-q", join(root, "sub")]);
  put("sub/own.txt", "my own repository\n");
  assert.deepEqual((await preview(target, "hard")).inTheWay.paths, ["sub/"]);
  await assert.rejects(hard(target), /UNTRACKED_IN_THE_WAY/);
  assert.equal(head(), base);
  assert.equal(read("sub/own.txt"), "my own repository\n");
  assert.equal(existsSync(join(root, "sub", ".git")), true);
});

test("a name that differs only in case is in the way, whether or not this file system folds it", async () => {
  const target = targetAdding({ "README.md": "from target\n" });
  put("readme.md", "mine, lower case\n");
  assert.deepEqual((await preview(target, "hard")).inTheWay.paths, ["readme.md"]);
  await assert.rejects(hard(target), /UNTRACKED_IN_THE_WAY/);
  assert.equal(head(), base);
  assert.equal(read("readme.md"), "mine, lower case\n");
});

test("an untracked link to a directory outside is in the way: it is not removed", async () => {
  const outside = join(parent, "outside");
  mkdirSync(outside);
  writeFileSync(join(outside, "keep.txt"), "outside\n");
  const target = targetAdding({ "l/f": "from target\n" });
  symlinkSync(outside, join(root, "l"));
  assert.deepEqual((await preview(target, "hard")).inTheWay.paths, ["l"]);
  await assert.rejects(hard(target), /UNTRACKED_IN_THE_WAY/);
  assert.equal(head(), base);
  assert.equal(lstatSync(join(root, "l")).isSymbolicLink(), true);
  assert.equal(readlinkSync(join(root, "l")), outside);
  assert.equal(readFileSync(join(outside, "keep.txt"), "utf8"), "outside\n");
});

test("an ignored file where the target adds the same path is in the way", async () => {
  const target = targetAdding({ "b.txt": "from target\n" });
  writeFileSync(join(root, ".git", "info", "exclude"), "b.txt\n");
  put("b.txt", "ignored, mine\n");
  assert.deepEqual((await preview(target, "hard")).inTheWay.paths, ["b.txt"]);
  await assert.rejects(hard(target), /UNTRACKED_IN_THE_WAY/);
  assert.equal(read("b.txt"), "ignored, mine\n");
});

test("an untracked directory is in the way only where the target's file exists in it", async () => {
  const target = targetAdding({ "build/x": "from target\n" });
  put("build/other.txt", "mine\n");
  assert.deepEqual((await preview(target, "hard")).inTheWay.paths, []);
  await hard(target);
  assert.equal(head(), target);
  assert.equal(read("build/other.txt"), "mine\n");
  git("reset", "-q", "--hard", base);
  rmSync(join(root, "build"), { recursive: true });
  put("build/x", "mine, same name\n");
  assert.deepEqual((await preview(target, "hard")).inTheWay.paths, ["build/x"]);
  await assert.rejects(hard(target), /UNTRACKED_IN_THE_WAY/);
  assert.equal(read("build/x"), "mine, same name\n");
});

test("a target that replaces a tracked directory by a file is stopped by untracked entries under it", async () => {
  put("d/t.txt", "tracked\n");
  git("add", "-A");
  git("commit", "-qm", "With d");
  const withD = head();
  git("switch", "-qc", "target", base);
  put("d", "now a file\n");
  git("add", "-A");
  git("commit", "-qm", "File d");
  const target = head();
  git("switch", "-q", "main");
  put("d/untracked.txt", "mine\n");
  assert.equal(head(), withD);
  assert.deepEqual((await preview(target, "hard")).inTheWay.paths, ["d/"]);
  await assert.rejects(hard(target), /UNTRACKED_IN_THE_WAY/);
  assert.equal(read("d/untracked.txt"), "mine\n");
});

test("with nothing in the way a hard reset goes through and leaves unrelated untracked files", async () => {
  const target = targetAdding({ "n.txt": "from target\n", "deep/er/f.txt": "deep\n" });
  put("untracked.txt", "mine\n");
  put("elsewhere/inside.txt", "mine\n");
  const p = await preview(target, "hard");
  assert.deepEqual(p.inTheWay, { paths: [], omitted: 0 });
  await hard(target);
  assert.equal(head(), target);
  assert.equal(read("n.txt"), "from target\n");
  assert.equal(read("untracked.txt"), "mine\n");
  assert.equal(read("elsewhere/inside.txt"), "mine\n");
});

test("the server refuses a hard or keep reset over such a file even when the preview was skipped", async () => {
  const { localGit } = await service();
  const target = targetAdding({ "d/f": "from target\n" });
  put("d", "mine\n");
  const p = await preview(target, "hard");
  await assert.rejects(localGit(root, { kind: "reset", target, mode: "hard", expected: base, state: p.state }), /UNTRACKED_IN_THE_WAY/);
  const k = await preview(target, "keep");
  await assert.rejects(localGit(root, { kind: "reset", target, mode: "keep", expected: base, state: k.state }), /UNTRACKED_IN_THE_WAY/);
  assert.equal(read("d"), "mine\n");
});

test("the list in the answer shows fifty paths and counts the rest", async () => {
  const files: Record<string, string> = {};
  for (let index = 0; index < 60; index++) files["f" + String(index).padStart(2, "0") + ".txt"] = "t\n";
  const target = targetAdding(files);
  for (let index = 0; index < 60; index++) put("f" + String(index).padStart(2, "0") + ".txt", "mine\n");
  const { inTheWay } = await preview(target, "hard");
  assert.equal(inTheWay.paths.length, 50);
  assert.equal(inTheWay.omitted, 10);
});

// A smoke test on a real repository; the guard against a quadratic comparison is the step count in reset-conflicts.test.ts.
test("a repository with ten thousand untracked files is answered", async () => {
  const files: Record<string, string> = {};
  for (let dir = 0; dir < 100; dir++) { put("p" + dir + "/keep.txt", "tracked\n"); for (let n = 0; n < 10; n++) files["p" + dir + "/new" + n + ".txt"] = "t\n"; }
  git("add", "-A");
  git("commit", "-qm", "Tracked in every directory");
  base = head();
  const target = targetAdding(files);
  for (let dir = 0; dir < 100; dir++) for (let n = 0; n < 100; n++) put("p" + dir + "/untracked" + n + ".txt", "mine\n");
  const started = performance.now();
  const p = await preview(target, "hard");
  const elapsed = performance.now() - started;
  console.log("ten thousand untracked files: " + Math.round(elapsed) + " ms");
  assert.deepEqual(p.inTheWay.paths, []);
  assert.ok(elapsed < 30_000, "took " + elapsed + " ms");
  put("p42/new3.txt", "mine, same name\n");
  assert.deepEqual((await preview(target, "hard")).inTheWay.paths, ["p42/new3.txt"]);
});

test("a file in place of a directory under an untracked directory that Git lists as one entry is in the way", async () => {
  const target = targetAdding({ "u/p/f": "from target\n" });
  put("u/p", "mine, a file where the target needs a directory\n");
  assert.deepEqual((await preview(target, "hard")).inTheWay.paths, ["u/p"]);
  await assert.rejects(hard(target), /UNTRACKED_IN_THE_WAY/);
  assert.equal(head(), base);
  assert.equal(read("u/p"), "mine, a file where the target needs a directory\n");
});

test("the same thirty directories down", async () => {
  const deep = Array.from({ length: 30 }, (_, index) => "d" + index).join("/");
  const target = targetAdding({ [deep + "/f"]: "from target\n" });
  put("d0/d1/d2", "mine\n");
  assert.deepEqual((await preview(target, "hard")).inTheWay.paths, ["d0/d1/d2"]);
  await assert.rejects(hard(target), /UNTRACKED_IN_THE_WAY/);
  assert.equal(read("d0/d1/d2"), "mine\n");
});

test("what the index lost is put back by a hard reset too: an untracked file where a removed directory comes back is in the way, even for a reset to HEAD", async () => {
  put("d/f", "tracked\n");
  git("add", "-A");
  git("commit", "-qm", "With d");
  base = head();
  git("rm", "-rq", "d");
  put("d", "mine, a file where d/f would come back\n");
  assert.deepEqual((await preview(base, "hard")).inTheWay.paths, ["d"]);
  await assert.rejects(hard(base), /UNTRACKED_IN_THE_WAY/);
  assert.equal(read("d"), "mine, a file where d/f would come back\n");
});

test("an untracked directory where a removed file comes back is in the way too", async () => {
  put("a", "tracked\n");
  git("add", "-A");
  git("commit", "-qm", "With a");
  base = head();
  git("rm", "-q", "a");
  put("a/x", "mine, under the name of the removed file\n");
  assert.deepEqual((await preview(base, "hard")).inTheWay.paths, ["a/"]);
  await assert.rejects(hard(base), /UNTRACKED_IN_THE_WAY/);
  assert.equal(read("a/x"), "mine, under the name of the removed file\n");
});

test("a tracked link that the target replaces by a directory is not an obstacle", async () => {
  symlinkSync("a.txt", join(root, "l"));
  git("add", "-A");
  git("commit", "-qm", "A tracked link");
  base = head();
  git("switch", "-qc", "target");
  git("rm", "-q", "l");
  put("l/f", "from target\n");
  git("add", "-A");
  git("commit", "-qm", "A directory in its place");
  const target = head();
  git("switch", "-q", "main");
  assert.deepEqual((await preview(target, "hard")).inTheWay, { paths: [], omitted: 0 });
  await hard(target);
  assert.equal(head(), target);
  assert.equal(read("l/f"), "from target\n");
  assert.equal(lstatSync(join(root, "l")).isDirectory(), true);
});

test("a tracked file deleted and replaced by a directory with untracked files: Git's own listing of untracked entries does not show them, the reset still must not erase them", async () => {
  put("a", "tracked\n");
  git("add", "-A");
  git("commit", "-qm", "With a");
  base = head();
  rmSync(join(root, "a"));
  put("a/inner", "mine, where a was\n");
  assert.equal(git("ls-files", "--others", "--directory"), "");
  assert.deepEqual((await preview(base, "hard")).inTheWay.paths, ["a/"]);
  await assert.rejects(hard(base), /UNTRACKED_IN_THE_WAY/);
  assert.equal(read("a/inner"), "mine, where a was\n");
});
