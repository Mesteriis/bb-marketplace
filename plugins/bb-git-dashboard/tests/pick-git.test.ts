import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { gitAction, reads } from "../src/core/git.ts";

let root: string;
const git = (...args: string[]) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
const service = () => import("../src/adapters/bb/local-git.ts");
const write = (name: string, text: string) => writeFileSync(join(root, name), text);
const commit = (message: string) => { git("add", "-A"); git("commit", "-qm", message); return git("rev-parse", "HEAD"); };
let base: string, added: string, edited: string;

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "git-pick-test-")));
  git("init", "-q", "-b", "main");
  git("config", "user.name", "Fixture");
  git("config", "user.email", "fixture@example.invalid");
  write("a.txt", "one\n");
  base = commit("Base");
  git("switch", "-qc", "feature");
  write("added.txt", "new file\n");
  added = commit("Add a file");
  write("a.txt", "one\nfeature\n");
  edited = commit("Edit a");
  git("switch", "-q", "main");
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

test("pick and revert are writes with strict fields", () => {
  assert.ok(!reads.has("cherryPick") && !reads.has("revert"));
  const ok = { kind: "cherryPick", commit: added, expected: base, noCommit: false };
  assert.equal(gitAction.safeParse(ok).success, true);
  assert.equal(gitAction.safeParse({ ...ok, commit: "HEAD" }).success, false);
  assert.equal(gitAction.safeParse({ ...ok, mainline: 0 }).success, false);
  assert.equal(gitAction.safeParse({ ...ok, kind: "revert", mainline: 2 }).success, true);
  assert.equal(gitAction.safeParse({ kind: "revert", commit: added, noCommit: false }).success, false);
});

test("cherry-picks a commit onto the branch with its own message and author", async () => {
  const { localGit } = await service();
  const result = await localGit(root, { kind: "cherryPick", commit: added, expected: base, noCommit: false });
  assert.notEqual(result.head, base);
  assert.equal(git("log", "-1", "--format=%s"), "Add a file");
  assert.equal(git("log", "-1", "--format=%an"), "Fixture");
  assert.equal(readFileSync(join(root, "added.txt"), "utf8"), "new file\n");
  assert.equal(result.sequence ?? null, null);
  assert.deepEqual(result.files, []);
});

test("without a commit the change is staged and HEAD stays", async () => {
  const { localGit } = await service();
  const result = await localGit(root, { kind: "cherryPick", commit: added, expected: base, noCommit: true });
  assert.equal(result.head, base);
  assert.deepEqual(result.files, [{ path: "added.txt", index: "A", worktree: "." }]);
});

test("reverts a commit", async () => {
  const { localGit } = await service();
  await localGit(root, { kind: "cherryPick", commit: added, expected: base, noCommit: false });
  const head = git("rev-parse", "HEAD");
  const result = await localGit(root, { kind: "revert", commit: head, expected: head, noCommit: false });
  assert.match(git("log", "-1", "--format=%s"), /^Revert "Add a file"/);
  assert.equal(existsSync(join(root, "added.txt")), false);
  assert.notEqual(result.head, head);
});

test("a merge commit needs a mainline, an ordinary one forbids it", async () => {
  const { localGit } = await service();
  git("switch", "-qc", "side", base);
  write("side.txt", "side\n");
  commit("Side work");
  git("merge", "-q", "--no-ff", "-m", "Merge feature", "feature");
  const merge = git("rev-parse", "HEAD");
  git("switch", "-q", "main");
  const pick = (extra: object) => localGit(root, { kind: "cherryPick", commit: merge, expected: base, noCommit: false, ...extra } as never);
  await assert.rejects(pick({}), /MAINLINE_REQUIRED/);
  await assert.rejects(pick({ mainline: 3 }), /INVALID_INPUT/);
  await assert.rejects(localGit(root, { kind: "cherryPick", commit: added, expected: base, noCommit: false, mainline: 1 }), /MAINLINE_FORBIDDEN/);
  // Against parent 1 (`side`) the merge brought the `feature` work, which is what lands on main.
  const result = await pick({ mainline: 1 });
  assert.notEqual(result.head, base);
  assert.equal(git("rev-list", "--count", "HEAD"), "2");
});

test("refuses a dirty tracked tree for a commit, allows untracked files and the no-commit mode", async () => {
  const { localGit } = await service();
  write("untracked.txt", "x\n");
  await localGit(root, { kind: "cherryPick", commit: added, expected: base, noCommit: false });
  write("a.txt", "one\nlocal\n");
  const head = git("rev-parse", "HEAD");
  await assert.rejects(localGit(root, { kind: "cherryPick", commit: edited, expected: head, noCommit: false }), /DIRTY_WORKTREE/);
  await assert.rejects(localGit(root, { kind: "revert", commit: head, expected: head, noCommit: false }), /DIRTY_WORKTREE/);
  assert.equal(git("rev-parse", "HEAD"), head);
});

test("refuses a commit already in HEAD, a stale head, an unknown commit and a running sequence", async () => {
  const { localGit } = await service();
  await assert.rejects(localGit(root, { kind: "cherryPick", commit: base, expected: base, noCommit: false }), /ALREADY_APPLIED/);
  await assert.rejects(localGit(root, { kind: "cherryPick", commit: added, expected: edited, noCommit: false }), /STALE_HEAD/);
  await assert.rejects(localGit(root, { kind: "cherryPick", commit: "1".repeat(40), expected: base, noCommit: false }), /UNKNOWN_REVISION/);
  write("a.txt", "one\nmain\n");
  const head = commit("Main edit");
  await localGit(root, { kind: "cherryPick", commit: edited, expected: head, noCommit: false });
  await assert.rejects(localGit(root, { kind: "cherryPick", commit: added, expected: head, noCommit: false }), /GIT_SEQUENCE_ACTIVE/);
});

test("a conflict stops in the sequence the editor and Abort already handle", async () => {
  const { localGit } = await service();
  write("a.txt", "one\nmain\n");
  const head = commit("Main edit");
  const result = await localGit(root, { kind: "cherryPick", commit: edited, expected: head, noCommit: false });
  assert.equal(result.sequence?.kind, "cherry-pick");
  assert.deepEqual(result.sequence?.conflicts.map(conflict => conflict.path), ["a.txt"]);
  const aborted = await localGit(root, { kind: "abort" });
  assert.equal(aborted.sequence ?? null, null);
  assert.equal(git("rev-parse", "HEAD"), head);
});

test("a no-commit conflict is left for the editor without a sequence", async () => {
  const { localGit } = await service();
  write("a.txt", "one\nmain\n");
  const head = commit("Main edit");
  const result = await localGit(root, { kind: "cherryPick", commit: edited, expected: head, noCommit: true });
  assert.equal(result.sequence ?? null, null);
  assert.equal(result.files?.some(file => file.path === "a.txt" && file.index === "U"), true);
  const conflict = await localGit(root, { kind: "conflict", path: "a.txt" });
  assert.equal(conflict.conflict?.theirs, "one\nfeature\n");
});

test("a pick that changes nothing is said so and leaves nothing half done", async () => {
  const { localGit } = await service();
  write("added.txt", "new file\n");
  const head = commit("Same file by hand");
  await assert.rejects(localGit(root, { kind: "cherryPick", commit: added, expected: head, noCommit: false }), /EMPTY_RESULT/);
  assert.equal(git("rev-parse", "HEAD"), head);
  assert.equal(git("status", "--porcelain"), "");
  assert.equal(existsSync(join(root, ".git", "CHERRY_PICK_HEAD")), false);
  await assert.rejects(localGit(root, { kind: "cherryPick", commit: added, expected: head, noCommit: true }), /EMPTY_RESULT/);
  assert.equal(git("status", "--porcelain"), "");
});
