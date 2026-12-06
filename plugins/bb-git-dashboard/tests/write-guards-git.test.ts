// The guards of the remaining actions on real Git: each of these used to write over an ignored file (or a file of another
// name the disk calls the same) without a word. A refusal changes nothing; the control cases show the action still works.
import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { localGit } from "../src/adapters/bb/local-git.ts";

process.env.GIT_CONFIG_GLOBAL = "/dev/null";
process.env.GIT_CONFIG_NOSYSTEM = "1";
let root: string;
const git = (...args: string[]) => execFileSync("git", args, {cwd: root, encoding: "utf8"}).trim();
const rev = (name: string) => git("rev-parse", name);
const write = (name: string, text: string) => { mkdirSync(join(root, name, ".."), {recursive: true}); writeFileSync(join(root, name), text); };
const read = (name: string) => readFileSync(join(root, name), "utf8");
const commit = (message: string) => { git("add", "-A"); git("commit", "-qm", message); return rev("HEAD"); };
const ignore = (...names: string[]) => appendFileSync(join(root, ".git", "info", "exclude"), names.join("\n") + "\n");
const caseFolding = () => { write("Zz.probe", "x"); const folded = existsSync(join(root, "zz.probe")); rmSync(join(root, "Zz.probe")); return folded; };
/** Everything a refusal must leave as it was: HEAD, the status, the index and every file outside .git. */
const snapshot = () => [rev("HEAD"), git("status", "--porcelain=v2", "--ignored"), git("ls-files", "-s"), git("stash", "list"),
  execFileSync("find", [".", "-path", "./.git", "-prune", "-o", "-type", "f", "-exec", "shasum", "{}", "+"], {cwd: root, encoding: "utf8"})].join("\n--\n");

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "write-guards-test-")));
  git("init", "-q", "-b", "main");
  git("config", "user.name", "Fixture");
  git("config", "user.email", "fixture@example.invalid");
  write("a.txt", "one\n");
  write("b.txt", "bee\n");
  commit("Initial");
});
afterEach(() => rmSync(root, {recursive: true, force: true}));

// ---- stash apply and pop ----

/** A stash whose index adds n.txt, saved with the file then removed. */
const stashWithNewFile = () => {
  write("n.txt", "from the stash\n");
  git("add", "n.txt");
  git("stash", "push", "-q");
  return git("rev-parse", "stash@{0}");
};

for (const kind of ["stashApply", "stashPop"] as const) {
  test(kind + " refuses to write over an ignored file and keeps the stash", async () => {
    const hash = stashWithNewFile();
    ignore("n.txt");
    write("n.txt", "mine\n");
    const before = snapshot();
    await assert.rejects(localGit(root, {kind, stash: hash}), {message: "UNTRACKED_IN_THE_WAY"});
    assert.equal(snapshot(), before);
    assert.equal(read("n.txt"), "mine\n");
    assert.equal(git("rev-parse", "stash@{0}"), hash);
  });
}

test("a stash with a new file applies when nothing is in the way, and a pop drops it by its hash", async () => {
  const hash = stashWithNewFile();
  const applied = await localGit(root, {kind: "stashApply", stash: hash});
  assert.equal(applied.stashOutcome?.applied, true);
  assert.equal(read("n.txt"), "from the stash\n");
  assert.equal(git("stash", "list").split("\n").length, 1);
  git("reset", "-q", "--hard");
  git("clean", "-fdq");
  const popped = await localGit(root, {kind: "stashPop", stash: hash});
  assert.equal(popped.stashOutcome?.kept, false);
  assert.equal(git("stash", "list"), "");
});

test("an untracked-file stash is refused over an ignored directory where its file goes", async () => {
  write("d/f", "inside\n");
  git("stash", "push", "-q", "-u");
  const hash = git("rev-parse", "stash@{0}");
  ignore("d");
  write("d", "a file named d\n");
  const before = snapshot();
  await assert.rejects(localGit(root, {kind: "stashApply", stash: hash}), {message: "UNTRACKED_IN_THE_WAY"});
  assert.equal(snapshot(), before);
});

// ---- cherry-pick and revert ----

test("a cherry-pick that adds a file is refused over an ignored file of that name", async () => {
  git("switch", "-qc", "side");
  write("n.txt", "from the commit\n");
  const added = commit("Add n");
  git("switch", "-q", "main");
  ignore("n.txt");
  write("n.txt", "mine\n");
  const before = snapshot();
  await assert.rejects(localGit(root, {kind: "cherryPick", commit: added, expected: rev("HEAD"), noCommit: false}), {message: "IGNORED_IN_THE_WAY"});
  assert.equal(snapshot(), before);
  rmSync(join(root, "n.txt"));
  const picked = await localGit(root, {kind: "cherryPick", commit: added, expected: rev("HEAD"), noCommit: false});
  assert.notEqual(picked.head, before.split("\n")[0]);
  assert.equal(read("n.txt"), "from the commit\n");
});

test("a revert of a deletion is refused over an ignored file of that name", async () => {
  const gone = (git("rm", "-q", "b.txt"), commit("Delete b"));
  ignore("b.txt");
  write("b.txt", "mine\n");
  const before = snapshot();
  await assert.rejects(localGit(root, {kind: "revert", commit: gone, expected: rev("HEAD"), noCommit: false}), {message: "IGNORED_IN_THE_WAY"});
  assert.equal(snapshot(), before);
  assert.equal(read("b.txt"), "mine\n");
  rmSync(join(root, "b.txt"));
  await localGit(root, {kind: "revert", commit: gone, expected: rev("HEAD"), noCommit: false});
  assert.equal(read("b.txt"), "bee\n");
});

// ---- merge and rebase ----

/** `count` small commits on the current branch in one process (`git fast-import`), each changing one of seven files. */
const fastCommits = (count: number) => {
  const branch = git("symbolic-ref", "--short", "HEAD");
  const tip = git("rev-parse", "HEAD");
  let stream = "";
  for (let i = 0; i < count; i++) {
    const data = String(i) + "\n", message = "c" + i + "\n";
    stream += "commit refs/heads/" + branch + "\ncommitter F <f@example.invalid> " + (1_700_000_000 + i) + " +0000\ndata " + message.length + "\n" + message
      + (i === 0 ? "from " + tip + "\n" : "") + "M 100644 inline f" + (i % 7) + ".txt\ndata " + data.length + "\n" + data + "\n";
  }
  execFileSync("git", ["fast-import", "--quiet", "--force"], {cwd: root, input: stream});
};

test("a merge is refused when the other side adds d/f and an ignored file named d is on disk", async () => {
  git("switch", "-qc", "side");
  write("d/f", "x\n");
  commit("Add d/f");
  git("switch", "-q", "main");
  ignore("d");
  write("d", "a file\n");
  const before = snapshot();
  await assert.rejects(localGit(root, {kind: "merge", ref: "refs/heads/side", target: rev("side"), expected: rev("HEAD"), fastForward: true}), {message: "IGNORED_IN_THE_WAY"});
  assert.equal(snapshot(), before);
});

test("a merge is refused for a name that differs only in case from an ignored file (case-folding disks)", async (t) => {
  if (!caseFolding()) { t.skip("this file system tells names apart by case"); return; }
  git("switch", "-qc", "side");
  write("D.txt", "x\n");
  commit("Add D.txt");
  git("switch", "-q", "main");
  ignore("d.txt");
  write("d.txt", "mine\n");
  const before = snapshot();
  await assert.rejects(localGit(root, {kind: "merge", ref: "refs/heads/side", target: rev("side"), expected: rev("HEAD"), fastForward: true}), {message: "IGNORED_IN_THE_WAY"});
  assert.equal(snapshot(), before);
});

test("a rebase is refused when its own commits add and delete a file that an ignored file of that name stands on", async () => {
  git("switch", "-qc", "topic");
  write("n.txt", "added\n");
  commit("Add n");
  git("rm", "-q", "n.txt");
  commit("Delete n");
  git("switch", "-q", "main");
  write("c.txt", "c\n");
  commit("Main moves on");
  git("switch", "-q", "topic");
  ignore("n.txt");
  write("n.txt", "mine\n");
  const before = snapshot();
  await assert.rejects(localGit(root, {kind: "rebase", ref: "refs/heads/main", target: rev("main"), expected: rev("HEAD")}), {message: "IGNORED_IN_THE_WAY"});
  assert.equal(snapshot(), before);
  assert.equal(read("n.txt"), "mine\n");
});

test("a rebase over more commits than the check reads is refused with a pointer to the terminal", async () => {
  git("switch", "-qc", "topic");
  fastCommits(301);
  git("reset", "-q", "--hard");
  git("switch", "-q", "main");
  write("c.txt", "c\n");
  commit("Main moves on");
  git("switch", "-q", "topic");
  const before = snapshot();
  await assert.rejects(localGit(root, {kind: "rebase", ref: "refs/heads/main", target: rev("main"), expected: rev("HEAD")}), (error: Error & {detail?: string}) => error.message === "RESET_BLOCKED" && /Too many commits/.test(error.detail ?? ""));
  assert.equal(snapshot(), before);
});

test("controls: a merge and a rebase with an unrelated ignored file go through", async () => {
  git("switch", "-qc", "side");
  write("n.txt", "x\n");
  commit("Add n");
  git("switch", "-q", "main");
  ignore("junk.log", "build/");
  write("junk.log", "log\n");
  write("build/out", "out\n");
  const merged = await localGit(root, {kind: "merge", ref: "refs/heads/side", target: rev("side"), expected: rev("HEAD"), fastForward: true});
  assert.equal(merged.sequence ?? null, null);
  assert.equal(read("n.txt"), "x\n");
  git("switch", "-q", "side");
  write("e.txt", "e\n");
  commit("Side on");
  git("switch", "-q", "main");
  write("m.txt", "m\n");
  commit("Main on");
  git("switch", "-q", "side");
  await localGit(root, {kind: "rebase", ref: "refs/heads/main", target: rev("main"), expected: rev("HEAD")});
  assert.equal(read("junk.log"), "log\n");
  assert.equal(read("e.txt"), "e\n");
});

// ---- abort ----

/** A merge that deletes a.txt cleanly and stops on a conflict in b.txt. */
const mergeStoppedOnB = async () => {
  git("switch", "-qc", "side");
  git("rm", "-q", "a.txt");
  write("b.txt", "side\n");
  commit("Side deletes a, edits b");
  git("switch", "-q", "main");
  write("b.txt", "main\n");
  commit("Main edits b");
  const started = await localGit(root, {kind: "merge", ref: "refs/heads/side", target: rev("side"), expected: rev("HEAD"), fastForward: false});
  assert.equal(started.sequence?.kind, "merge");
};

test("abort is refused while an ignored file stands where the abort would restore a deleted one", async () => {
  await mergeStoppedOnB();
  assert.equal(existsSync(join(root, "a.txt")), false);
  ignore("a.txt");
  write("a.txt", "mine\n");
  const before = snapshot();
  await assert.rejects(localGit(root, {kind: "abort"}), {message: "UNTRACKED_IN_THE_WAY"});
  assert.equal(snapshot(), before);
  assert.equal(read("a.txt"), "mine\n");
  assert.ok(existsSync(join(root, ".git", "MERGE_HEAD")));
});

test("controls: abort goes through with an unrelated ignored file", async () => {
  await mergeStoppedOnB();
  ignore("junk.log");
  write("junk.log", "log\n");
  const aborted = await localGit(root, {kind: "abort"});
  assert.equal(aborted.sequence ?? null, null);
  assert.equal(read("a.txt"), "one\n");
  assert.equal(read("junk.log"), "log\n");
});

// ---- a renamed directory: Git would carry a new file into it, over an ignored file nobody looked at ----

type Moved = "cherryPick" | "revert" | "merge" | "rebase" | "stashApply" | "stashPop";
/** `dir/` is renamed to `newdir/` on main while another line adds `dir/n.txt`; an ignored `newdir/n.txt` is on disk. Returns the request. */
async function directoryMovedUnder(kind: Moved) {
  write("dir/x.txt", "x\n"); write("dir/y.txt", "y\n");
  commit("Add dir");
  let request: Parameters<typeof localGit>[1];
  if (kind === "stashApply" || kind === "stashPop") {
    write("dir/n.txt", "new\n");
    git("add", "dir/n.txt");
    git("stash", "push", "-q");
    request = {kind, stash: git("rev-parse", "stash@{0}")};
  } else if (kind === "revert") {
    write("dir/n.txt", "new\n");
    commit("Add n");
    git("rm", "-q", "dir/n.txt");
    request = {kind, commit: commit("Delete n"), expected: "", noCommit: false};
  } else {
    git("switch", "-qc", "side");
    write("dir/n.txt", "new\n");
    const added = commit("Add n");
    git("switch", "-q", "main");
    request = kind === "cherryPick" ? {kind, commit: added, expected: "", noCommit: false}
      : kind === "merge" ? {kind, ref: "refs/heads/side", target: rev("side"), expected: "", fastForward: false}
      : {kind, ref: "refs/heads/main", target: "", expected: ""};
  }
  git("mv", "dir", "newdir");
  const moved = commit("Rename dir");
  if (kind === "rebase") { git("switch", "-q", "side"); (request as {target: string}).target = moved; }
  (request as {expected?: string}).expected = rev("HEAD");
  ignore("newdir/n.txt");
  write("newdir/n.txt", "mine\n");
  return request;
}

for (const kind of ["cherryPick", "revert", "merge", "rebase", "stashApply", "stashPop"] as const) {
  test(kind + " does not carry a new file into a renamed directory over an ignored file", async () => {
    const request = await directoryMovedUnder(kind);
    await localGit(root, request).catch(() => null);
    assert.equal(read("newdir/n.txt"), "mine\n");
  });
}

// ---- a file against a directory: Git moves the loser aside as `<name>~<label>`, over whatever has that name ----

/**
 * main has a file `d` (ours), the other line a directory `d/` with `d/f` (theirs); `companion`, when given, is an ignored file standing
 * where Git would put the loser. Returns the request and the name Git uses.
 */
async function fileAgainstDirectory(kind: Moved, companion: string | null) {
  let request: Parameters<typeof localGit>[1];
  if (kind === "stashApply" || kind === "stashPop") {
    write("d/f", "inside\n");
    git("add", "d/f");
    git("stash", "push", "-q");
    request = {kind, stash: git("rev-parse", "stash@{0}")};
    write("d", "file d\n");
    commit("Add file d");
  } else if (kind === "revert") {
    write("d/f", "inside\n");
    commit("Add d/f");
    git("rm", "-q", "d/f");
    request = {kind, commit: commit("Delete d/f"), expected: "", noCommit: false};
    write("d", "file d\n");
    commit("Add file d");
  } else {
    git("switch", "-qc", "side");
    write("d/f", "inside\n");
    const theirs = commit("Add d/f");
    git("switch", "-q", "main");
    write("d", "file d\n");
    commit("Add file d");
    if (kind === "rebase") git("switch", "-q", "side");
    request = kind === "cherryPick" ? {kind, commit: theirs, expected: "", noCommit: false}
      : kind === "merge" ? {kind, ref: "refs/heads/side", target: theirs, expected: "", fastForward: false}
      : {kind, ref: "refs/heads/main", target: rev("main"), expected: ""};
  }
  (request as {expected?: string}).expected = rev("HEAD");
  if (companion) { ignore(companion); write(companion, "mine\n"); }
  return request;
}

const companionOf = {cherryPick: "d~HEAD", revert: "d~HEAD", merge: "d~HEAD", rebase: "d~HEAD", stashApply: "d~Updated upstream", stashPop: "d~Updated upstream"} as const;
for (const kind of ["cherryPick", "revert", "merge", "rebase", "stashApply", "stashPop"] as const) {
  test(kind + " is refused before it changes anything when the name Git gives a file/directory conflict is taken", async () => {
    const request = await fileAgainstDirectory(kind, companionOf[kind]);
    const before = snapshot();
    // A pick, a revert and a rebase refuse earlier, at any possible file against a directory (`file-dir-guard-git.test.ts`).
    const codes = ["cherryPick", "revert", "rebase"].includes(kind) ? ["RESET_BLOCKED"] : ["UNTRACKED_IN_THE_WAY", "IGNORED_IN_THE_WAY"];
    await assert.rejects(localGit(root, request), (error: Error) => codes.includes(error.message));
    assert.equal(snapshot(), before);
    assert.equal(read(companionOf[kind]), "mine\n");
  });
  test("control: " + kind + " goes on (or, for a pick, a revert and a rebase, is refused as a possible file against a directory) when nothing has the companion's name", async () => {
    const request = await fileAgainstDirectory(kind, null);
    if (["cherryPick", "revert", "rebase"].includes(kind)) await assert.rejects(localGit(root, request), (error: Error) => error.message === "RESET_BLOCKED");
    else await localGit(root, request);
  });
}

test("controls: a `~` name that is no companion of anything in play, and an editor's backup, do not stop a merge", async () => {
  const request = await fileAgainstDirectory("merge", null);
  ignore("zz~HEAD", "a.txt~");
  write("zz~HEAD", "mine\n");
  write("a.txt~", "backup\n");
  await localGit(root, request);
  assert.equal(read("zz~HEAD"), "mine\n");
  assert.equal(read("a.txt~"), "backup\n");
});
