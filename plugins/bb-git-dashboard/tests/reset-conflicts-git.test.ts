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
  // Always the folded name from Git's list; also the added name where this disk, asked by the exact name, says it is the same file.
  const paths = (await preview(target, "hard")).inTheWay.paths;
  assert.ok(paths.includes("readme.md"), JSON.stringify(paths));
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
  assert.ok((await preview(base, "hard")).inTheWay.paths.includes("a/"));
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

/** A commit made with plumbing on a scratch index, so neither the working copy nor the real index is touched. */
const commitFrom = (parentCommit: string, edit: (update: (...args: string[]) => string) => void) => {
  const scratch = join(parent, "scratch-index");
  const env = { ...process.env, GIT_INDEX_FILE: scratch };
  const update = (...args: string[]) => execFileSync("git", args, { cwd: root, env, encoding: "utf8" }).trim();
  rmSync(scratch, { force: true });
  update("read-tree", parentCommit);
  edit(update);
  return execFileSync("git", ["commit-tree", update("write-tree"), "-p", parentCommit, "-m", "Plumbing"], { cwd: root, env, encoding: "utf8" }).trim();
};
const blob = (text: string) => execFileSync("git", ["hash-object", "-w", "--stdin"], { cwd: root, input: text, encoding: "utf8" }).trim();
/** A nested repository at `dir` with one commit, committed to the outer repository as a submodule (a gitlink). */
const withSubmodule = (dir: string) => {
  mkdirSync(join(root, dir));
  execFileSync("git", ["init", "-q", join(root, dir)]);
  writeFileSync(join(root, dir, "tracked.txt"), "in the submodule\n");
  execFileSync("git", ["-C", join(root, dir), "add", "-A"]);
  execFileSync("git", ["-C", join(root, dir), "-c", "user.name=Nested", "-c", "user.email=nested@example.invalid", "commit", "-qm", "Nested"]);
  git("add", "-A");
  git("commit", "-qm", "With a submodule");
  base = head();
  writeFileSync(join(root, dir, "work.txt"), "uncommitted work in the submodule\n");
};

test("a submodule that the target replaces by a file: a hard reset is refused, the submodule and its work stay", async () => {
  withSubmodule("sm");
  const target = commitFrom(base, update => { update("update-index", "--force-remove", "sm"); update("update-index", "--add", "--cacheinfo", "100644," + blob("a file\n") + ",sm"); });
  assert.deepEqual((await preview(target, "hard")).submodules!.paths, ["sm"]);
  await assert.rejects(hard(target), /RESET_BLOCKED/);
  assert.equal(head(), base);
  assert.equal(read("sm/work.txt"), "uncommitted work in the submodule\n");
  assert.equal(existsSync(join(root, "sm", ".git")), true);
});

test("a directory with a file in place of the submodule: a hard reset is refused too", async () => {
  withSubmodule("sm");
  const target = commitFrom(base, update => { update("update-index", "--force-remove", "sm"); update("update-index", "--add", "--cacheinfo", "100644," + blob("from the target\n") + ",sm/work.txt"); });
  await assert.rejects(hard(target), /RESET_BLOCKED/);
  assert.equal(head(), base);
  assert.equal(read("sm/work.txt"), "uncommitted work in the submodule\n");
});

test("a submodule that is the same in HEAD, the index and the target does not stop a hard reset", async () => {
  withSubmodule("sm");
  const target = commitFrom(base, update => { update("update-index", "--add", "--cacheinfo", "100644," + blob("new\n") + ",n.txt"); });
  assert.deepEqual((await preview(target, "hard")).submodules!.paths, []);
  await hard(target);
  assert.equal(head(), target);
  assert.equal(read("sm/work.txt"), "uncommitted work in the submodule\n");
});

test("a pointer that the target moves is refused with a hard reset, and with keep", async () => {
  withSubmodule("sm");
  const other = execFileSync("git", ["commit-tree", "4b825dc642cb6eb9a060e54bf8d69288fbee4904", "-m", "elsewhere"], { cwd: root, encoding: "utf8" }).trim();
  const target = commitFrom(base, update => { update("update-index", "--cacheinfo", "160000," + other + ",sm"); });
  assert.deepEqual((await preview(target, "hard")).submodules!.paths, ["sm"]);
  await assert.rejects(hard(target), /RESET_BLOCKED/);
  assert.equal(head(), base);
  assert.deepEqual((await preview(target, "keep")).submodules!.paths, ["sm"]);
  await assert.rejects(keep(target), /RESET_BLOCKED/);
});

/** Whether this file system treats the two names as one: asked of the disk, not of the platform. */
const sameName = (a: string, b: string) => {
  const probe = join(parent, "probe-names");
  mkdirSync(probe, { recursive: true });
  writeFileSync(join(probe, b), "x");
  try { lstatSync(join(probe, a)); return true; } catch { return false; } finally { rmSync(probe, { recursive: true, force: true }); }
};
for (const [added, existing] of [["SS", "ß"], ["FI.txt", "ﬁ.txt"], ["Σ", "ς"], ["ΑΣ", "ασ"], ["café.txt", "café.txt"]] as const) {
  test("the disk is asked for the exact name: " + JSON.stringify(added) + " against an untracked " + JSON.stringify(existing), async (context) => {
    if (!sameName(added, existing)) { context.skip("this file system keeps these two names apart"); return; }
    const target = targetAdding({ [added]: "from target\n" });
    put(existing, "mine\n");
    assert.deepEqual((await preview(target, "hard")).inTheWay.paths, [added]);
    await assert.rejects(hard(target), /UNTRACKED_IN_THE_WAY/);
    assert.equal(head(), base);
    assert.equal(read(existing), "mine\n");
  });
}

test("a flagged tracked file (assume-unchanged or skip-worktree) replaced by a directory with files: a hard reset is refused", async () => {
  for (const flag of ["--assume-unchanged", "--skip-worktree"]) {
    git("reset", "-q", "--hard", base);
    put("keep.txt", "tracked\n");
    git("add", "-A");
    git("commit", "-qm", "keep " + flag);
    const here = head();
    const target = commitFrom(here, update => { update("update-index", "--add", "--cacheinfo", "100644," + blob("changed\n") + ",keep.txt"); });
    git("update-index", flag, "a.txt");
    rmSync(join(root, "a.txt"));
    put("a.txt/x", "mine, where the flagged file was\n");
    assert.deepEqual((await preview(target, "hard")).inTheWay.paths, ["a.txt/"], flag);
    const p = await preview(target, "hard");
    await assert.rejects((await service()).localGit(root, { kind: "reset", target, mode: "hard", expected: here, state: p.state }), /UNTRACKED_IN_THE_WAY/, flag);
    assert.equal(read("a.txt/x"), "mine, where the flagged file was\n", flag);
    rmSync(join(root, "a.txt"), { recursive: true });
    git("update-index", flag.replace("--", "--no-"), "a.txt");
    git("checkout", "--", "a.txt");
  }
});

test("an assume-unchanged file replaced by a link is a hidden local change that a hard reset would throw away", async () => {
  git("update-index", "--assume-unchanged", "a.txt");
  rmSync(join(root, "a.txt"));
  symlinkSync("elsewhere", join(root, "a.txt"));
  const p = await preview(base, "hard");
  assert.deepEqual({ hidden: p.hidden!.paths, lost: p.affected.paths }, { hidden: ["a.txt"], lost: ["a.txt"] });
});

const keep = async (target: string, expected = base) => {
  const p = await preview(target, "keep");
  return (await service()).localGit(root, { kind: "reset", target, mode: "keep", expected, state: p.state });
};

for (const variant of ["an untracked file", "an edit of a tracked file"] as const) {
  test("a keep reset over a submodule that the target replaces is refused too, with " + variant + " inside it", async () => {
    withSubmodule("sm");
    if (variant === "an edit of a tracked file") writeFileSync(join(root, "sm", "tracked.txt"), "edited in the submodule\n");
    const target = commitFrom(base, update => { update("update-index", "--force-remove", "sm"); update("update-index", "--add", "--cacheinfo", "100644," + blob("a file\n") + ",sm"); });
    const p = await preview(target, "keep");
    assert.deepEqual(p.submodules!.paths, ["sm"]);
    assert.ok(p.blocked!.paths.includes("sm"));
    await assert.rejects(keep(target), /RESET_BLOCKED/);
    assert.equal(head(), base);
    assert.equal(read("sm/work.txt"), "uncommitted work in the submodule\n");
    assert.equal(read("sm/tracked.txt"), variant === "an edit of a tracked file" ? "edited in the submodule\n" : "in the submodule\n");
    assert.equal(existsSync(join(root, "sm", ".git")), true);
  });
}

test("a keep reset that leaves the submodule as it is goes through", async () => {
  withSubmodule("sm");
  const target = commitFrom(base, update => { update("update-index", "--add", "--cacheinfo", "100644," + blob("new\n") + ",n.txt"); });
  assert.deepEqual((await preview(target, "keep")).submodules!.paths, []);
  await keep(target);
  assert.equal(head(), target);
  assert.equal(read("n.txt"), "new\n");
  assert.equal(read("sm/work.txt"), "uncommitted work in the submodule\n");
});

for (const mode of ["soft", "mixed"] as const) {
  test("a " + mode + " reset touches no file and is not stopped by a submodule that the target changes", async () => {
    withSubmodule("sm");
    const target = commitFrom(base, update => { update("update-index", "--force-remove", "sm"); update("update-index", "--add", "--cacheinfo", "100644," + blob("a file\n") + ",sm"); });
    await (await service()).localGit(root, { kind: "reset", target, mode, expected: base });
    assert.equal(head(), target);
    assert.equal(read("sm/work.txt"), "uncommitted work in the submodule\n");
    assert.equal(existsSync(join(root, "sm", ".git")), true);
  });
}

test("a sparse checkout is refused as an unsupported repository configuration", async () => {
  git("config", "core.sparseCheckout", "true");
  await assert.rejects((await service()).localGit(root, { kind: "status" }), /UNSUPPORTED_REPOSITORY_CONFIG/);
});

for (const [tracked, double] of [["SS", "ß"], ["FI.txt", "ﬁ.txt"], ["Σ", "ς"], ["README", "readme"], ["café.txt", "café.txt"]] as const) {
  test("a tracked " + JSON.stringify(tracked) + " that is gone and an untracked " + JSON.stringify(double) + " that the disk calls by the same name: a hard reset is refused", async (context) => {
    if (!sameName(tracked, double)) { context.skip("this file system keeps these two names apart"); return; }
    put(tracked, "tracked\n");
    git("add", "-A");
    git("commit", "-qm", "Tracked " + tracked);
    base = head();
    rmSync(join(root, tracked));
    put(double, "mine, the double\n");
    // Git sees the double as the tracked file, modified; the answer must name the tracked path, since that is what the disk is not.
    const p = await preview(base, "hard");
    assert.ok(p.inTheWay.paths.includes(tracked), JSON.stringify(p.inTheWay.paths));
    await assert.rejects(hard(base), /UNTRACKED_IN_THE_WAY/);
    assert.equal(head(), base);
    assert.equal(read(double), "mine, the double\n");
    // Without the double the reset restores the tracked file and goes through.
    rmSync(join(root, double));
    assert.deepEqual((await preview(base, "hard")).inTheWay.paths, []);
    await hard(base);
    assert.equal(read(tracked), "tracked\n");
  });
}

// The plugin reads `status` with a 512 KiB cap (GIT_OUTPUT_LIMIT, about 3,500 changed files), so 3,000 are changed among 10,000 tracked.
test("three thousand modified files among ten thousand tracked are checked by name in a few seconds", async () => {
  for (let dir = 0; dir < 100; dir++) for (let n = 0; n < 100; n++) put("m" + dir + "/f" + n + ".txt", "tracked\n");
  git("add", "-A");
  git("commit", "-qm", "Ten thousand tracked files");
  base = head();
  for (let dir = 0; dir < 100; dir++) for (let n = 0; n < 30; n++) put("m" + dir + "/f" + n + ".txt", "edited\n");
  const started = performance.now();
  const p = await preview(base, "hard");
  const elapsed = performance.now() - started;
  console.log("three thousand modified among ten thousand tracked: " + Math.round(elapsed) + " ms");
  assert.deepEqual(p.inTheWay.paths, []);
  assert.equal(p.affected.omitted + p.affected.paths.length, 3000);
  assert.ok(elapsed < 60_000, "took " + elapsed + " ms");
});
