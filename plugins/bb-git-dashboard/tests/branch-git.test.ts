import { execFileSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { gitAction, reads } from "../src/core/git.ts";

let parent: string, bare: string, root: string, other: string;
const run = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
const git = (...args: string[]) => run(root, ...args);
const service = () => import("../src/adapters/bb/local-git.ts");
const tip = (name: string) => git("rev-parse", "refs/heads/" + name);
const exists = (name: string) => { try { git("rev-parse", "--verify", "--quiet", "refs/heads/" + name); return true; } catch { return false; } };
const commitOn = (cwd: string, file: string, text: string, message: string) => { writeFileSync(join(cwd, file), text); run(cwd, "add", "-A"); run(cwd, "commit", "-qm", message); };

beforeEach(async () => {
  parent = realpathSync(mkdtempSync(join(tmpdir(), "git-branch-test-")));
  const seed = join(parent, "seed");
  execFileSync("git", ["init", "-q", "-b", "main", seed]);
  run(seed, "config", "user.name", "Fixture");
  run(seed, "config", "user.email", "fixture@example.invalid");
  commitOn(seed, "a.txt", "one\n", "Initial");
  bare = join(parent, "origin.git");
  execFileSync("git", ["clone", "-q", "--bare", "--", seed, bare]);
  const { cloneLocal } = await service();
  root = await cloneLocal(bare, join(parent, "work"));
  git("config", "user.name", "Fixture");
  git("config", "user.email", "fixture@example.invalid");
  other = join(parent, "other");
  execFileSync("git", ["clone", "-q", "--", bare, other]);
  run(other, "config", "user.name", "Someone");
  run(other, "config", "user.email", "someone@example.invalid");
});
afterEach(() => rmSync(parent, { recursive: true, force: true }));

/** A local branch with one commit of its own, left unmerged. */
const topic = (name: string, file = name + ".txt") => { git("switch", "-qc", name, "main"); commitOn(root, file, name + "\n", "Work on " + name); git("switch", "-q", "main"); };

test("the branch actions are writes (the cleanup list is a read) with strict fields", () => {
  for (const kind of ["branchRename", "branchDelete", "branchCleanupDelete"] as const) assert.ok(!reads.has(kind));
  assert.ok(reads.has("branchCleanup"));
  const token = "a".repeat(40);
  assert.equal(gitAction.safeParse({ kind: "branchRename", branch: "a", to: "b", expected: token }).success, true);
  assert.equal(gitAction.safeParse({ kind: "branchRename", branch: "a", to: "-b", expected: token }).success, false);
  assert.equal(gitAction.safeParse({ kind: "branchDelete", branch: "a", expected: token, force: false }).success, true);
  assert.equal(gitAction.safeParse({ kind: "branchDelete", branch: "a", force: true }).success, false);
  assert.equal(gitAction.safeParse({ kind: "branchCleanupDelete", branches: [] }).success, false);
  assert.equal(gitAction.safeParse({ kind: "branchCleanupDelete", branches: [{ branch: "a", expected: token }] }).success, true);
});

test("renames a branch while its tip is the one confirmed", async () => {
  const { localGit } = await service();
  topic("old-name");
  await localGit(root, { kind: "branchRename", branch: "old-name", to: "new-name", expected: tip("old-name") });
  assert.equal(exists("old-name"), false);
  assert.equal(exists("new-name"), true);
});

test("renaming the current branch moves HEAD with it", async () => {
  const { localGit } = await service();
  topic("work");
  git("switch", "-q", "work");
  const result = await localGit(root, { kind: "branchRename", branch: "work", to: "work-2", expected: tip("work") });
  assert.equal(result.branch, "work-2");
});

test("refuses a rename for a moved tip, a taken name, and a branch held by another worktree", async () => {
  const { localGit } = await service();
  topic("a");
  topic("b");
  await assert.rejects(localGit(root, { kind: "branchRename", branch: "a", to: "c", expected: tip("b") }), /STALE_BRANCH/);
  await assert.rejects(localGit(root, { kind: "branchRename", branch: "a", to: "b", expected: tip("a") }), /BRANCH_NAME_TAKEN/);
  await assert.rejects(localGit(root, { kind: "branchRename", branch: "a", to: "a", expected: tip("a") }), /INVALID_INPUT/);
  git("worktree", "add", "-q", join(parent, "linked"), "a");
  const refused = await localGit(root, { kind: "branchRename", branch: "a", to: "c", expected: tip("a") });
  assert.equal(refused.text, "BRANCH_OCCUPIED");
  assert.equal(exists("a"), true);
  assert.equal(exists("c"), false);
});

test("deletes a merged branch with -d, and refuses an unmerged one", async () => {
  const { localGit } = await service();
  git("branch", "merged", "main");
  topic("unmerged");
  await localGit(root, { kind: "branchDelete", branch: "merged", expected: tip("merged"), force: false });
  assert.equal(exists("merged"), false);
  await assert.rejects(localGit(root, { kind: "branchDelete", branch: "unmerged", expected: tip("unmerged"), force: false }), /BRANCH_NOT_MERGED/);
  assert.equal(exists("unmerged"), true);
});

test("force deletes an unmerged branch only with its tip, and drops its upstream settings", async () => {
  const { localGit } = await service();
  topic("unmerged");
  git("config", "branch.unmerged.remote", "origin");
  git("config", "branch.unmerged.merge", "refs/heads/unmerged");
  await assert.rejects(localGit(root, { kind: "branchDelete", branch: "unmerged", expected: tip("main"), force: true }), /STALE_BRANCH/);
  assert.equal(exists("unmerged"), true);
  await localGit(root, { kind: "branchDelete", branch: "unmerged", expected: tip("unmerged"), force: true });
  assert.equal(exists("unmerged"), false);
  assert.throws(() => git("config", "--get-regexp", "^branch\\.unmerged\\."));
});

test("never deletes the current branch or one held by another worktree", async () => {
  const { localGit } = await service();
  topic("held");
  await assert.rejects(localGit(root, { kind: "branchDelete", branch: "main", expected: tip("main"), force: true }), /BRANCH_CURRENT/);
  git("worktree", "add", "-q", join(parent, "linked"), "held");
  const refused = await localGit(root, { kind: "branchDelete", branch: "held", expected: tip("held"), force: true });
  assert.equal(refused.text, "BRANCH_OCCUPIED");
  assert.equal(exists("held"), true);
});

test("lists the cleanup candidates with the reason, and the branches kept out with theirs", async () => {
  const { localGit } = await service();
  // merged into origin/main only: another clone merged it and pushed, this one fetched.
  topic("landed");
  git("push", "-q", "origin", "landed");
  run(other, "fetch", "-q", "origin");
  run(other, "merge", "-q", "--no-ff", "-m", "Land it", "origin/landed");
  run(other, "push", "-q", "origin", "main");
  await localGit(root, { kind: "fetch" });
  // gone on the remote, never merged.
  topic("abandoned");
  git("push", "-q", "-u", "origin", "abandoned");
  run(other, "push", "-q", "origin", "--delete", "abandoned");
  git("fetch", "-q", "--prune", "origin");
  // merged but held by a worktree, merged and protected, merged and current.
  git("branch", "held", "main");
  git("worktree", "add", "-q", join(parent, "linked"), "held");
  git("branch", "develop", "main");
  git("branch", "finished", "main");
  // alive and unmerged: never a candidate.
  topic("alive");
  git("switch", "-q", "finished");
  const result = await localGit(root, { kind: "branchCleanup" });
  const by = (name: string) => result.cleanup?.candidates.find(row => row.branch === name);
  // Merged into the remote's main or into the local one: both are compared with.
  assert.equal(result.cleanup?.base, "origin/main, main");
  assert.equal(by("landed")?.reason, "merged");
  assert.equal(by("landed")?.tip, tip("landed"));
  assert.equal(by("abandoned")?.reason, "gone");
  assert.equal(by("abandoned")?.unmerged, true);
  assert.equal(by("landed")?.unmerged, false);
  assert.equal(by("alive"), undefined);
  assert.deepEqual(result.cleanup?.candidates.map(row => row.branch).sort(), ["abandoned", "landed"]);
  const kept = Object.fromEntries((result.cleanup?.skipped ?? []).map(row => [row.branch, row.reason]));
  assert.deepEqual(kept, { held: "occupied", develop: "protected", finished: "current", main: "default" });
});

test("deletes the chosen candidates by their tips and says what it refused", async () => {
  const { localGit } = await service();
  git("branch", "done-1", "main");
  git("branch", "done-2", "main");
  git("branch", "held", "main");
  git("worktree", "add", "-q", join(parent, "linked"), "held");
  topic("alive");
  const result = await localGit(root, { kind: "branchCleanupDelete", branches: [
    { branch: "done-1", expected: tip("done-1") },
    { branch: "done-2", expected: tip("alive") },
    { branch: "alive", expected: tip("alive") },
    { branch: "held", expected: tip("held") },
    { branch: "main", expected: tip("main") },
  ] });
  assert.deepEqual(result.removed?.deleted, ["done-1"]);
  assert.deepEqual(Object.fromEntries((result.removed?.skipped ?? []).map(row => [row.branch, row.reason])),
    { "done-2": "stale", alive: "not-candidate", held: "occupied", main: "current" });
  assert.equal(exists("done-1"), false);
  for (const name of ["done-2", "alive", "held", "main"]) assert.equal(exists(name), true, name);
});
