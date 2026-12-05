import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { gitAction } from "../src/core/git.ts";
import { agentCheck, checkHashInput } from "../src/core/commit-check.ts";
import { agentAllows } from "../src/core/agent-policy.ts";
import { failureFor } from "../src/core/workspace.ts";

// Fixture "secrets" are put together from parts: no literal in this file is a token of a real format.
const aws = "AK" + "IA" + "ABCDEFGHIJKLMNOP";
let parent: string, root: string;
const git = (...args: string[]) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
const service = () => import("../src/adapters/bb/local-git.ts");
const write = (name: string, text: string | Buffer) => { mkdirSync(join(root, name, ".."), { recursive: true }); writeFileSync(join(root, name), text); };
const state = async () => (await service()).localGit(root, { kind: "status" });
const check = async (amend?: boolean) => (await (await service()).localGit(root, { kind: "commitCheck", ...(amend ? { amend } : {}) })).check!;
const commit = async (extra: object = {}) => (await service()).localGit(root, { kind: "commit", message: "m", expected: (await state()).snapshot!, ...extra } as never);

beforeEach(() => {
  parent = realpathSync(mkdtempSync(join(tmpdir(), "git-check-test-")));
  root = join(parent, "work");
  execFileSync("git", ["init", "-q", "-b", "main", root]);
  git("config", "user.name", "Fixture");
  git("config", "user.email", "fixture@example.invalid");
  write("a.txt", "one\n");
  git("add", "-A");
  git("commit", "-qm", "Initial");
  git("switch", "-qc", "feature/x");
});
afterEach(() => rmSync(parent, { recursive: true, force: true }));

test("a clean staged change on a feature branch has no findings and commits without confirmation", async () => {
  write("b.txt", "two\n");
  git("add", "-A");
  assert.deepEqual((await check()).findings, []);
  assert.ok((await commit()).head);
});

test("secret files, secret lines and the position of the line are found in what is staged only", async () => {
  write(".env", "A=1\n");
  write("src/k.ts", "const a = 1;\nconst key = \"" + aws + "\";\n");
  write("untracked-secret.txt", aws + "\n");
  git("add", ".env", "src/k.ts");
  const found = (await check()).findings;
  assert.deepEqual(found, [{ kind: "secret", rule: "env-file", path: ".env" }, { kind: "secret", rule: "aws-access-key", path: "src/k.ts", line: 2 }]);
  assert.equal(JSON.stringify(found).includes(aws), false);
});

test("a context line already in the file is not found, an added one is", async () => {
  write("c.txt", aws + "\nfine\n");
  git("add", "-A");
  git("commit", "--no-verify", "-qm", "has it");
  write("c.txt", aws + "\nfine\nmore\n");
  git("add", "-A");
  assert.deepEqual((await check()).findings, []);
});

test("a file over the limit is found by its size, from Git", async () => {
  write("big.bin", Buffer.alloc(5 * 1024 * 1024 + 1, 1));
  write("ok.bin", Buffer.alloc(5 * 1024 * 1024, 1));
  git("add", "-A");
  // ok.bin is at the limit, so it is not large; but its diff does not fit the scan, and that is said too.
  assert.deepEqual((await check()).findings, [{ kind: "large-file", rule: "large-file", path: "big.bin", size: 5 * 1024 * 1024 + 1 },
    { kind: "unscanned", rule: "diff-truncated", path: "ok.bin" }]);
});

test("a text file that is not UTF-8 still gets its other lines scanned file by file", async () => {
  write("latin.txt", Buffer.concat([Buffer.from([0xe9, 0x0a]), Buffer.from("x\n")]));
  write("tok.txt", aws + "\n");
  git("add", "-A");
  assert.deepEqual((await check()).findings.map(f => [f.kind, f.rule]), [["secret", "aws-access-key"], ["unscanned", "not-utf8"]]);
});

test("a commit with findings is refused without the hash, and goes with the hash of exactly them", async () => {
  write(".env", "A=1\n");
  git("add", "-A");
  const before = git("rev-parse", "HEAD");
  await assert.rejects(commit(), (error: Error) => error.message === "COMMIT_CHECK");
  await assert.rejects(commit({ acknowledged: "0".repeat(64) }), (error: Error) => error.message === "COMMIT_CHECK");
  assert.equal(git("rev-parse", "HEAD"), before);
  const { hash } = await check();
  assert.ok((await commit({ acknowledged: hash })).head);
});

test("the refusal names kind, path and line, never the value", async () => {
  write("src/k.ts", "x\n" + aws + "\n");
  git("add", "-A");
  const error = await commit().catch((cause: Error) => cause);
  const failure = failureFor(error, "GIT_REJECTED");
  assert.equal(failure.code, "COMMIT_CHECK");
  assert.match(failure.detail ?? "", /secret\/aws-access-key src\/k\.ts:2/);
  assert.equal(JSON.stringify(failure).includes(aws), false);
});

test("a hash goes stale when the index changes", async () => {
  write(".env", "A=1\n");
  git("add", "-A");
  const { hash } = await check();
  write(".env", "A=2\n");
  git("add", "-A");
  await assert.rejects(commit({ acknowledged: hash }), (error: Error) => error.message === "COMMIT_CHECK");
});

test("a commit directly on a protected branch is a finding, with its own words for an agent", async () => {
  git("switch", "-q", "main");
  write("b.txt", "two\n");
  git("add", "-A");
  assert.deepEqual((await check()).findings, [{ kind: "protected-branch", rule: "protected-branch", branch: "main" }]);
  const error = await commit().catch((cause: Error) => cause);
  assert.match(failureFor(error, "GIT_REJECTED").detail ?? "", /commit on a branch, not on main/);
});

test("an amend is checked against the parent of the commit it replaces", async () => {
  write(".env", "A=1\n");
  git("add", "-A");
  git("commit", "-qm", "with env");
  // Amending the commit keeps .env in it: still found, though nothing is staged.
  assert.deepEqual((await check(true)).findings, [{ kind: "secret", rule: "env-file", path: ".env" }]);
  assert.deepEqual((await check()).findings, []);
  await assert.rejects(commit({ amend: true }), (error: Error) => error.message === "COMMIT_CHECK");
  // The root commit amends against the empty tree.
  git("switch", "-q", "--orphan", "root");
  write("r.txt", aws + "\n");
  git("add", "-A");
  git("commit", "--no-verify", "-qm", "r");
  assert.equal((await check(true)).findings.some(f => f.kind === "secret"), true);
});

test("the first commit of a repository is checked against the empty tree", async () => {
  git("switch", "-q", "--orphan", "fresh");
  write("id_rsa", "x\n");
  git("add", "-A");
  assert.deepEqual((await check()).findings, [{ kind: "secret", rule: "ssh-key-file", path: "id_rsa" }]);
});

test("an agent may read the check but not carry a confirmation, and commit stays allowed without it", () => {
  const token = "a".repeat(64);
  assert.equal(agentAllows({ kind: "commitCheck" }, "read"), true);
  assert.equal(agentAllows({ kind: "commit", expected: token, message: "x" }, "write"), true);
  assert.equal(agentAllows({ kind: "commit", expected: token, message: "x", acknowledged: token }, "write"), false);
  assert.equal(gitAction.safeParse({ kind: "commit", expected: token, message: "x", acknowledged: "nope" }).success, false);
});

test("files beyond the per-file limit are named as unscanned, not skipped in silence", async () => {
  const { gitRunner } = await import("../src/adapters/bb/git-process.ts");
  const { commitCheck } = await import("../src/adapters/bb/commit-check-git.ts");
  // A file that is not UTF-8 makes the whole diff unreadable, so the files are read one by one, up to the limit given here.
  write("a-latin.txt", Buffer.from([0xe9, 0x0a]));
  for (const name of ["b.txt", "c.txt", "d.txt", "e.txt"]) write(name, aws + "\n");
  git("add", "-A");
  const run = gitRunner(root);
  const found = await commitCheck(run, { base: git("rev-parse", "HEAD^{tree}"), tree: git("write-tree"), branch: "feature/x", amend: false, perFileLimit: 2 });
  assert.deepEqual(found.findings.filter(f => f.kind === "secret").map(f => f.kind === "secret" && f.path), ["b.txt"]);
  assert.deepEqual(found.findings.filter(f => f.kind === "unscanned"), [{ kind: "unscanned", rule: "not-utf8", path: "a-latin.txt" }, { kind: "unscanned", rule: "too-many-files", count: 3 }]);
});

test("a file whose diff is cut is an unscanned finding, and a commit of it needs the confirmation", async () => {
  write("latin.txt", Buffer.from([0xe9, 0x0a]));
  write("long.txt", "a\n".repeat(600_000) + aws + "\n");
  git("add", "-A");
  const found = (await check()).findings;
  assert.deepEqual(found, [{ kind: "unscanned", rule: "not-utf8", path: "latin.txt" }, { kind: "unscanned", rule: "diff-truncated", path: "long.txt" }]);
  await assert.rejects(commit(), (error: Error) => error.message === "COMMIT_CHECK");
  assert.ok((await commit({ acknowledged: (await check()).hash })).head);
});

test("a text file that is not UTF-8 is an unscanned finding; a real binary file is not", async () => {
  write("latin.txt", Buffer.from([0xe9, 0x0a]));
  write("image.bin", Buffer.from([0x00, 0xe9, 0x00, 0x01]));
  git("add", "-A");
  assert.deepEqual((await check()).findings, [{ kind: "unscanned", rule: "not-utf8", path: "latin.txt" }]);
});

test("many findings: the shown list is cut, the hash covers all of them, and a hidden one changes it", async () => {
  // Each line is an AWS key: 250 findings.
  write("many.txt", Array.from({ length: 250 }, () => aws).join("\n") + "\n");
  git("add", "-A");
  const first = await check();
  assert.equal(first.findings.length, 200);
  assert.equal(first.omitted, 50);
  write("many.txt", Array.from({ length: 251 }, () => aws).join("\n") + "\n");
  git("add", "-A");
  const second = await check();
  assert.deepEqual(second.findings, first.findings, "the shown part is the same");
  assert.notEqual(second.hash, first.hash, "but the confirmation is not");
  await assert.rejects(commit({ acknowledged: first.hash }), (error: Error) => error.message === "COMMIT_CHECK");
  assert.ok((await commit({ acknowledged: second.hash })).head);
});

// A direction control is written as an escape: a literal one in this file would be the risk itself.
const RLO = "\u202E";

test("a direction control in a staged added line is a hidden-bidi finding, and its confirmation lets the commit through", async () => {
  write("src/a.ts", "const a = 1;\nconst b = \"x" + RLO + "y\";\n");
  git("add", "-A");
  const { findings, hash } = await check();
  assert.deepEqual(findings, [{ kind: "hidden-bidi", rule: "hidden-bidi", path: "src/a.ts", line: 2 }]);
  await assert.rejects(commit(), (error: Error) => error.message === "COMMIT_CHECK");
  assert.ok((await commit({ acknowledged: hash })).head);
});

test("a direction control in a path is a finding without a line; a removed line with one is not", async () => {
  write("ev" + RLO + "il.txt", "plain\n");
  write("old.txt", "gone" + RLO + "\nkept\n");
  git("add", "old.txt");
  git("commit", "--no-verify", "-qm", "has it");
  write("old.txt", "kept\n");
  git("add", "-A");
  assert.deepEqual((await check()).findings, [{ kind: "hidden-bidi", rule: "hidden-bidi", path: "ev" + RLO + "il.txt" }]);
});

test("the hash is made of the findings: the hash of one tree with the hidden-bidi finding differs from the hash of the same tree without it", async () => {
  write("a.ts", "x" + String.fromCharCode(0x202e) + "\n");
  git("add", "-A");
  const { findings, hash } = await check();
  assert.equal(findings.length, 1);
  const tree = git("write-tree");
  const digest = (list: unknown[]) => createHash("sha256").update(checkHashInput(list as never, tree, false)).digest("hex");
  assert.equal(hash, digest(findings));
  assert.notEqual(hash, digest([]));
});

test("an agent reads a path with a direction control only as a visible code point, in the check and in the refusal", async () => {
  const evil = "ev" + String.fromCharCode(0x202e) + "il.txt";
  write(evil, "plain\n");
  write("src/k.ts", "const x = 1;\n// " + String.fromCharCode(0x202e) + "\n");
  git("add", "-A");
  const real = await check();
  assert.ok(real.findings.some(f => f.kind === "hidden-bidi" && "path" in f && f.path === evil), "the person's findings keep the path as it is");
  const seen = agentCheck(real);
  assert.ok(!/[\u202A-\u202E]/.test(JSON.stringify(seen)), JSON.stringify(seen));
  assert.ok(JSON.stringify(seen).includes("evU+202Eil.txt"));
  assert.equal(seen.hash, real.hash);
  const failure = failureFor(await commit().catch((cause: Error) => cause), "GIT_REJECTED");
  assert.equal(failure.code, "COMMIT_CHECK");
  assert.ok(!/[\u202A-\u202E]/.test(JSON.stringify(failure)), JSON.stringify(failure));
  assert.match(failure.detail ?? "", /hidden-bidi evU\+202Eil\.txt/);
});

test("the hash is of the full list of findings, not of the shown 200", async () => {
  const names = Array.from({ length: 250 }, (_, i) => "f" + String(i).padStart(3, "0") + String.fromCharCode(0x202e) + ".txt");
  for (const name of names) write(name, "x\n");
  git("add", "-A");
  const { findings, hash, omitted } = await check();
  assert.equal(findings.length, 200);
  assert.equal(omitted, 50);
  const tree = git("write-tree");
  const all = [...names].sort().map(path => ({ kind: "hidden-bidi" as const, rule: "hidden-bidi" as const, path }));
  const digest = (list: unknown[]) => createHash("sha256").update(checkHashInput(list as never, tree, false)).digest("hex");
  assert.equal(hash, digest(all));
  assert.notEqual(hash, digest(all.slice(0, 200)));
});
