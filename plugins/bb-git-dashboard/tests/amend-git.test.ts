import { execFileSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { gitAction } from "../src/core/git.ts";
import { agentAllows } from "../src/core/agent-policy.ts";

let parent: string, root: string;
const git = (...args: string[]) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
const service = () => import("../src/adapters/bb/local-git.ts");
// These fixtures commit on main: the commit check asks for its confirmation there, which these tests give.
const ack = async (dir: string, action: Record<string, unknown>) => { const { localGit } = await service();
  return localGit(dir, { ...action, acknowledged: (await localGit(dir, { kind: "commitCheck", ...(action.amend ? { amend: true } : {}) })).check!.hash } as never); };
const write = (name: string, text: string) => writeFileSync(join(root, name), text);
const snapshot = async () => (await (await service()).localGit(root, { kind: "status" })).snapshot!;

beforeEach(() => {
  parent = realpathSync(mkdtempSync(join(tmpdir(), "git-amend-test-")));
  root = join(parent, "work");
  execFileSync("git", ["init", "-q", "-b", "main", root]);
  git("config", "user.name", "Fixture");
  git("config", "user.email", "fixture@example.invalid");
  write("a.txt", "one\n");
  git("add", "-A");
  git("commit", "-qm", "Initial", "--author", "Original <original@example.invalid>", "--date", "2020-01-02T03:04:05+00:00");
});
afterEach(() => rmSync(parent, { recursive: true, force: true }));

test("message is required unless the commit amends", () => {
  const token = "a".repeat(64);
  assert.equal(gitAction.safeParse({ kind: "commit", expected: token }).success, false);
  assert.equal(gitAction.safeParse({ kind: "commit", expected: token, amend: true }).success, true);
  assert.equal(gitAction.safeParse({ kind: "commit", expected: token, message: "x" }).success, true);
  assert.equal(gitAction.safeParse({ kind: "commit", expected: token, amend: true, message: "  " }).success, false);
});

test("an agent may not amend, even with write permission", () => {
  const token = "a".repeat(64);
  assert.equal(agentAllows({ kind: "commit", expected: token, message: "x" }, "write"), true);
  assert.equal(agentAllows({ kind: "commit", expected: token, amend: true }, "write"), false);
});

test("amending the message keeps the tree, the parents, and the author with their date", async () => {
  const { localGit } = await service();
  write("b.txt", "two\n");
  git("add", "-A");
  git("commit", "-qm", "Second", "--author", "Original <original@example.invalid>", "--date", "2020-01-02T03:04:05+00:00");
  const before = git("rev-parse", "HEAD");
  const result = await ack(root, { kind: "commit", amend: true, message: "Second, reworded", expected: await snapshot() });
  assert.notEqual(result.head, before);
  assert.equal(result.amended?.previous, before);
  assert.equal(result.amended?.published, false);
  assert.equal(git("log", "-1", "--format=%s"), "Second, reworded");
  assert.equal(git("rev-list", "--count", "HEAD"), "2");
  assert.equal(git("log", "-1", "--format=%an <%ae> %aI"), "Original <original@example.invalid> 2020-01-02T03:04:05Z");
  assert.equal(git("log", "-1", "--format=%cn"), "Fixture");
  assert.equal(git("rev-parse", "HEAD^{tree}"), git("rev-parse", before + "^{tree}"));
});

test("amending with staged changes and no message keeps the message and takes the changes in", async () => {
  const { localGit } = await service();
  write("b.txt", "two\n");
  git("add", "--", "b.txt");
  const result = await ack(root, { kind: "commit", amend: true, expected: await snapshot() });
  assert.equal(git("log", "-1", "--format=%s"), "Initial");
  assert.equal(git("show", "--name-only", "--format=", "HEAD").split("\n").sort().join(","), "a.txt,b.txt");
  assert.equal(git("rev-list", "--count", "HEAD"), "1");
  assert.deepEqual(result.files, []);
});

test("amending a root commit works", async () => {
  const { localGit } = await service();
  const result = await ack(root, { kind: "commit", amend: true, message: "Renamed root", expected: await snapshot() });
  assert.equal(git("rev-list", "--count", "HEAD"), "1");
  assert.equal(git("log", "-1", "--format=%s"), "Renamed root");
  assert.ok(result.head);
});

test("says when the amended commit had been published", async () => {
  const { localGit } = await service();
  execFileSync("git", ["init", "-q", "--bare", join(parent, "origin.git")]);
  git("remote", "add", "origin", join(parent, "origin.git"));
  git("push", "-q", "-u", "origin", "main");
  const result = await ack(root, { kind: "commit", amend: true, message: "Initial again", expected: await snapshot() });
  assert.equal(result.amended?.published, true);
  assert.equal(result.ahead, 1);
  assert.equal(result.behind, 1);
});

test("refuses an amend that changes nothing, in an empty repository, and with a sequence in progress", async () => {
  const { localGit } = await service();
  await assert.rejects(localGit(root, { kind: "commit", amend: true, expected: await snapshot() }), /NOTHING_STAGED/);
  await assert.rejects(localGit(root, { kind: "commit", amend: true, message: "Initial", expected: await snapshot() }), /NOTHING_STAGED/);
  await assert.rejects(localGit(root, { kind: "commit", expected: await snapshot() } as never), /INVALID_INPUT/);
  const empty = join(parent, "empty");
  execFileSync("git", ["init", "-q", "-b", "main", empty]);
  execFileSync("git", ["config", "user.name", "Fixture"], { cwd: empty });
  execFileSync("git", ["config", "user.email", "fixture@example.invalid"], { cwd: empty });
  const status = await localGit(empty, { kind: "status" });
  await assert.rejects(localGit(empty, { kind: "commit", amend: true, message: "x", expected: status.snapshot! }), /NOTHING_TO_AMEND/);
  git("switch", "-qc", "other");
  write("a.txt", "other\n");
  git("commit", "-aqm", "Other");
  const other = git("rev-parse", "HEAD");
  git("switch", "-q", "main");
  write("a.txt", "main\n");
  git("commit", "-aqm", "Main");
  await localGit(root, { kind: "cherryPick", commit: other, expected: git("rev-parse", "HEAD"), noCommit: false });
  await assert.rejects(localGit(root, { kind: "commit", amend: true, message: "x", expected: await snapshot() }), /GIT_SEQUENCE_ACTIVE/);
});

test("a stale snapshot is refused for an amend too", async () => {
  const { localGit } = await service();
  const token = await snapshot();
  write("b.txt", "two\n");
  git("add", "--", "b.txt");
  await assert.rejects(localGit(root, { kind: "commit", amend: true, message: "late", expected: token }), /STALE_INDEX/);
});
