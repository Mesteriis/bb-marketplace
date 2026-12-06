// A file against a directory in a cherry-pick, a revert and a rebase: Git saves one of the two under a name of its own choosing
// (`d~<short hash> (<subject>)`, for a revert `d~parent of <short hash> (<subject>)`) and writes over whatever has it. The name has
// a `~` and any text of the commit's subject in it, so no rule about names is complete; these actions refuse, before they start,
// whenever the two sides could meet a file where the other has a directory. A refusal that was not needed is meant and allowed.
import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { localGit } from "../src/adapters/bb/local-git.ts";

process.env.GIT_CONFIG_GLOBAL = "/dev/null";
process.env.GIT_CONFIG_NOSYSTEM = "1";
let root: string;
const git = (...args: string[]) => execFileSync("git", args, {cwd: root, encoding: "utf8"}).trim();
const rev = (name: string) => git("rev-parse", name);
const write = (name: string, text: string) => { mkdirSync(dirname(join(root, name)), {recursive: true}); writeFileSync(join(root, name), text); };
const commit = (message: string) => { git("add", "-A"); git("commit", "-qm", message); return rev("HEAD"); };
const ignore = (...names: string[]) => appendFileSync(join(root, ".git", "info", "exclude"), names.map(name => "/" + name).join("\n") + "\n");
const snapshot = () => [rev("HEAD"), git("status", "--porcelain=v2", "--ignored"), git("ls-files", "-s"),
  execFileSync("find", [".", "-path", "./.git", "-prune", "-o", "(", "-type", "f", "-o", "-type", "l", ")", "-print"], {cwd: root, encoding: "utf8"})].join("\n--\n");
const SUBJECT = "fix ~1 a/b";

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "file-dir-guard-test-")));
  git("init", "-q", "-b", "main");
  git("config", "user.name", "Fixture");
  git("config", "user.email", "fixture@example.invalid");
  write("k.txt", "k\n");
  commit("Initial");
});
afterEach(() => rmSync(root, {recursive: true, force: true}));

type Kind = "cherryPick" | "revert" | "rebase";
type Layout = {theirs: string; ours: string; oursIsLink?: boolean};
/** Where Git would put the loser: beside the shorter of the two paths, named by the label of the action. */
const companionFor = (kind: Kind, layout: Layout, commitId: string) => {
  const stem = layout.theirs.length < layout.ours.length ? layout.theirs : layout.ours;
  const label = (kind === "revert" ? "parent of " : "") + git("rev-parse", "--short", commitId) + " (" + SUBJECT.replace("/", "_") + ")";
  return stem + "~" + label;
};
const put = (path: string, link?: boolean) => {
  if (link) { mkdirSync(dirname(join(root, path)), {recursive: true}); symlinkSync("k.txt", join(root, path)); } else write(path, "content of " + path + "\n");
};

/** The two sides of the conflict and the request that brings them together. The commit with the subject `fix ~1 a/b` brings `theirs`. */
async function conflict(kind: Kind, layout: Layout) {
  if (kind === "cherryPick") {
    git("switch", "-qc", "side");
    put(layout.theirs);
    const picked = commit(SUBJECT);
    git("switch", "-q", "main");
    put(layout.ours, layout.oursIsLink);
    commit("ours");
    return {request: {kind, commit: picked, expected: rev("HEAD"), noCommit: false} as const, label: picked};
  }
  if (kind === "revert") {
    put(layout.theirs);
    commit("add theirs");
    git("rm", "-rq", layout.theirs.split("/")[0]!);
    const removed = commit(SUBJECT);
    put(layout.ours, layout.oursIsLink);
    commit("ours");
    return {request: {kind, commit: removed, expected: rev("HEAD"), noCommit: false} as const, label: removed};
  }
  git("switch", "-qc", "topic");
  put(layout.theirs);
  const replayed = commit(SUBJECT);
  git("switch", "-q", "main");
  put(layout.ours, layout.oursIsLink);
  commit("ours");
  git("switch", "-q", "topic");
  return {request: {kind, ref: "refs/heads/main", target: rev("main"), expected: rev("HEAD")} as const, label: replayed};
}

const BLOCKED = (error: Error) => error.message === "RESET_BLOCKED";
const layouts: [string, Layout][] = [
  ["ours a file, theirs a directory", {theirs: "d/f", ours: "d"}],
  ["ours a directory, theirs a file", {theirs: "d", ours: "d/f"}],
  ["a second level of nesting", {theirs: "a/b", ours: "a/b/c/e"}],
  ["a second level, the other way", {theirs: "a/b/c/e", ours: "a/b"}],
  ["a symbolic link in place of the directory", {theirs: "d/f", ours: "d", oursIsLink: true}],
];
for (const kind of ["cherryPick", "revert", "rebase"] as const) {
  for (const [title, layout] of layouts) {
    test(kind + ", " + title + ": refused before it starts, over the file Git would name `<name>~<hash> (<subject>)` and without it", async () => {
      const {request, label} = await conflict(kind, layout);
      const before = snapshot();
      await assert.rejects(localGit(root, request), BLOCKED);
      assert.equal(snapshot(), before);
      // The same conflict with an ignored file of the exact name Git would use (a `~` in the subject must not hide it).
      const name = companionFor(kind, layout, label);
      ignore(name);
      write(name, "mine\n");
      const withFile = snapshot();
      await assert.rejects(localGit(root, request), BLOCKED);
      assert.equal(snapshot(), withFile);
      assert.equal(readFileSync(join(root, name), "utf8"), "mine\n");
    });
  }
}

test("rebase: two replayed commits that make `d` a file and a directory are refused", async () => {
  git("switch", "-qc", "topic");
  write("d", "file\n");
  commit("one");
  git("rm", "-q", "d");
  write("d/f", "dir\n");
  commit("two");
  git("switch", "-q", "main");
  write("m.txt", "m\n");
  commit("main moves");
  git("switch", "-q", "topic");
  const before = snapshot();
  await assert.rejects(localGit(root, {kind: "rebase", ref: "refs/heads/main", target: rev("main"), expected: rev("HEAD")}), BLOCKED);
  assert.equal(snapshot(), before);
});

test("rebase: the replayed commits make a path a directory and then a file is refused", async () => {
  git("switch", "-qc", "topic");
  write("d/f", "dir\n");
  commit("one");
  write("e.txt", "e\n");
  git("rm", "-rq", "d");
  write("d", "file\n");
  commit("two");
  const before = snapshot();
  await assert.rejects(localGit(root, {kind: "rebase", ref: "refs/heads/main", target: rev("main"), expected: rev("HEAD")}), BLOCKED);
  assert.equal(snapshot(), before);
});

/** A merge commit M of `d/f` (parent 2, from `side`) into main, which has the file `e`; the request's tree is at a file `d`. */
async function mergeCommit() {
  git("switch", "-qc", "side");
  write("d/f", "dir\n");
  commit("side adds d/f");
  git("switch", "-q", "main");
  write("e", "e\n");
  commit("main adds e");
  git("merge", "-q", "--no-ff", "-m", "Merge side", "side");
  return rev("HEAD");
}

test("cherry-pick of a merge commit looks at the parent chosen by the mainline", async () => {
  const merge = await mergeCommit();
  git("switch", "-qc", "target", "main~1");
  git("rm", "-q", "e");
  write("d", "file\n");
  commit("a file d");
  const expected = rev("HEAD");
  const before = snapshot();
  // Mainline 1: the change is `d/f` (main's parent against the merge), met by the file `d`.
  await assert.rejects(localGit(root, {kind: "cherryPick", commit: merge, mainline: 1, expected, noCommit: false}), BLOCKED);
  assert.equal(snapshot(), before);
  // Mainline 2: the change is `e`, which meets nothing.
  const picked = await localGit(root, {kind: "cherryPick", commit: merge, mainline: 2, expected, noCommit: false});
  assert.notEqual(picked.head, expected);
});

test("revert of a merge commit looks at the parent chosen by the mainline", async () => {
  const merge = await mergeCommit();
  git("rm", "-rq", "d");
  commit("drop d");
  write("d", "file\n");
  commit("a file d");
  const expected = rev("HEAD");
  const before = snapshot();
  await assert.rejects(localGit(root, {kind: "revert", commit: merge, mainline: 1, expected, noCommit: false}), BLOCKED);
  assert.equal(snapshot(), before);
  const reverted = await localGit(root, {kind: "revert", commit: merge, mainline: 2, expected, noCommit: false});
  assert.notEqual(reverted.head, expected);
});

// ---- controls: no file against a directory anywhere, all of these go through ----

/** A line of work with every ordinary kind of change: an added file, an edit, a deletion, a rename, a file in an existing directory, a new directory beside. */
function ordinaryWork() {
  write("dir/x.txt", "x\n");
  write("gone.txt", "gone\n");
  write("old.txt", "same content that survives a rename, long enough to be matched\n");
  commit("base files");
  git("switch", "-qc", "topic");
  write("added.txt", "a\n");
  write("dir/y.txt", "y into an existing directory\n");
  write("newdir/z.txt", "z in a new directory beside\n");
  write("k.txt", "k changed\n");
  const adds = commit("adds and edits");
  git("rm", "-q", "gone.txt");
  git("mv", "old.txt", "renamed.txt");
  const removing = commit("delete and rename");
  git("switch", "-q", "main");
  write("main.txt", "m\n");
  commit("main moves");
  return {adds, removing};
}

test("controls: a cherry-pick of ordinary changes goes through", async () => {
  const {adds, removing} = ordinaryWork();
  await localGit(root, {kind: "cherryPick", commit: adds, expected: rev("HEAD"), noCommit: false});
  await localGit(root, {kind: "cherryPick", commit: removing, expected: rev("HEAD"), noCommit: false});
  assert.ok(existsSync(join(root, "newdir/z.txt")) && existsSync(join(root, "renamed.txt")) && !existsSync(join(root, "gone.txt")));
});

test("controls: a revert of ordinary changes goes through", async () => {
  const {removing} = ordinaryWork();
  git("cherry-pick", removing);
  await localGit(root, {kind: "revert", commit: rev("HEAD"), expected: rev("HEAD"), noCommit: false});
  assert.ok(existsSync(join(root, "gone.txt")) && existsSync(join(root, "old.txt")));
});

test("controls: a rebase of ordinary changes goes through", async () => {
  ordinaryWork();
  git("switch", "-q", "topic");
  const rebased = await localGit(root, {kind: "rebase", ref: "refs/heads/main", target: rev("main"), expected: rev("HEAD")});
  assert.equal(rebased.sequence ?? null, null);
  assert.ok(existsSync(join(root, "newdir/z.txt")) && existsSync(join(root, "renamed.txt")) && !existsSync(join(root, "gone.txt")) && existsSync(join(root, "main.txt")));
});

test("controls: a pull by rebase without such a conflict goes through (the same rebase)", async () => {
  git("switch", "-qc", "topic");
  write("dir/own.txt", "own\n");
  commit("own");
  git("switch", "-q", "main");
  write("dir/other.txt", "other\n");
  commit("upstream");
  git("switch", "-q", "topic");
  const rebased = await localGit(root, {kind: "rebase", ref: "refs/heads/main", target: rev("main"), expected: rev("HEAD")});
  assert.equal(rebased.sequence ?? null, null);
  assert.equal(readFileSync(join(root, "dir/other.txt"), "utf8"), "other\n");
});

// ---- the ceiling ----

test("a commit that changes more paths than the check reads is refused, not let through", async () => {
  git("switch", "-qc", "big");
  let stream = "commit refs/heads/big\ncommitter F <f@example.invalid> 1700000000 +0000\ndata 4\nbig\nfrom " + rev("HEAD") + "\n";
  for (let i = 0; i < 20_001; i++) stream += "M 100644 inline many/f" + i + "\ndata 1\nx\n";
  execFileSync("git", ["fast-import", "--quiet", "--force"], {cwd: root, input: stream});
  const big = rev("big");
  git("switch", "-q", "main");
  write("m.txt", "m\n");
  commit("main moves");
  const before = snapshot();
  await assert.rejects(localGit(root, {kind: "cherryPick", commit: big, expected: rev("HEAD"), noCommit: false}),
    (error: Error & {detail?: string}) => error.message === "RESET_BLOCKED" && /Too many paths/.test(error.detail ?? ""));
  assert.equal(snapshot(), before);
});

// ---- a name that ends in a carriage return: `cat-file --batch-check` reads its lines with the `\r` cut off ----

const CR = String.fromCharCode(13);
for (const kind of ["cherryPick", "revert", "rebase"] as const) {
  test(kind + ": a file against a directory whose name ends in a carriage return is refused before it starts", async () => {
    const layout: Layout = {theirs: "d" + CR, ours: "d" + CR + "/f"};
    const {request, label} = await conflict(kind, layout);
    const name = companionFor(kind, layout, label);
    ignore(name);
    write(name, "mine\n");
    const before = snapshot();
    await assert.rejects(localGit(root, request), BLOCKED);
    assert.equal(snapshot(), before);
    assert.equal(readFileSync(join(root, name), "utf8"), "mine\n");
  });
}

test("control: a name with a space or an accent is checked as before and goes through", async () => {
  git("switch", "-qc", "side");
  write("sp ace/é.txt", "x\n");
  const picked = commit("add");
  git("switch", "-q", "main");
  write("other.txt", "o\n");
  commit("main moves");
  await localGit(root, {kind: "cherryPick", commit: picked, expected: rev("HEAD"), noCommit: false});
  assert.ok(existsSync(join(root, "sp ace/é.txt")));
});
