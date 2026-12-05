import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { gitAction, reads, type GitResult } from "../src/core/git.ts";

let parent: string, bare: string, root: string;
const run = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
const git = (...args: string[]) => run(root, ...args);
const service = () => import("../src/adapters/bb/local-git.ts");
const head = () => git("rev-parse", "HEAD");
const commitOn = (file: string, text: string, message: string) => { writeFileSync(join(root, file), text); git("add", "-A"); git("commit", "-qm", message); return head(); };
const read = (file: string) => readFileSync(join(root, file), "utf8");
const staged = () => git("diff", "--cached", "--name-only").split("\n").filter(Boolean);
const preview = async (target: string, mode: "soft" | "mixed" | "hard" | "keep") => {
  const { localGit } = await service();
  return (await localGit(root, { kind: "resetPreview", target, mode })).resetPreview!;
};

let c1: string, c2: string, c3: string;
beforeEach(async () => {
  parent = realpathSync(mkdtempSync(join(tmpdir(), "git-reset-test-")));
  const seed = join(parent, "seed");
  execFileSync("git", ["init", "-q", "-b", "main", seed]);
  run(seed, "config", "user.name", "Fixture");
  run(seed, "config", "user.email", "fixture@example.invalid");
  writeFileSync(join(seed, "a.txt"), "one\n");
  run(seed, "add", "-A");
  run(seed, "commit", "-qm", "Initial");
  bare = join(parent, "origin.git");
  execFileSync("git", ["clone", "-q", "--bare", "--", seed, bare]);
  const { cloneLocal } = await service();
  root = await cloneLocal(bare, join(parent, "work"));
  git("config", "user.name", "Fixture");
  git("config", "user.email", "fixture@example.invalid");
  c1 = head();
  c2 = commitOn("b.txt", "two\n", "Second");
  git("push", "-q", "origin", "main");
  c3 = commitOn("c.txt", "three\n", "Third");
});
afterEach(() => rmSync(parent, { recursive: true, force: true }));

test("reflog and resetPreview are reads; reset and reflogUndo are writes with strict fields", () => {
  assert.ok(reads.has("reflog") && reads.has("resetPreview"));
  assert.ok(!reads.has("reset") && !reads.has("reflogUndo"));
  const hash = "a".repeat(40), state = "b".repeat(64);
  assert.equal(gitAction.safeParse({ kind: "reset", target: hash, mode: "soft", expected: hash }).success, true);
  assert.equal(gitAction.safeParse({ kind: "reset", target: hash, mode: "mixed", expected: hash }).success, true);
  assert.equal(gitAction.safeParse({ kind: "reset", target: hash, mode: "hard", expected: hash }).success, false);
  assert.equal(gitAction.safeParse({ kind: "reset", target: hash, mode: "keep", expected: hash }).success, false);
  assert.equal(gitAction.safeParse({ kind: "reset", target: hash, mode: "hard", expected: hash, state }).success, true);
  assert.equal(gitAction.safeParse({ kind: "reset", target: "main", mode: "soft", expected: hash }).success, false);
  assert.equal(gitAction.safeParse({ kind: "reset", target: hash, mode: "bogus", expected: hash }).success, false);
  assert.equal(gitAction.safeParse({ kind: "resetPreview", target: "HEAD~2", mode: "hard" }).success, true);
  assert.equal(gitAction.safeParse({ kind: "resetPreview", target: "-x", mode: "hard" }).success, false);
  assert.equal(gitAction.safeParse({ kind: "resetPreview", target: "a b", mode: "hard" }).success, false);
  assert.equal(gitAction.safeParse({ kind: "resetPreview", target: "--hard", mode: "soft" }).success, false);
  assert.equal(gitAction.safeParse({ kind: "reflog", offset: 100 }).success, true);
  assert.equal(gitAction.safeParse({ kind: "reflog", offset: -1 }).success, false);
  assert.equal(gitAction.safeParse({ kind: "reflogUndo", entry: "5:" + hash + ":" + hash, expected: hash }).success, true);
  assert.equal(gitAction.safeParse({ kind: "reflogUndo", entry: "HEAD@{0}", expected: hash }).success, false);
});

test("the preview resolves a name, lists the commits that leave and counts those the upstream has", async () => {
  const p = await preview("HEAD~2", "soft");
  assert.equal(p.target, c1);
  assert.equal(p.head, c3);
  assert.equal(p.targetSubject, "Initial");
  assert.equal(p.branch, "main");
  assert.equal(p.upstream, "origin/main");
  assert.deepEqual(p.dropped.commits.map(commit => [commit.hash, commit.subject]), [[c3, "Third"], [c2, "Second"]]);
  assert.equal(p.dropped.count, 2);
  // c2 was pushed, c3 was not: a push of this branch after the reset needs a force.
  assert.equal(p.published, 1);
  assert.equal(p.gained, 0);
  assert.equal(p.unchanged, false);
  assert.equal(p.protectedBranch, true);
});

test("a reset forward counts the commits that come in, and one to the same commit is unchanged", async () => {
  git("reset", "-q", "--hard", c1);
  const forward = await preview(c3, "soft");
  assert.deepEqual({ dropped: forward.dropped.count, gained: forward.gained }, { dropped: 0, gained: 2 });
  const same = await preview("HEAD", "hard");
  assert.equal(same.unchanged, true);
});

test("more than fifty dropped commits are counted, and fifty are listed", async () => {
  for (let index = 0; index < 55; index++) git("commit", "-q", "--allow-empty", "-m", "Empty " + index);
  const p = await preview(c3, "soft");
  assert.equal(p.dropped.count, 55);
  assert.equal(p.dropped.commits.length, 50);
  assert.equal(p.dropped.commits[0]!.subject, "Empty 54");
});

test("a hard preview lists the tracked files whose changes are thrown away, never the untracked ones", async () => {
  writeFileSync(join(root, "a.txt"), "edited\n");
  writeFileSync(join(root, "staged.txt"), "s\n");
  git("add", "staged.txt");
  writeFileSync(join(root, "untracked.txt"), "u\n");
  const p = await preview("HEAD", "hard");
  assert.equal(p.affected.kind, "lost");
  assert.deepEqual(p.affected.paths, ["a.txt", "staged.txt"]);
  assert.equal(p.affected.omitted, 0);
});

test("a keep preview names the files Git would refuse over, and a mixed one the staged files that become unstaged", async () => {
  writeFileSync(join(root, "b.txt"), "mine\n");
  writeFileSync(join(root, "a.txt"), "other\n");
  const keep = await preview(c1, "keep");
  // b.txt differs between HEAD and the target and has a local edit; a.txt has an edit but is the same in both.
  assert.deepEqual({ kind: keep.affected.kind, paths: keep.affected.paths }, { kind: "blocked", paths: ["b.txt"] });
  git("add", "a.txt");
  const mixed = await preview(c1, "mixed");
  assert.deepEqual({ kind: mixed.affected.kind, paths: mixed.affected.paths }, { kind: "unstaged", paths: ["a.txt"] });
  assert.equal((await preview(c1, "soft")).affected.paths.length, 0);
});

test("the preview reports an untracked file a hard or keep reset would write over, and the reset is refused", async () => {
  git("reset", "-q", "--hard", c1);
  writeFileSync(join(root, "b.txt"), "mine, untracked\n");
  const p = await preview(c3, "hard");
  assert.deepEqual(p.inTheWay.paths, ["b.txt"]);
  const { localGit } = await service();
  await assert.rejects(localGit(root, { kind: "reset", target: c3, mode: "hard", expected: head(), state: p.state }), /UNTRACKED_IN_THE_WAY/);
  assert.equal(head(), c1);
  assert.equal(read("b.txt"), "mine, untracked\n");
  // A soft reset touches no file: nothing is in its way.
  assert.deepEqual((await preview(c3, "soft")).inTheWay.paths, []);
});

test("an ignored file in the way is reported too", async () => {
  git("reset", "-q", "--hard", c1);
  writeFileSync(join(root, ".git", "info", "exclude"), "b.txt\n");
  writeFileSync(join(root, "b.txt"), "ignored\n");
  assert.deepEqual((await preview(c3, "keep")).inTheWay.paths, ["b.txt"]);
});

test("a target that is not a commit, or does not exist, is refused", async () => {
  const { localGit } = await service();
  await assert.rejects(localGit(root, { kind: "resetPreview", target: "nope", mode: "soft" }), /UNKNOWN_REVISION/);
  await assert.rejects(localGit(root, { kind: "resetPreview", target: "HEAD^{tree}", mode: "soft" }), /UNKNOWN_REVISION/);
  git("tag", "blobtag", git("hash-object", "-w", "a.txt"));
  await assert.rejects(localGit(root, { kind: "resetPreview", target: "blobtag", mode: "soft" }), /UNKNOWN_REVISION/);
  await assert.rejects(localGit(root, { kind: "reset", target: "f".repeat(40), mode: "soft", expected: head() }), /UNKNOWN_REVISION/);
  assert.equal(head(), c3);
});

test("an annotated tag resolves to its commit", async () => {
  git("tag", "-a", "-m", "release", "v1", c2);
  assert.equal((await preview("v1", "soft")).target, c2);
});

test("a merge in progress, an empty repository and a conflicted state are refused", async () => {
  const { localGit } = await service();
  git("switch", "-q", "-c", "topic", c1);
  commitOn("m.txt", "topic\n", "Topic");
  git("switch", "-q", "main");
  commitOn("m.txt", "main\n", "Main m");
  try { git("merge", "topic"); } catch { /* the conflict is the point */ }
  await assert.rejects(localGit(root, { kind: "resetPreview", target: "HEAD", mode: "hard" }), /GIT_SEQUENCE_ACTIVE/);
  await assert.rejects(localGit(root, { kind: "reset", target: head(), mode: "soft", expected: head() }), /GIT_SEQUENCE_ACTIVE/);
  const empty = join(parent, "empty");
  execFileSync("git", ["init", "-q", "-b", "main", empty]);
  await assert.rejects(localGit(realpathSync(empty), { kind: "resetPreview", target: "HEAD", mode: "soft" }), /NOTHING_TO_RESET/);
});

test("a detached HEAD may be reset, and the preview says there is no branch", async () => {
  const { localGit } = await service();
  git("switch", "-q", "--detach", c3);
  const p = await preview(c2, "soft");
  assert.equal(p.branch, null);
  assert.equal(p.protectedBranch, false);
  assert.equal(p.upstream, null);
  assert.equal(p.published, 0);
  const result = await localGit(root, { kind: "reset", target: c2, mode: "soft", expected: c3 });
  assert.equal(result.head, c2);
  assert.equal(result.branch, null);
  assert.equal(git("rev-parse", "main"), c3);
});

test("a branch other than main is not protected", async () => {
  git("switch", "-q", "-c", "topic");
  assert.equal((await preview("HEAD", "soft")).protectedBranch, false);
});

test("a soft reset moves the branch and keeps the changes staged; the previous head is in the answer and the reflog", async () => {
  const { localGit } = await service();
  const result = await localGit(root, { kind: "reset", target: c2, mode: "soft", expected: c3 });
  assert.equal(head(), c2);
  assert.deepEqual(staged(), ["c.txt"]);
  assert.deepEqual(result.moved, { previous: c3, target: c2, how: "soft" });
  assert.equal(result.head, c2);
  assert.equal(git("reflog", "-1", "--format=%gs"), "reset: moving to " + c2);
  assert.equal(git("rev-parse", "HEAD@{1}"), c3);
});

test("a mixed reset keeps the files and unstages the changes", async () => {
  const { localGit } = await service();
  await localGit(root, { kind: "reset", target: c2, mode: "mixed", expected: c3 });
  assert.equal(head(), c2);
  assert.deepEqual(staged(), []);
  assert.equal(read("c.txt"), "three\n");
  assert.match(git("status", "--porcelain"), /\?\? c\.txt/);
});

test("a hard reset throws away tracked changes, leaves untracked files, and needs the state it was previewed at", async () => {
  const { localGit } = await service();
  writeFileSync(join(root, "a.txt"), "edited\n");
  writeFileSync(join(root, "untracked.txt"), "u\n");
  const p = await preview(c2, "hard");
  await localGit(root, { kind: "reset", target: c2, mode: "hard", expected: c3, state: p.state });
  assert.equal(head(), c2);
  assert.equal(read("a.txt"), "one\n");
  assert.equal(existsSync(join(root, "c.txt")), false);
  assert.equal(read("untracked.txt"), "u\n");
  assert.equal(git("rev-parse", "HEAD@{1}"), c3);
});

test("a hard reset is refused when the working copy changed after the preview, and nothing moves", async () => {
  const { localGit } = await service();
  writeFileSync(join(root, "a.txt"), "edited\n");
  const p = await preview(c2, "hard");
  writeFileSync(join(root, "a.txt"), "edited again, after the preview\n");
  await assert.rejects(localGit(root, { kind: "reset", target: c2, mode: "hard", expected: c3, state: p.state }), /STALE_WORKTREE/);
  assert.equal(head(), c3);
  assert.equal(read("a.txt"), "edited again, after the preview\n");
  // The same edit with the same size is caught too, since the state covers the content.
  writeFileSync(join(root, "a.txt"), "edited\n");
  const q = await preview(c2, "keep");
  writeFileSync(join(root, "a.txt"), "edited!\n");
  await assert.rejects(localGit(root, { kind: "reset", target: c2, mode: "keep", expected: c3, state: q.state }), /STALE_WORKTREE/);
});

test("a reset is refused when HEAD is not the one that was shown", async () => {
  const { localGit } = await service();
  await assert.rejects(localGit(root, { kind: "reset", target: c1, mode: "soft", expected: c2 }), /STALE_HEAD/);
  assert.equal(head(), c3);
});

test("a keep reset leaves an unrelated local edit and refuses one in the way", async () => {
  const { localGit } = await service();
  writeFileSync(join(root, "a.txt"), "mine\n");
  const ok = await preview(c2, "keep");
  await localGit(root, { kind: "reset", target: c2, mode: "keep", expected: c3, state: ok.state });
  assert.equal(head(), c2);
  assert.equal(read("a.txt"), "mine\n");
  assert.equal(existsSync(join(root, "c.txt")), false);
  git("reset", "-q", "--hard", c3);
  writeFileSync(join(root, "c.txt"), "my edit of c\n");
  const blocked = await preview(c2, "keep");
  await assert.rejects(localGit(root, { kind: "reset", target: c2, mode: "keep", expected: c3, state: blocked.state }), /RESET_BLOCKED/);
  assert.equal(head(), c3);
  assert.equal(read("c.txt"), "my edit of c\n");
});

test("the preview and the reset write nothing but the reset itself, and other branches stay", async () => {
  const { localGit } = await service();
  git("branch", "keep-me", c3);
  const before = git("for-each-ref", "--format=%(refname) %(objectname)");
  await preview(c1, "hard");
  assert.equal(git("for-each-ref", "--format=%(refname) %(objectname)"), before);
  const p = await preview(c1, "hard");
  await localGit(root, { kind: "reset", target: c1, mode: "hard", expected: c3, state: p.state });
  assert.equal(git("rev-parse", "keep-me"), c3);
  assert.equal(git("rev-parse", "origin/main"), c2);
});

test("the target is only ever a hash: a ref with a leading dash or a path trick is not a revision", async () => {
  const { localGit } = await service();
  await assert.rejects(localGit(root, { kind: "reset", target: "--hard", mode: "soft", expected: c3 } as never), /UNKNOWN_REVISION/);
  await assert.rejects(localGit(root, { kind: "resetPreview", target: "--output=x", mode: "soft" } as never), /UNKNOWN_REVISION/);
  assert.equal(existsSync(join(root, "x")), false);
});

export type { GitResult };

test("a hard or keep reset without the state it was previewed at is refused by the server itself, not only by the schema", async () => {
  const { localGit } = await service();
  writeFileSync(join(root, "a.txt"), "edited\n");
  await assert.rejects(localGit(root, { kind: "reset", target: c2, mode: "hard", expected: c3 } as never), /STALE_WORKTREE/);
  await assert.rejects(localGit(root, { kind: "reset", target: c2, mode: "keep", expected: c3 } as never), /STALE_WORKTREE/);
  assert.equal(head(), c3);
  assert.equal(read("a.txt"), "edited\n");
});

test("a file marked assume-unchanged and edited is counted as lost, and the state covers it", async () => {
  const { localGit } = await service();
  git("update-index", "--assume-unchanged", "a.txt");
  writeFileSync(join(root, "a.txt"), "edited, and Git does not show it\n");
  assert.equal(git("status", "--porcelain"), "");
  const p = await preview("HEAD", "hard");
  assert.deepEqual({ kind: p.affected.kind, paths: p.affected.paths, hidden: p.hidden!.paths }, { kind: "lost", paths: ["a.txt"], hidden: ["a.txt"] });
  writeFileSync(join(root, "a.txt"), "edited again after the preview\n");
  await assert.rejects(localGit(root, { kind: "reset", target: c3, mode: "hard", expected: c3, state: p.state }), /STALE_WORKTREE/);
  assert.equal(read("a.txt"), "edited again after the preview\n");
  const q = await preview("HEAD", "hard");
  await localGit(root, { kind: "reset", target: c3, mode: "hard", expected: c3, state: q.state });
  // The edit that Git did not show was thrown away, as the preview said.
  assert.equal(read("a.txt"), "one\n");
});

test("an assume-unchanged file that is not edited is not listed, and a keep reset names it when the target changes it", async () => {
  git("update-index", "--assume-unchanged", "a.txt");
  const p = await preview("HEAD", "hard");
  assert.deepEqual(p.hidden!.paths, []);
  assert.deepEqual(p.affected.paths, []);
  git("update-index", "--no-assume-unchanged", "a.txt");
  commitOn("a.txt", "one, changed\n", "Fourth");
  git("update-index", "--assume-unchanged", "a.txt");
  writeFileSync(join(root, "a.txt"), "local\n");
  const k = await preview(c3, "keep");
  assert.deepEqual(k.affected, { kind: "blocked", paths: ["a.txt"], omitted: 0 });
});

test("a file marked skip-worktree is left as it is, and the preview says so", async () => {
  const { localGit } = await service();
  git("update-index", "--skip-worktree", "a.txt");
  writeFileSync(join(root, "a.txt"), "mine, skipped\n");
  const p = await preview("HEAD", "hard");
  assert.deepEqual(p.kept!.paths, ["a.txt"]);
  assert.deepEqual(p.affected.paths, []);
  await localGit(root, { kind: "reset", target: c3, mode: "hard", expected: c3, state: p.state });
  assert.equal(read("a.txt"), "mine, skipped\n");
});

test("an assume-unchanged file with a local edit that the target changes is shown as blocking, and the refusal is RESET_BLOCKED, not Git's raw one", async () => {
  const { localGit } = await service();
  const c4 = commitOn("a.txt", "one, changed by the target\n", "Fourth");
  git("reset", "-q", "--hard", c3);
  git("update-index", "--assume-unchanged", "a.txt");
  writeFileSync(join(root, "a.txt"), "local, hidden from Git\n");
  for (const mode of ["hard", "keep"] as const) {
    const p = await preview(c4, mode);
    assert.deepEqual(p.blocked!.paths, ["a.txt"], mode);
    await assert.rejects(localGit(root, { kind: "reset", target: c4, mode, expected: c3, state: p.state }), /RESET_BLOCKED/, mode);
  }
  assert.equal(head(), c3);
  assert.equal(read("a.txt"), "local, hidden from Git\n");
  // A hard reset to a commit that leaves the file alone is not blocked.
  assert.deepEqual((await preview(c3, "hard")).blocked!.paths, []);
});
