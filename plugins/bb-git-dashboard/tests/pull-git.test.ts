import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { gitAction, reads } from "../src/core/git.ts";
import { agentAllows } from "../src/core/agent-policy.ts";
import { localGit } from "../src/adapters/bb/local-git.ts";

let base: string;
let root: string;
let other: string;
const run = (cwd: string, ...args: string[]) => execFileSync("git", args, {cwd, encoding: "utf8"});
const git = (...args: string[]) => run(root, ...args);
const rev = (name: string) => git("rev-parse", name).trim();
const write = (cwd: string, name: string, text: string) => writeFileSync(join(cwd, name), text);
const identity = (cwd: string, name: string) => { run(cwd, "config", "user.name", name); run(cwd, "config", "user.email", name.toLowerCase() + "@example.invalid"); };

/** A commit another person pushes to the shared branch; the copy under test then fetches it. */
function upstreamCommit(file: string, text: string, message = "upstream work") {
  write(other, file, text);
  run(other, "add", "--", file);
  run(other, "commit", "-qm", message);
  run(other, "push", "-q", "origin", "main");
  git("fetch", "-q", "origin");
}
function localCommit(file: string, text: string, message = "local work") {
  write(root, file, text);
  git("add", "--", file);
  git("commit", "-qm", message);
}
const tokens = () => ({expected: rev("HEAD"), upstream: rev("origin/main")});

beforeEach(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), "pull-git-test-")));
  const origin = join(base, "origin.git");
  execFileSync("git", ["init", "-q", "--bare", "-b", "main", origin]);
  const seed = join(base, "seed");
  execFileSync("git", ["clone", "-q", origin, seed]);
  identity(seed, "Seed");
  write(seed, "a.txt", "one\ntwo\nthree\n");
  run(seed, "add", "."); run(seed, "commit", "-qm", "base"); run(seed, "push", "-q", "origin", "HEAD:main");
  root = join(base, "work"); other = join(base, "other");
  for (const dir of [root, other]) execFileSync("git", ["clone", "-q", "-b", "main", origin, dir]);
  identity(root, "Fixture"); identity(other, "Other");
});
afterEach(() => rmSync(base, {recursive: true, force: true}));

test("the pull modes are in the contract: the preview is a read, a merge or rebase pull needs its tokens, and no agent may run one", () => {
  assert.ok(reads.has("pullPreview"));
  assert.equal(gitAction.safeParse({kind: "fastForward"}).success, true);
  assert.equal(gitAction.safeParse({kind: "fastForward", mode: "ff-only"}).success, true);
  assert.equal(gitAction.safeParse({kind: "fastForward", mode: "merge"}).success, false);
  assert.equal(gitAction.safeParse({kind: "fastForward", mode: "squash", expected: "a".repeat(40), upstream: "b".repeat(40)}).success, false);
  assert.equal(gitAction.safeParse({kind: "fastForward", mode: "rebase", expected: "a".repeat(40), upstream: "b".repeat(40), rewritePublished: true}).success, true);
  for (const mode of ["ff-only", "merge", "rebase"] as const) {
    assert.equal(agentAllows({kind: "fastForward", mode, expected: "a".repeat(40), upstream: "b".repeat(40)}, "write"), false);
  }
  assert.equal(agentAllows({kind: "pullPreview", mode: "rebase"}, "read"), true);
});

test("without a mode the pull is still fast-forward only", async () => {
  localCommit("l.txt", "l\n");
  upstreamCommit("u.txt", "u\n");
  await assert.rejects(localGit(root, {kind: "fastForward"}), {message: "GIT_REJECTED"});
  assert.equal(git("log", "--format=%s", "-n", "1").trim(), "local work");
});

test("the preview says what comes, what goes, which local commits a rebase rewrites and which of them are already on the server", async () => {
  localCommit("l1.txt", "1\n", "local one");
  localCommit("l2.txt", "2\n", "local two");
  git("push", "-q", "origin", "HEAD~1:refs/heads/side");
  upstreamCommit("u.txt", "u\n");
  const merge = (await localGit(root, {kind: "pullPreview", mode: "merge"})).pullPreview!;
  assert.deepEqual({incoming: merge.incoming, outgoing: merge.outgoing, conflicts: merge.conflicts, fastForward: merge.fastForward, upToDate: merge.upToDate, upstream: merge.upstream, dirty: merge.dirty},
    {incoming: 1, outgoing: 2, conflicts: [], fastForward: false, upToDate: false, upstream: "origin/main", dirty: false});
  assert.equal(merge.head, rev("HEAD"));
  assert.equal(merge.upstreamHead, rev("origin/main"));
  assert.equal(merge.rewritten.count, 0);
  const rebase = (await localGit(root, {kind: "pullPreview", mode: "rebase"})).pullPreview!;
  assert.equal(rebase.rewritten.count, 2);
  assert.deepEqual(rebase.rewritten.commits.map(commit => commit.subject), ["local two", "local one"]);
  assert.equal(rebase.published, 1);
  assert.equal(git("status", "--porcelain"), "");
});

test("a merge pull of diverged branches makes a merge commit and leaves a clean tree", async () => {
  localCommit("l.txt", "l\n");
  upstreamCommit("u.txt", "u\n");
  const before = tokens();
  const done = await localGit(root, {kind: "fastForward", mode: "merge", ...before});
  assert.equal(done.sequence ?? null, null);
  assert.deepEqual(done.files, []);
  assert.equal(git("rev-list", "--parents", "-n", "1", "HEAD").trim().split(" ").length, 3);
  assert.ok(existsSync(join(root, "u.txt")) && existsSync(join(root, "l.txt")));
});

test("a merge pull that can fast-forward does, without a merge commit", async () => {
  upstreamCommit("u.txt", "u\n");
  await localGit(root, {kind: "fastForward", mode: "merge", ...tokens()});
  assert.equal(rev("HEAD"), rev("origin/main"));
});

test("a merge pull that conflicts stays in the merge, for the conflict editor", async () => {
  localCommit("a.txt", "one\nlocal\nthree\n");
  upstreamCommit("a.txt", "one\nupstream\nthree\n");
  const before = tokens();
  const done = await localGit(root, {kind: "fastForward", mode: "merge", ...before});
  assert.equal(done.sequence?.kind, "merge");
  assert.deepEqual(done.sequence?.conflicts, [{path: "a.txt", state: "both modified"}]);
  assert.equal(rev("HEAD"), before.expected);
  await assert.rejects(localGit(root, {kind: "fastForward", mode: "merge", ...before}), {message: "GIT_SEQUENCE_ACTIVE"});
  const aborted = await localGit(root, {kind: "abort"});
  assert.equal(aborted.sequence ?? null, null);
  assert.equal(readFileSync(join(root, "a.txt"), "utf8"), "one\nlocal\nthree\n");
});

test("a rebase pull replays unpublished local commits on the upstream", async () => {
  localCommit("l.txt", "l\n");
  const mine = rev("HEAD");
  upstreamCommit("u.txt", "u\n");
  const done = await localGit(root, {kind: "fastForward", mode: "rebase", ...tokens()});
  assert.equal(done.sequence ?? null, null);
  assert.notEqual(rev("HEAD"), mine);
  assert.equal(rev("HEAD~1"), rev("origin/main"));
  assert.equal(git("rev-list", "--parents", "-n", "1", "HEAD").trim().split(" ").length, 2);
  assert.equal(git("log", "-1", "--format=%s").trim(), "local work");
});

test("a rebase over commits that are already on the server needs the owner's flag, and without it nothing moves", async () => {
  localCommit("l.txt", "l\n");
  git("push", "-q", "origin", "HEAD:refs/heads/side");
  upstreamCommit("u.txt", "u\n");
  const before = tokens();
  await assert.rejects(localGit(root, {kind: "fastForward", mode: "rebase", ...before}), {message: "PUBLISHED_REWRITE"});
  assert.equal(rev("HEAD"), before.expected);
  assert.equal(git("status", "--porcelain"), "");
  await localGit(root, {kind: "fastForward", mode: "rebase", ...before, rewritePublished: true});
  assert.equal(rev("HEAD~1"), before.upstream);
});

test("a rebase pull that conflicts stays in the rebase", async () => {
  localCommit("a.txt", "one\nlocal\nthree\n");
  upstreamCommit("a.txt", "one\nupstream\nthree\n");
  const done = await localGit(root, {kind: "fastForward", mode: "rebase", ...tokens()});
  assert.equal(done.sequence?.kind, "rebase");
  assert.deepEqual(done.sequence?.conflicts, [{path: "a.txt", state: "both modified"}]);
  const aborted = await localGit(root, {kind: "abort"});
  assert.equal(aborted.sequence ?? null, null);
});

for (const mode of ["merge", "rebase"] as const) {
  test(mode + " pull refuses a dirty tree, a detached HEAD, no upstream and stale tokens", async () => {
    localCommit("l.txt", "l\n");
    upstreamCommit("u.txt", "u\n");
    const good = tokens();
    write(root, "a.txt", "dirty\n");
    await assert.rejects(localGit(root, {kind: "fastForward", mode, ...good}), {message: "DIRTY_WORKTREE"});
    assert.equal(readFileSync(join(root, "a.txt"), "utf8"), "dirty\n");
    git("checkout", "--", "a.txt");
    await assert.rejects(localGit(root, {kind: "fastForward", mode, ...good, expected: "c".repeat(40)}), {message: "STALE_HEAD"});
    await assert.rejects(localGit(root, {kind: "fastForward", mode, ...good, upstream: "c".repeat(40)}), {message: "STALE_UPSTREAM"});
    git("branch", "--unset-upstream");
    await assert.rejects(localGit(root, {kind: "fastForward", mode, ...good}), {message: "NO_UPSTREAM"});
    await assert.rejects(localGit(root, {kind: "pullPreview", mode}), {message: "NO_UPSTREAM"});
    git("branch", "--set-upstream-to=origin/main");
    git("checkout", "-q", "--detach");
    await assert.rejects(localGit(root, {kind: "fastForward", mode, ...good}), {message: "DETACHED_HEAD"});
    await assert.rejects(localGit(root, {kind: "pullPreview", mode}), {message: "DETACHED_HEAD"});
  });
}

test("an untracked or an ignored file where the upstream adds one is not lost", async () => {
  upstreamCommit("u.txt", "from upstream\n");
  write(root, "u.txt", "mine, untracked\n");
  await assert.rejects(localGit(root, {kind: "fastForward", mode: "merge", ...tokens()}));
  assert.equal(readFileSync(join(root, "u.txt"), "utf8"), "mine, untracked\n");
  rmSync(join(root, "u.txt"));
  upstreamCommit("i.txt", "tracked upstream\n");
  write(root, ".gitignore", "i.txt\n");
  git("add", ".gitignore"); git("commit", "-qm", "ignore i");
  write(root, "i.txt", "mine, ignored\n");
  await assert.rejects(localGit(root, {kind: "fastForward", mode: "rebase", ...tokens()}));
  assert.equal(readFileSync(join(root, "i.txt"), "utf8"), "mine, ignored\n");
});
