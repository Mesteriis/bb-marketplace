import { execFileSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { gitAction } from "../src/core/git.ts";
import { remoteAction } from "../src/core/publication.ts";

let parent: string, bare: string, clone: string, other: string;
const run = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
const service = () => import("../src/adapters/bb/local-git.ts");
// These fixtures commit on main: the commit check asks for its confirmation there, which these tests give.
const ack = async (dir: string, action: Record<string, unknown>) => { const { localGit } = await service();
  return localGit(dir, { ...action, acknowledged: (await localGit(dir, { kind: "commitCheck", ...(action.amend ? { amend: true } : {}) })).check!.hash } as never); };
const remoteTip = () => run(bare, "rev-parse", "refs/heads/main");

beforeEach(async () => {
  parent = realpathSync(mkdtempSync(join(tmpdir(), "git-lease-test-")));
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
  clone = await cloneLocal(bare, join(parent, "clone"));
  run(clone, "config", "user.name", "Fixture");
  run(clone, "config", "user.email", "fixture@example.invalid");
  other = join(parent, "other");
  execFileSync("git", ["clone", "-q", "--", bare, other]);
  run(other, "config", "user.name", "Someone");
  run(other, "config", "user.email", "someone@example.invalid");
});
afterEach(() => rmSync(parent, { recursive: true, force: true }));

const amend = async () => {
  const { localGit } = await service();
  const published = run(clone, "rev-parse", "HEAD");
  const status = await localGit(clone, { kind: "status" });
  const result = await ack(clone, { kind: "commit", amend: true, message: "Initial, reworded", expected: status.snapshot! });
  return { localGit, published, head: result.head! };
};

test("the lease is a full hash and rides on the local and the account push", () => {
  const ok = { kind: "push", expected: "a".repeat(40), branch: "main", destination: "/tmp/x" };
  assert.equal(gitAction.safeParse({ ...ok, lease: "b".repeat(40) }).success, true);
  assert.equal(gitAction.safeParse({ ...ok, lease: "main" }).success, false);
  assert.equal(gitAction.safeParse({ ...ok, lease: "--force" }).success, false);
  assert.equal(remoteAction.safeParse({ kind: "push", copyId: "c1", lease: "b".repeat(40) }).success, true);
  assert.equal(remoteAction.safeParse({ kind: "push", copyId: "c1", lease: "nope" }).success, false);
});

test("an amended published commit is refused without a lease and goes through with the remote's hash", async () => {
  const { localGit, published, head } = await amend();
  const push = { kind: "push" as const, expected: head, branch: "main", destination: bare };
  await assert.rejects(localGit(clone, push), /GIT_REJECTED/);
  assert.equal(remoteTip(), published);
  await localGit(clone, { ...push, lease: published });
  assert.equal(remoteTip(), head);
});

test("a remote branch that moved since the lease was read is not overwritten", async () => {
  const { localGit, published, head } = await amend();
  writeFileSync(join(other, "b.txt"), "theirs\n");
  run(other, "add", "-A");
  run(other, "commit", "-qm", "Someone else's work");
  run(other, "push", "-q", "origin", "main");
  const theirs = remoteTip();
  await assert.rejects(localGit(clone, { kind: "push", expected: head, branch: "main", destination: bare, lease: published }), /LEASE_REJECTED/);
  assert.equal(remoteTip(), theirs);
});

test("a lease is checked against the remote, not against the tracking ref the clone remembers", async () => {
  const { localGit, head } = await amend();
  // The clone's origin/main still says `published`, but the lease names a hash the remote does not hold.
  await assert.rejects(localGit(clone, { kind: "push", expected: head, branch: "main", destination: bare, lease: "c".repeat(40) }), /LEASE_REJECTED/);
});

test("a lease does not widen the push beyond the confirmed head and branch", async () => {
  const { localGit, published } = await amend();
  await assert.rejects(localGit(clone, { kind: "push", expected: published, branch: "main", destination: bare, lease: published }), /STALE_HEAD/);
  assert.notEqual(remoteTip(), run(clone, "rev-parse", "HEAD"));
});
