import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";

let parent: string, root: string;
const run = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
const git = (...args: string[]) => run(root, ...args);
const service = () => import("../src/adapters/bb/local-git.ts");
const head = () => git("rev-parse", "HEAD");
const commitOn = (file: string, text: string, message: string) => { writeFileSync(join(root, file), text); git("add", "-A"); git("commit", "-qm", message); return head(); };
const read = (file: string) => readFileSync(join(root, file), "utf8");
const reflog = async (offset?: number, path = root) => { const { localGit } = await service(); return (await localGit(path, { kind: "reflog", ...(offset === undefined ? {} : { offset }) })).reflog!; };
const undo = async (index = 0, expected = head()) => {
  const { localGit } = await service();
  const entries = (await reflog()).entries;
  return localGit(root, { kind: "reflogUndo", entry: entries[index]!.id, expected });
};

/** The detail a refusal carries, for the agent and the logs. */
const detailOf = (pattern: RegExp) => (error: unknown) => error instanceof Error && error.message === "UNDO_REFUSED" && pattern.test((error as {detail?: string}).detail ?? "");

let c1: string, c2: string;
beforeEach(async () => {
  parent = realpathSync(mkdtempSync(join(tmpdir(), "git-reflog-test-")));
  root = join(parent, "work");
  execFileSync("git", ["init", "-q", "-b", "main", root]);
  git("config", "user.name", "Fixture");
  git("config", "user.email", "fixture@example.invalid");
  c1 = commitOn("a.txt", "one\n", "First");
  c2 = commitOn("b.txt", "two\n", "Second");
});
afterEach(() => rmSync(parent, { recursive: true, force: true }));

test("lists the entries newest first with the full hash, a kind, an ISO time and a selector", async () => {
  const { entries, more } = await reflog();
  assert.equal(more, false);
  assert.deepEqual(entries.map(entry => [entry.selector, entry.hash, entry.previous, entry.kind]), [
    ["HEAD@{0}", c2, c1, "commit"], ["HEAD@{1}", c1, null, "commit-initial"],
  ]);
  assert.match(entries[0]!.time, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);
  assert.equal(entries[0]!.subject, "commit: Second");
});

test("an empty repository has an empty reflog", async () => {
  const empty = join(parent, "empty");
  execFileSync("git", ["init", "-q", "-b", "main", empty]);
  assert.deepEqual(await reflog(0, realpathSync(empty)), { entries: [], more: false, truncated: false });
});

test("a hundred entries make a page; the offset reads the rest", async () => {
  for (let index = 0; index < 103; index++) git("commit", "-q", "--allow-empty", "-m", "Empty " + index);
  const first = await reflog();
  assert.equal(first.entries.length, 100);
  assert.equal(first.more, true);
  assert.equal(first.entries[0]!.selector, "HEAD@{0}");
  const rest = await reflog(100);
  assert.equal(rest.entries.length, 5);
  assert.equal(rest.more, false);
  assert.equal(rest.entries[0]!.selector, "HEAD@{100}");
  assert.equal((await reflog(500)).entries.length, 0);
});

test("a message with control and direction characters is shown as code points and cut", async () => {
  git("commit", "-q", "--allow-empty", "-m", "evil \u202e text \u0007 `quote` " + "y".repeat(500));
  const subject = (await reflog()).entries[0]!.subject;
  assert.ok(subject.startsWith("commit: evil U+202E text U+0007 quote"));
  assert.ok([...subject].length <= 200);
  assert.equal(/[\u202e\u0007`]/.test(subject), false);
});

test("real operations are classified", async () => {
  git("commit", "-q", "--amend", "-m", "Second, amended");
  git("switch", "-qc", "topic");
  commitOn("t.txt", "t\n", "Topic");
  git("switch", "-q", "main");
  git("merge", "-q", "--no-ff", "-m", "Merge topic", "topic");
  git("reset", "-q", "--hard", "HEAD~1");
  git("cherry-pick", "topic");
  git("revert", "--no-edit", "HEAD");
  git("branch", "side");
  const kinds = (await reflog()).entries.map(entry => entry.kind);
  assert.deepEqual(kinds, ["revert", "cherry-pick", "reset", "merge", "switch", "commit", "switch", "amend", "commit", "commit-initial"]);
});

test("a commit is undone with a soft reset: the changes stay staged", async () => {
  const result = await undo();
  assert.equal(head(), c1);
  assert.equal(git("diff", "--cached", "--name-only"), "b.txt");
  assert.deepEqual(result.moved, { previous: c2, target: c1, how: "soft" });
  assert.equal(result.head, c1);
});

test("the latest commit of a plugin-made commit is undoable too", async () => {
  const { localGit } = await service();
  // On a branch that is not protected: the commit check refuses main.
  git("switch", "-qc", "work");
  writeFileSync(join(root, "p.txt"), "p\n");
  git("add", "p.txt");
  const state = await localGit(root, { kind: "status" });
  const made = await localGit(root, { kind: "commit", message: "By the plugin", expected: state.snapshot! });
  const top = (await reflog()).entries[0]!;
  assert.deepEqual({ kind: top.kind, undoable: top.undoable, hash: top.hash }, { kind: "commit", undoable: true, hash: made.head });
  await undo();
  assert.equal(head(), c2);
});

test("undo of an undo is an ordinary entry: the commit comes back", async () => {
  await undo();
  assert.equal(head(), c1);
  const top = (await reflog()).entries[0]!;
  assert.deepEqual({ kind: top.kind, undoable: top.undoable, how: top.how, target: top.target }, { kind: "reset", undoable: true, how: "keep", target: c2 });
  await undo();
  assert.equal(head(), c2);
  assert.equal(git("status", "--porcelain"), "");
});

test("an amend is undone to the commit it replaced, with the new content staged", async () => {
  writeFileSync(join(root, "b.txt"), "two, changed\n");
  git("commit", "-q", "-a", "--amend", "-m", "Second, amended");
  const amended = head();
  assert.notEqual(amended, c2);
  await undo();
  assert.equal(head(), c2);
  assert.equal(git("diff", "--cached", "--name-only"), "b.txt");
});

test("a hard reset is undone: its commits come back, its lost local edits do not, and the row says so", async () => {
  git("reset", "-q", "--hard", c1);
  writeFileSync(join(root, "a.txt"), "edit made after\n");
  const top = (await reflog()).entries[0]!;
  assert.equal(top.note, "reset-may-have-lost-work");
  // A keep reset back refuses over the local edit only if the files differ: here a.txt is the same in both commits.
  await undo();
  assert.equal(head(), c2);
  assert.equal(read("b.txt"), "two\n");
  assert.equal(read("a.txt"), "edit made after\n");
});

test("undo refuses with Git's reason when a local edit is in the way, and moves nothing", async () => {
  const { localGit } = await service();
  commitOn("a.txt", "one, changed\n", "Third");
  git("reset", "-q", "--hard", c2);
  writeFileSync(join(root, "a.txt"), "local edit\n");
  const entries = (await reflog()).entries;
  assert.equal(entries[0]!.undoable, true);
  await assert.rejects(localGit(root, { kind: "reflogUndo", entry: entries[0]!.id, expected: c2 }), /RESET_BLOCKED/);
  assert.equal(head(), c2);
  assert.equal(read("a.txt"), "local edit\n");
});

test("undo refuses over an untracked file where the commits it brings back have a tracked one", async () => {
  const { localGit } = await service();
  git("reset", "-q", "--hard", c1);
  writeFileSync(join(root, "b.txt"), "untracked b\n");
  const entries = (await reflog()).entries;
  await assert.rejects(localGit(root, { kind: "reflogUndo", entry: entries[0]!.id, expected: c1 }), /UNTRACKED_IN_THE_WAY/);
  assert.equal(head(), c1);
  assert.equal(read("b.txt"), "untracked b\n");
});

test("a switch is undone back to the branch it left, only on a clean copy", async () => {
  const { localGit } = await service();
  git("switch", "-qc", "topic");
  let top = (await reflog()).entries[0]!;
  assert.deepEqual({ kind: top.kind, how: top.how, switchTo: top.switchTo, undoable: top.undoable }, { kind: "switch", how: "switch", switchTo: "main", undoable: true });
  writeFileSync(join(root, "dirty.txt"), "x\n");
  top = (await reflog()).entries[0]!;
  assert.deepEqual({ undoable: top.undoable, reason: top.reason }, { undoable: false, reason: "dirty" });
  await assert.rejects(localGit(root, { kind: "reflogUndo", entry: top.id, expected: head() }), /UNDO_REFUSED/);
  assert.equal(git("branch", "--show-current"), "topic");
  rmSync(join(root, "dirty.txt"));
  const result = await undo();
  assert.equal(git("branch", "--show-current"), "main");
  assert.deepEqual(result.moved, { previous: c2, target: c2, how: "switch" });
  assert.equal(result.branch, "main");
});

test("a switch away from a detached head goes back to that commit, detached", async () => {
  git("switch", "-q", "--detach", c1);
  git("switch", "-q", "main");
  await undo();
  assert.equal(git("branch", "--show-current"), "");
  assert.equal(head(), c1);
});

test("a switch to a branch deleted since is refused with the reason", async () => {
  const { localGit } = await service();
  git("switch", "-qc", "gone");
  git("switch", "-q", "main");
  git("switch", "-q", "gone");
  git("switch", "-q", "main");
  git("branch", "-D", "gone");
  const top = (await reflog()).entries[0]!;
  assert.equal(top.undoable, true);
  await assert.rejects(localGit(root, { kind: "reflogUndo", entry: top.id, expected: head() }), /UNDO_REFUSED/);
  assert.equal(git("branch", "--show-current"), "main");
});

test("a switch back to a branch held by another worktree is refused like a switch", async () => {
  const { localGit } = await service();
  git("switch", "-qc", "topic");
  git("switch", "-q", "main");
  git("switch", "-q", "topic");
  git("switch", "-q", "main");
  git("worktree", "add", "-q", join(parent, "linked"), "topic");
  const top = (await reflog()).entries[0]!;
  assert.equal(top.switchTo, "topic");
  const result = await localGit(root, { kind: "reflogUndo", entry: top.id, expected: head() });
  assert.equal(result.text, "BRANCH_OCCUPIED");
  assert.equal(git("branch", "--show-current"), "main");
});

test("a merge (fast-forward, and a merge commit) is undone through the same path", async () => {
  git("switch", "-qc", "topic");
  const t = commitOn("t.txt", "t\n", "Topic");
  git("switch", "-q", "main");
  git("merge", "-q", "--ff-only", "topic");
  assert.equal(head(), t);
  assert.equal((await reflog()).entries[0]!.kind, "merge");
  await undo();
  assert.equal(head(), c2);
  git("merge", "-q", "--no-ff", "-m", "Merge topic", "topic");
  assert.equal((await reflog()).entries[0]!.kind, "merge");
  await undo();
  assert.equal(head(), c2);
  assert.equal(existsSync(join(root, "t.txt")), false);
});

test("a finished rebase is undone as a whole, to where the branch was before", async () => {
  git("switch", "-qc", "topic", c1);
  commitOn("t1.txt", "t1\n", "Topic one");
  const before = commitOn("t2.txt", "t2\n", "Topic two");
  git("rebase", "-q", "main");
  const after = head();
  assert.notEqual(after, before);
  const entries = (await reflog()).entries;
  assert.equal(entries[0]!.kind, "rebase");
  assert.deepEqual({ undoable: entries[0]!.undoable, target: entries[0]!.target }, { undoable: true, target: before });
  assert.equal(entries[1]!.undoable, false);
  assert.equal(entries[1]!.reason, "rebase-step");
  await undo();
  assert.equal(head(), before);
  assert.equal(git("branch", "--show-current"), "topic");
});

test("the clone entry cannot be undone, and an old entry is not the latest", async () => {
  const { localGit } = await service();
  const bare = join(parent, "origin.git");
  execFileSync("git", ["clone", "-q", "--bare", "--", root, bare]);
  const { cloneLocal } = await service();
  const copy = await cloneLocal(bare, join(parent, "copy"));
  const entries = (await localGit(copy, { kind: "reflog" })).reflog!.entries;
  assert.deepEqual({ kind: entries[0]!.kind, undoable: entries[0]!.undoable, reason: entries[0]!.reason }, { kind: "clone", undoable: false, reason: "not-reversible" });
  await assert.rejects(localGit(copy, { kind: "reflogUndo", entry: entries[0]!.id, expected: entries[0]!.hash }), /UNDO_REFUSED/);
  const old = (await reflog()).entries[1]!;
  await assert.rejects(localGit(root, { kind: "reflogUndo", entry: old.id, expected: head() }), /UNDO_REFUSED/);
  assert.equal(head(), c2);
});

test("an undo is refused when HEAD moved since it was shown, when the entry is gone, and while an operation is in progress", async () => {
  const { localGit } = await service();
  const entries = (await reflog()).entries;
  const shown = head();
  await assert.rejects(localGit(root, { kind: "reflogUndo", entry: entries[0]!.id, expected: c1 }), /STALE_HEAD/);
  const next = commitOn("n.txt", "n\n", "Newer");
  await assert.rejects(localGit(root, { kind: "reflogUndo", entry: entries[0]!.id, expected: next }), /UNDO_REFUSED/);
  await assert.rejects(localGit(root, { kind: "reflogUndo", entry: "1:" + "1".repeat(40) + ":" + "2".repeat(40), expected: next }), /STALE_ENTRY/);
  assert.equal(head(), next);
  assert.notEqual(shown, next);
  git("switch", "-qc", "topic", c1);
  commitOn("m.txt", "topic\n", "Topic m");
  git("switch", "-q", "main");
  commitOn("m.txt", "main\n", "Main m");
  try { git("merge", "topic"); } catch { /* conflict on purpose */ }
  const rows = (await reflog()).entries;
  assert.equal(rows[0]!.undoable, false);
  assert.equal(rows[0]!.reason, "sequence");
  await assert.rejects(localGit(root, { kind: "reflogUndo", entry: rows[0]!.id, expected: head() }), /UNDO_REFUSED/);
});

test("an unreadable log falls back to Git's own reflog (the reftable format has no log file)", async () => {
  const table = join(parent, "table");
  try { execFileSync("git", ["init", "-q", "--ref-format=reftable", "-b", "main", table]); } catch { return; }
  const tableRoot = realpathSync(table);
  run(tableRoot, "config", "user.name", "Fixture");
  run(tableRoot, "config", "user.email", "fixture@example.invalid");
  writeFileSync(join(tableRoot, "f.txt"), "1\n");
  run(tableRoot, "add", "-A");
  run(tableRoot, "commit", "-qm", "One");
  const one = run(tableRoot, "rev-parse", "HEAD");
  writeFileSync(join(tableRoot, "f.txt"), "2\n");
  run(tableRoot, "commit", "-qam", "Two");
  const { localGit } = await service();
  const entries = (await localGit(tableRoot, { kind: "reflog" })).reflog!.entries;
  assert.deepEqual(entries.map(entry => entry.kind), ["commit", "commit-initial"]);
  assert.equal(entries[0]!.previous, one);
  await localGit(tableRoot, { kind: "reflogUndo", entry: entries[0]!.id, expected: entries[0]!.hash });
  assert.equal(run(tableRoot, "rev-parse", "HEAD"), one);
});

test("a linked worktree has its own reflog", async () => {
  const { localGit } = await service();
  git("worktree", "add", "-q", "-b", "linked-branch", join(parent, "linked"));
  const linked = realpathSync(join(parent, "linked"));
  writeFileSync(join(linked, "l.txt"), "l\n");
  run(linked, "add", "-A");
  run(linked, "commit", "-qm", "In linked");
  const entries = (await localGit(linked, { kind: "reflog" })).reflog!.entries;
  assert.equal(entries[0]!.subject, "commit: In linked");
  // Git also logs the worktree's creation; those entries are its own, not main's.
  assert.deepEqual(entries.slice(1).map(entry => entry.subject), ["reset: moving to HEAD", ""]);
  assert.equal(entries.every(entry => entry.subject !== "commit: Second"), true);
});

test("a branch whose name is only hex digits is a branch: the switch goes back to it, not to a detached head", async () => {
  git("switch", "-qc", "deadbeef");
  commitOn("x.txt", "x\n", "On deadbeef");
  git("switch", "-q", "main");
  const top = (await reflog()).entries[0]!;
  assert.deepEqual({ how: top.how, switchTo: top.switchTo }, { how: "switch", switchTo: "deadbeef" });
  await undo();
  assert.equal(git("branch", "--show-current"), "deadbeef");
});

test("a switch away from something that is a tag, not a branch, cannot be undone, and the text says so", async () => {
  const { localGit } = await service();
  git("switch", "-qc", "rel");
  git("switch", "-q", "main");
  git("branch", "-D", "rel");
  git("tag", "rel");
  const top = (await reflog()).entries[0]!;
  await assert.rejects(localGit(root, { kind: "reflogUndo", entry: top.id, expected: head() }), detailOf(/rel was not a branch/));
  assert.equal(git("branch", "--show-current"), "main");
});

test("a branch that is gone says it is gone", async () => {
  const { localGit } = await service();
  git("switch", "-qc", "later");
  git("switch", "-q", "main");
  git("branch", "-D", "later");
  const top = (await reflog()).entries[0]!;
  await assert.rejects(localGit(root, { kind: "reflogUndo", entry: top.id, expected: head() }), detailOf(/later is gone/));
});

test("a log that was cut says so: the newest entries kept, and `truncated`", async () => {
  const { readLimits } = await import("../src/adapters/bb/reflog-git.ts");
  assert.equal((await reflog()).truncated, false);
  for (let index = 0; index < 4; index++) git("commit", "-q", "--allow-empty", "-m", "Empty " + index);
  const before = readLimits.kept;
  readLimits.kept = 3;
  try {
    const cut = await reflog();
    assert.equal(cut.entries.length, 3);
    assert.equal(cut.truncated, true);
    assert.equal(cut.entries[0]!.subject, "commit: Empty 3");
  } finally { readLimits.kept = before; }
});

test("the fallback listing cut at its size says so", async () => {
  const table = join(parent, "table2");
  try { execFileSync("git", ["init", "-q", "--ref-format=reftable", "-b", "main", table]); } catch { return; }
  const tableRoot = realpathSync(table);
  run(tableRoot, "config", "user.name", "Fixture");
  run(tableRoot, "config", "user.email", "fixture@example.invalid");
  for (let index = 0; index < 12; index++) run(tableRoot, "commit", "-q", "--allow-empty", "-m", "Empty " + index);
  const { localGit } = await service();
  const { readLimits } = await import("../src/adapters/bb/reflog-git.ts");
  assert.equal((await localGit(tableRoot, { kind: "reflog" })).reflog!.truncated, false);
  const before = readLimits.fallback;
  readLimits.fallback = 400;
  try {
    const cut = (await localGit(tableRoot, { kind: "reflog" })).reflog!;
    assert.equal(cut.truncated, true);
    assert.ok(cut.entries.length > 0 && cut.entries.length < 12);
    assert.equal(cut.entries[0]!.subject, "commit: Empty 11");
  } finally { readLimits.fallback = before; }
});

test("a branch with a letter, a plus or an at sign in its name is switched back to by name", async () => {
  for (const name of ["\u00fc+x", "feature@1", "fix#2"]) {
    git("switch", "-qc", name);
    git("switch", "-q", "main");
    await undo();
    assert.equal(git("branch", "--show-current"), name);
    git("switch", "-q", "main");
  }
});

for (const variant of ["an untracked file", "an edit of a tracked file"] as const) {
  test("an undo that goes back with --keep over a merge that turned a file into a submodule is refused, with " + variant + " in it", async () => {
    const { localGit } = await service();
    commitOn("sm", "a file\n", "A file named sm");
    const before = head();
    const pointer = run(root, "commit-tree", "4b825dc642cb6eb9a060e54bf8d69288fbee4904", "-m", "pointer");
    git("switch", "-qc", "topic");
    git("rm", "-q", "sm");
    git("update-index", "--add", "--cacheinfo", "160000," + pointer + ",sm");
    git("commit", "-qm", "sm becomes a submodule");
    git("switch", "-q", "main");
    git("merge", "-q", "--ff-only", "topic");
    const merged = head();
    // The merge made `sm` an empty directory: the owner's own repository goes there.
    execFileSync("git", ["init", "-q", join(root, "sm")]);
    writeFileSync(join(root, "sm", "tracked.txt"), "in the submodule\n");
    if (variant === "an edit of a tracked file") {
      execFileSync("git", ["-C", join(root, "sm"), "add", "-A"]);
      execFileSync("git", ["-C", join(root, "sm"), "-c", "user.name=N", "-c", "user.email=n@example.invalid", "commit", "-qm", "Nested"]);
      writeFileSync(join(root, "sm", "tracked.txt"), "edited in the submodule\n");
    }
    writeFileSync(join(root, "sm", "work.txt"), "work\n");
    const top = (await reflog()).entries[0]!;
    assert.deepEqual({ kind: top.kind, undoable: top.undoable, how: top.how, target: top.target }, { kind: "merge", undoable: true, how: "keep", target: before });
    await assert.rejects(localGit(root, { kind: "reflogUndo", entry: top.id, expected: merged }), /RESET_BLOCKED/);
    assert.equal(head(), merged);
    assert.equal(read("sm/work.txt"), "work\n");
    assert.equal(read("sm/tracked.txt"), variant === "an edit of a tracked file" ? "edited in the submodule\n" : "in the submodule\n");
    assert.equal(existsSync(join(root, "sm", ".git")), true);
  });
}

/** A branch `f` that has no tracked `path` (the ignore rule is committed there), the working copy left on `f`; main tracks `path` as a file. */
function branchWithout(path: string, ignore: string) {
  commitOn(path, "v\n", "main tracks " + path);
  git("switch", "-qc", "f");
  git("rm", "-q", path);
  writeFileSync(join(root, ".gitignore"), ignore + "\n");
  git("add", "-A");
  git("commit", "-qm", "f does not track " + path);
  git("switch", "-q", "main");
  git("switch", "-q", "f");
}
const refusedUndo = async (pattern: RegExp) => {
  const { localGit } = await service();
  const top = (await reflog()).entries[0]!;
  assert.deepEqual({ kind: top.kind, how: top.how, undoable: top.undoable }, { kind: "switch", how: "switch", undoable: true });
  await assert.rejects(localGit(root, { kind: "reflogUndo", entry: top.id, expected: head() }), pattern);
  assert.equal(git("branch", "--show-current"), "f");
};

test("an undo of a switch is refused where the branch it goes back to would overwrite an ignored file", async () => {
  branchWithout("cfg.local", "cfg.local");
  writeFileSync(join(root, "cfg.local"), "SECRET\n");
  await refusedUndo(/UNTRACKED_IN_THE_WAY/);
  assert.equal(read("cfg.local"), "SECRET\n");
});

test("an undo of a switch is refused where an ignored directory stands in place of a file of the branch it goes back to", async () => {
  branchWithout("build", "build/");
  mkdirSync(join(root, "build"));
  writeFileSync(join(root, "build", "cache.bin"), "cache\n");
  await refusedUndo(/UNTRACKED_IN_THE_WAY/);
  assert.equal(read("build/cache.bin"), "cache\n");
});

test("an undo of a switch is refused where a submodule would be replaced by a file of the branch it goes back to", async () => {
  commitOn("sm", "a file\n", "A file named sm");
  const pointer = run(root, "commit-tree", "4b825dc642cb6eb9a060e54bf8d69288fbee4904", "-m", "pointer");
  git("switch", "-qc", "f");
  git("rm", "-q", "sm");
  git("update-index", "--add", "--cacheinfo", "160000," + pointer + ",sm");
  git("commit", "-qm", "sm becomes a submodule");
  git("switch", "-q", "main");
  git("switch", "-q", "f");
  execFileSync("git", ["init", "-q", join(root, "sm")]);
  writeFileSync(join(root, "sm", "work.txt"), "work\n");
  await refusedUndo(/RESET_BLOCKED/);
  assert.equal(read("sm/work.txt"), "work\n");
  assert.equal(existsSync(join(root, "sm", ".git")), true);
});

test("an undo of a switch with nothing in the way still goes through, over an ignored file of another name", async () => {
  branchWithout("cfg.local", "cfg.local\nother.log");
  writeFileSync(join(root, "other.log"), "log\n");
  const { localGit } = await service();
  const top = (await reflog()).entries[0]!;
  await localGit(root, { kind: "reflogUndo", entry: top.id, expected: head() });
  assert.equal(git("branch", "--show-current"), "main");
  assert.equal(read("other.log"), "log\n");
  assert.equal(read("cfg.local"), "v\n");
});

/** The merge `main` ← `topic` that is a fast-forward and turns the file `sm` into a submodule, with work in the new directory. */
function mergeIntoSubmodule() {
  commitOn("sm", "a file\n", "A file named sm");
  const before = head();
  const pointer = run(root, "commit-tree", "4b825dc642cb6eb9a060e54bf8d69288fbee4904", "-m", "pointer");
  git("switch", "-qc", "topic");
  git("rm", "-q", "sm");
  git("update-index", "--add", "--cacheinfo", "160000," + pointer + ",sm");
  git("commit", "-qm", "sm becomes a submodule");
  git("switch", "-q", "main");
  git("merge", "-q", "--ff-only", "topic");
  execFileSync("git", ["init", "-q", join(root, "sm")]);
  writeFileSync(join(root, "sm", "work.txt"), "work\n");
  return { before, merged: head() };
}

test("the older undo of a finished merge is refused where it would remove a submodule's work", async () => {
  const { localGit } = await service();
  const { before, merged } = mergeIntoSubmodule();
  await assert.rejects(localGit(root, { kind: "undo", to: before, expected: merged }), /RESET_BLOCKED/);
  assert.equal(head(), merged);
  assert.equal(read("sm/work.txt"), "work\n");
  assert.equal(existsSync(join(root, "sm", ".git")), true);
});

test("the older undo is refused over an ignored file where the merged branch brought a tracked one, and goes through when nothing is in the way", async () => {
  const { localGit } = await service();
  git("switch", "-qc", "topic");
  commitOn("added.txt", "from topic\n", "Topic adds a file");
  git("switch", "-q", "main");
  const before = head();
  git("merge", "-q", "--ff-only", "topic");
  const merged = head();
  // Going back removes `added.txt`; an ignored file elsewhere is not in the way.
  writeFileSync(join(root, ".git", "info", "exclude"), "other.log\n");
  writeFileSync(join(root, "other.log"), "log\n");
  await localGit(root, { kind: "undo", to: before, expected: merged });
  assert.equal(head(), before);
  assert.equal(read("other.log"), "log\n");
  assert.equal(existsSync(join(root, "added.txt")), false);
});

/** A commit `D` on a side branch that tracks `cfg.local`, the working copy left on main after a detour through `D` detached. */
function detachedDetour() {
  git("switch", "-qc", "f");
  const tracked = commitOn("cfg.local", "v\n", "f tracks cfg.local");
  git("switch", "-q", "--detach", tracked);
  git("switch", "-q", "main");
  return tracked;
}

test("an undo of a switch away from a detached commit is refused where going back would overwrite an ignored file", async () => {
  const { localGit } = await service();
  const detached = detachedDetour();
  writeFileSync(join(root, ".git", "info", "exclude"), "cfg.local\n");
  writeFileSync(join(root, "cfg.local"), "SECRET\n");
  const top = (await reflog()).entries[0]!;
  assert.deepEqual({ kind: top.kind, how: top.how, undoable: top.undoable, switchTo: top.switchTo }, { kind: "switch", how: "switch", undoable: true, switchTo: detached });
  await assert.rejects(localGit(root, { kind: "reflogUndo", entry: top.id, expected: head() }), /UNTRACKED_IN_THE_WAY/);
  assert.equal(git("branch", "--show-current"), "main");
  assert.equal(read("cfg.local"), "SECRET\n");
});

test("an undo of a switch away from a detached commit goes through with nothing in the way", async () => {
  const { localGit } = await service();
  const detached = detachedDetour();
  const top = (await reflog()).entries[0]!;
  await localGit(root, { kind: "reflogUndo", entry: top.id, expected: head() });
  assert.equal(git("branch", "--show-current"), "");
  assert.equal(head(), detached);
  assert.equal(read("cfg.local"), "v\n");
});

for (const flag of ["--assume-unchanged", "--skip-worktree"]) {
  test("an undo of a switch over an edit of a file marked " + flag.slice(2) + " is refused as RESET_BLOCKED, not with Git's raw refusal", async () => {
    const { localGit } = await service();
    commitOn("a.txt", "on main\n", "a.txt on main");
    git("switch", "-qc", "f");
    commitOn("a.txt", "on f\n", "a.txt on f");
    git("switch", "-q", "main");
    git("switch", "-q", "f");
    git("update-index", flag, "a.txt");
    writeFileSync(join(root, "a.txt"), "local edit Git does not show\n");
    assert.equal(git("status", "--porcelain"), "");
    const top = (await reflog()).entries[0]!;
    assert.equal(top.undoable, true);
    await assert.rejects(localGit(root, { kind: "reflogUndo", entry: top.id, expected: head() }), error => error instanceof Error && error.message === "RESET_BLOCKED" && /marked assume-unchanged or skip-worktree/.test((error as { detail?: string }).detail ?? ""));
    assert.equal(git("branch", "--show-current"), "f");
    assert.equal(read("a.txt"), "local edit Git does not show\n");
  });
}
