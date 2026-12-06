import { execFileSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { gitAction, reads } from "../src/core/git.ts";
import { agentAllows } from "../src/core/agent-policy.ts";

let root: string;
let bare: string;
const git = (...args: string[]) => execFileSync("git", args, { cwd: root, encoding: "utf8" });
const service = () => import("../src/adapters/bb/local-git.ts");
const write = (name: string, text: string) => writeFileSync(join(root, name), text);
const commit = (name: string) => { write(name, name + "\n"); git("add", "--", name); git("commit", "-qm", "Add " + name); return git("rev-parse", "HEAD").trim(); };

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "git-tag-test-")));
  bare = realpathSync(mkdtempSync(join(tmpdir(), "git-tag-bare-")));
  execFileSync("git", ["init", "-q", "--bare", "-b", "main"], { cwd: bare });
  git("init", "-q", "-b", "main");
  git("config", "user.name", "Fixture");
  git("config", "user.email", "fixture@example.invalid");
  commit("a.txt");
});
afterEach(() => { rmSync(root, { recursive: true, force: true }); rmSync(bare, { recursive: true, force: true }); });

test("tag reads are reads, writes are not, and the agent may only read", () => {
  assert.ok(reads.has("tags") && reads.has("tagPreview"));
  for (const kind of ["tagCreate", "tagDelete", "tagPush"] as const) assert.ok(!reads.has(kind));
  assert.equal(agentAllows({ kind: "tags" }, "read"), true);
  assert.equal(agentAllows({ kind: "tagCreate", name: "v1", message: "m" }, "write"), false);
  assert.equal(agentAllows({ kind: "tagDelete", name: "v1", expected: "a".repeat(40) }, "write"), false);
});

test("a tag name is refused when it starts with a dash, has a space or a control character", () => {
  for (const name of ["-v1", "v 1", "v1\n", "v\u00001", "", "~v1"]) {
    assert.equal(gitAction.safeParse({ kind: "tagCreate", name, message: "m" }).success, false, JSON.stringify(name));
  }
  assert.equal(gitAction.safeParse({ kind: "tagCreate", name: "release/v1.0", message: "m" }).success, true);
  assert.equal(gitAction.safeParse({ kind: "tagCreate", name: "v1", message: "   " }).success, false);
  assert.equal(gitAction.safeParse({ kind: "tagCreate", name: "v1", message: "x".repeat(2001) }).success, false);
});

test("creates an annotated tag on HEAD and lists it with its target and message", async () => {
  const { localGit } = await service();
  const head = git("rev-parse", "HEAD").trim();
  const made = await localGit(root, { kind: "tagCreate", name: "v1.0", message: "First release\n\nLonger text" });
  assert.equal(made.tags?.entries.length, 1);
  const entry = made.tags!.entries[0]!;
  assert.equal(entry.name, "v1.0");
  assert.equal(entry.type, "annotated");
  assert.equal(entry.target, head);
  assert.equal(entry.object, git("rev-parse", "refs/tags/v1.0").trim());
  assert.notEqual(entry.object, head);
  assert.equal(entry.message, "First release");
  assert.equal(entry.tagger, "Fixture");
  assert.equal(git("cat-file", "-t", "refs/tags/v1.0").trim(), "tag");
});

test("tags a given earlier commit, not HEAD", async () => {
  const { localGit } = await service();
  const first = git("rev-parse", "HEAD").trim();
  commit("b.txt");
  await localGit(root, { kind: "tagCreate", name: "old", target: first, message: "old one" });
  assert.equal(git("rev-parse", "old^{commit}").trim(), first);
});

test("a symbolic target is refused: only the full hash the preview resolved is taken, so a moved branch cannot move the tag", async () => {
  const { localGit } = await service();
  const first = git("rev-parse", "HEAD").trim();
  commit("b.txt");
  for (const target of ["main", "HEAD~1", "HEAD", "refs/heads/main"]) {
    await assert.rejects(localGit(root, { kind: "tagCreate", name: "t", target, message: "m" } as never), { message: "INVALID_TAG" }, target);
  }
  assert.equal(gitAction.safeParse({ kind: "tagCreate", name: "t", target: "main", message: "m" }).success, false);
  const previewed = (await localGit(root, { kind: "tagPreview", name: "t", target: "HEAD~1" })).tagPreview!;
  assert.equal(previewed.target, first);
  commit("c.txt");
  await localGit(root, { kind: "tagCreate", name: "t", target: previewed.target, message: "m" });
  assert.equal(git("rev-parse", "t^{commit}").trim(), first);
  assert.equal(git("tag", "--list").trim(), "t");
});

test("a lightweight tag has no message of its own, not its commit's subject", async () => {
  const { localGit } = await service();
  git("tag", "light");
  assert.equal((await localGit(root, { kind: "tags" })).tags!.entries[0]!.message, "");
});

test("an existing tag is refused as TAG_EXISTS and stays as it was", async () => {
  const { localGit } = await service();
  await localGit(root, { kind: "tagCreate", name: "v1", message: "one" });
  const before = git("rev-parse", "refs/tags/v1").trim();
  commit("b.txt");
  await assert.rejects(localGit(root, { kind: "tagCreate", name: "v1", message: "two" }), { message: "TAG_EXISTS" });
  assert.equal(git("rev-parse", "refs/tags/v1").trim(), before);
});

test("a name Git does not accept is refused as INVALID_TAG", async () => {
  const { localGit } = await service();
  for (const name of ["a..b", "a.lock", "x~1", "a:b", "a@{b", "a/", "a//b", "a?b"]) {
    await assert.rejects(localGit(root, { kind: "tagCreate", name, message: "m" }), { message: "INVALID_TAG" }, name);
  }
  assert.equal(git("tag", "--list").trim(), "");
});

test("without an author set for the repository the tag is refused", async () => {
  const { localGit } = await service();
  git("config", "--unset", "user.name");
  git("config", "--unset", "user.email");
  await assert.rejects(localGit(root, { kind: "tagCreate", name: "v1", message: "m" }), { message: "AUTHOR_REQUIRED" });
  assert.equal(git("tag", "--list").trim(), "");
});

test("an object that is not a commit cannot be tagged", async () => {
  const { localGit } = await service();
  const tree = git("rev-parse", "HEAD^{tree}").trim();
  await assert.rejects(localGit(root, { kind: "tagCreate", name: "t", target: tree, message: "m" }), { message: "UNKNOWN_REVISION" });
  await assert.rejects(localGit(root, { kind: "tagCreate", name: "t", target: "f".repeat(40), message: "m" }), { message: "UNKNOWN_REVISION" });
});

test("a lightweight tag is listed as lightweight; the message is cut and cleaned", async () => {
  const { localGit } = await service();
  git("tag", "light");
  const long = "x".repeat(300);
  await localGit(root, { kind: "tagCreate", name: "long", message: long });
  const listed = await localGit(root, { kind: "tags" });
  const light = listed.tags!.entries.find(entry => entry.name === "light")!;
  assert.equal(light.type, "lightweight");
  assert.equal(light.target, git("rev-parse", "HEAD").trim());
  assert.equal(light.tagger, null);
  const cut = listed.tags!.entries.find(entry => entry.name === "long")!;
  assert.ok(cut.message.length <= 200 && cut.message.startsWith("xxx") && cut.message.endsWith("…"));
});

test("the list is paged", async () => {
  const { localGit } = await service();
  for (let i = 0; i < 3; i++) git("tag", "t" + i);
  const all = await localGit(root, { kind: "tags" });
  assert.deepEqual(all.tags!.entries.map(entry => entry.name).sort(), ["t0", "t1", "t2"]);
  assert.equal(all.tags!.more, false);
  const rest = await localGit(root, { kind: "tags", offset: 2 });
  assert.equal(rest.tags!.entries.length, 1);
});

test("the preview says what would be created and whether the name is taken", async () => {
  const { localGit } = await service();
  const head = git("rev-parse", "HEAD").trim();
  const fresh = await localGit(root, { kind: "tagPreview", name: "v2" });
  assert.deepEqual(fresh.tagPreview, { name: "v2", object: null, target: head, targetSubject: "Add a.txt", exists: false });
  git("tag", "v2");
  assert.equal((await localGit(root, { kind: "tagPreview", name: "v2" })).tagPreview?.exists, true);
  assert.deepEqual(git("tag", "--list").trim(), "v2");
});

test("a tag is deleted locally only while its object is the one shown", async () => {
  const { localGit } = await service();
  const made = await localGit(root, { kind: "tagCreate", name: "v1", message: "one" });
  const shown = made.tags!.entries[0]!.object;
  // Another writer moves the tag meanwhile.
  git("tag", "-f", "-a", "-m", "other", "v1");
  await assert.rejects(localGit(root, { kind: "tagDelete", name: "v1", expected: shown }), { message: "STALE_TAG" });
  assert.equal(git("tag", "--list").trim(), "v1");
  const now = git("rev-parse", "refs/tags/v1").trim();
  const removed = await localGit(root, { kind: "tagDelete", name: "v1", expected: now });
  assert.equal(removed.tags?.entries.length, 0);
  assert.equal(git("tag", "--list").trim(), "");
  await assert.rejects(localGit(root, { kind: "tagDelete", name: "v1", expected: now }), { message: "NOT_FOUND" });
});

test("a tag is pushed to the bare origin once, again it is already there", async () => {
  const { localGit } = await service();
  git("remote", "add", "origin", bare);
  const made = await localGit(root, { kind: "tagCreate", name: "v1", message: "one" });
  const object = made.tags!.entries[0]!.object;
  const pushed = await localGit(root, { kind: "tagPush", name: "v1", expected: object, destination: bare });
  assert.equal(pushed.text, "TAG_PUSHED");
  assert.equal(execFileSync("git", ["rev-parse", "refs/tags/v1"], { cwd: bare, encoding: "utf8" }).trim(), object);
  const again = await localGit(root, { kind: "tagPush", name: "v1", expected: object, destination: bare });
  assert.equal(again.text, "TAG_PRESENT");
});

test("a tag the server has with another object is not overwritten", async () => {
  const { localGit } = await service();
  git("remote", "add", "origin", bare);
  const first = await localGit(root, { kind: "tagCreate", name: "v1", message: "one" });
  await localGit(root, { kind: "tagPush", name: "v1", expected: first.tags!.entries[0]!.object, destination: bare });
  const onServer = execFileSync("git", ["rev-parse", "refs/tags/v1"], { cwd: bare, encoding: "utf8" }).trim();
  await localGit(root, { kind: "tagDelete", name: "v1", expected: onServer });
  const second = await localGit(root, { kind: "tagCreate", name: "v1", message: "different" });
  await assert.rejects(localGit(root, { kind: "tagPush", name: "v1", expected: second.tags!.entries[0]!.object, destination: bare }), { message: "TAG_DIFFERS" });
  assert.equal(execFileSync("git", ["rev-parse", "refs/tags/v1"], { cwd: bare, encoding: "utf8" }).trim(), onServer);
});

test("a push of a tag whose object is no longer the one shown is refused", async () => {
  const { localGit } = await service();
  git("remote", "add", "origin", bare);
  await localGit(root, { kind: "tagCreate", name: "v1", message: "one" });
  await assert.rejects(localGit(root, { kind: "tagPush", name: "v1", expected: "c".repeat(40), destination: bare }), { message: "STALE_TAG" });
  await assert.rejects(localGit(root, { kind: "tagPush", name: "v1", expected: git("rev-parse", "v1").trim(), destination: bare + "x" }), { message: "REMOTE_MISMATCH" });
});
